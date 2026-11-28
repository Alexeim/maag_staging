import { describe, expect, it } from "vitest";
import { escapeForJsSingleQuote } from "@/lib/utils/dashboardMaterials";

// Evaluates the escaped text the way the inline handler does: inside '…'.
const roundTrip = (title: string) =>
  new Function(`return '${escapeForJsSingleQuote(title)}'`)() as string;

describe("escapeForJsSingleQuote", () => {
  it.each(["L'été", "Path C:\\", "a\\'b", "«Пена дней» - способ", 'Блек ле Ра: "Стрит-арт"'])(
    "keeps %j intact inside a single-quoted JS string",
    (title) => {
      expect(roundTrip(title)).toBe(title);
    },
  );

  it("escapes backslashes before apostrophes", () => {
    expect(escapeForJsSingleQuote("C:\\'x")).toBe("C:\\\\\\'x");
  });
});
