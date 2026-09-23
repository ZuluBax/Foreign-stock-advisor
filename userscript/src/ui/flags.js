// Real flag images (Windows can't draw flag emojis and shows "JP", "GB"...).
// The SVGs are our own bundled static strings (see scripts/gen-flags.mjs), never network data.

import { FLAG_SVGS } from './flags.generated.js';

const parsed = new Map();

/** A fresh <svg> element for a destination id, or null if we have no image for it. */
export function flagEl(destinationId, size = 16) {
  const src = FLAG_SVGS[destinationId];
  if (!src) return null;
  if (!parsed.has(destinationId)) {
    parsed.set(destinationId, new DOMParser().parseFromString(src, 'image/svg+xml').documentElement);
  }
  const svg = document.importNode(parsed.get(destinationId), true);
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.classList.add('flag');
  return svg;
}
