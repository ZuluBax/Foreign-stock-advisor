// "Max wait abroad" (owner 2026-11-15, up to 20 min). The server sends the best landing aim for each choice
// (prediction.aims, keyed "0".."20"; see landingAims in prediction-engine/src/accuracy.ts). The player's choice
// replaces prediction.aim here, once, so the item card, alerts, Best trips and the in-air check all follow it.
// Waiting longer finds stock more often but means standing abroad with cash (mugging risk): the player's call.

export const MAX_WAIT_CHOICES = Object.freeze([0, 5, 10, 15, 20]);

/** The prediction with the aim for maxWaitMin; unchanged for 0, an unknown choice, or an older server without aims. */
export function withWaitAim(prediction, maxWaitMin) {
  const w = Number(maxWaitMin);
  if (!prediction || !w || !MAX_WAIT_CHOICES.includes(w)) return prediction;
  const aim = prediction.aims?.[String(w)];
  return aim ? { ...prediction, aim } : prediction;
}
