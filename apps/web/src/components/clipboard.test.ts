import { afterEach, describe, expect, it, vi } from "vitest";
import { copyText } from "./clipboard.ts";

function browser(options: { clipboard: boolean; selection: boolean; fires?: boolean }) {
  const order: string[] = [];
  const setData = vi.fn();
  vi.stubGlobal("navigator", {
    clipboard: {
      writeText: () => {
        order.push("clipboard");
        return options.clipboard ? Promise.resolve() : Promise.reject(new Error("NotAllowedError"));
      },
    },
  });
  Object.assign(document, {
    execCommand: () => {
      order.push("selection");
      if (options.fires !== false) {
        const event = Object.assign(new Event("copy"), { clipboardData: { setData } });
        document.dispatchEvent(event);
      }
      return options.selection;
    },
  });
  return { order, setData };
}

describe("copyText", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("starts both ways within the tap, before anything is awaited", async () => {
    const { order } = browser({ clipboard: true, selection: true });
    const done = copyText("hello");
    expect(order).toEqual(["selection", "clipboard"]);
    expect(await done).toBe(true);
  });

  it("copies through a selection when the clipboard is refused, and leaves nothing behind", async () => {
    const { setData } = browser({ clipboard: false, selection: true });
    expect(await copyText("line one\nline two")).toBe(true);
    expect(setData).toHaveBeenCalledWith("text/plain", "line one\nline two");
    expect(document.querySelector("textarea")).toBeNull();
  });

  it("reports failure when both are refused, even if the browser claims it copied", async () => {
    browser({ clipboard: false, selection: false });
    expect(await copyText("hello")).toBe(false);
    browser({ clipboard: false, selection: true, fires: false });
    expect(await copyText("hello")).toBe(false);
  });
});
