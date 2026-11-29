// One-off donation amount rule, shared by every donation route.
// The amount is whole euros, 1..1000. Presets (5 / 10 / 100) are only UI
// values: the backend enforces this rule and nothing else.

export const DONATION_MIN_EUR = 1;
export const DONATION_MAX_EUR = 1000;
export const DONATION_CURRENCY = 'eur';

// Returns the amount in euros, or null when the value breaks the rule.
// Only a JSON number is accepted: "10" (a string), 10.5, NaN or Infinity are
// refused rather than coerced, so there is exactly one way to send an amount.
export const parseDonationAmountEuros = (value: unknown): number | null => {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    return null;
  }
  if (value < DONATION_MIN_EUR || value > DONATION_MAX_EUR) {
    return null;
  }
  return value;
};

// Stripe charges in the smallest currency unit.
export const eurosToCents = (euros: number): number => euros * 100;
