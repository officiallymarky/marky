import assert from "node:assert/strict";
import { test } from "node:test";
import {
  resolveFont,
  resolveFontSize,
} from "../src/font.ts";

test("resolveFont keeps a stored family id and defaults only when missing", () => {
  assert.equal(resolveFont("serif"), "serif");
  assert.equal(resolveFont("mono"), "mono");
  assert.equal(resolveFont("system"), "system");
  assert.equal(resolveFont(null), "system");
  assert.throws(() => resolveFont("comic-sans"), /Unknown font: comic-sans/);
  assert.throws(() => resolveFont(""), /Unknown font:/);
});

test("resolveFontSize keeps a stored size id and defaults only when missing", () => {
  assert.equal(resolveFontSize("small"), "small");
  assert.equal(resolveFontSize("large"), "large");
  assert.equal(resolveFontSize(null), "medium");
  assert.throws(() => resolveFontSize("huge"), /Unknown font size: huge/);
  assert.throws(() => resolveFontSize(""), /Unknown font size:/);
});
