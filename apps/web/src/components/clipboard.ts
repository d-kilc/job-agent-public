/**
 * Copies through a selection, in the same task as the tap. iPhones allow copying only then, so
 * this can't wait for the clipboard API to fail first. True only if the browser really asked for
 * the text: `execCommand` alone can report success without copying.
 */
function copyWithSelection(text: string): boolean {
  const field = document.createElement("textarea");
  field.value = text;
  // Read-only keeps the phone keyboard closed; 16px text stops iOS zooming in.
  field.readOnly = true;
  field.className = "fixed top-0 left-0 opacity-0 text-base";
  const focused = document.activeElement;
  let provided = false;
  const onCopy = (event: ClipboardEvent) => {
    if (event.clipboardData === null) return;
    event.clipboardData.setData("text/plain", text);
    event.preventDefault();
    provided = true;
  };
  document.body.append(field);
  document.addEventListener("copy", onCopy, { capture: true });
  try {
    field.focus({ preventScroll: true });
    // iOS ignores select() on its own.
    field.select();
    field.setSelectionRange(0, text.length);
    // Deprecated, but the only way to copy without the clipboard permission.
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    return document.execCommand("copy") && provided;
  } catch {
    return false;
  } finally {
    document.removeEventListener("copy", onCopy, { capture: true });
    field.remove();
    if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
  }
}

/**
 * Copies text; false when the browser refused both ways, so the caller can say so. Call it
 * directly from the click handler: both attempts start before anything is awaited.
 */
export async function copyText(text: string): Promise<boolean> {
  const selected = copyWithSelection(text);
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return selected;
  }
}
