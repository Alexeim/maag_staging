// Logic for the donation page (/donate), loaded through $lazy('donate').
// The page renders its markup only after load (x-if="!isLazyLoading"), so
// nothing here is mirrored in the shared skeleton in lazyLoadPlugin.ts.
// No getters here: the lazy loader merges this object with Object.assign.
// Texts come from the page (src/lib/i18n/donate.ts) through
// $lazy('donate', { errors }), so the logic holds no language of its own.
import { ApiError } from "@/lib/api/api";
import {
  createMonthlyDonationCheckout,
  createOneOffDonationCheckout,
  type DonationCheckoutResponse,
} from "@/lib/api/donations";
import { DONATE_TEXT, type DonateErrorText } from "@/lib/i18n/donate";
import { DEFAULT_LOCALE } from "@/lib/i18n/locales";

export const DONATION_PRESETS_EUR = [5, 10, 100] as const;
export const DONATION_MIN_EUR = 1;
export const DONATION_MAX_EUR = 1000;
export const MONTHLY_DONATION_EUR = 9;

// Same rule as the server (server/src/utils/donationAmount.ts): whole euros,
// 1..1000. Checked here only to answer at once; the server decides.
export const parseCustomEuros = (input: string): number | null => {
  const trimmed = input.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const euros = Number(trimmed);
  return euros >= DONATION_MIN_EUR && euros <= DONATION_MAX_EUR ? euros : null;
};

// What the reader sees when opening the payment page failed.
export const donationErrorMessage = (error: unknown, errors: DonateErrorText): string => {
  if (error instanceof ApiError) {
    if (error.status === 429) return errors.tooManyRequests;
    if (error.status === 400) return errors.amount;
    if (error.status === 0) return errors.offline;
  }
  return errors.generic;
};

// Only an https address is followed: the API returns Stripe's hosted page.
const isCheckoutUrl = (url: unknown): url is string =>
  typeof url === "string" && url.startsWith("https://");

type Navigate = (url: string) => void;

// navigate is injected so tests can check the redirect without a browser.
export const createDonate = (navigate: Navigate, errors: DonateErrorText) => ({
  presets: [...DONATION_PRESETS_EUR] as number[],
  monthlyEuros: MONTHLY_DONATION_EUR,
  // A preset in euros, or "custom" when the reader types their own amount.
  selected: 10 as number | "custom",
  customInput: "",
  isSubmitting: false,
  errorMessage: "",

  init() {
    // Back from Stripe: the browser may restore this page from its
    // back/forward cache with isSubmitting still true and the buttons
    // disabled. A restored page gets pageshow with persisted = true.
    window.addEventListener("pageshow", (event) => {
      if (event.persisted) {
        this.isSubmitting = false;
      }
    });
  },

  selectPreset(euros: number) {
    this.selected = euros;
    this.errorMessage = "";
  },

  selectCustom() {
    this.selected = "custom";
    this.errorMessage = "";
  },

  isSelected(value: number | "custom") {
    return this.selected === value;
  },

  oneOffAmount(): number | null {
    return this.selected === "custom" ? parseCustomEuros(this.customInput) : this.selected;
  },

  async payOneOff() {
    if (this.isSubmitting) return;
    const amount = this.oneOffAmount();
    if (amount === null) {
      this.errorMessage = errors.amount;
      return;
    }
    await this.openCheckout(() => createOneOffDonationCheckout(amount));
  },

  async payMonthly() {
    if (this.isSubmitting) return;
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
      navigate(response.url);
    } catch (error) {
      this.errorMessage = donationErrorMessage(error, errors);
      this.isSubmitting = false;
    }
  },
});

// $lazy passes its second argument here: { errors } for the page's language.
export default (initialState?: { errors?: DonateErrorText }) =>
  createDonate(
    (url) => window.location.assign(url),
    initialState?.errors ?? DONATE_TEXT[DEFAULT_LOCALE].errors,
  );
