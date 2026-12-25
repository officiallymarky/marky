/** Reuses a modal, shares pending opens, and restores focus before resolving. */

interface ModalDom<T, E> {
  dialog: HTMLDialogElement;
  elements: E;
  /** Reads the submitted value from the fields; the cancel path resolves null. */
  readValue: () => T;
  onOpen?: () => void;
}

let nextTitleId = 1;

/**
 * A `<dialog>` is not named by the heading inside it, so a screen reader
 * announces an unnamed dialog. Point `aria-labelledby` at the first heading;
 * a dialog that already names itself is left alone.
 */
function nameDialog(dialog: HTMLDialogElement): void {
  if (
    dialog.hasAttribute("aria-label") ||
    dialog.hasAttribute("aria-labelledby")
  ) {
    return;
  }
  const heading = dialog.querySelector("h1, h2, h3, h4, h5, h6");
  if (!heading) return;
  if (!heading.id) heading.id = `marky-dialog-title-${nextTitleId++}`;
  dialog.setAttribute("aria-labelledby", heading.id);
}

/** Builds lazily; a removed dialog is rebuilt on its next open. */
export function createModal<T, E>(
  build: () => ModalDom<T, E>,
): (prepare?: (elements: E) => void) => Promise<T | null> {
  let dom: ModalDom<T, E> | null = null;
  let request: Promise<T | null> | null = null;
  let resolveRequest: ((value: T | null) => void) | null = null;
  let rejectRequest: ((reason: unknown) => void) | null = null;
  let restoreFocus: (() => void) | null = null;

  return (prepare) => {
    // A repeat trigger while the dialog is open must not call showModal twice.
    // A pending request whose dialog is closed or detached without the close
    // handler running (e.g. a page restore) must settle instead of wedging.
    if (request && dom?.dialog.open && dom.dialog.isConnected) return request;
    if (resolveRequest) {
      const abandoned = resolveRequest;
      request = null;
      resolveRequest = null;
      rejectRequest = null;
      restoreFocus = null;
      abandoned(null);
    }

    if (!dom || !dom.dialog.isConnected) {
      dom = build();
      nameDialog(dom.dialog);
      document.body.append(dom.dialog);
      const { dialog, readValue } = dom;
      dialog.querySelector("form")!.addEventListener("submit", (event) => {
        event.preventDefault();
        dialog.close("insert");
      });
      dialog
        .querySelector<HTMLButtonElement>("button[value=cancel]")!
        .addEventListener("click", () => dialog.close("cancel"));
      dialog.addEventListener("close", () => {
        // An old detached dialog closing late must not settle the new request.
        if (dom?.dialog !== dialog || dialog.open) return;
        const restore = restoreFocus;
        const resolve = resolveRequest;
        const reject = rejectRequest;
        request = null;
        resolveRequest = null;
        rejectRequest = null;
        restoreFocus = null;
        if (!resolve) return;
        try {
          const value = dialog.returnValue === "insert" ? readValue() : null;
          resolve(value);
        } catch (error) {
          reject?.(error);
        } finally {
          restore?.();
        }
      });
    }

    const active = dom;
    const pending = Promise.withResolvers<T | null>();
    request = pending.promise;
    resolveRequest = pending.resolve;
    rejectRequest = pending.reject;
    try {
      prepare?.(active.elements);
      // Escape preserves returnValue, so clear any earlier submission.
      const previousFocus = document.activeElement;
      restoreFocus = () => (previousFocus as HTMLElement | null)?.focus();
      active.dialog.returnValue = "";
      active.dialog.showModal();
      active.onOpen?.();
    } catch (error) {
      if (request === pending.promise) {
        request = null;
        resolveRequest = null;
        rejectRequest = null;
        restoreFocus = null;
      }
      pending.reject(error);
      if (active.dialog.open) active.dialog.close("cancel");
      if (dom === active) {
        active.dialog.remove();
        dom = null;
      }
    }
    return pending.promise;
  };
}
