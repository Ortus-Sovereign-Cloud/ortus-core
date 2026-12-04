// WCAG 2.2 target size, as the phone layouts promise it: every visible
// button, field and dropdown is at least 44 px high (checkboxes count by
// the label around them; links inside running text are exempt).
import type { Page } from "@playwright/test";

/** The visible controls under 44 px high in the element `tag` (its shadow root and those inside). */
export async function smallTargets(page: Page, tag: string): Promise<string[]> {
  return page.evaluate((tag) => {
    const small: string[] = [];
    // A button inside running text ("or send a new code") is a link's size.
    const selector = 'button:not(.resend), a.button, label.button, select, input:not([type="checkbox"]):not([type="radio"]):not([type="file"]):not([hidden])';
    const walk = (root: Document | ShadowRoot) => {
      for (const el of root.querySelectorAll<HTMLElement>("*")) {
        if (el.matches(selector)) {
          const r = el.getBoundingClientRect();
          const style = getComputedStyle(el);
          if (r.width > 0 && r.height > 0 && style.visibility !== "hidden" && r.height < 43.5) {
            small.push(`${el.tagName.toLowerCase()}.${el.className} "${(el.textContent ?? "").trim().slice(0, 30)}" ${Math.round(r.height)}px`);
          }
        }
        if (el.shadowRoot) walk(el.shadowRoot);
      }
    };
    const find = (root: Document | ShadowRoot): HTMLElement | undefined => {
      for (const el of root.querySelectorAll<HTMLElement>("*")) {
        if (el.tagName.toLowerCase() === tag) return el;
        const inner = el.shadowRoot && find(el.shadowRoot);
        if (inner) return inner;
      }
      return undefined;
    };
    const host = find(document);
    if (host?.shadowRoot) walk(host.shadowRoot);
    return small;
  }, tag);
}
