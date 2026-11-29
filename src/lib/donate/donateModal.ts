// The navbar "Поддержать" link and the donation modal (DonateModal.astro).
// Used only in .astro frontmatter (Navbar, Layout): nothing here reaches the
// client bundle except the strings rendered into the HTML.

export const DONATE_PATH = "/donate";
export const DONATE_MODAL_ID = "donate-modal";
// Dispatched by the link, listened to by DonateModal.astro on window.
export const OPEN_DONATE_MODAL_EVENT = "open-donate-modal";

// x-on:click for a link with href="/donate". A plain left click opens the
// modal instead of navigating, but only if this page has one (Layout leaves
// it out on /donate itself, and some layouts have none): otherwise the href
// works as usual. Ctrl / Cmd / Shift / Alt clicks and other buttons keep
// their normal behaviour (new tab, new window, download).
export const OPEN_DONATE_MODAL_ON_CLICK =
  "if ($event.button === 0 && !$event.metaKey && !$event.ctrlKey && !$event.shiftKey && !$event.altKey" +
  ` && document.getElementById('${DONATE_MODAL_ID}')) {` +
  ` $event.preventDefault(); $dispatch('${OPEN_DONATE_MODAL_EVENT}', { opener: $el }) }`;

// /donate and its sub-pages (/donate/thanks) render no modal: the form is
// already the page there.
export const isDonatePath = (pathname: string): boolean =>
  pathname === DONATE_PATH || pathname.startsWith(`${DONATE_PATH}/`);
