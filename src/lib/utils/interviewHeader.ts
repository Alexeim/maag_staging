// The two lines of an interview page header (owner's call, 2026-11-28):
// `lead` in the bold name style, `rest` in the italic style below it.
//
// - The title already names the interviewee (their surname is in it), or
//   there is no interviewee: the title is shown as written, split at its
//   first colon — "Сюзанн Паже о Гюставе Файе:" / "«Больше всего…»". No
//   colon: the whole title is the lead.
// - Otherwise: "Name:" / "\"title\"".
// An empty title falls back to the main quote. The surname, not the full
// name, is matched: names like "Куратор Ален Куефф", or one typed with a
// Latin letter, never appear in the title in full. Cards follow a different
// rule (server/src/utils/interviewCardTitle.ts).

export interface InterviewHeaderFields {
  title?: string | null;
  interviewee?: string | null;
  mainQuote?: string | null;
}

export interface InterviewHeaderParts {
  lead: string;
  rest: string;
}

const splitAtFirstColon = (text: string): InterviewHeaderParts => {
  const colon = text.indexOf(":");
  if (colon === -1) return { lead: text, rest: "" };
  return {
    lead: `${text.slice(0, colon).trimEnd()}:`,
    rest: text.slice(colon + 1).trim(),
  };
};

export const interviewHeaderParts = ({
  title,
  interviewee,
  mainQuote,
}: InterviewHeaderFields): InterviewHeaderParts => {
  const storedTitle = title?.trim() ?? "";
  const headline = storedTitle || mainQuote?.trim() || "";
  const name = interviewee?.trim() ?? "";
  const surname = name.split(/\s+/).pop() ?? "";

  if (!name || (storedTitle && storedTitle.includes(surname))) {
    return splitAtFirstColon(headline);
  }
  return { lead: `${name}:`, rest: headline ? `"${headline}"` : "" };
};
