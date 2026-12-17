/**
 * DOM focus helpers shared by overlays.
 *
 * Tab containment must use the real tab order: elements with `tabIndex < 0`
 * (including roving radio options and hidden menu items) are not tab stops,
 * and hidden/inert/disabled elements must be excluded even when they match a
 * CSS selector.
 */
export function isVisibleElement(element: Element | null | undefined): element is HTMLElement {
  if (!(element instanceof HTMLElement)) return false;
  if (element.closest('[inert]')) return false;
  if (element.getClientRects().length === 0) return false;
  const style = getComputedStyle(element);
  return style.display !== 'none' && style.visibility !== 'hidden';
}

export function isTabbableElement(element: HTMLElement): boolean {
  if (element.tabIndex < 0) return false;
  if (
    'disabled' in element &&
    typeof (element as HTMLButtonElement).disabled === 'boolean' &&
    (element as HTMLButtonElement).disabled
  ) {
    return false;
  }
  if (element.hasAttribute('disabled')) return false;
  return isVisibleElement(element);
}

export function getTabbableElements(root: HTMLElement): HTMLElement[] {
  const selector = 'a[href], button, input, select, textarea, summary, [tabindex]';
  return Array.from(root.querySelectorAll<HTMLElement>(selector)).filter(isTabbableElement);
}
