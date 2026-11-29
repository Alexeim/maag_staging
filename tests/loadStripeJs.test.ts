import { afterEach, beforeEach, expect, it, vi } from "vitest";

// A minimal window/document: the loader only appends a <script> and listens
// for its load / error events.
type Listener = () => void;
const scripts: { src: string; async: boolean; listeners: Record<string, Listener> }[] = [];

beforeEach(() => {
  scripts.length = 0;
  vi.resetModules();
  vi.useFakeTimers();
  vi.stubGlobal("window", {
    Stripe: undefined,
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
    clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
  });
  vi.stubGlobal("document", {
    createElement: () => {
      const script = {
        src: "",
        async: false,
        listeners: {} as Record<string, Listener>,
        addEventListener(name: string, fn: Listener) {
          this.listeners[name] = fn;
        },
      };
      scripts.push(script);
      return script;
    },
    head: { appendChild: () => undefined },
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const load = async () => (await import("@/lib/stripe/loadStripeJs")).loadStripeJs;

it("injects the versioned basil script once and resolves to window.Stripe", async () => {
  const loadStripeJs = await load();
  const first = loadStripeJs();
  const second = loadStripeJs();

  expect(scripts).toHaveLength(1);
  expect(scripts[0].src).toBe("https://js.stripe.com/basil/stripe.js");
  expect(scripts[0].async).toBe(true);

  const factory = vi.fn();
  (window as { Stripe?: unknown }).Stripe = factory;
  scripts[0].listeners.load();

  expect(await first).toBe(factory);
  expect(await second).toBe(factory);
});

it("resolves to null when the script fails, and a later call tries again", async () => {
  const loadStripeJs = await load();
  const attempt = loadStripeJs();
  scripts[0].listeners.error();

  expect(await attempt).toBeNull();
  void loadStripeJs();
  expect(scripts).toHaveLength(2);
});

it("resolves to null after the timeout if the script never answers", async () => {
  const loadStripeJs = await load();
  const attempt = loadStripeJs();

  vi.advanceTimersByTime(10_000);

  expect(await attempt).toBeNull();
});
