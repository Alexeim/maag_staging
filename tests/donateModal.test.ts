import { describe, expect, it, vi } from "vitest";
import {
  DONATE_MODAL_ID,
  OPEN_DONATE_MODAL_EVENT,
  OPEN_DONATE_MODAL_ON_CLICK,
  isDonatePath,
} from "@/lib/donate/donateModal";

// Runs the x-on:click expression the way Alpine does: a function body with
// $event, $el and $dispatch in scope (plus document, for the modal lookup).
const click = (
  event: Partial<{ button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }>,
  { modalOnPage = true }: { modalOnPage?: boolean } = {},
) => {
  const $event = {
    button: 0,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    ...event,
    preventDefault: vi.fn(),
  };
  const $el = { tagName: "A" };
  const $dispatch = vi.fn();
  const document = { getElementById: vi.fn((id: string) => (modalOnPage && id === DONATE_MODAL_ID ? {} : null)) };
  new Function("$event", "$el", "$dispatch", "document", OPEN_DONATE_MODAL_ON_CLICK)($event, $el, $dispatch, document);
  return { $event, $el, $dispatch };
};

describe("navbar «Поддержать» click", () => {
  it("a plain left click opens the modal instead of navigating, with the link as opener", () => {
    const { $event, $el, $dispatch } = click({});

    expect($event.preventDefault).toHaveBeenCalledTimes(1);
    expect($dispatch).toHaveBeenCalledWith(OPEN_DONATE_MODAL_EVENT, { opener: $el });
  });

  it.each([
    ["Cmd (new tab on macOS)", { metaKey: true }],
    ["Ctrl (new tab)", { ctrlKey: true }],
    ["Shift (new window)", { shiftKey: true }],
    ["Alt (download)", { altKey: true }],
    ["middle button", { button: 1 }],
  ])("%s keeps the normal link behaviour", (_label, event) => {
    const { $event, $dispatch } = click(event);

    expect($event.preventDefault).not.toHaveBeenCalled();
    expect($dispatch).not.toHaveBeenCalled();
  });

  it("without a modal on the page (/donate itself) the link just navigates to /donate", () => {
    const { $event, $dispatch } = click({}, { modalOnPage: false });

    expect($event.preventDefault).not.toHaveBeenCalled();
    expect($dispatch).not.toHaveBeenCalled();
  });
});

describe("isDonatePath", () => {
  it.each([
    ["/donate", true],
    ["/donate/thanks", true],
    ["/donate/", true],
    ["/", false],
    ["/donateur", false],
    ["/fr/culture", false],
    ["/about", false],
  ])("%s → %s", (path, expected) => {
    expect(isDonatePath(path)).toBe(expected);
  });
});
