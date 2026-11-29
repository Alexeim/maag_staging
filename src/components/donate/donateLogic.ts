// Logic for the donation page (/donate), loaded through $lazy('donate').
// The page renders its markup only after load (x-if="!isLazyLoading"), so
// nothing here is mirrored in the shared skeleton in lazyLoadPlugin.ts.
// No getters here: the lazy loader merges this object with Object.assign.
// Texts come from the page (src/lib/i18n/donate.ts) through
// $lazy('donate', { errors, locale, thanksPath }), so the logic holds no
// language of its own.
//
// Payment paths:
//   - one-off by wallet (Apple Pay / Google Pay): Express Checkout Element on
//     this page, PaymentIntent created at confirmation;
//   - one-off by card and monthly 9 EUR: hosted Stripe Checkout (redirect).
import { ApiError } from "@/lib/api/api";
import {
  createDonationPaymentIntent,
  createMonthlyDonationCheckout,
  createOneOffDonationCheckout,
  type DonationCheckoutResponse,
} from "@/lib/api/donations";
import { DONATE_TEXT, type DonateErrorText } from "@/lib/i18n/donate";
import { DEFAULT_LOCALE } from "@/lib/i18n/locales";
import {
  loadStripeJs,
  type ExpressClickEvent,
  type ExpressConfirmEvent,
  type StripeClient,
  type StripeElements,
  type StripeError,
  type StripeFactory,
} from "@/lib/stripe/loadStripeJs";

export const DONATION_PRESETS_EUR = [5, 10, 100] as const;
export const DONATION_MIN_EUR = 1;
export const DONATION_MAX_EUR = 1000;
export const MONTHLY_DONATION_EUR = 9;
const DEFAULT_PRESET_EUR = 10;
const CURRENCY = "eur";

// Same rule as the server (server/src/utils/donationAmount.ts): whole euros,
// 1..1000. Checked here only to answer at once; the server decides.
export const parseCustomEuros = (input: string): number | null => {
  const trimmed = input.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const euros = Number(trimmed);
  return euros >= DONATION_MIN_EUR && euros <= DONATION_MAX_EUR ? euros : null;
};

const eurosToCents = (euros: number): number => euros * 100;

// What the reader sees when a payment could not start or failed.
export const donationErrorMessage = (error: unknown, errors: DonateErrorText): string => {
  if (error instanceof ApiError) {
    if (error.status === 429) return errors.tooManyRequests;
    if (error.status === 400 && (error.body as { code?: string } | null)?.code === "invalid_receipt_email") {
      return errors.receiptEmail;
    }
    if (error.status === 400) return errors.amount;
    if (error.status === 0) return errors.offline;
  }
  return errors.generic;
};

// Stripe could not be reached while confirming: the payment may or may not
// have gone through. A decline ('card_error' etc.) is a definite failure.
const isOutcomeUnknownError = (error: StripeError): boolean =>
  error.type === "api_connection_error" || error.type === "api_error";

// Only an https address is followed: the API returns Stripe's hosted page.
const isCheckoutUrl = (url: unknown): url is string =>
  typeof url === "string" && url.startsWith("https://");

// Wallets only: Link, PayPal, Klarna and Amazon Pay are hidden (no redirect
// flows, no card entry in a pop-up on our page). emailRequired: the wallet
// asks for an email, used only for Stripe's emailed receipt.
export const EXPRESS_CHECKOUT_OPTIONS = {
  emailRequired: true,
  paymentMethods: {
    applePay: "auto",
    googlePay: "auto",
    link: "never",
    paypal: "never",
    klarna: "never",
    amazonPay: "never",
  },
};

export interface DonateDeps {
  navigate: (url: string) => void;
  loadStripe: () => Promise<StripeFactory | null>;
  publishableKey: string | undefined;
  createPaymentIntent: (amountEuros: number, receiptEmail: string) => Promise<{ clientSecret: string }>;
}

export interface DonateOptions {
  errors: DonateErrorText;
  // Stripe Elements locale (the page's language).
  locale: string;
  // Absolute URL of /donate/thanks for the page's language.
  thanksUrl: string;
}

// deps are injected so tests can drive the redirect and a fake Stripe.
export const createDonate = (deps: DonateDeps, { errors, locale, thanksUrl }: DonateOptions) => {
  // Wallet internals live in this closure, not on the component: they are not
  // view state and must not become reactive.
  let walletsMounted = false;
  let stripe: StripeClient | null = null;
  let elements: StripeElements | null = null;
  // The amount shown in the wallet sheet, fixed at click. The PaymentIntent is
  // created for exactly this amount; null when no attempt is open.
  let walletAttemptEuros: number | null = null;
  // True from the first confirm until it settles: one PaymentIntent per attempt.
  let walletConfirming = false;

  const resetWalletAttempt = () => {
    walletAttemptEuros = null;
    walletConfirming = false;
  };

  return {
    presets: [...DONATION_PRESETS_EUR] as number[],
    monthlyEuros: MONTHLY_DONATION_EUR,
    // A preset in euros, or "custom" when the reader types their own amount.
    selected: DEFAULT_PRESET_EUR as number | "custom",
    customInput: "",
    isSubmitting: false,
    errorMessage: "",
    // True once Stripe reports Apple Pay or Google Pay on this device.
    walletsAvailable: false,
    // Set when the connection dropped while a wallet payment was confirming:
    // the page stops offering to pay until it is reloaded.
    paymentOutcomeUnknown: false,

    init() {
      // Back from Stripe: the browser may restore this page from its
      // back/forward cache with isSubmitting still true and the buttons
      // disabled. A restored page gets pageshow with persisted = true.
      window.addEventListener("pageshow", (event) => {
        if (event.persisted) {
          this.isSubmitting = false;
          resetWalletAttempt();
        }
      });
    },

    selectPreset(euros: number) {
      this.selected = euros;
      this.errorMessage = "";
      this.syncWalletAmount();
    },

    selectCustom() {
      this.selected = "custom";
      this.errorMessage = "";
      this.syncWalletAmount();
    },

    onCustomInput() {
      this.errorMessage = "";
      this.syncWalletAmount();
    },

    // Payment buttons are disabled while a payment starts, and after one
    // whose outcome is unknown.
    isLocked() {
      return this.isSubmitting || this.paymentOutcomeUnknown;
    },

    isSelected(value: number | "custom") {
      return this.selected === value;
    },

    oneOffAmount(): number | null {
      return this.selected === "custom" ? parseCustomEuros(this.customInput) : this.selected;
    },

    // Keeps the amount Apple Pay / Google Pay will show equal to the one
    // selected here. An invalid custom amount leaves the last valid one, and
    // the page hides the wallet buttons until it is valid again.
    syncWalletAmount() {
      const euros = this.oneOffAmount();
      if (elements && euros !== null) {
        elements.update({ amount: eurosToCents(euros) });
      }
    },

    // --- Card and monthly: hosted Stripe Checkout ---------------------------

    async payOneOff() {
      if (this.isLocked()) return;
      const amount = this.oneOffAmount();
      if (amount === null) {
        this.errorMessage = errors.amount;
        return;
      }
      await this.openCheckout(() => createOneOffDonationCheckout(amount));
    },

    async payMonthly() {
      if (this.isLocked()) return;
      await this.openCheckout(() => createMonthlyDonationCheckout());
    },

    // One request per click: isSubmitting is set before the request and stays
    // set after a successful one, while the browser leaves for Stripe.
    async openCheckout(create: () => Promise<DonationCheckoutResponse>) {
      this.isSubmitting = true;
      this.errorMessage = "";
      try {
        const response = await create();
        if (!isCheckoutUrl(response?.url)) {
          throw new Error("Checkout URL missing or not https");
        }
        deps.navigate(response.url);
      } catch (error) {
        this.errorMessage = donationErrorMessage(error, errors);
        this.isSubmitting = false;
      }
    },

    // --- Wallets: Express Checkout Element ----------------------------------

    // Called by x-init on the wallet container once it is rendered. Stripe.js
    // is loaded only here, i.e. only on the donation page. Any failure just
    // leaves the wallets hidden; the card button does not depend on them.
    async mountWallets(target: HTMLElement) {
      if (walletsMounted) return;
      walletsMounted = true;
      if (!deps.publishableKey) return;

      const factory = await deps.loadStripe();
      if (!factory) return;

      try {
        stripe = factory(deps.publishableKey);
        elements = stripe.elements({
          mode: "payment",
          amount: eurosToCents(this.oneOffAmount() ?? DEFAULT_PRESET_EUR),
          currency: CURRENCY,
          locale,
        });
        const express = elements.create("expressCheckout", EXPRESS_CHECKOUT_OPTIONS);
        // basil reports the buttons that can show with `ready` (undefined
        // when none). Only Apple Pay / Google Pay count: the rest are off.
        express.on("ready", (event) => {
          const methods = event.availablePaymentMethods;
          this.walletsAvailable = Boolean(methods?.applePay || methods?.googlePay);
        });
        express.on("click", (event) => this.onWalletClick(event));
        express.on("confirm", (event) => {
          void this.onWalletConfirm(event);
        });
        express.on("cancel", () => this.onWalletCancel());
        express.mount(target);
      } catch (error) {
        console.error("Express Checkout could not start:", error);
        stripe = null;
        elements = null;
        this.walletsAvailable = false;
      }
    },

    // The wallet sheet opens only after resolve(), which Stripe requires
    // within 1 second, so everything here is synchronous. The amount is set
    // on Elements right before, and kept for the PaymentIntent.
    onWalletClick(event: ExpressClickEvent) {
      if (this.isLocked() || !elements) return;
      const euros = this.oneOffAmount();
      if (euros === null) {
        this.errorMessage = errors.amount;
        return;
      }
      elements.update({ amount: eurosToCents(euros) });
      walletAttemptEuros = euros;
      this.errorMessage = "";
      // Locks the amount and the card buttons while the sheet is open.
      this.isSubmitting = true;
      event.resolve();
    },

    async onWalletConfirm(event: ExpressConfirmEvent) {
      if (walletConfirming || walletAttemptEuros === null || !stripe || !elements) return;
      walletConfirming = true;
      const euros = walletAttemptEuros;

      const fail = (error: unknown, closeSheet: boolean) => {
        if (closeSheet) event.paymentFailed({ reason: "fail" });
        this.errorMessage = donationErrorMessage(error, errors);
        this.isSubmitting = false;
        resetWalletAttempt();
      };

      // The receipt goes to the email confirmed in the wallet. Without one,
      // stop here, before any PaymentIntent exists: nothing is charged. The
      // address is passed on and kept nowhere (not on this object, not logged).
      const receiptEmail = event.billingDetails?.email?.trim();
      if (!receiptEmail) {
        event.paymentFailed({ reason: "fail" });
        this.errorMessage = errors.receiptEmail;
        this.isSubmitting = false;
        resetWalletAttempt();
        return;
      }

      // Before any PaymentIntent exists: a failure here charged nothing, so
      // the reader may simply try again.
      try {
        const { error: submitError } = await elements.submit();
        if (submitError) {
          fail(submitError, true);
          return;
        }
      } catch (error) {
        fail(error, true);
        return;
      }

      let clientSecret: string;
      try {
        ({ clientSecret } = await deps.createPaymentIntent(euros, receiptEmail));
      } catch (error) {
        fail(error, true);
        return;
      }

      // The PaymentIntent exists from here on. If the connection drops now
      // (the promise rejects, or Stripe reports it could not be reached),
      // the payment may have gone through: the sheet is not told it failed,
      // and the page does not offer to pay again.
      const outcomeUnknown = () => {
        this.paymentOutcomeUnknown = true;
        this.errorMessage = errors.outcomeUnknown;
        this.isSubmitting = false;
        resetWalletAttempt();
      };

      let result: Awaited<ReturnType<StripeClient["confirmPayment"]>>;
      try {
        result = await stripe.confirmPayment({
          elements,
          clientSecret,
          confirmParams: { return_url: thanksUrl },
          // Wallets confirm without a redirect; only a redirect-based method
          // would leave the page, straight to return_url.
          redirect: "if_required",
        });
      } catch {
        outcomeUnknown();
        return;
      }
      if (result.error) {
        if (isOutcomeUnknownError(result.error)) {
          outcomeUnknown();
        } else {
          // A definite failure (e.g. declined): nothing charged, may retry.
          fail(result.error, false);
        }
        return;
      }

      // Paid (or processing): the page stays locked while it leaves.
      deps.navigate(thanksUrl);
    },

    // Sheet dismissed. Unlocks the page only for an open wallet attempt that
    // has not started confirming: some browsers fire cancel even after
    // confirm, and a cancel must never unlock a card checkout in progress.
    onWalletCancel() {
      if (walletAttemptEuros === null || walletConfirming) return;
      resetWalletAttempt();
      this.isSubmitting = false;
    },
  };
};

// $lazy passes its second argument here: texts and paths for the page's language.
export default (initialState?: { errors?: DonateErrorText; locale?: string; thanksPath?: string }) =>
  createDonate(
    {
      navigate: (url) => window.location.assign(url),
      loadStripe: loadStripeJs,
      publishableKey: import.meta.env.PUBLIC_STRIPE_PUBLISHABLE_KEY,
      createPaymentIntent: createDonationPaymentIntent,
    },
    {
      errors: initialState?.errors ?? DONATE_TEXT[DEFAULT_LOCALE].errors,
      locale: initialState?.locale ?? DEFAULT_LOCALE,
      thanksUrl: new URL(initialState?.thanksPath ?? "/donate/thanks", window.location.origin).toString(),
    },
  );
