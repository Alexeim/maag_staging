import { describe, expect, it } from "vitest";
import { interviewHeaderParts } from "@/lib/utils/interviewHeader";

describe("interviewHeaderParts", () => {
  it("shows a title that names the interviewee as written, split at the colon", () => {
    expect(
      interviewHeaderParts({
        title: "Сюзанн Паже о Гюставе Файе: «Больше всего ему нравился процесс приобретения»",
        // Typed with a Latin «C»: only the surname can match.
        interviewee: "Cюзанн Паже",
        mainQuote: "Больше всего ему нравился процесс приобретения",
      }),
    ).toEqual({
      lead: "Сюзанн Паже о Гюставе Файе:",
      rest: "«Больше всего ему нравился процесс приобретения»",
    });
  });

  it("splits at the first colon only", () => {
    expect(
      interviewHeaderParts({
        title: "Жан-Кристоф Майо: «Неважно, какого цвета у тебя кожа: любовь знакома каждому»",
        interviewee: "Жан-Кристоф Майо",
      }),
    ).toEqual({
      lead: "Жан-Кристоф Майо:",
      rest: "«Неважно, какого цвета у тебя кожа: любовь знакома каждому»",
    });
  });

  it("puts the name above a title that lacks it", () => {
    expect(
      interviewHeaderParts({ title: "Стрит-арт умер в 2000 году", interviewee: "Блек ле Ра" }),
    ).toEqual({ lead: "Блек ле Ра:", rest: '"Стрит-арт умер в 2000 году"' });
    expect(
      interviewHeaderParts({
        title: "«Пена дней» - способ говорить о времени",
        interviewee: "Ксавье де Рокморель",
      }),
    ).toEqual({ lead: "Ксавье де Рокморель:", rest: '"«Пена дней» - способ говорить о времени"' });
  });

  it("falls back to the main quote when the title is empty", () => {
    expect(
      interviewHeaderParts({ title: " ", interviewee: " Поль Марк", mainQuote: "Я влюблён в оперу\n" }),
    ).toEqual({ lead: "Поль Марк:", rest: '"Я влюблён в оперу"' });
  });

  it("without an interviewee shows the title as written; no colon means one bold line", () => {
    expect(interviewHeaderParts({ title: "Просто заголовок" })).toEqual({ lead: "Просто заголовок", rest: "" });
  });
});
