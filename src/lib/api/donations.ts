// Donation checkouts (server/src/controllers/stripeController.ts). Both return
// the URL of a hosted Stripe Checkout page; the card number is typed there,
// never on our site. No sign-in needed: request() adds the Firebase ID token
// on its own when the reader is signed in (alpine-entrypoint.ts registers the
// provider), and the server takes the uid only from that token.
import { request } from "@/lib/api/api";

export interface DonationCheckoutResponse {
  url: string;
}

// One-off: a whole number of euros, 1..1000 (the server enforces the rule).
export const createOneOffDonationCheckout = (amountEuros: number) =>
  request<DonationCheckoutResponse>("/stripe/donations/checkout", {
    method: "POST",
    body: { amount: amountEuros },
  });

export interface DonationPaymentIntentResponse {
  clientSecret: string;
}

// One-off through a wallet (Apple Pay / Google Pay) in our page: the server
// creates a PaymentIntent for the amount and returns only its client secret,
// which Stripe.js confirms. Called once per wallet confirmation.
// receiptEmail: the address confirmed in the wallet, used by Stripe only to
// email the receipt.
export const createDonationPaymentIntent = (amountEuros: number, receiptEmail?: string) =>
  request<DonationPaymentIntentResponse>("/stripe/donations/payment-intent", {
    method: "POST",
    body: receiptEmail === undefined ? { amount: amountEuros } : { amount: amountEuros, receiptEmail },
  });

// Monthly: the fixed 9 EUR price is chosen by the server; no body is needed.
export const createMonthlyDonationCheckout = () =>
  request<DonationCheckoutResponse>("/stripe/donations/monthly-checkout", {
    method: "POST",
  });
