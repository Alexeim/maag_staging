import type { Locale } from "./locales";

// Donation pages: /donate and /donate/thanks.
// The page texts are rendered on the server; `errors` is also handed to the
// Alpine logic through $lazy('donate', { errors }) (donateLogic.ts).
export interface DonateErrorText {
  // Shown for a custom amount the rule refuses, and for a 400 from the API.
  amount: string;
  tooManyRequests: string;
  offline: string;
  generic: string;
  // The connection dropped while a wallet payment was being confirmed: it may
  // or may not have gone through, so the page does not offer to pay again.
  outcomeUnknown: string;
  // The wallet gave no (usable) email for the receipt: nothing was charged.
  receiptEmail: string;
}

export interface DonateText {
  title: string;
  description: string;
  heading: string;
  intro: string;
  noscript: string;
  oneOffHeading: string;
  amountGroupLabel: string;
  customAmount: string;
  customAmountLabel: string;
  payByCard: string;
  // Between the wallet buttons (Apple Pay / Google Pay) and the card button.
  walletsOr: string;
  opening: string;
  monthlyHeading: string;
  monthlyLine: (euros: number) => string;
  monthlyButton: string;
  monthlyManagePrompt: string;
  monthlyManageLink: string;
  errors: DonateErrorText;
  // Close button of the navbar modal (DonateModal.astro).
  close: string;
  thanks: {
    title: string;
    note: string;
    home: string;
    backToDonate: string;
  };
}

const RU: DonateText = {
  title: "Поддержать MAAG",
  description: "Поддержите редакцию MAAG разово или ежемесячно. Оплата через Stripe.",
  heading: "Поддержать MAAG",
  intro: "Оплата проходит на защищённой странице Stripe. Входить в аккаунт не нужно.",
  noscript: "Для оплаты нужен включённый JavaScript.",
  oneOffHeading: "Разово",
  amountGroupLabel: "Сумма",
  customAmount: "Своя сумма",
  customAmountLabel: "Сумма, € (от 1 до 1000)",
  payByCard: "Поддержать картой",
  walletsOr: "или",
  opening: "Открываем оплату…",
  monthlyHeading: "Ежемесячно",
  monthlyLine: (euros) => `${euros} € в месяц. Отменить можно в любой момент.`,
  monthlyButton: "Поддерживать ежемесячно",
  monthlyManagePrompt: "Уже поддерживаете ежемесячно?",
  monthlyManageLink: "Управлять или отменить",
  errors: {
    amount: "Введите целую сумму от 1 до 1000 €.",
    tooManyRequests: "Слишком много попыток подряд. Попробуйте через несколько минут.",
    offline: "Нет связи с сервером. Проверьте интернет и попробуйте ещё раз.",
    generic: "Не удалось открыть страницу оплаты. Попробуйте ещё раз.",
    outcomeUnknown:
      "Связь прервалась во время оплаты, и мы не знаем, прошёл ли платёж. Прежде чем платить снова, проверьте почту и банковскую выписку.",
    receiptEmail:
      "Кошелёк не передал email для квитанции, оплата не прошла. Попробуйте ещё раз или оплатите картой.",
  },
  close: "Закрыть",
  thanks: {
    title: "Спасибо за поддержку",
    // Anyone can open the page directly and nothing on it checks a payment:
    // never word it as a confirmation.
    note:
      "Если вы уже оплатили поддержку и не получили квитанцию, проверьте почту и банковскую выписку перед повторной оплатой",
    home: "На главную",
    backToDonate: "К поддержке",
  },
};

export const DONATE_TEXT: Record<Locale, DonateText> = {
  ru: RU,
  // TODO(fr): not translated yet, a copy of the Russian texts.
  fr: RU,
};
