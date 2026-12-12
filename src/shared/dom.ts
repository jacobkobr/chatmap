// first descendant whose width is meaningfully narrower (>=8%) and still holds
// effectively all of the text — the visible bubble inside a full-width
// wrapper, or a short reply's prose sized to its text. long full-width
// content has no match and the element itself is returned.
export function findBubble(el: HTMLElement): HTMLElement {
  const outerWidth = el.offsetWidth;
  const text = el.textContent || "";
  if (!text || outerWidth === 0) return el;
  const tightCap = outerWidth * 0.92;
  for (const child of Array.from(el.querySelectorAll("*"))) {
    if (!(child instanceof HTMLElement)) continue;
    const w = child.offsetWidth;
    if (w <= 0 || w >= tightCap) continue;
    if ((child.textContent || "").length < text.length * 0.9) continue;
    return child;
  }
  return el;
}

export function isScrollable(el: HTMLElement): boolean {
  const s = getComputedStyle(el);
  return (
    (s.overflowY === "auto" || s.overflowY === "scroll") &&
    el.scrollHeight > el.clientHeight + 4
  );
}

// closest ancestor that actually scrolls
export function scrollableAncestor(el: Element | null): HTMLElement | null {
  let node = el?.parentElement ?? null;
  while (node && node !== document.body) {
    if (isScrollable(node)) return node;
    node = node.parentElement;
  }
  return null;
}

export function cssEscape(value: string): string {
  return value.replace(/["\\]/g, "\\$&");
}
