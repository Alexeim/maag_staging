// The one-off donation amount rule: whole euros, 1..1000, a JSON number only.
import { expect, test } from 'vitest';
import { eurosToCents, parseDonationAmountEuros } from '../src/utils/donationAmount';

test.each([
  [1, 1],
  [5, 5],
  [100, 100],
  [1000, 1000],
])('accepts %s euros', (value, expected) => {
  expect(parseDonationAmountEuros(value)).toBe(expected);
});

test.each([
  ['zero', 0],
  ['a fraction', 0.5],
  ['euros with cents', 10.5],
  ['above the maximum', 1001],
  ['a negative amount', -5],
  ['a numeric string', '10'],
  ['an empty string', ''],
  ['missing', undefined],
  ['null', null],
  ['NaN', Number.NaN],
  ['Infinity', Number.POSITIVE_INFINITY],
  ['an object', { amount: 10 }],
])('refuses %s', (_label, value) => {
  expect(parseDonationAmountEuros(value)).toBeNull();
});

test('charges in cents', () => {
  expect(eurosToCents(1)).toBe(100);
  expect(eurosToCents(1000)).toBe(100_000);
});
