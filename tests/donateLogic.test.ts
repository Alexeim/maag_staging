import { beforeEach, describe, expect, it, vi } from "vitest";

// The API module is replaced: these tests check when the page calls the API
// and where it sends the reader, not how the server answers.
vi.mock("@/lib/api/donations", () => ({
  createOneOffDonationCheckout: vi.fn(),
  createMonthlyDonationCheckout: vi.fn(),
}));

import { ApiError } from "@/lib/api/api";
import {
  createMonthlyDonationCheckout,
  createOneOffDonationCheckout,
} from "@/lib/api/donations";
import createDonateDefault, {
  createDonate,
  donationErrorMessage,
  parseCustomEuros,
} from "@/components/donate/donateLogic";
import { DONATE_TEXT, type DonateErrorText } from "@/lib/i18n/donate";

const ERRORS = DONATE_TEXT.ru.errors;

const oneOffMock = vi.mocked(createOneOffDonationCheckout);
const monthlyMock = vi.mocked(createMonthlyDonationCheckout);
const CHECKOUT_URL = "https://checkout.stripe.com/c/pay/cs_test_fake";

const setup = () => {
  const navigate = vi.fn();
  return { donate: createDonate(navigate, ERRORS), navigate };
};

beforeEach(() => {
  oneOffMock.mockReset();
  monthlyMock.mockReset();
  oneOffMock.mockResolvedValue({ url: CHECKOUT_URL });
  monthlyMock.mockResolvedValue({ url: CHECKOUT_URL });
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

describe("one-off donation", () => {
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

describe("monthly donation", () => {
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

describe("errors", () => {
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

describe("texts from the page", () => {
  it("uses the errors passed through $lazy('donate', { errors })", async () => {
    const custom: DonateErrorText = {
      amount: "amount-text",
      tooManyRequests: "429-text",
      offline: "offline-text",
      generic: "generic-text",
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
