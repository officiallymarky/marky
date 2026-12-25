import assert from "node:assert/strict";
import { test } from "node:test";

import { restoreMarkdownMarkers } from "../src/markdown-markers.ts";

test("restores escaped markers in prose", () => {
  assert.equal(
    restoreMarkdownMarkers("> \\[!NOTE]\\\n> Useful information.\n"),
    "> [!NOTE]\\\n> Useful information.\n",
  );
  assert.equal(restoreMarkdownMarkers("see \\[^1] here"), "see [^1] here");
  assert.equal(restoreMarkdownMarkers("\\[^12\\]: the definition"), "[^12]: the definition");
  // An empty parsed definition round-trips with a filler that is dropped.
  assert.equal(restoreMarkdownMarkers("[^1]: <br />"), "[^1]: ");
  assert.equal(restoreMarkdownMarkers("plain text"), "plain text");
});

test("leaves fenced code byte-exact", () => {
  const fence = "```\nhelZlo   \\[!NOTE] \\[^1] [^1]: <br />\n```\n\nQ\n";
  assert.equal(restoreMarkdownMarkers(fence), fence);
  const tilde = "~~~js\n\\[!TIP]\n~~~\n";
  assert.equal(restoreMarkdownMarkers(tilde), tilde);
  const indented = "  ```\n\\[!WARNING]\n  ```\n";
  assert.equal(restoreMarkdownMarkers(indented), indented);
  // A longer fence protects the shorter runs inside it.
  const long = "````\n```\n\\[!NOTE]\n```\n````\n";
  assert.equal(restoreMarkdownMarkers(long), long);
  // An unclosed fence runs to the end of the document.
  const unclosed = "```\n\\[!NOTE]";
  assert.equal(restoreMarkdownMarkers(unclosed), unclosed);
});

test("leaves inline code byte-exact", () => {
  const inline = "write `\\[!NOTE]` for a literal marker\n";
  assert.equal(restoreMarkdownMarkers(inline), inline);
  const multi = "write ``\\[^1]`` and `\\[!TIP]`\n";
  assert.equal(restoreMarkdownMarkers(multi), multi);
});

test("a literal backtick in prose does not open a code region", () => {
  // The serializer escapes a literal backtick in prose as `\``. Treating it as
  // a span delimiter masks the wrong characters and rewrites real code.
  const beforeFence = "x \\` y\n\n```\ncode ` here \\[!NOTE]\n```\n";
  assert.equal(restoreMarkdownMarkers(beforeFence), beforeFence);
  const beforeSpan = "x \\` y `\\[^1]` more\n";
  assert.equal(restoreMarkdownMarkers(beforeSpan), beforeSpan);
  // Both backticks are literal prose, so the marker between them is prose too.
  assert.equal(
    restoreMarkdownMarkers("The \\` key and \\[!NOTE] plus \\` again\n"),
    "The \\` key and [!NOTE] plus \\` again\n",
  );
});

test("code whose closing delimiter follows a backslash still masks", () => {
  const inline = "write `C:\\` and `\\[!NOTE]`\n";
  assert.equal(restoreMarkdownMarkers(inline), inline);
});

test("restores prose around code without touching the code", () => {
  const markdown = [
    "\\[!NOTE] prose",
    "",
    "```",
    "\\[!NOTE] code",
    "```",
    "",
    "after `\\[^1]` the \\[^2] ref",
    "",
  ].join("\n");
  assert.equal(
    restoreMarkdownMarkers(markdown),
    [
      "[!NOTE] prose",
      "",
      "```",
      "\\[!NOTE] code",
      "```",
      "",
      "after `\\[^1]` the [^2] ref",
      "",
    ].join("\n"),
  );
});

test("a literal NUL in prose cannot impersonate a masked code region", () => {
  const markdown = "\u0000\\[!NOTE]\n\n```\n\\[!NOTE]\n```\n\n\\[^1]\n";
  assert.equal(
    restoreMarkdownMarkers(markdown),
    "\u0000[!NOTE]\n\n```\n\\[!NOTE]\n```\n\n[^1]\n",
  );
  assert.equal(restoreMarkdownMarkers("\0\0`code`\0"), "\0\0`code`\0");
});

test("a document without code is transformed end to end", () => {
  const markdown = "\\[!CAUTION]\n\nfirst \\[^1]\n\n[^1]: <br />\n";
  assert.equal(
    restoreMarkdownMarkers(markdown),
    "[!CAUTION]\n\nfirst [^1]\n\n[^1]: \n",
  );
});
