import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The API module is replaced: these tests check when the page calls the API
// and where it sends the reader, not how the server answers.
vi.mock("@/lib/api/donations", () => ({
  createOneOffDonationCheckout: vi.fn(),
  createMonthlyDonationCheckout: vi.fn(),
  createDonationPaymentIntent: vi.fn(),
}));

import { ApiError } from "@/lib/api/api";
import {
  createMonthlyDonationCheckout,
  createOneOffDonationCheckout,
} from "@/lib/api/donations";
import createDonateDefault, {
  EXPRESS_CHECKOUT_OPTIONS,
  createDonate,
  donationErrorMessage,
  parseCustomEuros,
  type DonateDeps,
} from "@/components/donate/donateLogic";
import { DONATE_TEXT, type DonateErrorText } from "@/lib/i18n/donate";
import type { StripeFactory } from "@/lib/stripe/loadStripeJs";

const ERRORS = DONATE_TEXT.ru.errors;
const oneOffMock = vi.mocked(createOneOffDonationCheckout);
const monthlyMock = vi.mocked(createMonthlyDonationCheckout);
const CHECKOUT_URL = "https://checkout.stripe.com/c/pay/cs_test_fake";
const THANKS_URL = "https://maag.test/donate/thanks";
const PUBLISHABLE_KEY = "pk_test_fake";

// --- A fake Stripe.js: records calls, lets the test fire element events ---

type Handler = (event?: unknown) => unknown;

const fakeStripe = () => {
  const handlers: Record<string, Handler> = {};
  const express = {
    mount: vi.fn(),
    on: vi.fn((name: string, handler: Handler) => {
      handlers[name] = handler;
    }),
  };
  const elements = {
    create: vi.fn((_type: string, _options: unknown) => express),
    update: vi.fn((_options: { amount: number }) => undefined),
    submit: vi.fn(async (): Promise<{ error?: { message?: string } }> => ({})),
  };
  const client = {
    elements: vi.fn((_options: unknown) => elements),
    confirmPayment: vi.fn(
      async (_options: unknown): Promise<{ error?: { message?: string }; paymentIntent?: { status: string } }> => ({
        paymentIntent: { status: "succeeded" },
      }),
    ),
  };
  const factory = vi.fn((_key: string) => client) as unknown as StripeFactory & ReturnType<typeof vi.fn>;
  return {
    factory,
    client,
    elements,
    express,
    emit: (name: string, event?: unknown) => handlers[name]?.(event),
  };
};

// A wallet click / confirm event as the Express Checkout Element sends it.
const clickEvent = () => ({ resolve: vi.fn() });
// By default the wallet confirmed an email (emailRequired: true).
const WALLET_EMAIL = "donor@example.test";
// null = the wallet sent no billing details at all (undefined would pick the
// default above).
const confirmEvent = (billingDetails: { email?: string } | null = { email: WALLET_EMAIL }) => ({
  paymentFailed: vi.fn(),
  ...(billingDetails === null ? {} : { billingDetails }),
});

// The confirm handler starts an async chain (submit → PaymentIntent →
// confirmPayment) that Stripe does not await. A macrotask runs only after all
// pending microtasks, so this waits until that chain has settled.
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const setup = (overrides: Partial<DonateDeps> = {}) => {
  const stripe = fakeStripe();
  const deps = {
    navigate: vi.fn(),
    loadStripe: vi.fn(async () => stripe.factory as StripeFactory),
    publishableKey: PUBLISHABLE_KEY as string | undefined,
    createPaymentIntent: vi.fn(async (_euros: number, _email: string) => ({ clientSecret: "pi_fake_secret_x" })),
    ...overrides,
  };
  const donate = createDonate(deps, { errors: ERRORS, locale: "ru", thanksUrl: THANKS_URL });
  return { donate, deps, stripe, navigate: deps.navigate };
};

// What basil's `ready` reports (all six keys, booleans), or undefined when no
// button can show.
const availableMethods = (on: Partial<Record<string, boolean>> = {}) => ({
  amazonPay: false,
  applePay: false,
  googlePay: false,
  link: false,
  paypal: false,
  klarna: false,
  ...on,
});

// Mounts the wallets and reports Apple Pay as available, like a real device.
const withWallet = async (overrides: Partial<DonateDeps> = {}) => {
  const ctx = setup(overrides);
  await ctx.donate.mountWallets({} as HTMLElement);
  ctx.stripe.emit("ready", { availablePaymentMethods: availableMethods({ applePay: true }) });
  return ctx;
};

beforeEach(() => {
  oneOffMock.mockReset();
  monthlyMock.mockReset();
  oneOffMock.mockResolvedValue({ url: CHECKOUT_URL });
  monthlyMock.mockResolvedValue({ url: CHECKOUT_URL });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("parseCustomEuros", () => {
  it.each([
    ["1", 1],
    ["1000", 1000],
    [" 25 ", 25],
  ])("accepts %j", (input, expected) => {
    expect(parseCustomEuros(input)).toBe(expected);
  });

  it.each(["", "0", "1001", "10.5", "10,5", "-5", "abc", "1e3"])("refuses %j", (input) => {
    expect(parseCustomEuros(input)).toBeNull();
  });
});

// --- Card (hosted Checkout) and monthly: unchanged behaviour --------------

describe("one-off by card", () => {
  it("calls the API only on click, then opens the returned Checkout URL", async () => {
    const { donate, navigate } = setup();
    donate.selectPreset(100);
    expect(oneOffMock).not.toHaveBeenCalled();

    await donate.payOneOff();

    expect(oneOffMock).toHaveBeenCalledTimes(1);
    expect(oneOffMock).toHaveBeenCalledWith(100);
    expect(navigate).toHaveBeenCalledWith(CHECKOUT_URL);
    expect(donate.errorMessage).toBe("");
  });

  it("sends the custom whole amount", async () => {
    const { donate, navigate } = setup();
    donate.selectCustom();
    donate.customInput = "37";

    await donate.payOneOff();

    expect(oneOffMock).toHaveBeenCalledWith(37);
    expect(navigate).toHaveBeenCalledWith(CHECKOUT_URL);
  });

  it.each(["", "0", "1001", "12.5"])("refuses custom %j without calling the API", async (input) => {
    const { donate, navigate } = setup();
    donate.selectCustom();
    donate.customInput = input;

    await donate.payOneOff();

    expect(oneOffMock).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    expect(donate.errorMessage).toBe(ERRORS.amount);
    expect(donate.isSubmitting).toBe(false);
  });
});

describe("monthly", () => {
  it("calls the monthly API without an amount and opens the returned URL", async () => {
    const { donate, navigate } = setup();

    await donate.payMonthly();

    expect(monthlyMock).toHaveBeenCalledTimes(1);
    expect(monthlyMock).toHaveBeenCalledWith();
    expect(oneOffMock).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith(CHECKOUT_URL);
  });
});

describe("one request per click", () => {
  it("ignores clicks while a request is in flight, across both buttons", async () => {
    let resolve!: (value: { url: string }) => void;
    oneOffMock.mockReturnValue(new Promise((r) => (resolve = r)));
    const { donate, navigate } = setup();

    const first = donate.payOneOff();
    expect(donate.isSubmitting).toBe(true);
    await donate.payOneOff();
    await donate.payMonthly();
    resolve({ url: CHECKOUT_URL });
    await first;

    expect(oneOffMock).toHaveBeenCalledTimes(1);
    expect(monthlyMock).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledTimes(1);
  });

  it("stays locked after a successful request, while the browser leaves for Stripe", async () => {
    const { donate } = setup();

    await donate.payOneOff();

    expect(donate.isSubmitting).toBe(true);
  });
});

describe("card errors", () => {
  it.each([
    [new ApiError("Too many", 429, "Too Many Requests", null), ERRORS.tooManyRequests],
    [new ApiError("Bad amount", 400, "Bad Request", null), ERRORS.amount],
    [new ApiError("Network error: offline", 0, "FETCH_ERROR", null), ERRORS.offline],
    [new ApiError("Boom", 500, "Internal Server Error", null), ERRORS.generic],
  ])("shows a clear message and unlocks the buttons (%s)", async (error, text) => {
    oneOffMock.mockRejectedValue(error);
    const { donate, navigate } = setup();

    await donate.payOneOff();

    expect(donate.errorMessage).toBe(text);
    expect(donate.isSubmitting).toBe(false);
    expect(navigate).not.toHaveBeenCalled();
  });

  it.each([{}, { url: "" }, { url: "http://checkout.stripe.com/x" }, { url: "javascript:alert(1)" }])(
    "does not follow a missing or non-https URL (%j)",
    async (response) => {
      monthlyMock.mockResolvedValue(response as { url: string });
      const { donate, navigate } = setup();

      await donate.payMonthly();

      expect(navigate).not.toHaveBeenCalled();
      expect(donate.errorMessage).toBe(ERRORS.generic);
      expect(donate.isSubmitting).toBe(false);
    },
  );

  it("can retry after an error", async () => {
    oneOffMock.mockRejectedValueOnce(new ApiError("Boom", 500, "", null));
    const { donate, navigate } = setup();

    await donate.payOneOff();
    await donate.payOneOff();

    expect(oneOffMock).toHaveBeenCalledTimes(2);
    expect(navigate).toHaveBeenCalledWith(CHECKOUT_URL);
    expect(donate.errorMessage).toBe("");
  });

  it("maps an unknown error to the generic message", () => {
    expect(donationErrorMessage(new Error("x"), ERRORS)).toBe(ERRORS.generic);
  });
});

// --- Wallets: Express Checkout Element ------------------------------------

describe("wallets: setup", () => {
  it("loads Stripe.js once and mounts wallet-only buttons for the selected amount in EUR", async () => {
    const { donate, deps, stripe } = setup();
    const target = {} as HTMLElement;

    await donate.mountWallets(target);
    await donate.mountWallets(target);

    expect(deps.loadStripe).toHaveBeenCalledTimes(1);
    expect(stripe.factory).toHaveBeenCalledWith(PUBLISHABLE_KEY);
    expect(stripe.client.elements).toHaveBeenCalledWith({
      mode: "payment",
      amount: 1000,
      currency: "eur",
      locale: "ru",
    });
    expect(stripe.elements.create).toHaveBeenCalledWith("expressCheckout", EXPRESS_CHECKOUT_OPTIONS);
    expect(EXPRESS_CHECKOUT_OPTIONS.paymentMethods).toMatchObject({
      link: "never",
      paypal: "never",
      klarna: "never",
      amazonPay: "never",
    });
    expect(stripe.express.mount).toHaveBeenCalledWith(target);
  });

  it("listens to `ready` (basil has no availablepaymentmethodschange event)", async () => {
    const { donate, stripe } = setup();
    await donate.mountWallets({} as HTMLElement);

    const events = stripe.express.on.mock.calls.map(([name]) => name);
    expect(events).toContain("ready");
    expect(events).not.toContain("availablepaymentmethodschange");
  });

  it.each([
    ["Apple Pay", availableMethods({ applePay: true }), true],
    ["Google Pay", availableMethods({ googlePay: true }), true],
    ["both", availableMethods({ applePay: true, googlePay: true }), true],
    ["neither (all false)", availableMethods(), false],
    ["only Link, which is turned off for us", availableMethods({ link: true }), false],
    ["no buttons at all (undefined)", undefined, false],
  ])("ready with %s → wallet button and «или» shown: %s", async (_label, methods, shown) => {
    const { donate, stripe } = setup();
    await donate.mountWallets({} as HTMLElement);

    stripe.emit("ready", { elementType: "expressCheckout", availablePaymentMethods: methods });

    expect(donate.walletsAvailable).toBe(shown);
  });
});

describe("wallets: no wallet, no Stripe.js", () => {
  it("no wallet on the device: nothing shown, card still works", async () => {
    const { donate, stripe, navigate } = setup();
    await donate.mountWallets({} as HTMLElement);
    stripe.emit("ready", { elementType: "expressCheckout", availablePaymentMethods: undefined });

    await donate.payOneOff();

    expect(donate.walletsAvailable).toBe(false);
    expect(oneOffMock).toHaveBeenCalledWith(10);
    expect(navigate).toHaveBeenCalledWith(CHECKOUT_URL);
  });

  it("Stripe.js failed to load: nothing shown, card still works", async () => {
    const { donate, navigate } = setup({ loadStripe: vi.fn(async () => null) });

    await donate.mountWallets({} as HTMLElement);
    await donate.payOneOff();

    expect(donate.walletsAvailable).toBe(false);
    expect(navigate).toHaveBeenCalledWith(CHECKOUT_URL);
  });

  it("no publishable key: Stripe.js is not even loaded", async () => {
    const { donate, deps } = setup({ publishableKey: undefined });

    await donate.mountWallets({} as HTMLElement);

    expect(deps.loadStripe).not.toHaveBeenCalled();
    expect(donate.walletsAvailable).toBe(false);
  });
});

describe("wallets: the amount in the sheet is the amount selected here", () => {
  it("10 € → 37 €: Elements gets 3700, the sheet opens, one PaymentIntent for 37, then thanks", async () => {
    const { donate, deps, stripe, navigate } = await withWallet();

    donate.selectCustom();
    donate.customInput = "37";
    donate.onCustomInput();
    expect(stripe.elements.update).toHaveBeenLastCalledWith({ amount: 3700 });

    const click = clickEvent();
    stripe.emit("click", click);
    expect(stripe.elements.update).toHaveBeenLastCalledWith({ amount: 3700 });
    expect(click.resolve).toHaveBeenCalledTimes(1);
    expect(deps.createPaymentIntent).not.toHaveBeenCalled();

    stripe.emit("confirm", confirmEvent());
    await settle();

    expect(deps.createPaymentIntent).toHaveBeenCalledTimes(1);
    expect(deps.createPaymentIntent).toHaveBeenCalledWith(37, WALLET_EMAIL);
    expect(stripe.client.confirmPayment).toHaveBeenCalledWith({
      elements: stripe.elements,
      clientSecret: "pi_fake_secret_x",
      confirmParams: { return_url: THANKS_URL },
      redirect: "if_required",
    });
    expect(navigate).toHaveBeenCalledWith(THANKS_URL);
    expect(oneOffMock).not.toHaveBeenCalled();
  });

  it("each preset change updates the wallet amount", async () => {
    const { donate, stripe } = await withWallet();

    donate.selectPreset(5);
    expect(stripe.elements.update).toHaveBeenLastCalledWith({ amount: 500 });
    donate.selectPreset(100);
    expect(stripe.elements.update).toHaveBeenLastCalledWith({ amount: 10000 });
  });

  it("an invalid custom amount does not open the sheet", async () => {
    const { donate, deps, stripe } = await withWallet();
    donate.selectCustom();
    donate.customInput = "0";
    donate.onCustomInput();

    const click = clickEvent();
    stripe.emit("click", click);

    expect(click.resolve).not.toHaveBeenCalled();
    expect(donate.errorMessage).toBe(ERRORS.amount);
    expect(donate.isSubmitting).toBe(false);
    expect(deps.createPaymentIntent).not.toHaveBeenCalled();
  });

  it("the sheet does not open while a card checkout is starting", async () => {
    oneOffMock.mockReturnValue(new Promise(() => {}));
    const { donate, stripe } = await withWallet();
    void donate.payOneOff();

    const click = clickEvent();
    stripe.emit("click", click);

    expect(click.resolve).not.toHaveBeenCalled();
  });
});

describe("wallets: cancel", () => {
  it("cancel unlocks the page: no PaymentIntent, a new amount, then card works", async () => {
    const { donate, deps, stripe, navigate } = await withWallet();

    stripe.emit("click", clickEvent());
    expect(donate.isSubmitting).toBe(true);
    stripe.emit("cancel");

    expect(donate.isSubmitting).toBe(false);
    expect(deps.createPaymentIntent).not.toHaveBeenCalled();

    donate.selectPreset(5);
    await donate.payOneOff();
    expect(oneOffMock).toHaveBeenCalledWith(5);
    expect(navigate).toHaveBeenCalledWith(CHECKOUT_URL);
  });

  it("after cancel a new wallet attempt uses the newly selected amount", async () => {
    const { donate, deps, stripe } = await withWallet();
    stripe.emit("click", clickEvent());
    stripe.emit("cancel");

    donate.selectPreset(100);
    stripe.emit("click", clickEvent());
    stripe.emit("confirm", confirmEvent());
    await settle();

    expect(deps.createPaymentIntent).toHaveBeenCalledTimes(1);
    expect(deps.createPaymentIntent).toHaveBeenCalledWith(100, WALLET_EMAIL);
  });

  it("a cancel that arrives after confirm does not interrupt the payment", async () => {
    let resolvePi!: (value: { clientSecret: string }) => void;
    const { donate, stripe, navigate } = await withWallet({
      createPaymentIntent: vi.fn((_euros: number, _email: string) => new Promise<{ clientSecret: string }>((r) => (resolvePi = r))),
    });
    stripe.emit("click", clickEvent());
    stripe.emit("confirm", confirmEvent());
    await settle();

    stripe.emit("cancel");
    expect(donate.isSubmitting).toBe(true);

    resolvePi({ clientSecret: "pi_fake_secret_x" });
    await settle();
    expect(navigate).toHaveBeenCalledWith(THANKS_URL);
  });
});

describe("wallets: one PaymentIntent per attempt, and failures", () => {
  it("a second confirm event for the same attempt creates no second PaymentIntent", async () => {
    const { deps, stripe } = await withWallet();
    stripe.emit("click", clickEvent());

    stripe.emit("confirm", confirmEvent());
    stripe.emit("confirm", confirmEvent());
    await settle();

    expect(deps.createPaymentIntent).toHaveBeenCalledTimes(1);
    expect(stripe.client.confirmPayment).toHaveBeenCalledTimes(1);
  });

  it("PaymentIntent API error (429): the sheet is told it failed, the page unlocks", async () => {
    const { donate, stripe, navigate } = await withWallet({
      createPaymentIntent: vi.fn(async () => {
        throw new ApiError("Too many", 429, "Too Many Requests", null);
      }),
    });
    stripe.emit("click", clickEvent());
    const confirm = confirmEvent();

    stripe.emit("confirm", confirm);
    await settle();

    expect(confirm.paymentFailed).toHaveBeenCalledWith({ reason: "fail" });
    expect(donate.errorMessage).toBe(ERRORS.tooManyRequests);
    expect(donate.isSubmitting).toBe(false);
    expect(stripe.client.confirmPayment).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("Elements submit error: the sheet is told it failed, no PaymentIntent", async () => {
    const { donate, deps, stripe } = await withWallet();
    stripe.elements.submit.mockResolvedValueOnce({ error: { message: "x" } });
    stripe.emit("click", clickEvent());
    const confirm = confirmEvent();

    stripe.emit("confirm", confirm);
    await settle();

    expect(confirm.paymentFailed).toHaveBeenCalled();
    expect(deps.createPaymentIntent).not.toHaveBeenCalled();
    expect(donate.isSubmitting).toBe(false);
  });

  it("confirmPayment declined (card_error): message shown, page unlocked, may retry", async () => {
    const { donate, stripe, navigate } = await withWallet();
    stripe.client.confirmPayment.mockResolvedValueOnce({ error: { type: "card_error", message: "declined" } } as never);
    stripe.emit("click", clickEvent());

    stripe.emit("confirm", confirmEvent());
    await settle();

    expect(donate.errorMessage).toBe(ERRORS.generic);
    expect(donate.isSubmitting).toBe(false);
    expect(navigate).not.toHaveBeenCalled();
  });

  it("after a failed attempt, a new one creates a new PaymentIntent", async () => {
    const createPaymentIntent = vi
      .fn()
      .mockRejectedValueOnce(new ApiError("Boom", 500, "", null))
      .mockResolvedValueOnce({ clientSecret: "pi_fake_secret_y" });
    const { stripe, navigate } = await withWallet({ createPaymentIntent });

    stripe.emit("click", clickEvent());
    stripe.emit("confirm", confirmEvent());
    await settle();
    stripe.emit("click", clickEvent());
    stripe.emit("confirm", confirmEvent());
    await settle();

    expect(createPaymentIntent).toHaveBeenCalledTimes(2);
    expect(navigate).toHaveBeenCalledWith(THANKS_URL);
  });
});

describe("wallets: rejected promises", () => {
  it("elements.submit() rejects: the sheet is told it failed, the page unlocks, no PaymentIntent", async () => {
    const { donate, deps, stripe, navigate } = await withWallet();
    stripe.elements.submit.mockRejectedValueOnce(new Error("Stripe.js crashed"));
    stripe.emit("click", clickEvent());
    const confirm = confirmEvent();

    stripe.emit("confirm", confirm);
    await settle();

    expect(confirm.paymentFailed).toHaveBeenCalledWith({ reason: "fail" });
    expect(deps.createPaymentIntent).not.toHaveBeenCalled();
    expect(donate.isSubmitting).toBe(false);
    expect(donate.paymentOutcomeUnknown).toBe(false);
    expect(donate.errorMessage).toBe(ERRORS.generic);
    expect(navigate).not.toHaveBeenCalled();

    // Nothing was charged: a new attempt is allowed.
    stripe.emit("click", clickEvent());
    stripe.emit("confirm", confirmEvent());
    await settle();
    expect(deps.createPaymentIntent).toHaveBeenCalledTimes(1);
  });

  it("confirmPayment() rejects (connection lost): outcome unknown, no retry offered", async () => {
    const { donate, deps, stripe, navigate } = await withWallet();
    stripe.client.confirmPayment.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    stripe.emit("click", clickEvent());
    const confirm = confirmEvent();

    stripe.emit("confirm", confirm);
    await settle();

    // Out of the waiting state, with the "check before paying again" message…
    expect(donate.isSubmitting).toBe(false);
    expect(donate.paymentOutcomeUnknown).toBe(true);
    expect(donate.errorMessage).toBe(ERRORS.outcomeUnknown);
    // …the sheet is not told the payment failed (it may not have)…
    expect(confirm.paymentFailed).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    // …and no way to pay again from this page: wallet, card, monthly.
    expect(donate.isLocked()).toBe(true);
    const click = clickEvent();
    stripe.emit("click", click);
    await donate.payOneOff();
    await donate.payMonthly();
    expect(click.resolve).not.toHaveBeenCalled();
    expect(deps.createPaymentIntent).toHaveBeenCalledTimes(1);
    expect(oneOffMock).not.toHaveBeenCalled();
    expect(monthlyMock).not.toHaveBeenCalled();
  });

  it.each(["api_connection_error", "api_error"])(
    "confirmPayment() resolves with %s: treated as outcome unknown too",
    async (type) => {
      const { donate, stripe } = await withWallet();
      stripe.client.confirmPayment.mockResolvedValueOnce({ error: { type } } as never);
      stripe.emit("click", clickEvent());
      const confirm = confirmEvent();

      stripe.emit("confirm", confirm);
      await settle();

      expect(donate.paymentOutcomeUnknown).toBe(true);
      expect(donate.errorMessage).toBe(ERRORS.outcomeUnknown);
      expect(confirm.paymentFailed).not.toHaveBeenCalled();
      expect(donate.isSubmitting).toBe(false);
    },
  );
});

describe("wallets: cancel never unlocks a card checkout", () => {
  it("card checkout pending, a wallet cancel arrives, a second click: still one card request", async () => {
    let resolve!: (value: { url: string }) => void;
    oneOffMock.mockReturnValue(new Promise((r) => (resolve = r)));
    const { donate, stripe, navigate } = await withWallet();

    const first = donate.payOneOff();
    stripe.emit("cancel");
    expect(donate.isSubmitting).toBe(true);
    await donate.payOneOff();

    resolve({ url: CHECKOUT_URL });
    await first;
    expect(oneOffMock).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledTimes(1);
  });
});

describe("wallets: receipt email", () => {
  it("asks the wallet for an email", () => {
    expect(EXPRESS_CHECKOUT_OPTIONS.emailRequired).toBe(true);
  });

  it("passes the email confirmed in the wallet (trimmed) to the PaymentIntent request", async () => {
    const { deps, stripe, navigate } = await withWallet();
    stripe.emit("click", clickEvent());

    stripe.emit("confirm", confirmEvent({ email: `  ${WALLET_EMAIL} ` }));
    await settle();

    expect(deps.createPaymentIntent).toHaveBeenCalledWith(10, WALLET_EMAIL);
    expect(navigate).toHaveBeenCalledWith(THANKS_URL);
  });

  it.each([
    ["no billing details", null],
    ["no email", {}],
    ["an empty email", { email: "" }],
    ["only spaces", { email: "   " }],
  ])("%s: no PaymentIntent, the sheet fails, a clear message, may retry", async (_label, billingDetails) => {
    const { donate, deps, stripe, navigate } = await withWallet();
    stripe.emit("click", clickEvent());
    const confirm = confirmEvent(billingDetails);

    stripe.emit("confirm", confirm);
    await settle();

    expect(deps.createPaymentIntent).not.toHaveBeenCalled();
    expect(stripe.elements.submit).not.toHaveBeenCalled();
    expect(confirm.paymentFailed).toHaveBeenCalledWith({ reason: "fail" });
    expect(donate.errorMessage).toBe(ERRORS.receiptEmail);
    expect(donate.isSubmitting).toBe(false);
    expect(donate.paymentOutcomeUnknown).toBe(false);
    expect(navigate).not.toHaveBeenCalled();

    stripe.emit("click", clickEvent());
    stripe.emit("confirm", confirmEvent());
    await settle();
    expect(deps.createPaymentIntent).toHaveBeenCalledTimes(1);
  });

  it("a 400 invalid_receipt_email from the API gets the receipt-email message", () => {
    const error = new ApiError("Invalid receipt email", 400, "Bad Request", { code: "invalid_receipt_email" });
    expect(donationErrorMessage(error, ERRORS)).toBe(ERRORS.receiptEmail);
    expect(donationErrorMessage(new ApiError("Bad amount", 400, "", { error: "x" }), ERRORS)).toBe(ERRORS.amount);
  });
});

// --- Texts and defaults from the page --------------------------------------

describe("texts from the page", () => {
  beforeEach(() => {
    vi.stubGlobal("window", { location: { origin: "https://maag.test", assign: vi.fn() } });
  });

  it("uses the errors passed through $lazy('donate', { errors })", async () => {
    const custom: DonateErrorText = {
      amount: "amount-text",
      tooManyRequests: "429-text",
      offline: "offline-text",
      generic: "generic-text",
      outcomeUnknown: "unknown-text",
      receiptEmail: "email-text",
    };
    const donate = createDonateDefault({ errors: custom });
    donate.selectCustom();
    donate.customInput = "0";

    await donate.payOneOff();

    expect(donate.errorMessage).toBe("amount-text");
  });

  it("falls back to the default language without initial state", async () => {
    const donate = createDonateDefault();
    donate.selectCustom();

    await donate.payOneOff();

    expect(donate.errorMessage).toBe(DONATE_TEXT.ru.errors.amount);
  });
});
