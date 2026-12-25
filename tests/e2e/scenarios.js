/**
 * The scripted checks themselves. Each scenario drives the app the way the
 * native shell does and asserts rendered state plus the IPC the app sent.
 *
 * Scenarios are independent: each opens the document it needs, because the
 * document a previous scenario left behind is not a valid starting point (a
 * New leaves an untitled buffer, which the focus check skips entirely).
 */
const NOTES = {
  path: "/tmp/notes.md",
  name: "notes.md",
  content: "# Title\n\nHello world\n",
};

const settle = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms));

/** Rendered state: a `hidden` attribute or a class can lie about visibility. */
const visible = (element) => {
  if (!element) return false;
  const style = getComputedStyle(element);
  return (
    style.display !== "none" &&
    style.visibility !== "hidden" &&
    element.getClientRects().length > 0
  );
};

const editor = () => document.querySelector("#editor .ProseMirror");
const text = (element) => element?.textContent ?? "";
const lastTitle = (harness) => harness.state.window.titles.at(-1);

const menu = async (harness, action) => {
  harness.emit("menu-action", action);
  await settle();
};

/** Opens a document through the real Open flow (the dialog is Rust-side). */
const open = async (harness, document = NOTES) => {
  harness.pick(document);
  await menu(harness, "open");
  await settle(200);
};

/** Queues Discard only when the previous scenario left unsaved edits. */
const discardIfDirty = (harness) => {
  if (lastTitle(harness)?.dirty) harness.answer("Discard");
};

/** Waits until `value()` stops changing: Milkdown mounts asynchronously. */
const settledValue = async (value, timeout = 3000) => {
  const deadline = Date.now() + timeout;
  let last = value();
  let stable = 0;
  while (Date.now() < deadline && stable < 3) {
    await settle(50);
    const current = value();
    stable = current === last ? stable + 1 : 0;
    last = current;
  }
  return last;
};

/** Polls `value()` until it is truthy; null when the deadline passes. */
const waitForValue = async (value, timeout = 5000) => {
  const deadline = Date.now() + timeout;
  for (; ;) {
    const found = value();
    if (found) return found;
    if (Date.now() >= deadline) return null;
    await settle(50);
  }
};

const keydown = async (init) => {
  window.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ...init }));
  await settle();
};

/** Edits the buffer from raw mode, then returns to the rich editor. */
const editSource = async (harness, suffix) => {
  await menu(harness, "raw");
  const raw = document.querySelector("#raw-editor");
  raw.value = `${raw.value}${suffix}`;
  raw.dispatchEvent(new Event("input", { bubbles: true }));
  await settle();
  await menu(harness, "raw");
};

export async function runScenarios(harness) {
  const scenarios = [];
  const record = async (name, body) => {
    const checks = [];
    const problemsBefore = harness.state.problems.length;
    const expect = (label, ok, detail) =>
      checks.push({ label, ok: Boolean(ok), detail: ok ? undefined : detail });
    let error = null;
    try {
      await body(expect);
    } catch (caught) {
      error = String(caught?.stack ?? caught);
    }
    const newProblems = harness.state.problems.slice(problemsBefore);
    if (newProblems.length) {
      checks.push({
        label: "no uncaught error escapes the scenario",
        ok: false,
        detail: newProblems.join("; "),
      });
    }
    if (harness.state.answers.length) {
      checks.push({
        label: "every scripted dialog answer is consumed",
        ok: false,
        detail: JSON.stringify(harness.state.answers),
      });
    }
    scenarios.push({
      name,
      checks,
      error,
      ok: !error && checks.every((check) => check.ok),
    });
  };

  await record("recovered writing opens as an unsaved source copy", async (expect) => {
    expect(
      "the restore fetched the text the listing left out",
      harness.calls("read_recovery").length === 1,
      JSON.stringify(harness.state.calls.map((call) => call.command)),
    );
    expect(
      "the prompt said how many other backups are kept",
      harness.state.dialogs.some((dialog) =>
        String(dialog.message).includes("1 other backup kept."),
      ),
      JSON.stringify(harness.state.dialogs.map((dialog) => dialog.message)),
    );
    const raw = document.querySelector("#raw-editor");
    expect("the source editor is what is shown", visible(raw));
    expect(
      "the recovered text is in the source",
      raw.value.includes("Unsaved words"),
      raw.value,
    );
    expect(
      "the restored copy is not bound to the original file",
      document.querySelector("#status-path")?.textContent === "unsaved",
      document.querySelector("#status-path")?.textContent,
    );
    const title = lastTitle(harness);
    expect(
      "the recovered copy is marked unsaved",
      title?.name === "notes.md" && title?.dirty === true,
      JSON.stringify(title),
    );
  });

  await record("raw mode shows the source and returns to the editor", async (expect) => {
    // The recovered copy starts in raw mode; this scenario needs the editor.
    discardIfDirty(harness);
    await open(harness, NOTES);
    await menu(harness, "raw");
    const raw = document.querySelector("#raw-editor");
    expect("the source editor is visible", visible(raw));
    expect("the rich editor is hidden", !visible(document.querySelector("#editor")));
    expect(
      "the source holds the document",
      raw.value.includes("# Title") && raw.value.includes("Hello world"),
      raw.value,
    );

    await menu(harness, "raw");
    expect("the rich editor is visible again", visible(document.querySelector("#editor")));
    expect("the source editor is hidden", !visible(document.querySelector("#raw-editor")));
    expect("the document is still rendered", text(editor()).includes("Hello world"));
    // A mode switch is not an edit: it must not ask to save on close.
    expect(
      "switching modes alone does not mark the document unsaved",
      lastTitle(harness)?.dirty === false,
      JSON.stringify(lastTitle(harness)),
    );
  });

  await record("the find bar shows while it is open", async (expect) => {
    discardIfDirty(harness);
    await open(harness, NOTES);
    await keydown({ key: "f", ctrlKey: true });
    expect("the find bar is visible", visible(document.querySelector("#find-bar")));
    expect(
      "the find input takes focus",
      document.activeElement === document.querySelector("#find-input"),
      document.activeElement?.id,
    );

    document.querySelector("#find-close").click();
    await settle();
    expect("closing hides the find bar", !visible(document.querySelector("#find-bar")));
  });

  await record("opening a document through the menu loads it", async (expect) => {
    harness.reset();
    // The mode round trip can leave the buffer dirty, so answer the
    // unsaved-changes confirmation before opening.
    discardIfDirty(harness);
    await open(harness, {
      path: "/tmp/other.md",
      name: "other.md",
      content: "# Other\n\nSecond file\n",
    });
    // The Open dialog returns the content itself; `load_document` is the
    // reload path, exercised by the focus-change scenarios.
    expect("the Open dialog was raised", harness.calls("open_document").length > 0);
    expect(
      "the editor shows the opened document",
      text(editor()).includes("Second file"),
      text(editor()),
    );
    expect(
      "the status bar follows the opened file",
      document.querySelector("#status-path")?.textContent === "/tmp/other.md",
      document.querySelector("#status-path")?.textContent,
    );
  });

  await record("a failed adopt leaves the open document in place", async (expect) => {
    discardIfDirty(harness);
    await open(harness, NOTES);
    harness.reset();
    harness.fail("adopt_document", 1);
    await open(harness, {
      path: "/tmp/adopt-fail.md",
      name: "adopt-fail.md",
      content: "# Other\n\nShould not replace the open document\n",
    });
    await waitForValue(() =>
      harness.state.dialogs.find((dialog) => dialog.title === "Open failed"),
    );

    expect(
      "the failed adopt is reported as an open failure",
      harness.state.dialogs.some(
        (dialog) =>
          dialog.title === "Open failed" &&
          String(dialog.message).includes("adopt_document was told to fail"),
      ),
      JSON.stringify(harness.state.dialogs),
    );
    expect(
      "the existing document remains in the editor",
      text(editor()).includes("Hello world"),
      text(editor()),
    );
    expect(
      "the existing file path remains in the status bar",
      document.querySelector("#status-path")?.textContent === NOTES.path,
      document.querySelector("#status-path")?.textContent,
    );
    expect(
      "nothing is left unhandled",
      harness.state.problems.length === 0,
      harness.state.problems.join("; "),
    );
  });

  await record("an unknown menu command is reported", async (expect) => {
    harness.reset();
    await menu(harness, "not-a-real-command");
    await waitForValue(() =>
      harness.state.dialogs.find((dialog) => dialog.title === "Could not run that command"),
    );

    const dialog = harness.state.dialogs.find(
      (entry) => entry.title === "Could not run that command",
    );
    expect("the unknown command is reported", Boolean(dialog), JSON.stringify(harness.state.dialogs));
    expect(
      "the report names the unknown command",
      String(dialog?.message).includes("Unknown menu command"),
      dialog?.message,
    );
    expect(
      "nothing is left unhandled",
      harness.state.problems.length === 0,
      harness.state.problems.join("; "),
    );
  });


  await record("saving writes the buffer and clears the unsaved mark", async (expect) => {
    discardIfDirty(harness);
    await open(harness, NOTES);
    await editSource(harness, "A new line\n");
    expect("an edited document is marked unsaved", lastTitle(harness)?.dirty === true);

    harness.reset();
    await menu(harness, "save");
    const saved = harness.lastCall("save_document")?.args;
    expect("the document is written to its path", saved?.path === NOTES.path, saved?.path);
    expect(
      "the written content is the buffer",
      saved?.content?.includes("A new line"),
      saved?.content,
    );
    expect(
      "the file store holds the saved content",
      harness.state.files.get(NOTES.path) === saved?.content,
    );
    expect(
      "the document is no longer marked unsaved",
      lastTitle(harness)?.dirty === false,
      JSON.stringify(lastTitle(harness)),
    );
  });

  await record("overlapping transitions never mount two editors", async (expect) => {
    discardIfDirty(harness);
    await open(harness, NOTES);
    harness.reset();

    // The race is transient: the loser's editor is torn down again, so the
    // final DOM can look fine. Track the highest number of editors mounted at
    // any instant instead, which is the state the user would see.
    const root = document.querySelector("#editor");
    let peak = 0;
    const observer = new MutationObserver(() => {
      peak = Math.max(peak, root.querySelectorAll(".ProseMirror").length);
    });
    observer.observe(root, { childList: true, subtree: true });

    // Both land in the same tick, so the second must supersede the first.
    harness.emit("menu-action", "new");
    harness.emit("menu-action", "new");
    await settledValue(() => root.querySelectorAll(".ProseMirror").length);
    observer.disconnect();

    expect("only one editor is ever mounted", peak === 1, `peak ${peak}`);
    const mounted = root.querySelectorAll(".ProseMirror").length;
    expect("exactly one editor is left", mounted === 1, `${mounted} mounted`);
  });

  await record("an outside change is adopted when nothing is unsaved", async (expect) => {
    discardIfDirty(harness);
    await open(harness, NOTES);
    harness.file(NOTES.path, "# Title\n\nOutside edit\n");
    harness.reset();
    harness.report("changed", `token-${Date.now()}`);
    harness.emit("tauri://focus", {});
    await settle(200);

    expect("the file was re-read", harness.calls("load_document").length > 0);
    expect(
      "the editor shows the outside version",
      text(editor()).includes("Outside edit"),
      text(editor()),
    );
    expect(
      "a clean buffer is not prompted",
      harness.state.dialogs.length === 0,
      JSON.stringify(harness.state.dialogs),
    );
  });

  await record("a failed focus reload retries the same outside version", async (expect) => {
    discardIfDirty(harness);
    await open(harness, NOTES);
    harness.file(NOTES.path, "# Title\n\nRetried outside edit\n");
    harness.reset();
    harness.report("changed", "failed-focus-retry");
    harness.fail("load_document");
    harness.emit("tauri://focus", {});
    await waitForValue(() =>
      harness.state.dialogs.find((dialog) => dialog.title === "Reload failed"),
    );

    expect("the failed read leaves the original text intact", text(editor()).includes("Hello world"));
    expect(
      "the read error is reported",
      harness.state.dialogs.some((dialog) => dialog.title === "Reload failed"),
    );
    harness.emit("tauri://focus", {});
    await waitForValue(() => text(editor()).includes("Retried outside edit"));

    expect("the same outside version was read again", harness.calls("load_document").length === 2);
    expect(
      "the editor adopts the outside text on the next focus",
      text(editor()).includes("Retried outside edit"),
      text(editor()),
    );
  });

  await record("unsaved edits are kept when the outside change is refused", async (expect) => {
    discardIfDirty(harness);
    await open(harness, NOTES);
    await editSource(harness, "My unsaved line\n");

    harness.file(NOTES.path, "# Title\n\nOutside edit\n");
    harness.reset();
    harness.report("changed", `token-${Date.now()}`);
    harness.emit("tauri://focus", {});
    await settle(200);

    expect("the user is asked before replacing the buffer", harness.state.dialogs.length > 0);
    expect(
      "the unsaved text survives",
      text(editor()).includes("My unsaved line"),
      text(editor()),
    );
    expect("the outside version is not adopted", !text(editor()).includes("Outside edit"));

    const prompts = harness.state.dialogs.length;
    harness.emit("tauri://focus", {});
    await new Promise(requestAnimationFrame);
    expect("Keep editing acknowledges this outside version", harness.state.dialogs.length === prompts);
  });

  await record("a command that fails is reported, not dropped", async (expect) => {
    discardIfDirty(harness);
    await open(harness, NOTES);
    await editSource(harness, "Unsaved line\n");
    harness.reset();
    // The confirmation must not answer from a label the open left queued:
    // this scenario needs the dialog invoke itself to fail. `ask` is the
    // plugin's `message` command, so that is the one to break.
    harness.state.answers.length = 0;
    harness.fail("plugin:dialog|message", 1);
    await menu(harness, "new");
    await settle(200);

    expect(
      "the failure is reported to the user",
      harness.state.dialogs.filter(
        (dialog) => dialog.title === "Could not run that command",
      ).length === 1,
      JSON.stringify(harness.state.dialogs),
    );
    expect(
      "nothing is left unhandled",
      harness.state.problems.length === 0,
      harness.state.problems.join("; "),
    );
    expect(
      "the refused command leaves the buffer alone",
      text(editor()).includes("Unsaved line"),
      JSON.stringify(text(editor())),
    );
  });

  await record("the table dialog and the toolbar menus announce themselves", async (expect) => {
    discardIfDirty(harness);
    await open(harness, NOTES);

    // A <dialog> is not named by the heading inside it unless it says so.
    await menu(harness, "insert-table");
    await settle(120);
    const dialog = document.querySelector("dialog#insert-table");
    const labelId = dialog?.getAttribute("aria-labelledby") ?? "";
    expect("the table dialog is open", dialog?.open === true, String(dialog?.open));
    expect(
      "the dialog is named by its heading",
      document.getElementById(labelId)?.textContent === "Insert table",
      `${labelId} → ${document.getElementById(labelId)?.textContent}`,
    );
    dialog?.close("cancel");
    await settle();

    // The toolbar's menu triggers report whether their panel is open.
    editor().focus();
    document.execCommand("selectAll");
    await settle(120);
    const toolbar = document.querySelector(".selection-toolbar");
    expect("the selection toolbar is shown", visible(toolbar));
    const trigger = toolbar?.querySelector("button[aria-expanded]");
    expect(
      "a menu trigger starts collapsed",
      trigger?.getAttribute("aria-expanded") === "false",
      String(trigger?.getAttribute("aria-expanded")),
    );
    trigger?.click();
    await settle();
    expect(
      "opening its menu says so",
      trigger?.getAttribute("aria-expanded") === "true",
      String(trigger?.getAttribute("aria-expanded")),
    );
    trigger?.click();
    await settle();
    expect(
      "closing it says so again",
      trigger?.getAttribute("aria-expanded") === "false",
      String(trigger?.getAttribute("aria-expanded")),
    );
  });

  await record("replace all rewrites the document in rich mode", async (expect) => {
    discardIfDirty(harness);
    await open(harness, NOTES);
    await keydown({ key: "f", ctrlKey: true });
    const find = document.querySelector("#find-input");
    find.value = "world";
    find.dispatchEvent(new Event("input", { bubbles: true }));
    await settle();

    document.querySelector("#replace-toggle").click();
    await settle();
    expect("the replace row is shown", visible(document.querySelector("#replace-row")));
    const replace = document.querySelector("#replace-input");
    replace.value = "there";
    replace.dispatchEvent(new Event("input", { bubbles: true }));
    await settle();
    document.querySelector("#replace-all").click();
    await settle(200);

    expect(
      "the editor shows the replacement",
      text(editor()).includes("Hello there"),
      text(editor()),
    );
    expect("the replaced text is gone", !text(editor()).includes("world"), text(editor()));

    // The replacement must reach the buffer, not just the rendered view.
    harness.reset();
    await menu(harness, "save");
    const saved = harness.lastCall("save_document")?.args;
    expect(
      "the saved content holds the replacement",
      saved?.content?.includes("Hello there"),
      saved?.content,
    );
  });

  await record("a mermaid block renders as a diagram", async (expect) => {
    discardIfDirty(harness);
    await open(harness, {
      path: "/tmp/diagram.md",
      name: "diagram.md",
      content: "# Diagram\n\n```mermaid\ngraph TD; A-->B;\n```\n",
    });
    const checkLabels = async (phase) => {
      const svg = await waitForValue(() => {
        const candidate = document.querySelector("#editor .mermaid-render svg");
        return visible(candidate) ? candidate : null;
      });
      const labels = [...(svg?.querySelectorAll("text") ?? [])].map((element) => ({
        text: element.textContent.trim(),
        width: element.getBoundingClientRect().width,
        height: element.getBoundingClientRect().height,
      }));
      expect(
        `both diagram labels have visible layout (${phase})`,
        visible(svg) && ["A", "B"].every((text) =>
          labels.some((label) => label.text === text && label.width > 0 && label.height > 0)),
        JSON.stringify(labels),
      );
    };
    await checkLabels("initial render");
    expect(
      "no render error is shown",
      !visible(document.querySelector("#editor .mermaid-error")),
    );
    expect(
      "the fence source stays editable beside it",
      document.querySelector("#editor .mermaid-block pre code")?.textContent?.includes("graph TD") === true,
      document.querySelector("#editor .mermaid-block pre code")?.textContent,
    );
    await menu(harness, "remote-images");
    await checkLabels("image preference changed");
    await menu(harness, "remote-images");
    await checkLabels("image preference restored");
  });

  await record("a byte-order mark survives a save", async (expect) => {
    discardIfDirty(harness);
    await open(harness, {
      path: "/tmp/bom.md",
      name: "bom.md",
      content: "\uFEFF# Title\n\nHello world\n",
    });
    harness.reset();
    await menu(harness, "save");
    const saved = harness.lastCall("save_document")?.args;

    expect(
      "the saved file still starts with the mark",
      saved?.content?.startsWith("\uFEFF") === true,
      JSON.stringify(saved?.content?.slice(0, 12)),
    );
    expect(
      "the mark is not duplicated",
      saved?.content?.indexOf("\uFEFF", 1) === -1,
      JSON.stringify(saved?.content?.slice(0, 12)),
    );
    expect(
      "the text is otherwise unchanged",
      saved?.content === "\uFEFF# Title\n\nHello world\n",
      JSON.stringify(saved?.content),
    );
  });

  await record("a document with an untitled image opens", async (expect) => {
    discardIfDirty(harness);
    await open(harness, {
      path: "/tmp/untitled-image.md",
      name: "untitled-image.md",
      content: "# Title\n\n![](a.png) ![alt](b.png) ![alt](c.png \"title\")\n",
    });
    harness.reset();
    await menu(harness, "save");
    const saved = harness.lastCall("save_document")?.args?.content;

    expect(
      "every image is in the editor",
      document.querySelectorAll("#editor img:not(.ProseMirror-separator)").length === 3,
      document.querySelector("#editor")?.innerHTML.slice(0, 200),
    );
    expect(
      "saving writes the images back unchanged",
      saved === "# Title\n\n![](a.png) ![alt](b.png) ![alt](c.png \"title\")\n",
      JSON.stringify(saved),
    );
  });

  await record("local images load and remote images wait to be allowed", async (expect) => {
    discardIfDirty(harness);
    await open(harness, {
      path: "/tmp/pictures/images.md",
      name: "images.md",
      content: "![local](img/a.png) ![remote](https://example.invalid/b.png)\n",
    });
    const image = (alt) => document.querySelector(`#editor img[alt="${alt}"]`);
    const placeholder = () => document.querySelector("#editor .md-image-blocked:not([hidden])");

    expect(
      "a relative image loads through the marky-image protocol",
      image("local")?.getAttribute("src") ===
      `marky-image://localhost/${encodeURIComponent("/tmp/pictures/img/a.png")}`,
      image("local")?.getAttribute("src"),
    );
    expect(
      "a remote image is not requested",
      !image("remote")?.hasAttribute("src") && !visible(image("remote")),
      image("remote")?.getAttribute("src"),
    );
    expect("a placeholder stands in for it", text(placeholder()) === "remote", text(placeholder()));

    await menu(harness, "remote-images");
    expect(
      "allowing remote images loads it",
      image("remote")?.getAttribute("src") === "https://example.invalid/b.png" && !placeholder(),
      image("remote")?.getAttribute("src"),
    );
    await menu(harness, "remote-images");
    expect("turning them off again blocks it", Boolean(placeholder()));
  });

  await record("mermaid labels cannot embed remote images", async (expect) => {
    discardIfDirty(harness);
    await open(harness, {
      path: "/tmp/mermaid-label.md",
      name: "mermaid-label.md",
      content:
        "# Label\n\n```mermaid\nflowchart LR\n  A[\"<img src='https://mermaid-remote.invalid/p.png'>\"]\n```\n",
    });
    await settledValue(
      () => document.querySelector("#editor .mermaid-render svg")?.outerHTML.length ?? 0,
    );

    const rendered = document.querySelector("#editor .mermaid-render");
    expect(
      "the diagram rendered",
      Boolean(rendered?.querySelector("svg")),
      rendered?.className,
    );
    expect(
      "the label cannot embed an image",
      !rendered?.querySelector("img") && !rendered?.querySelector("image"),
      rendered?.innerHTML.slice(0, 400),
    );
    const remoteReferences = [...(rendered?.querySelectorAll("*") ?? [])].filter((element) =>
      [...element.attributes].some((attribute) => attribute.value.includes("mermaid-remote.invalid")),
    );
    expect(
      "no element references the remote URL",
      remoteReferences.length === 0,
      remoteReferences.map((element) => element.outerHTML).join("\\n").slice(0, 400),
    );
  });

  await record("diagram output cannot import non-SVG or multiple roots", async (expect) => {
    const { parseSanitizedMermaidSvg } = await import("/src/mermaid-svg.ts");
    for (const output of [
      "<div>not a diagram</div>",
      "<svg></svg><p>outside the diagram</p>",
      "<svg></svg><svg></svg>",
    ]) {
      let refused = false;
      try {
        parseSanitizedMermaidSvg(output);
      } catch (error) {
        refused = error instanceof Error;
      }
      expect("unexpected renderer output is refused", refused, output);
    }
  });

  await record("a save conflict applies the chosen action", async (expect) => {
    harness.state.answers.length = 0;
    discardIfDirty(harness);
    await open(harness, NOTES);
    await editSource(harness, "My edit\n");

    harness.reset();
    harness.conflict("changed");
    harness.answer("Overwrite");
    await menu(harness, "save");
    await settle(200);

    const saves = harness.calls("save_document").map((call) => call.args);
    expect("the conflict was surfaced before writing", saves.length === 2, JSON.stringify(saves));
    expect("the first write was refused", saves[0]?.force !== true);
    expect("the chosen overwrite forces the write", saves[1]?.force === true);
    expect(
      "the forced write carries the buffer",
      saves[1]?.content?.includes("My edit"),
      saves[1]?.content,
    );
    expect(
      "the file holds the overwritten text",
      harness.state.files.get(NOTES.path)?.includes("My edit"),
      harness.state.files.get(NOTES.path),
    );
    expect("the document is clean again", lastTitle(harness)?.dirty === false);

    // Choosing Reload from disk adopts the outside version instead.
    await editSource(harness, "Second edit\n");
    harness.file(NOTES.path, "# Title\n\nDisk version\n");
    harness.reset();
    harness.conflict("changed");
    harness.answer("Reload from disk");
    await menu(harness, "save");
    await settle(300);

    const reloadSaves = harness.calls("save_document").map((call) => call.args);
    expect("the reload did not write", reloadSaves.length === 1 && reloadSaves[0]?.force !== true);
    expect("the reload was requested", harness.calls("load_document").length === 1);
    expect(
      "the editor adopts the disk version",
      text(editor()).includes("Disk version"),
      text(editor()),
    );
    expect("the buffer is clean", lastTitle(harness)?.dirty === false);
  });

  await record("spell check underlines and fixes a misspelling", async (expect) => {
    harness.state.answers.length = 0;
    discardIfDirty(harness);
    await open(harness, {
      path: "/tmp/spell.md",
      name: "spell.md",
      content: "# Spell\n\nThis is a tset of the checker.\n",
    });

    // Harper runs in a worker and the first run loads its wasm module.
    const lint = await waitForValue(
      () => document.querySelector("#editor .md-lint-spelling"),
      20000,
    );
    expect(
      "the misspelling is underlined",
      Boolean(lint),
      document.querySelector("#editor")?.innerHTML.slice(0, 300),
    );
    if (!lint) return;

    // Click the flagged word; the panel positions itself from the coordinates.
    const rect = lint.getBoundingClientRect();
    lint.dispatchEvent(
      new MouseEvent("click", {
        bubbles: true,
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2,
      }),
    );
    await settle(100);
    const popover = document.querySelector(".lint-popover");
    expect(
      "the suggestion panel opens",
      Boolean(popover && !popover.hidden),
      popover?.textContent,
    );
    const fix = popover?.querySelector("button.lint-fix");
    expect("Harper offers a correction", Boolean(fix), popover?.textContent);
    fix?.click();
    await settle(200);

    expect(
      "the correction replaces the flagged word",
      !text(editor()).includes("tset"),
      text(editor()),
    );
    expect(
      "the document still holds the sentence",
      text(editor()).includes("This is a"),
      text(editor()),
    );
  });

  return {
    ok: scenarios.every((scenario) => scenario.ok),
    scenarios,
    problems: harness.state.problems,
  };
}
