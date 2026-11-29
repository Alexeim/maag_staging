import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setAuthTokenProvider } from "@/lib/api/api";
import {
  createDonationPaymentIntent,
  createMonthlyDonationCheckout,
  createOneOffDonationCheckout,
} from "@/lib/api/donations";
import { PUBLIC_API_BASE_URL } from "@/lib/utils/constants";

// fetch is replaced: these tests check what the page sends to the API.
const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(
    new Response(JSON.stringify({ url: "https://checkout.stripe.com/c/pay/cs_test_fake" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  );
  vi.stubGlobal("fetch", fetchMock);
  setAuthTokenProvider(() => undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  setAuthTokenProvider(() => undefined);
});

const sent = () => {
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  return { url, init, headers: init.headers as Record<string, string> };
};

it("one-off: POSTs the amount to /stripe/donations/checkout, no token when signed out", async () => {
  const result = await createOneOffDonationCheckout(10);

  const { url, init, headers } = sent();
  expect(url).toBe(new URL("/stripe/donations/checkout", PUBLIC_API_BASE_URL).toString());
  expect(init.method).toBe("POST");
  expect(JSON.parse(init.body as string)).toEqual({ amount: 10 });
  expect(headers).not.toHaveProperty("Authorization");
  expect(result).toEqual({ url: "https://checkout.stripe.com/c/pay/cs_test_fake" });
});

it("monthly: POSTs with no body to /stripe/donations/monthly-checkout", async () => {
  await createMonthlyDonationCheckout();

  const { url, init } = sent();
  expect(url).toBe(new URL("/stripe/donations/monthly-checkout", PUBLIC_API_BASE_URL).toString());
  expect(init.method).toBe("POST");
  expect(init.body).toBeUndefined();
});

it("signed in: the Firebase ID token goes along as Bearer", async () => {
  setAuthTokenProvider(() => "fake-id-token");

  await createOneOffDonationCheckout(5);

  expect(sent().headers.Authorization).toBe("Bearer fake-id-token");
});

it("an API error surfaces as ApiError with the HTTP status", async () => {
  fetchMock.mockResolvedValue(
    new Response(JSON.stringify({ error: "Too many requests" }), {
      status: 429,
      headers: { "content-type": "application/json" },
    }),
  );

  await expect(createMonthlyDonationCheckout()).rejects.toMatchObject({ name: "ApiError", status: 429 });
});

it("wallet: POSTs the amount to /stripe/donations/payment-intent", async () => {
  fetchMock.mockResolvedValue(
    new Response(JSON.stringify({ clientSecret: "pi_fake_secret_x" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  );

  const result = await createDonationPaymentIntent(37, "donor@example.test");

  const { url, init } = sent();
  expect(url).toBe(new URL("/stripe/donations/payment-intent", PUBLIC_API_BASE_URL).toString());
  expect(init.method).toBe("POST");
  expect(JSON.parse(init.body as string)).toEqual({ amount: 37, receiptEmail: "donor@example.test" });
  expect(result).toEqual({ clientSecret: "pi_fake_secret_x" });
});

it("wallet: without an email the body is just { amount }, as the old frontend sent it", async () => {
  fetchMock.mockResolvedValue(
    new Response(JSON.stringify({ clientSecret: "pi_fake_secret_x" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  );

  await createDonationPaymentIntent(1);

  expect(JSON.parse(sent().init.body as string)).toEqual({ amount: 1 });
});
