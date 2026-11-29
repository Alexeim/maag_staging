// Email for the Stripe receipt of a one-off wallet donation (Apple Pay /
// Google Pay), confirmed in the wallet sheet and sent by the frontend.
//
// Optional on purpose: a tab still running the previous frontend sends only
// { amount }, and that request must keep working (no receipt then).
// Used only as receipt_email on the PaymentIntent: never stored in Firestore,
// never put in metadata, never logged.

export const RECEIPT_EMAIL_MAX_LENGTH = 254;

// A deliberately simple shape check (something@domain.tld, no spaces): the
// wallet has already confirmed the address; this only refuses garbage before
// Stripe is called. Stripe validates it again.
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type ReceiptEmailResult = { ok: true; email?: string } | { ok: false };

export const parseReceiptEmail = (value: unknown): ReceiptEmailResult => {
  if (value === undefined) return { ok: true };
  if (typeof value !== 'string') return { ok: false };
  const email = value.trim();
  if (!email || email.length > RECEIPT_EMAIL_MAX_LENGTH || !EMAIL_SHAPE.test(email)) {
    return { ok: false };
  }
  return { ok: true, email };
};
