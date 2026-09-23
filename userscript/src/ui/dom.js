/** Tiny element builder. Children are always text nodes or elements — never parsed HTML. */
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export const fmtMoney = (n) => (Number.isFinite(n) ? `$${Math.round(n).toLocaleString('en-US')}` : '–');
export const fmtQty = (n) => (Number.isFinite(n) ? n.toLocaleString('en-US') : '–');
