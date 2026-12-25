import assert from "node:assert/strict";
import { test } from "node:test";
import {
  nextTheme,
  resolveTheme,
} from "../src/theme.ts";

test("resolveTheme prefers a stored theme id over the OS preference", () => {
  assert.equal(resolveTheme("sepia", true).id, "sepia");
  assert.equal(resolveTheme("nord", false).id, "nord");
});

test("resolveTheme falls back to the OS preference only when no theme is stored", () => {
  assert.equal(resolveTheme(null, true).id, "dark");
  assert.equal(resolveTheme(null, false).id, "light");
});

test("resolveTheme rejects stored values that name no theme", () => {
  assert.throws(() => resolveTheme("neon", true), /Unknown theme: neon/);
  assert.throws(() => resolveTheme("", false), /Unknown theme:/);
});

test("nextTheme cycles through every theme and wraps around", () => {
  const order = [
    "light",
    "sepia",
    "solarized",
    "dark",
    "nord",
    "dracula",
    "catppuccin",
    "tokyo-night",
  ];
  let id = "light";
  const visited = [id];
  for (let i = 0; i < order.length * 2 - 1; i++) {
    id = nextTheme(id).id;
    if (i < order.length - 1) visited.push(id);
  }
  assert.deepEqual(visited, order);
  // One full cycle lands back on light.
  assert.equal(nextTheme("tokyo-night").id, "light");
  assert.equal(nextTheme("dracula").id, "catppuccin");
  assert.equal(nextTheme("light").id, "sepia");
});
