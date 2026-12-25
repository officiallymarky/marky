import assert from "node:assert/strict";
import { after, test } from "node:test";

import { createModal } from "../src/modal-dialog.ts";

class FakeElement {
  constructor(tag = "div") {
    this.tagName = tag.toUpperCase();
    this.listeners = new Map();
    this.attributes = new Map();
    this.id = "";
  }
  addEventListener(type, handler) {
    const list = this.listeners.get(type) ?? [];
    list.push(handler);
    this.listeners.set(type, list);
  }
  dispatch(type, event = {}) {
    for (const handler of [...(this.listeners.get(type) ?? [])]) handler(event);
  }
}

class FakeDialog extends FakeElement {
  constructor() {
    super("dialog");
    this.open = false;
    this.isConnected = false;
    this.returnValue = "";
    this.form = new FakeElement("form");
    this.cancel = new FakeElement("button");
    this.heading = new FakeElement("h2");
    this.heading.textContent = "Dialog";
  }
  querySelector(selector) {
    if (selector === "form") return this.form;
    if (selector === "button[value=cancel]") return this.cancel;
    if (selector === "h1, h2, h3, h4, h5, h6") return this.heading;
    return null;
  }
  hasAttribute(name) { return this.attributes.has(name); }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  remove() { this.isConnected = false; }
  showModal() {
    if (this.open) throw new Error("showModal called twice");
    if (!this.isConnected) throw new Error("showModal on a detached dialog");
    this.open = true;
  }
  close(value) {
    this.open = false;
    if (value !== undefined) this.returnValue = value;
    this.dispatch("close");
  }
}

after(() => {
  delete globalThis.document;
});

function fixture(readValue = () => ({ ok: true }), options = {}) {
  const dialogs = [];
  const body = {
    append(dialog) { dialog.isConnected = true; },
  };
  globalThis.document = { body, activeElement: null };
  const open = createModal(() => {
    const dialog = new FakeDialog();
    if (options.failFirstShow && dialogs.length === 0) {
      dialog.showModal = () => { throw new Error("cannot show"); };
    }
    dialogs.push(dialog);
    return { dialog, elements: {}, readValue };
  });
  return { open, dialogs };
}

test("a repeat trigger shares the pending request instead of reopening the dialog", async () => {
  const { open, dialogs } = fixture();
  const first = open();
  const second = open();
  assert.equal(first, second);
  assert.equal(dialogs.length, 1);
  dialogs[0].close("insert");
  assert.deepEqual(await first, { ok: true });
});

test("a detached dialog does not leave the next opener waiting on an orphaned request", async () => {
  const { open, dialogs } = fixture();
  const orphaned = open();
  dialogs[0].isConnected = false;
  const next = open();
  assert.equal(await orphaned, null, "the abandoned request settles");
  assert.equal(dialogs.length, 2);
  dialogs[1].close("insert");
  assert.deepEqual(await next, { ok: true });
});

test("a stale detached dialog closing late cannot settle the new request", async () => {
  const { open, dialogs } = fixture();
  const orphaned = open();
  dialogs[0].isConnected = false;
  const next = open();
  assert.equal(await orphaned, null);
  dialogs[0].dispatch("close");
  assert.equal(dialogs[1].open, true);
  dialogs[1].close("insert");
  assert.deepEqual(await next, { ok: true });
});

test("a submission whose value cannot be read rejects instead of hanging", async () => {
  const failure = new Error("bad fields");
  const { open, dialogs } = fixture(() => { throw failure; });
  const pending = open();
  dialogs[0].close("insert");
  await assert.rejects(pending, /bad fields/);
});

test("a dialog that cannot be shown rejects and the modal can be opened again", async () => {
  const { open, dialogs } = fixture(undefined, { failFirstShow: true });
  await assert.rejects(open(), /cannot show/);
  const next = open();
  assert.equal(dialogs.length, 2, "the failed dialog is replaced on the next open");
  dialogs[1].close("insert");
  assert.deepEqual(await next, { ok: true });
});
