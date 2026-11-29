// The optional receipt email rule for wallet donations.
import { expect, test } from 'vitest';
import { parseReceiptEmail } from '../src/utils/receiptEmail';

test('absent (old frontend) is fine and means no receipt', () => {
  expect(parseReceiptEmail(undefined)).toEqual({ ok: true });
});

test.each([
  ['donor@example.fr', 'donor@example.fr'],
  ['  Donor.Name+maag@sub.example.co.uk ', 'Donor.Name+maag@sub.example.co.uk'],
])('accepts %j', (input, email) => {
  expect(parseReceiptEmail(input)).toEqual({ ok: true, email });
});

test.each(['', '   ', 'donor', 'donor@', '@example.fr', 'donor@localhost', 'a b@c.fr', null, 42, {}, `${'a'.repeat(250)}@x.fr`])(
  'refuses %j',
  (input) => {
    expect(parseReceiptEmail(input)).toEqual({ ok: false });
  },
);
