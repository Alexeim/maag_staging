// Loads Stripe.js on demand, only where a payment form is shown (/donate).
// Stripe requires the script to come from js.stripe.com (not bundled), so it
// is injected here instead of using an npm loader. The version is pinned to
// `basil`: each versioned Stripe.js uses its own API version, and the backend
// is on 2025-08-27.basil.
//
// Only the small part of Stripe.js the donation page uses is typed below,
// checked against the basil-era types (@stripe/stripe-js 7.10.0, the major
// version that loads js.stripe.com/basil).

export const STRIPE_JS_URL = "https://js.stripe.com/basil/stripe.js";
const LOAD_TIMEOUT_MS = 10_000;

export interface StripeError {
  // e.g. 'card_error' (a definite decline) or 'api_connection_error' (Stripe
  // could not be reached: whether the payment went through is unknown).
  type?: string;
  message?: string;
}

export interface ExpressClickEvent {
  resolve: (options?: Record<string, unknown>) => void;
}

export interface ExpressConfirmEvent {
  paymentFailed: (payload?: { reason?: string; message?: string }) => void;
  // basil: BillingDetails = { name; email?; phone?; address }. email is
  // collected only with emailRequired, and is optional even then.
  billingDetails?: { email?: string };
}

// basil: which buttons can show arrives with `ready` (there is no
// availablepaymentmethodschange event in this version); undefined when none.
export interface ExpressReadyEvent {
  availablePaymentMethods?: Partial<
    Record<"amazonPay" | "applePay" | "googlePay" | "link" | "paypal" | "klarna", boolean>
  >;
}

export interface ExpressCheckoutElement {
  mount: (target: HTMLElement) => void;
  on(event: "click", handler: (event: ExpressClickEvent) => void): void;
  on(event: "confirm", handler: (event: ExpressConfirmEvent) => void): void;
  on(event: "cancel", handler: () => void): void;
  on(event: "ready", handler: (event: ExpressReadyEvent) => void): void;
}

export interface StripeElements {
  create: (type: "expressCheckout", options: Record<string, unknown>) => ExpressCheckoutElement;
  update: (options: { amount: number }) => unknown;
  submit: () => Promise<{ error?: StripeError }>;
}

export interface StripeClient {
  elements: (options: {
    mode: "payment";
    amount: number;
    currency: string;
    locale?: string;
  }) => StripeElements;
  confirmPayment: (options: {
    elements: StripeElements;
    clientSecret: string;
    confirmParams: { return_url: string };
    redirect: "if_required";
  }) => Promise<{ error?: StripeError; paymentIntent?: { status: string } }>;
}

export type StripeFactory = (publishableKey: string) => StripeClient;

declare global {
  interface Window {
    Stripe?: StripeFactory;
  }
}

let loading: Promise<StripeFactory | null> | null = null;

// Resolves to window.Stripe, or null if the script could not load (blocked,
// offline, timeout). Never rejects: the card button must keep working.
export const loadStripeJs = (): Promise<StripeFactory | null> => {
  if (window.Stripe) return Promise.resolve(window.Stripe);
  if (loading) return loading;

  loading = new Promise<StripeFactory | null>((resolve) => {
    const script = document.createElement("script");
    const timer = window.setTimeout(() => resolve(null), LOAD_TIMEOUT_MS);
    const finish = (value: StripeFactory | null) => {
      window.clearTimeout(timer);
      resolve(value);
    };
    script.src = STRIPE_JS_URL;
    script.async = true;
    script.addEventListener("load", () => finish(window.Stripe ?? null));
    script.addEventListener("error", () => finish(null));
    document.head.appendChild(script);
  }).then((stripe) => {
    // A failed attempt may be retried on the next page view.
    if (!stripe) loading = null;
    return stripe;
  });

  return loading;
};
