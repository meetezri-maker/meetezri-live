/**
 * STAGE 2, STEP 4f — DEV-ONLY A/B switch for the warmth rounded-vowel cut.
 *
 * The DEV expression review page sets this to compare cut depths (off, 0.7,
 * 0.8, 0.9) on identical assets and speech. `null` is production (0.80).
 * Production never sets it, and the orchestrator reads it behind a leading
 * `DEV` term, so `vite build` folds the read away.
 */
export const hyper3dWarmthRoundingReviewAvailable = import.meta.env.DEV === true;

let cutOverride: number | null = null;

export function setHyper3dWarmthRoundingReviewCut(cut: number | null): void {
  if (!hyper3dWarmthRoundingReviewAvailable) return;
  cutOverride = cut === null || !Number.isFinite(cut) ? null : Math.min(1, Math.max(0, cut));
}

export function getHyper3dWarmthRoundingReviewCut(): number | null {
  return hyper3dWarmthRoundingReviewAvailable ? cutOverride : null;
}
