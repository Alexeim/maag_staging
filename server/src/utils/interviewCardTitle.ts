// Card headline for an interview (owner's call, 2026-11-28). The interview
// page shows the stored title; cards show the interviewee and the quote:
//   1. `cardTitle`, when an editor filled it, as-is;
//   2. otherwise `Name: "mainQuote"`;
//   3. no quote: `Name: title`, or the bare title when it already holds the
//      interviewee's surname (older titles were typed as "Name: …");
//   4. no interviewee: the title.
// The surname, not the full name, is matched: names like "Куратор Ален Куефф"
// never appear in full. No Firestore import, so every public controller can
// share it without opening a collection.

export interface InterviewTitleFields {
  title?: unknown;
  cardTitle?: unknown;
  interviewee?: unknown;
  mainQuote?: unknown;
}

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

export const composeInterviewCardTitle = (data: InterviewTitleFields): string => {
  const cardTitle = text(data.cardTitle);
  if (cardTitle) return cardTitle;

  const title = text(data.title);
  const name = text(data.interviewee);
  const quote = text(data.mainQuote);
  if (!name) return title;
  if (quote) return `${name}: "${quote}"`;
  if (!title) return name;

  const surname = name.split(/\s+/).pop() ?? '';
  return title.includes(surname) ? title : `${name}: ${title}`;
};
