# marky

A desktop Markdown editor for Linux, Windows, and macOS, built for writing and editing local documents in a
single, focused workspace. marky renders formatting directly in the editor, so
there is no separate preview pane to manage. Switch to Markdown source whenever
you need direct control over the file.

Built with [Tauri 2](https://tauri.app),
[Milkdown](https://milkdown.dev), and ProseMirror.

## Features

### Writing and formatting

- **Rich Markdown editing** — headings, emphasis, strikethrough, links, images,
  blockquotes, and ordered, unordered, and task lists.
- **Floating toolbar** — formatting controls and insert actions available while
  the editor is focused, with clickable checkboxes for task lists.
- **Structured content** — insert tables, horizontal rules, fenced code blocks,
  GitHub-style alerts, footnotes, and live tables of contents.
- **Source editing** — switch between the rich editor and raw Markdown, including
  the document's front matter.
- **Undo across modes** — one document history for rich text, source edits and
  front matter. Switching modes keeps undo/redo; saving keeps history, while
  opening, reloading or restoring a document starts fresh. History retains the
  latest 100 edit groups.
- **Focus mode and themes** — dim surrounding blocks while writing and pick a
  theme: Light, Sepia, Solarized Light, Dark, Nord, Dracula, Catppuccin, or
  Tokyo Night.
- **Writing font** — pick the rich editor's font family (System Sans, Serif,
  or Monospace) and size (Small/Medium/Large). Raw mode keeps its fixed
  monospace source view. Theme and font choices persist and live in the
  Appearance menu (themes also cycle with F9).
- **Document status** — word and character counts, the current file path, and an
  unsaved-change indicator.

### Code and diagrams

Fenced code blocks support syntax highlighting for common programming languages,
markup, and configuration formats. Pressing `Tab` inside a code block inserts
two spaces without moving focus out of the editor.

Code blocks tagged `mermaid` render live diagrams beneath their editable source,
with error hints for invalid syntax. See the
[Mermaid showcase](examples/mermaid-showcase.md) for examples.

Mermaid 13 renders diagrams as SVG text without HTML labels, so tags written in
labels appear as text rather than markup. Only a single SVG is inserted into the
editor. Diagram image metadata is checked before rendering: cross-origin HTTP(S)
images require **View → Remote Images**, otherwise the diagram shows a
blocked-image notice without fetching the image. Changing the setting re-renders
diagrams.

### Images

Images display in the rich editor. Relative paths resolve against the
document's folder, as in other Markdown viewers; absolute paths and `file:`
URLs are read as written. A relative image in an untitled document appears once
the document is saved. The app reads only image files (PNG, JPEG, GIF, WebP,
AVIF, SVG, BMP, ICO) this way, never other files a document names.

Remote images are not loaded by default, because fetching one tells its server
that you opened the document. A placeholder shows the image's alt text instead.
**View → Remote Images** turns loading on or off, and the choice persists.

### Search and proofreading

Find and replace includes live match highlighting, a match counter,
previous/next navigation, and case-sensitive search. It works in both the rich
editor and source mode. Replace All is a single undoable operation in either
mode; replacements feed the shared document history.

[Harper](https://writewithharper.com) provides on-device spelling and grammar
checking. Select an underlined issue to review suggestions, ignore it, or add a
word to your dictionary. Dictionary entries and ignored issues persist across
sessions. Checking runs locally in a background worker without sending document
text to an external service.

### YAML front matter

Documents with YAML front matter display it in an editable panel above the
body. Front matter is kept separate from rich-text serialization, preserving its
contents when you edit the document body.

The **Front Matter** dialog creates or updates a title, date, tags, aliases, and
status. It preserves unrelated YAML and refuses unsupported multiline values,
including indented continuations of inline values, or list syntax rather than
rewriting them unsafely; use the front-matter panel or source mode for those
edits. Control characters in supported values are escaped when writing YAML.
A supported single-line `title` value becomes the window title; otherwise,
marky uses the file name.

### File protection

marky checks for outside changes before overwriting a file. If another program
has changed or removed it, you can resolve the conflict rather than silently
replacing the on-disk version. While editing in the rich editor, an unchanged
document that is updated externally reloads the next time the window gains
focus. Documents with unsaved edits prompt before reloading. Source mode does
not run this background check; there, an outside change is still reported when
you save, or by the next focus check after switching back to the rich editor.
If you edit the document, reopen it, or switch editing modes while a reload is
pending, marky abandons that reload rather than replacing your current buffer.
Failed or abandoned reloads are retried on the next focus in the rich editor.
Choosing **Keep editing** suppresses further prompts for that same outside
version.

The content and version fingerprint come from the same open file, with a
stability check around the read. A replacement remains detectable as an outside
change; a file modified in place during reading is rejected rather than accepted
as a trustworthy baseline.

Closing a document with unsaved changes offers **Save**, **Close without saving**,
or **Keep editing**. Saving stops if marky cannot lock an existing document,
verify its version, create a replacement, or preserve ownership, permissions
or known extended attributes. Use **Save As** to choose another destination.
Hard-linked files are written in place so all their names keep the same content.

Atomic saves sync file contents before replacement, then flush the parent
directory on Unix and Windows. Windows opens the directory with write access
and backup semantics before flushing it with `FlushFileBuffers`. Flush failures
are reported, not silently ignored. The recent-files list uses the same strategy.
Durability still depends on the filesystem and storage honoring flush requests.

If the rich editor fails to open a document after loading it, marky reports the
error and shows the source. Save any edits before reopening the document.

### Crash recovery

marky automatically backs up unsaved writing to private recovery files in the
application data directory's `recovery/` folder. Snapshots include untitled
documents, rich-editor and source-mode edits, and front matter. They do **not**
save over the original Markdown file.

Snapshots are scheduled after a 500 ms pause in editing, or within a two-second
window during continuous typing. Writes use the same platform-specific sync and
replacement behavior as document saves. Each document session has its own
snapshot; running instances cannot claim or discard one another's active backups.

On startup, snapshots left by a stopped instance offer **Restore**, **Discard**,
or **Later**. Restore opens the recovered source in raw mode as an **unsaved
copy**, leaving the original file untouched even if it changed on disk. Use Save
or Save As to choose where to keep the recovered writing. Later retains the
backup for a future startup; after restoring one document, any other available
backups remain deferred.

A successful save clears the backup when no edits remain unsaved. Edits made
while a save is running remain eligible for recovery. Explicitly discarding a
document also removes its backup; cancelling a close keeps it.

## Install

Download a package from the
[latest release](https://github.com/officiallymarky/marky/releases/latest):

| Platform | Package |
| --- | --- |
| Linux | AppImage, `.deb`, or `.rpm` |
| Windows | `marky_<version>_x64-setup.exe` (installs for the current user) |
| macOS | `marky_<version>_universal.dmg` (Apple Silicon and Intel) |

The Windows and macOS builds are not signed. On Windows, SmartScreen warns
before the first run: choose **More info**, then **Run anyway**. On macOS, drag
marky to Applications and open it once; when macOS refuses, open **System
Settings → Privacy & Security** and choose **Open Anyway**. Alternatively, clear
the download quarantine from a terminal:

```sh
xattr -dr com.apple.quarantine /Applications/marky.app
```

## Usage

Open marky from your application launcher, or pass a document path on the command
line:

```sh
marky notes.md
```

The **File**, **Edit**, **Insert**, **View**, and **Appearance** menus provide
document actions, search, content insertion, display settings, and theme and
font choices. On Linux, the menu bar and its dropdowns follow the selected editor
theme, with thin-bordered dropdowns and no added shadow or glow. The floating
toolbar provides formatting and insertion controls without leaving the editor.

The last closed window's size, position, and maximized state are restored on
startup. If its monitor is no longer connected, the window is brought back
on-screen. Wayland compositors may choose the window position themselves.

### Recent files

**File → Recent Files** lists the ten most recently opened or saved documents,
newest first, with full paths to distinguish matching filenames. The list
persists in the application's private data directory; relative paths and
symlink aliases are deduplicated by canonical path.

Reopening uses the same unsaved-change confirmation as Open. Cancelled dialogs
and failed opens do not change the list, and a missing file reports an error
without replacing the current document. Untitled documents and unsaved recovery
copies are not listed until saved. **Clear Recent Files** clears only the list,
not the documents.

If the recent-files list is damaged, marky reports the error rather than
overwriting it. Opening and saving documents still work. To start a fresh
list, quit marky and move `recent-files/list.json` out of the app data directory.

### Table of contents

Choose **Insert → Table of Contents** in the menu bar or floating toolbar, or
write `[TOC]` or `[[TOC]]` in a top-level paragraph of its own (separate it from
other prose with blank lines). Both markers render a nested outline of the document's
headings and update as headings change. Click an entry, or focus it and press
Enter, to jump to that heading.

Saved Markdown keeps the original marker rather than a generated list. Markers
inside code blocks, inline code, lists, blockquotes, or prose stay literal; use
`\[TOC]` to display a standalone marker without generating an outline.

### Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| `Ctrl+N` | New document |
| `Ctrl+O` | Open file |
| `Ctrl+S` | Save |
| `Ctrl+Shift+S` | Save As |
| `Ctrl+M` | Create or edit front matter |
| `Ctrl+F` | Open find and replace |
| `Ctrl+H` | Open find and replace with replacement controls visible |
| `Enter` / `Shift+Enter` | Next / previous match while searching |
| `Escape` | Close find and replace, the outline panel, the floating toolbar, or a spelling suggestion |
| `Ctrl+/` | Toggle Markdown source mode |
| `Ctrl+Z` | Undo a document edit, including edits made in the other mode |
| `Ctrl+Y` / `Ctrl+Shift+Z` | Redo a document edit |
| `F6` | Toggle the heading outline side panel |
| `F7` | Toggle spelling and grammar checking |
| `F8` | Toggle focus mode |
| `F9` | Cycle themes (Appearance menu picks a specific one) |

The rich editor adds formatting shortcuts:

| Shortcut | Action |
| --- | --- |
| `Ctrl+B` / `Ctrl+I` | Bold / italic |
| `Ctrl+E` | Inline code |
| `Ctrl+Alt+X` | Strikethrough |
| `Ctrl+Alt+1` … `Ctrl+Alt+6` | Heading level 1–6 |
| `Ctrl+Alt+0` | Turn the block back into a paragraph |
| `Ctrl+Shift+B` | Blockquote |
| `Ctrl+Alt+C` | Code block |
| `Ctrl+Alt+8` / `Ctrl+Alt+7` | Bulleted / numbered list |
| `Shift+Enter` | Line break within a paragraph |
| `Tab` | Insert two spaces in a code block, indent a list item, or move to the next table cell |
| `Shift+Tab` | Outdent a list item, or move to the previous table cell |
| `Ctrl+]` / `Ctrl+[` | Indent / outdent a list item, or move to the next / previous table cell |
| `Enter` / `Ctrl+Enter` in a table | Leave the table |

### Outline panel

Open **View > Outline (F6)** or click **Outline** in the status bar to show a live
heading outline beside the editor. Headings are indented by hierarchy; duplicate
titles remain separately navigable. Click an entry or press Enter to jump to it.
Use Up/Down and Home/End to move through the panel, and Escape to close it.

The outline updates after edits, undo/redo, document changes, and rich/source
mode switches. The current section follows the caret and, in rich mode, scrolling.
Opening the panel and navigating it do not change the document.

## Development

### Requirements

- Node.js and pnpm
- Rust and Cargo
- [just](https://just.systems)
- The Linux system dependencies listed in the
  [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/)

Install the frontend dependencies and start the development application:

```sh
pnpm install
just dev
```

### Build and verification

```sh
pnpm build      # Build the frontend; run before verification on a fresh checkout
just verify     # Run tests, Oxlint, TypeScript checks, Clippy, and Cargo checks
just e2e        # Run scripted UI checks in headless Chrome (override with CHROME=)
just build      # Build the release application and deb, rpm, and AppImage bundles
```

Release bundles are written to `src-tauri/target/release/bundle/`. The standalone
release binary is at `src-tauri/target/release/marky`.

The UI checks use a dedicated server at `http://127.0.0.1:1421`, leaving the
development server on port 1420 alone. Startup failures report the server or
browser output and terminate the runner's own processes before exiting. CI
also limits the UI-check step to ten minutes.

`just scan` runs dependency and secret checks separately and requires
`osv-scanner` and `betterleaks`. Use `just --list` to see all available recipes.
The pre-commit hook blocks dependency and release changes if the dependency
scanner is missing or fails.

### Project structure

| Path | Responsibility |
| --- | --- |
| `src/` | TypeScript editor, toolbar, search, proofreading, and document workflows |
| `src-tauri/` | Rust application shell, native menus and dialogs, and file access |
| `src/modal-dialog.ts` | Shared modal reuse, submission/cancellation, and focus restoration |
| `src/document-history.ts` | Bounded undo/redo timeline shared by rich text, source and front matter |
| `src/recovery.ts` | Debounced recovery snapshots, serialized writes, and save/discard cleanup |
| `src-tauri/src/recovery.rs` | Private, atomic snapshot storage and multi-instance recovery locks |
| `src-tauri/src/file_commit.rs` | Parent-directory flushing on Unix and Windows |
| `tests/` | Frontend behavioral tests |
| `examples/` | Sample Markdown documents |

### Linux runtime notes

marky sets `WEBKIT_DISABLE_DMABUF_RENDERER=1` at startup to avoid WebKitGTK
rendering failures on NVIDIA Wayland. No manual environment setting is needed
for the packaged application.

Local images do not display under `just dev`: the development page is served
over `http://`, and WebKitGTK does not load the app's image protocol into it.
Builds load the page from the app itself, where images work.

The WebKit inspector is disabled in both development and release builds. For a
debugging session, set `devtools` to `true` in `src-tauri/tauri.conf.json` and
rebuild. The debug binary requires the development frontend server on port 1420;
`just dev` starts both together.

## Current limitations

- Image paste and upload, PDF/HTML/DOCX export, and mathematical notation are not
  implemented.
- Recovery is periodic, not a per-keystroke guarantee: a crash before the next
  completed snapshot can still lose the most recent edits. Private recovery files
  are not encrypted.
- Search matches cannot span formatting boundaries, such as plain text followed
  by bold text.
- Spelling and grammar checking applies only to the rich editor, not source mode
  or the front-matter panel. Code is excluded, stylistic suggestions are hidden,
  and documents longer than 400,000 characters are not checked.
