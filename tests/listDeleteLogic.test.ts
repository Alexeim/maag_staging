import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/firebase/client", () => ({ getIdToken: vi.fn(async () => "token-1") }));

import articleListLogic from "../src/components/dashboard/articleListLogic";
import authorListLogic from "../src/components/dashboard/authorListLogic";
import eventListLogic from "../src/components/dashboard/eventListLogic";
import firstPersonListLogic from "../src/components/dashboard/firstPersonListLogic";
import flipperListLogic from "../src/components/dashboard/flipperListLogic";
import guideListLogic from "../src/components/dashboard/guideListLogic";
import interviewListLogic from "../src/components/dashboard/interviewListLogic";
import leSaviezVousListLogic from "../src/components/dashboard/leSaviezVousListLogic";
import newsListLogic from "../src/components/dashboard/newsListLogic";
import photoOfTheDayListLogic from "../src/components/dashboard/photoOfTheDayListLogic";
import tipsListLogic from "../src/components/dashboard/tipsListLogic";
import visualStoryListLogic from "../src/components/dashboard/visualStoryListLogic";

const BASE = "http://api.test/";

let ui: { showToast: ReturnType<typeof vi.fn>; showConfirmation: ReturnType<typeof vi.fn> };
let location: { reload: ReturnType<typeof vi.fn> };

beforeEach(() => {
  vi.useFakeTimers();
  ui = { showToast: vi.fn(), showConfirmation: vi.fn() };
  location = { reload: vi.fn() };
  vi.stubGlobal("Alpine", { store: () => ui });
  vi.stubGlobal("location", location);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// Confirms the dialog the logic opened, then waits for the delete to finish.
const confirmLastDialog = async () => {
  const [, onConfirm] = ui.showConfirmation.mock.calls.at(-1)!;
  await onConfirm();
};

describe("list delete logic", () => {
  it("confirms, deletes with the token, toasts and reloads", async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetch);
    const list = interviewListLogic({ apiBaseUrl: BASE });

    list.handleDeleteClick("i1", "Блек ле Ра");
    expect(ui.showConfirmation.mock.calls[0][0]).toBe("Удалить «Блек ле Ра»? Это действие необратимо.");
    await confirmLastDialog();

    expect(fetch).toHaveBeenCalledWith("http://api.test/api/interviews/i1", {
      method: "DELETE",
      headers: { Authorization: "Bearer token-1" },
    });
    expect(ui.showToast).toHaveBeenCalledWith("Интервью удалено", "success");
    expect(location.reload).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1500);
    expect(location.reload).toHaveBeenCalledOnce();
  });

  it("keeps the event list's own confirmation text", () => {
    eventListLogic({ apiBaseUrl: BASE }).handleDeleteClick("e1", "Концерт");
    expect(ui.showConfirmation.mock.calls[0][0]).toBe("Удалить событие «Концерт»? Это действие необратимо.");
  });

  it("shows the error toast and does not reload when the delete fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 500 })));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const list = flipperListLogic({ apiBaseUrl: BASE });

    list.handleDeleteClick("f1", "Листалка");
    await confirmLastDialog();

    expect(ui.showToast).toHaveBeenCalledWith("Не удалось удалить листалку. Попробуй ещё раз.", "error");
    vi.advanceTimersByTime(1500);
    expect(location.reload).not.toHaveBeenCalled();
  });

  it("keeps the article list's «Самое читаемое» filter", () => {
    const list = articleListLogic({
      apiBaseUrl: BASE,
      articles: [{ id: "a", isHotContent: true }, { id: "b" }, { id: "c" }],
    });
    expect(list.getVisibleCount()).toBe(3);
    list.hotFilter = "hot";
    expect(list.getVisibleCount()).toBe(1);
    list.hotFilter = "regular";
    expect(list.getVisibleCount()).toBe(2);
  });

  // The lazy skeleton stubs these four for every list until the module loads.
  it.each([
    articleListLogic, authorListLogic, eventListLogic, firstPersonListLogic,
    flipperListLogic, guideListLogic, interviewListLogic, leSaviezVousListLogic,
    newsListLogic, photoOfTheDayListLogic, tipsListLogic, visualStoryListLogic,
  ])("%o exposes the skeleton's list methods", (factory) => {
    const list = factory({ apiBaseUrl: BASE });
    expect(list.apiBase).toBe(BASE);
    expect(typeof list.buildApiUrl).toBe("function");
    expect(typeof list.confirmAndDelete).toBe("function");
    expect(typeof list.handleDeleteClick).toBe("function");
  });
});
