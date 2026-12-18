// Torn's scripting rules allow a script to read a page only while the player has manually loaded it and
// is actively viewing it. A script must not extract data from an unfocused page to send elsewhere or to
// raise alerts, and breaking the rule is a game ban. So the page reader asks this first.
//
// Visible means this tab is the one in front. Focus means this browser window is the one being used
// (a visible tab in a window on another monitor is not being viewed). The Torn PDA phone app reports
// focus unreliably, so there only visibility counts (pass requireFocus: false).
export function isViewing(doc, { requireFocus = true } = {}) {
  if (doc.visibilityState !== 'visible') return false;
  if (!requireFocus || typeof doc.hasFocus !== 'function') return true;
  return doc.hasFocus();
}
