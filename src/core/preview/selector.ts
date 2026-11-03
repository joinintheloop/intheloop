/**
 * The CSS selector the stage builds for an element, as page-side JavaScript. One copy, shared by
 * the live preview's click-to-point (live.ts) and the phone's stage pictures (src/phone/stage),
 * so a point made on the phone names an element exactly the way a click on the Mac does.
 */
export const SELECTOR_FOR = `function selectorFor(el) {
  if (el.id) return '#' + CSS.escape(el.id);
  const parts = [];
  while (el && el.nodeType === 1 && el !== document.body && parts.length < 4) {
    let part = el.tagName.toLowerCase();
    const cls = [...el.classList].filter(c => !c.startsWith('__inloop')).slice(0, 2);
    if (cls.length) part += '.' + cls.map(c => CSS.escape(c)).join('.');
    else if (el.parentElement) {
      const same = [...el.parentElement.children].filter(c => c.tagName === el.tagName);
      if (same.length > 1) part += ':nth-of-type(' + (same.indexOf(el) + 1) + ')';
    }
    parts.unshift(part);
    if (el.id) break;
    el = el.parentElement;
  }
  return parts.join(' > ');
}`;
