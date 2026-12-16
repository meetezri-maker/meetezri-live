/**
 * Ezri's optional structured emotional delivery for one spoken sentence,
 * carried inside `avatar_data` as `delivery: { intent, intensity }`.
 *
 * The intent is how the COMPANION should deliver the sentence — not the user's
 * emotional state and not the sentence's sentiment. Ezri's `sentiment` object is
 * separate and unchanged.
 *
 * This is the single place the field is validated. Anything that does not pass
 * is treated as absent, so the avatar falls back to its existing selection; a
 * malformed field can never interrupt speech or animation.
 */

export const EZRI_DELIVERY_INTENTS = [
  "neutral",
  "warm",
  "happy",
  "excited",
  "empathy",
  "sad",
  "thoughtful",
] as const;

export type EzriDeliveryIntent = (typeof EZRI_DELIVERY_INTENTS)[number];

export type EzriDelivery = {
  intent: EzriDeliveryIntent;
  /** 0–1. */
  intensity: number;
};

/** Used when Ezri sends an intent without an intensity. */
export const EZRI_DELIVERY_DEFAULT_INTENSITY = 0.5;

const INTENTS: ReadonlySet<string> = new Set(EZRI_DELIVERY_INTENTS);

/**
 * Returns a validated delivery, or `null` when the value is missing or invalid.
 *
 * - `intent` must be one of the seven supported intents (exact, lower case).
 * - `intensity` omitted → 0.5. Present → must be a finite number (no numeric
 *   strings, no `null`), clamped to 0–1; 0 is kept.
 * - Any other shape (null, arrays, primitives, unknown intent, bad intensity)
 *   → `null`.
 */
export function parseEzriDelivery(raw: unknown): EzriDelivery | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const intent = record.intent;
  if (typeof intent !== "string" || !INTENTS.has(intent)) return null;
  if (!("intensity" in record) || record.intensity === undefined) {
    return { intent: intent as EzriDeliveryIntent, intensity: EZRI_DELIVERY_DEFAULT_INTENSITY };
  }
  const intensity = record.intensity;
  if (typeof intensity !== "number" || !Number.isFinite(intensity)) return null;
  return { intent: intent as EzriDeliveryIntent, intensity: Math.min(1, Math.max(0, intensity)) };
}
