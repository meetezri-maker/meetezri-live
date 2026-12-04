/**
 * STAGE 2, STEP 4d — DEV-ONLY A/B switch for the Hyper3D expression speech guard.
 *
 * The DEV expression review page sets this to compare the guarded and the
 * pre-guard path on identical assets and speech. Production never sets it, and
 * the orchestrator reads it behind a leading `DEV` term, so `vite build` folds
 * the read away: no production frame can reach the unguarded path.
 */
export const hyper3dExpressionGuardReviewAvailable = import.meta.env.DEV === true;

let guardOffForReview = false;

export function setHyper3dExpressionGuardReviewOff(off: boolean): void {
  if (!hyper3dExpressionGuardReviewAvailable) return;
  guardOffForReview = off;
}

export function isHyper3dExpressionGuardReviewOff(): boolean {
  return hyper3dExpressionGuardReviewAvailable && guardOffForReview;
}
