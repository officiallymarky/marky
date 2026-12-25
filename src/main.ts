import "./styles.css";
import "@milkdown/kit/prose/view/style/prosemirror.css";
import "@milkdown/kit/prose/tables/style/tables.css";
import "@milkdown/kit/prose/gapcursor/style/gapcursor.css";

import { getCurrentWindow } from "@tauri-apps/api/window";
import { ask, message } from "@tauri-apps/plugin-dialog";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

import { createEditor, type EditorHandle } from "./editor";
import type { EditorState } from "@milkdown/kit/prose/state";
import { DocumentHistory } from "./document-history";
import {
  adoptDocument,
  checkDocument,
  loadDocument,
  openDocumentDialog,
  saveDocument,
  type ConflictKind,
  type OpenedDocument,
} from "./document";
import {
  combineFrontmatter,
  getDocumentTitle,
  splitFrontmatter,
} from "./frontmatter";
import { DocumentState } from "./document-state";
import { createCloseRequestHandler } from "./close-flow";
import { runOpenFlow } from "./open-flow";
import { createSaveHandler, type SaveSession } from "./save-flow";
import {
  handleExternalChange,
  resolveSaveConflict,
  type ConflictChoice,
} from "./conflict-flow";
import {
  buildFrontMatterBlock,
  openFrontMatterWizard,
  readKnownFields,
  todayIsoDate,
  updateFrontMatterBlock,
} from "./frontmatter-wizard";
import { openTableDialog } from "./table-dialog";
import { createSearchPanel } from "./search";
import { createOutlinePanel, scrollSourceTo } from "./outline";
import { readSpellEnabled, writeSpellEnabled } from "./harper";
import {
  FONT_FAMILIES,
  FONT_SIZES,
  resolveFont,
  resolveFontSize,
  type FontId,
  type FontSizeId,
} from "./font";
import {
  THEME_CHANGED_EVENT,
  THEMES,
  nextTheme,
  resolveTheme,
  type ThemeDefinition,
} from "./theme";
import {
  createRecoveryJournal,
  type RecoverySnapshot,
  type RecoverySummary,
  type RecoveryWrite,
} from "./recovery";
import { runRecoveryPrompt } from "./recovery-prompt";
import { createDocumentTransitions } from "./document-transition";
import { ALERT_KINDS } from "./alerts";
import { menuOption } from "./menu-action";
import {
  remoteImagesAllowed,
  setImageDocument,
  setRemoteImagesAllowed,
} from "./images";

const editorRoot = document.getElementById("editor")!;
const statusWords = document.getElementById("status-words")!;
const statusChars = document.getElementById("status-chars")!;
const statusFocus = document.getElementById("status-focus")!;
const statusPath = document.getElementById("status-path")!;
const statusRaw = document.getElementById("status-raw") as HTMLButtonElement;
const rawEditor = document.getElementById("raw-editor") as HTMLTextAreaElement;
const frontWrap = document.getElementById("frontmatter")!;
const frontEditor = document.getElementById(
  "frontmatter-editor",
) as HTMLTextAreaElement;

const appWindow = getCurrentWindow();

let handle: EditorHandle | null = null;
type DocumentSession = SaveSession & {
  recoveryId: string;
  recoverySourcePath?: string | null;
};

let documentReady = false;
let initialized = false;
let documentSession: DocumentSession = {
  path: null,
  name: "Untitled",
  state: new DocumentState(),
  recoveryId: crypto.randomUUID(),
};
const saveCurrentDocument = createSaveHandler(
  () => documentSession,
  async (path, content, force) => {
    const outcome = await saveDocument(path, content, force);
    if (outcome.path && !outcome.conflict) await rememberDocument(outcome.path);
    return outcome;
  },
);
let rawMode = false;
let modeRevision = 0;
let frontContent: string | null = null;
/** The current document's byte-order mark, or "" when it has none. */
let documentBom = "";
let lastTitle = "";
let titleUpdates: Promise<void> = Promise.resolve();
type TextSelectionSnapshot = {
  start: number;
  end: number;
  direction: "forward" | "backward" | "none";
};
type HistorySnapshot =
  | { kind: "raw"; content: string; selection: TextSelectionSnapshot }
  | {
    kind: "rich";
    state: EditorState;
    front: string | null;
    bom: string;
    frontSelection?: TextSelectionSnapshot;
  };
const editHistory = new DocumentHistory<HistorySnapshot>();
// Source matching the hidden rich state; unchanged switches need no reparse.
let richSource: string | null = null;
const recovery = createRecoveryJournal({
  write: (snapshot) => invoke("write_recovery", { snapshot }),
  remove: (id) => invoke("discard_recovery", { id }),
  showError: (error) => void showError("Recovery backup failed", error),
});

/** The file a session's text came from, including a recovered copy's original. */
const sourcePath = (session = documentSession) =>
  session.path ?? session.recoverySourcePath ?? null;

function recoverySnapshot(session = documentSession): RecoveryWrite {
  return {
    id: session.recoveryId,
    path: sourcePath(session),
    name: session.name,
    content: session.state.content,
  };
}

/** Flush Milkdown's debounced Markdown callback before saving or leaving. */
function syncLiveContent() {
  if (!documentReady) return;
  const content = rawMode
    ? rawEditor.value
    : combineFrontmatter(documentBom, frontContent, richEditor().getMarkdown());
  if (content !== documentSession.state.content) {
    documentSession.state.update(content);
    refreshChrome();
  }
}

async function checkpointRecovery(session = documentSession) {
  if (session === documentSession) syncLiveContent();
  try {
    await recovery.checkpoint(recoverySnapshot(session), session.state.dirty);
  } catch (error) {
    await showError("Recovery backup failed", error);
  }
}

const countWords = (text: string) => (text.match(/\S+/g) ?? []).length;

function refreshChrome() {
  const dirty = documentSession.state.dirty;
  const { front, body } = splitFrontmatter(documentSession.state.content);
  const displayName = getDocumentTitle(front, documentSession.name);
  const title = `${dirty ? "* " : ""}${displayName} — marky`;
  titleUpdates = titleUpdates
    .then(async () => {
      if (title === lastTitle) return;
      await invoke("set_window_title", { name: displayName, dirty });
      lastTitle = title;
    })
    .catch((error: unknown) => showError("Title update failed", error));
  // YAML keys are not prose; count only the markdown body.
  statusWords.textContent = `${countWords(body)} words`;
  statusChars.textContent = `${body.length} chars`;
  statusPath.textContent = documentSession.path ?? "unsaved";
  statusPath.title = documentSession.path ?? "";
  setImageDocument(sourcePath());
  if (documentReady) {
    recovery.schedule(recoverySnapshot(), dirty);
  }
}

function autoGrow(el: HTMLTextAreaElement) {
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight}px`;
}

/** Shows/hides the frontmatter panel and syncs its content. */
function updateFrontPanel() {
  document.body.classList.toggle("has-frontmatter", frontContent !== null);
  if (frontContent === null) {
    frontWrap.hidden = true;
    return;
  }
  frontWrap.hidden = false;
  if (frontEditor.value !== frontContent) frontEditor.value = frontContent;
  autoGrow(frontEditor);
}

function onUpdate(markdown: string) {
  if (rawMode || !documentReady) return;
  documentSession.state.update(combineFrontmatter(documentBom, frontContent, markdown));
  refreshChrome();
  if (searchPanel.isOpen()) searchPanel.refresh();
}

function textSelection(editor: HTMLTextAreaElement): TextSelectionSnapshot {
  return {
    start: editor.selectionStart,
    end: editor.selectionEnd,
    direction: editor.selectionDirection,
  };
}

function richEditor(): EditorHandle {
  if (!handle) throw new Error("The rich editor is unavailable. Reopen the document to retry.");
  return handle;
}

function historySnapshot(): HistorySnapshot {
  if (rawMode) {
    return { kind: "raw", content: rawEditor.value, selection: textSelection(rawEditor) };
  }
  return {
    kind: "rich",
    state: richEditor().snapshot(),
    front: frontContent,
    bom: documentBom,
    ...(document.activeElement === frontEditor
      ? { frontSelection: textSelection(frontEditor) }
      : {}),
  };
}

function historyBoundary(): void {
  editHistory.boundary();
  handle?.breakHistoryGroup();
}

function restoreHistory(redo = false): void {
  if (!documentReady || !handle) return;
  const snapshot = redo ? editHistory.redo() : editHistory.undo();
  if (!snapshot) return;
  if (snapshot.kind === "raw") {
    const split = splitFrontmatter(snapshot.content);
    frontContent = split.front;
    documentBom = split.bom;
    handle.restore(split.body);
    richSource = snapshot.content;
  } else {
    frontContent = snapshot.front;
    documentBom = snapshot.bom;
    handle.restore(snapshot.state);
    richSource = null;
  }
  updateFrontPanel();
  if (rawMode) {
    frontWrap.hidden = true;
    rawEditor.value =
      snapshot.kind === "raw"
        ? snapshot.content
        : combineFrontmatter(documentBom, frontContent, handle.getMarkdown());
    richSource = rawEditor.value;
    const selection =
      snapshot.kind === "raw"
        ? snapshot.selection
        : { start: rawEditor.value.length, end: rawEditor.value.length, direction: "none" as const };
    rawEditor.focus();
    rawEditor.setSelectionRange(selection.start, selection.end, selection.direction);
  } else if (snapshot.kind === "rich" && snapshot.frontSelection && frontContent !== null) {
    frontEditor.focus();
    const { start, end, direction } = snapshot.frontSelection;
    frontEditor.setSelectionRange(start, end, direction);
  } else {
    handle.focus();
  }
  // State restoration bypasses Milkdown's debounced listener.
  syncLiveContent();
  refreshChrome();
  if (searchPanel.isOpen()) searchPanel.retarget();
  outlinePanel.refresh();
}

const transitions = createDocumentTransitions();

/**
 * Switches the editor to `doc`. Rebuilds are serialized and only the newest
 * request runs, so two transitions (a reload and an Open, say) can never mount
 * two editors or leave the session and the handle describing different files.
 * Resolves false when a newer transition superseded this one.
 */
async function replaceDocument(
  doc: OpenedDocument,
  recovered?: RecoverySnapshot,
): Promise<boolean> {
  return transitions.run(() => rebuildDocument(doc, recovered));
}

/** A failed transition must reject, especially when a close depends on it. */
async function rebuildDocument(
  doc: OpenedDocument,
  recovered?: RecoverySnapshot,
): Promise<void> {
  const previous = documentSession;
  documentReady = false;
  try {
    await buildDocument(doc, recovered);
  } catch (error) {
    if (documentSession !== previous && !documentReady) {
      // The old editor is gone. Keep the exact incoming source accessible,
      // never a stale textarea or a half-initialized rich editor.
      rawMode = true;
      rawEditor.value = doc.content;
      rawEditor.hidden = false;
      editorRoot.hidden = frontWrap.hidden = true;
      statusRaw.classList.add("active");
      statusRaw.setAttribute("aria-pressed", "true");
      if (recovered) documentSession.state.restore(doc.content);
      documentReady = true;
      refreshChrome();
      rawEditor.focus();
      throw new Error(`Rich editor failed. Showing the source instead. ${String(error)}`, { cause: error });
    }
    documentReady = rawMode || handle !== null;
    throw error;
  }
}

/** Builds the editor and makes `doc` the current document. */
async function buildDocument(
  doc: OpenedDocument,
  recovered?: RecoverySnapshot,
) {
  const previous = documentSession;
  // The version this buffer is about to hold becomes the baseline a save
  // compares against, and it must be in place before the document becomes
  // current: a save issued while the editor is rebuilt would otherwise write
  // without a conflict check.
  if (!recovered && doc.path) await adoptDocument(doc.path);
  documentSession = {
    path: recovered ? null : doc.path,
    name: doc.name,
    state: new DocumentState(),
    recoveryId: recovered?.id ?? crypto.randomUUID(),
    recoverySourcePath: recovered?.path,
  };
  const session = documentSession;
  // Before the editor mounts, so its images never resolve against the old file.
  setImageDocument(sourcePath(session));
  session.state.load(doc.content);
  editHistory.clear();
  richSource = null;
  // Cleared first: a destroy that fails must not leave the reference pointing
  // at a half-torn-down editor.
  const previousHandle = handle;
  handle = null;
  await previousHandle?.destroy();
  rawMode = recovered !== undefined;
  rawEditor.hidden = !rawMode;
  editorRoot.hidden = rawMode;
  statusRaw.classList.toggle("active", rawMode);
  statusRaw.setAttribute("aria-pressed", String(rawMode));
  const split = splitFrontmatter(doc.content);
  frontContent = split.front;
  documentBom = split.bom;
  updateFrontPanel();
  handle = await createEditor(
    editorRoot,
    split.body,
    (markdown) => {
      if (documentSession === session) onUpdate(markdown);
    },
    showError,
    (before, after, join) => {
      if (!documentReady || rawMode || documentSession !== session) return;
      editHistory.record(
        { kind: "rich", state: before, front: frontContent, bom: documentBom },
        { kind: "rich", state: after, front: frontContent, bom: documentBom },
        join,
      );
    },
  );
  if (recovered) {
    // Recovery opens exact source bytes as an unsaved copy, never the original.
    frontWrap.hidden = true;
    rawEditor.value = doc.content;
    richSource = doc.content;
    handle.spelling.setEnabled(false);
    session.state.restore(doc.content);
    rawEditor.focus();
  } else {
    handle.focus();
    // Canonical Markdown on a normal open is the saved baseline.
    session.state.load(combineFrontmatter(documentBom, frontContent, handle.getMarkdown()));
  }
  documentReady = true;
  if (!recovered && doc.path) await rememberDocument(doc.path);
  refreshChrome();
  if (searchPanel.isOpen()) searchPanel.retarget();
  outlinePanel.refresh();
  if (recovered) await checkpointRecovery();
  try {
    await recovery.discard(previous.recoveryId);
  } catch (error) {
    await showError("Recovery cleanup failed", error);
  }
}

async function rememberDocument(path: string): Promise<void> {
  try {
    await invoke("remember_document", { path });
  } catch (error) {
    // A recent-list failure must not turn a successful open or save into a failure.
    await showError("Could not update recent files", error);
  }
}

async function confirmDiscard(): Promise<boolean> {
  syncLiveContent();
  if (!documentSession.state.dirty) return true;
  return ask(`"${documentSession.name}" has unsaved changes. Discard them?`, {
    title: "Unsaved changes",
    kind: "warning",
    okLabel: "Discard",
    cancelLabel: "Keep editing",
  });
}

async function doNew() {
  if (!(await confirmDiscard())) return;
  await replaceDocument({ path: null, name: "Untitled", content: "" });
}

async function doOpen(path?: string) {
  if (!(await confirmDiscard())) return;
  const session = documentSession;
  const mode = modeRevision;
  await runOpenFlow({
    open: path ? () => loadDocument(path) : openDocumentDialog,
    replace: replaceDocument,
    isCurrent: () => documentSession === session && modeRevision === mode,
    revision: () => session.state.revision + (handle?.revision ?? 0),
    showError,
  });
}

async function doFrontMatter() {
  if (rawMode) return; // raw mode edits the source directly
  const unsupported =
    "This front matter uses YAML syntax the dialog cannot rewrite safely. Use the front matter panel or raw mode instead.";
  let block: string;
  if (frontContent !== null) {
    const { prefill, supported } = readKnownFields(frontContent);
    if (!supported) {
      await showError("Front Matter", new Error(unsupported));
      return;
    }
    const updated = await openFrontMatterWizard(prefill, {
      submitLabel: "Update",
    });
    if (!updated) return;
    const updatedBlock = updateFrontMatterBlock(frontContent, updated);
    if (!updatedBlock) {
      await showError("Front Matter", new Error(unsupported));
      return;
    }
    if (updatedBlock === frontContent) return;
    block = updatedBlock;
  } else {
    const fields = await openFrontMatterWizard({ date: todayIsoDate() });
    if (!fields) return;
    block = buildFrontMatterBlock(fields);
  }
  const before = historySnapshot();
  frontContent = block;
  updateFrontPanel();
  editHistory.record(before, historySnapshot());
  historyBoundary();
  documentSession.state.update(
    combineFrontmatter(documentBom, frontContent, richEditor().getMarkdown()),
  );
  refreshChrome();
}

async function showError(title: string, error: unknown): Promise<void> {
  console.error(title, error);
  const detail = error instanceof Error ? error.message : String(error);
  try {
    await message(detail, {
      title,
      kind: "error",
    });
  } catch (dialogError) {
    console.error("Could not display error dialog", dialogError);
    window.alert(`${title}: ${detail}\nCould not display the native dialog: ${String(dialogError)}`);
  }
}

/** Asks what to do about a file that changed on disk before it is overwritten. */
async function chooseConflictAction(
  kind: ConflictKind,
  name: string,
): Promise<ConflictChoice> {
  const removed = kind === "removed";
  const answer = await message(
    removed
      ? `"${name}" was moved or deleted on disk since you opened it.`
      : `"${name}" changed on disk since you opened it. Saving now would replace that version.`,
    {
      title: "File changed on disk",
      kind: "warning",
      buttons: {
        yes: removed ? "Recreate file" : "Overwrite",
        no: removed ? "Save As…" : "Reload from disk",
        cancel: "Keep editing",
      },
    },
  );
  if (answer === "Overwrite" || answer === "Recreate file") return "overwrite";
  if (answer === "Reload from disk" || answer === "Save As…") return "alternate";
  return "keep-editing";
}

/**
 * Saves the document, resolving an outside edit first. True when nothing is
 * left unsaved afterwards — written, or reloaded from disk.
 */
async function doSave(saveAs = false): Promise<boolean> {
  syncLiveContent();
  const savedSession = documentSession;
  const result = await saveCurrentDocument(saveAs).catch(async (error: unknown) => {
    await showError("Save failed", error);
    return null;
  });
  if (!result) return false;
  if (result.kind === "saved" || result.kind === "stale") {
    await checkpointRecovery(savedSession);
  }
  if (result.kind === "saved") {
    refreshChrome();
    return true;
  }
  if (result.kind !== "conflict") return false;

  const conflict = result.conflict;
  const session = result.session;
  const path = result.path;
  return resolveSaveConflict(conflict, {
    choose: () =>
      session === documentSession
        ? chooseConflictAction(conflict, result.name)
        : Promise.resolve("keep-editing"),
    overwrite: async () => {
      const forced = await saveCurrentDocument(false, result);
      if (forced.kind === "saved") {
        await checkpointRecovery();
        refreshChrome();
      }
      return forced.kind === "saved";
    },
    alternate: async () => {
      if (session !== documentSession) return false;
      // A removed file cannot be reloaded; offer Save As instead.
      if (conflict === "removed") return doSave(true);
      const revision = documentSession.state.revision + (handle?.revision ?? 0);
      const reloaded = await loadDocument(path);
      // The read is asynchronous: edits made meanwhile must not be discarded.
      if (session !== documentSession) return false;
      if (documentSession.state.revision + (handle?.revision ?? 0) !== revision) {
        return false;
      }
      // The reload is a transition: report only what actually ran.
      return replaceDocument(reloaded);
    },
    showError,
  });
}

function setRawMode(on: boolean) {
  if (!documentReady || on === rawMode) return;
  if (!handle) throw new Error("The rich editor is unavailable. Save your work and reopen the document.");
  syncLiveContent();
  historyBoundary();
  modeRevision++;

  if (on) {
    // Focus mode is block-based; meaningless over a plain textarea.
    if (editorRoot.classList.contains("focus-mode")) toggleFocusMode();
    rawMode = true;
    handle.spelling.setEnabled(false);
    editorRoot.hidden = true;
    frontWrap.hidden = true;
    rawEditor.value = documentSession.state.content;
    richSource = rawEditor.value;
    rawEditor.hidden = false;
    rawEditor.focus();
  } else {
    let spelling: boolean;
    try {
      spelling = readSpellEnabled();
    } catch (error) {
      void showError("Could not read spell-check preference. Using the default.", error);
      spelling = true;
    }
    const split = splitFrontmatter(rawEditor.value);
    if (rawEditor.value !== richSource) handle.restore(split.body);
    frontContent = split.front;
    documentBom = split.bom;
    rawMode = false;
    rawEditor.hidden = true;
    editorRoot.hidden = false;
    updateFrontPanel();
    handle.spelling.setEnabled(spelling);
    handle.focus();
    documentSession.state.update(
      combineFrontmatter(documentBom, frontContent, handle.getMarkdown()),
    );
  }

  statusRaw.classList.toggle("active", on);
  statusRaw.setAttribute("aria-pressed", String(on));
  refreshChrome();
  if (searchPanel.isOpen()) searchPanel.retarget();
  outlinePanel.refresh();
}

function toggleFocusMode() {
  if (rawMode) return;
  const on = !editorRoot.classList.contains("focus-mode");
  handle?.setFocusMode(on);
  statusFocus.hidden = !on;
}

let currentTheme: ThemeDefinition;

/**
 * Applies a theme to the document and persists it. The `dark` class stays a
 * separate signal (mermaid and dark-only styles depend on it), while
 * `data-theme` selects the palette. Downstream listeners re-render.
 */
function applyTheme(theme: ThemeDefinition) {
  currentTheme = theme;
  document.documentElement.classList.toggle("dark", theme.dark);
  document.documentElement.dataset.theme = theme.id;
  savePreference("theme", theme.id);
  document.dispatchEvent(new CustomEvent(THEME_CHANGED_EVENT));
  const styles = getComputedStyle(document.documentElement);
  const color = (name: string) =>
    Number.parseInt(styles.getPropertyValue(name).trim().slice(1), 16);
  void invoke("set_menu_palette", {
    palette: {
      bg: color("--bg"),
      fg: color("--fg"),
      muted: color("--muted"),
      border: color("--border"),
      accent: color("--accent"),
      hover: color("--code-bg"),
    },
  }).catch((error: unknown) => showError("Menu appearance", error));
}

function cycleTheme() {
  applyTheme(nextTheme(currentTheme.id));
}

/**
 * The preference persists across documents; source mode pauses proofreading
 * without changing that preference.
 */
function toggleSpellCheck() {
  const on = !readSpellEnabled();
  writeSpellEnabled(on);
  handle?.spelling.setEnabled(on && !rawMode);
}

function savePreference(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch (error) {
    void showError(`Could not save ${key} preference`, error);
  }
}

function loadPreference<T>(key: string, resolve: (stored: string | null) => T): T {
  try {
    return resolve(localStorage.getItem(key));
  } catch (error) {
    void showError(`Could not load ${key}. Using the default.`, error);
    return resolve(null);
  }
}

const prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
applyTheme(loadPreference("theme", (stored) => resolveTheme(stored, prefersDark)));
applyFont(loadPreference("font", resolveFont));
applyFontSize(loadPreference("font-size", resolveFontSize));

/** Writing-font family for the rich editor surface (`data-font`). */
function applyFont(id: FontId) {
  document.documentElement.dataset.font = id;
  savePreference("font", id);
}

/** Writing-font size for the rich editor surface (`data-font-size`). */
function applyFontSize(id: FontSizeId) {
  document.documentElement.dataset.fontSize = id;
  savePreference("font-size", id);
}

/**
 * The find/replace panel works over whichever surface is active; the rich
 * editor's handle is recreated on document switches, so re-apply the query.
 */
const searchPanel = createSearchPanel({
  rawEditor,
  surface: () => (rawMode ? "raw" : "rich"),
  rich: () => handle?.search ?? null,
  focusSurface: () => {
    if (rawMode) {
      rawEditor.focus();
    } else {
      handle?.focus();
    }
  },
  historyBoundary,
  showError: (error) => void showError("Find & Replace", error),
});

const outlinePanel = createOutlinePanel({
  editorRoot,
  rawEditor,
  headings: () => documentReady
    ? handle?.outline.headings(rawMode ? rawEditor.value : undefined) ?? []
    : [],
  currentPosition: () => rawMode ? rawEditor.selectionStart : handle?.snapshot().selection.from ?? 0,
  sourceMode: () => rawMode,
  headingTop: (pos) => handle?.outline.top(pos) ?? null,
  jump: (pos) => {
    if (rawMode) {
      rawEditor.focus();
      rawEditor.setSelectionRange(pos, pos);
      scrollSourceTo(rawEditor, pos);
    } else {
      handle?.outline.jump(pos);
    }
  },
  focusEditor: () => rawMode ? rawEditor.focus() : handle?.focus(),
});

function isDocumentTarget(target: EventTarget | null): boolean {
  return (
    target === rawEditor ||
    target === frontEditor ||
    (target instanceof Element && !!target.closest(".ProseMirror"))
  );
}

editorRoot.addEventListener("focusin", historyBoundary);
window.addEventListener("beforeinput", (event) => {
  if (!initialized || !isDocumentTarget(event.target)) return;
  const input = event as InputEvent;
  if (input.inputType !== "historyUndo" && input.inputType !== "historyRedo") return;
  event.preventDefault();
  event.stopPropagation();
  restoreHistory(input.inputType === "historyRedo");
}, true);

// Capture before editor keymaps/native textarea undo; dialog and Find fields
// retain their own local history.
window.addEventListener("keydown", (event) => {
  if (!initialized || event.isComposing || !(event.ctrlKey || event.metaKey) || event.altKey) return;
  const key = event.key.toLowerCase();
  if (key !== "z" && key !== "y") return;
  if (!isDocumentTarget(event.target)) return;
  event.preventDefault();
  event.stopPropagation();
  restoreHistory(key === "y" || event.shiftKey);
}, true);
window.addEventListener("keydown", (event) => {
  if (!initialized) return;
  if (event.key === "F6") {
    event.preventDefault();
    if (!event.repeat && !event.isComposing) outlinePanel.toggle();
    return;
  }
  if (event.key === "F7") {
    void menuAction("spell").catch((error) => showError("Spell check failed", error));
    return;
  }
  if (event.key === "F8") {
    toggleFocusMode();
    return;
  }
  if (event.key === "F9") {
    cycleTheme();
    return;
  }
  if (!(event.ctrlKey || event.metaKey)) return;
  switch (event.key.toLowerCase()) {
    case "s":
      event.preventDefault();
      void doSave(event.shiftKey).catch((error) => showError("Save failed", error));
      break;
    case "o":
      event.preventDefault();
      void doOpen().catch((error) => showError("Open failed", error));
      break;
    case "n":
      event.preventDefault();
      void doNew().catch((error) => showError("New document failed", error));
      break;
    case "m":
      event.preventDefault();
      void doFrontMatter().catch((error) => showError("Front Matter", error));
      break;
    case "f":
      event.preventDefault();
      searchPanel.open(false);
      break;
    case "h":
      event.preventDefault();
      searchPanel.open(true);
      break;
    case "/":
      event.preventDefault();
      toggleRawMode();
      break;
  }
});

function toggleRawMode() {
  try {
    setRawMode(!rawMode);
  } catch (error) {
    void showError("Could not switch editing mode", error);
  }
}

statusRaw.addEventListener("click", toggleRawMode);

for (const editor of [rawEditor, frontEditor]) {
  let before: HistorySnapshot | null = null;
  let previousType = "";
  let previousTime = 0;
  let previousSelection: TextSelectionSnapshot | null = null;
  let composing = false;

  editor.addEventListener("focus", historyBoundary);
  editor.addEventListener("compositionstart", () => {
    historyBoundary();
    composing = true;
  });
  editor.addEventListener("compositionend", () => {
    composing = false;
    historyBoundary();
  });
  editor.addEventListener("beforeinput", () => {
    if (documentReady) before = historySnapshot();
  });
  editor.addEventListener("input", (event) => {
    if (!documentReady) return;
    if (!handle && rawMode) {
      documentSession.state.update(rawEditor.value);
      refreshChrome();
      return;
    }
    const prior = before ?? historySnapshot();
    before = null;
    // execCommand replacements emit input without beforeinput on Chromium.
    if (prior.kind === "raw") prior.content = documentSession.state.content;
    const type = (event as InputEvent).inputType;
    const selection = textSelection(editor);
    const priorSelection = prior.kind === "raw" ? prior.selection : prior.frontSelection;
    const join =
      composing ||
      (["insertText", "deleteContentBackward", "deleteContentForward"].includes(type) &&
        type === previousType &&
        event.timeStamp - previousTime < 500 &&
        priorSelection?.start === previousSelection?.start &&
        priorSelection?.end === previousSelection?.end);
    if (editor === rawEditor) {
      documentSession.state.update(rawEditor.value);
    } else {
      const value = frontEditor.value;
      frontContent = value.trim()
        ? value.endsWith("\n") ? value : `${value}\n`
        : null;
      documentSession.state.update(
        combineFrontmatter(documentBom, frontContent, richEditor().getMarkdown()),
      );
      autoGrow(frontEditor);
    }
    const after = historySnapshot();
    if (
      (prior.kind === "raw" && after.kind === "raw" && prior.content !== after.content) ||
      (prior.kind === "rich" && after.kind === "rich" && prior.front !== after.front)
    ) {
      editHistory.record(prior, after, join);
    }
    previousType = type;
    previousTime = event.timeStamp;
    previousSelection = selection;
    refreshChrome();
    if (searchPanel.isOpen()) searchPanel.refresh();
  });
}

/** True while an authorized close is tearing the window down. */
let closing = false;

/**
 * Stops or accepts input on every editing surface. A close is authorized at
 * that point, and anything typed while it runs would be lost without a backup.
 */
function setEditingEnabled(enabled: boolean) {
  handle?.setEditable(enabled);
  rawEditor.readOnly = !enabled;
  frontEditor.readOnly = !enabled;
}

async function destroyWindowSafely(): Promise<void> {
  if (closing) return;
  closing = true;
  try {
    setEditingEnabled(false);
    await recovery.discard(documentSession.recoveryId);
    await appWindow.destroy();
  } catch (error) {
    // The window stays open, so the document is still live: let it be edited
    // again and put its crash protection back for the rest of the session.
    closing = false;
    setEditingEnabled(true);
    await showError("Could not close safely", error);
    syncLiveContent();
    await recovery
      .resume(recoverySnapshot(), documentSession.state.dirty)
      .catch((resumeError: unknown) =>
        showError("Recovery backup failed", resumeError),
      );
  }
}

// Intercept window close while dirty: offer Save / Close without saving.
const closeRequest = createCloseRequestHandler({
  isDirty: () => {
    syncLiveContent();
    return documentSession.state.dirty;
  },
  confirm: () =>
    message(`Save changes to "${documentSession.name}" before closing?`, {
      title: "Unsaved changes",
      kind: "warning",
      buttons: {
        yes: "Save",
        no: "Close without saving",
        cancel: "Keep editing",
      },
    }),
  save: () => doSave(),
  destroy: destroyWindowSafely,
  showError,
});

await appWindow.onCloseRequested(async (event) => {
  event.preventDefault();
  if (!initialized || closing || !documentReady) return;
  try {
    syncLiveContent();
    if (documentSession.state.dirty) await closeRequest(event);
    else await destroyWindowSafely();
  } catch (error) {
    await showError("Could not close safely", error);
  }
}).catch(async (error: unknown) => {
  await showError("Could not protect unsaved changes on close", error);
  throw error;
});

/**
 * Files change under the editor (another editor, a sync tool, git). On focus
 * adopt the on-disk version when nothing is unsaved, and ask before replacing
 * a buffer whose edits are still in progress. Saving is guarded separately, so
 * this is a heads-up rather than the last line of defense.
 */
const acknowledgedExternalChanges = new Map<string, string>();
const pendingExternalChanges = new Set<string>();

await appWindow.onFocusChanged(async ({ payload: focused }) => {
  // Raw mode edits the source textarea, which the rich-editor buffers below
  // cannot adopt; its saves are still checked by the save guard.
  if (!initialized || !documentReady || !focused || rawMode || closing) return;
  const session = documentSession;
  const editor = handle;
  const observedModeRevision = modeRevision;
  const path = session.path;
  if (!path) return;
  const isCurrent = () =>
    !rawMode &&
    modeRevision === observedModeRevision &&
    documentSession === session &&
    session.path === path &&
    handle === editor;
  if (pendingExternalChanges.has(path)) return;
  pendingExternalChanges.add(path);
  try {
    const status = await checkDocument(path);
    if (status.status !== "changed" || !isCurrent()) return;
    if (acknowledgedExternalChanges.get(path) === status.token) return;
    const outcome = await handleExternalChange({
      isCurrent,
      revision: () => session.state.revision + (editor?.revision ?? 0),
      // Milkdown's markdown callback is debounced; include edits still in its view.
      isDirty: () =>
        session.state.dirty ||
        (editor !== null &&
          combineFrontmatter(documentBom, frontContent, editor.getMarkdown()) !==
          session.state.content),
      load: () => loadDocument(path),
      replace: replaceDocument,
      confirmReload: () =>
        ask(
          `"${session.name}" changed on disk. Reload it and discard your unsaved edits?`,
          {
            title: "File changed on disk",
            kind: "warning",
            okLabel: "Reload",
            cancelLabel: "Keep editing",
          },
        ),
      showError,
    });
    // One completed reload or explicit decision per outside version.
    if (outcome !== "not-handled") {
      acknowledgedExternalChanges.set(path, status.token);
    }
  } catch (error) {
    await showError("Could not check the file", error);
  } finally {
    pendingExternalChanges.delete(path);
  }
}).catch((error: unknown) => showError("Could not monitor file changes", error));

/** Focuses the editor, then runs an insert action from the native menu. */
function insertFromMenu(
  run: (insert: NonNullable<EditorHandle["insert"]>) => void,
): void {
  if (rawMode) throw new Error("Switch out of raw mode before using Insert.");
  const editor = richEditor();
  editor.focus();
  run(editor.insert);
}

async function menuAction(action: string): Promise<void> {
  if (!initialized) return;
  if (action.startsWith("recent:")) return doOpen(action.slice("recent:".length));
  switch (action) {
    case "new":
      return doNew();
    case "open":
      return doOpen();
    case "recent-clear":
      return void await invoke("clear_recent_documents").catch((error: unknown) =>
        showError("Could not clear recent files", error),
      );
    case "save":
      return void await doSave();
    case "save-as":
      return void await doSave(true);
    case "front-matter":
      return doFrontMatter();
    case "find":
      return searchPanel.open(false);
    case "insert-table": {
      if (rawMode) throw new Error("Switch out of raw mode before inserting a table.");
      const dims = await openTableDialog();
      if (dims) insertFromMenu((insert) => insert.table(dims.rows, dims.cols));
      return;
    }
    case "insert-hr":
      return void insertFromMenu((i) => i.horizontalRule());
    case "insert-code-block":
      return void insertFromMenu((i) => i.codeBlock());
    case "insert-footnote":
      return void insertFromMenu((i) => i.footnote());
    case "insert-toc":
      return void insertFromMenu((i) => i.toc());
    case "close":
      return appWindow.close();
    case "outline":
      return void outlinePanel.toggle();
    case "focus":
      return void toggleFocusMode();
    case "raw":
      return void setRawMode(!rawMode);
    case "spell":
      return void toggleSpellCheck();
    case "remote-images":
      return setRemoteImagesAllowed(!remoteImagesAllowed());
    case "theme":
      return void cycleTheme();
    case "undo":
      restoreHistory();
      return;
    case "redo":
      restoreHistory(true);
      return;
    case "cut":
    case "copy":
    case "paste":
    case "select-all":
      if (!document.execCommand(action === "select-all" ? "selectAll" : action)) {
        throw new Error(`The editor refused ${action}. Try the keyboard shortcut or context menu.`);
      }
      return;
  }
  const alert = menuOption(action, "insert-alert-", ALERT_KINDS);
  if (alert) return insertFromMenu((i) => i.alert(alert));
  const theme = menuOption(action, "theme-", THEMES);
  if (theme) return applyTheme(theme);
  const size = menuOption(action, "font-size-", FONT_SIZES);
  if (size) return applyFontSize(size.id);
  const family = menuOption(action, "font-", FONT_FAMILIES);
  if (family) return applyFont(family.id);
  throw new Error(`Unknown menu command: ${action}`);
}

await listen<string>("menu-action", ({ payload }) => {
  // A command that fails — a dialog the shell cannot answer, a window that
  // refuses to close — must say so instead of leaving the user with nothing.
  void menuAction(payload).catch((error: unknown) =>
    showError("Could not run that command", error),
  );
}).catch((error: unknown) => showError("Could not connect the application menu", error));

const restored = await runRecoveryPrompt({
  list: () =>
    invoke<{ snapshots: RecoverySummary[]; errors: string[] }>("list_recovery"),
  read: (id) => invoke<RecoverySnapshot>("read_recovery", { id }),
  discard: (id) => recovery.discard(id),
  release: (id) => invoke("release_recovery", { id }),
  choose: message,
  confirm: ask,
  showError,
});

await invoke("refresh_recent_documents").catch((error: unknown) =>
  showError("Could not load recent files", error),
);

let startupDoc: OpenedDocument | null = null;
if (!restored) {
  try {
    startupDoc = await invoke<OpenedDocument | null>("startup_document");
  } catch (error) {
    await showError("Open failed", error);
  }
}
try {
  await replaceDocument(
    restored ?? startupDoc ?? { path: null, name: "Untitled", content: "" },
    restored,
  );
} catch (error) {
  await showError("Open failed", error);
  if (!documentReady) {
    await replaceDocument({ path: null, name: "Untitled", content: "" })
      .catch((failure) => showError("New document failed", failure));
  }
}
initialized = true;

// Bounded reconciliation also captures edits before Milkdown's callback fires.
let recoveryEditorRevision = -1;
let recoveryErrorReported = false;
window.setInterval(() => {
  if (!documentReady || closing) return;
  try {
    const revision = handle?.revision ?? 0;
    if (rawMode || revision !== recoveryEditorRevision) syncLiveContent();
    recoveryEditorRevision = revision;
    recovery.schedule(recoverySnapshot(), documentSession.state.dirty);
    recoveryErrorReported = false;
  } catch (error) {
    if (!recoveryErrorReported) void showError("Recovery backup failed", error);
    recoveryErrorReported = true;
  }
}, 2000);
