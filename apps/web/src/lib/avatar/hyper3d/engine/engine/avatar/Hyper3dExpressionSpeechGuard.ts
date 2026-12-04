import type { BlendshapePose } from "../../types/facialAnimation";

/**
 * ─────────────────────────────────────────────────────────────────────────────
 * STAGE 2, STEP 4d — HYPER3D EXPRESSION SPEECH GUARD.
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * WHY IT EXISTS. `EmotionBlender`'s `protectLipsync` and the facial-cue
 * suppression in `AvatarController` both key off the channels the COORDINATED
 * speech-deformation layer owns. `hyper3d-usc` runs the male speech profile,
 * which is disabled, so that set is `undefined` on this model and neither
 * protection ever engaged. Measured through the production frame (Step 4c):
 * `surprised` at 1.0 put `jawOpen` 0.056 under every bilabial and dropped
 * Romy's corpus closure from 28/50 to 4/50; `happy` at 1.0 removed ~98 % of
 * rounded-vowel narrowing; `full_smile` toggled against the mixer's closure cap
 * at 0.14 per frame.
 *
 * WHAT IT DOES. While speech is articulating it attenuates ONLY the emotion and
 * facial-cue CONTRIBUTIONS on the channels below, before the mixer. It never
 * touches the lip-sync pose, the idle/presence layer, the warmth layer or any
 * value written after the mixer, so every speech-generated value — and every
 * production path that runs today — is untouched. It is not a cap and not a
 * zero of the channel: the speech pose keeps the channel; only the competing
 * expression share is withdrawn.
 *
 * WHY IT IS SMOOTH. The share is scaled by `1 - weight`, and `weight` is a
 * one-pole follower rather than a switch, so engaging and releasing are ramps.
 * The mixer's own follower then smooths the result again. The engage target
 * looks AHEAD to the next label, so a bilabial that starts after an unlabeled
 * gap is already protected at its onset instead of 60 ms into it.
 *
 * WHAT IT DELIBERATELY LEAVES ALONE. Brows, lids (`eyeBlink*`, `eyeSquint*`,
 * `eyeWide*`) and gaze, none of which moves the lip margins, so an emotion
 * still reads on the eyes throughout speech. Cheek and nose were left alone in
 * the first pass and then MEASURED to reach the lips through the production
 * frame — see the list below — so they are protected too.
 *
 * FIRST FRAME. After a reset there is no previous output to be continuous
 * with, so the first step lands on its target directly: an expression that is
 * already authored at playback start is protected from frame 0 rather than
 * leaking through the attack.
 */

/**
 * Every channel the Hyper3D lip-sync articulates with, plus the shared mouth
 * shapes measured to fight it. Actual ARKit names on all eight faces.
 */
export const HYPER3D_EXPRESSION_PROTECTED_CHANNELS: readonly string[] = Object.freeze([
  // jaw
  "jawOpen",
  "jawForward",
  "jawLeft",
  "jawRight",
  // closure and lip shape
  "mouthClose",
  "mouthFunnel",
  "mouthPucker",
  "mouthRollUpper",
  "mouthRollLower",
  "mouthUpperUpLeft",
  "mouthUpperUpRight",
  "mouthLowerDownLeft",
  "mouthLowerDownRight",
  "mouthShrugUpper",
  "mouthShrugLower",
  "mouthPressLeft",
  "mouthPressRight",
  "mouthStretchLeft",
  "mouthStretchRight",
  // shared corner shapes, demonstrated to interfere (Step 4c):
  //   smile  — rounding loss to ~98 %, closure-cap flicker 0.14/frame
  //   dimple — rides the smile corner pull
  //   frown  — rounding narrowing reduced ~35 % (cue `frown`)
  "mouthSmileLeft",
  "mouthSmileRight",
  "mouthDimpleLeft",
  "mouthDimpleRight",
  "mouthFrownLeft",
  "mouthFrownRight",
  /**
   * MID-FACE CHANNELS MEASURED TO REACH THE LIPS (Step 4d, all eight faces):
   *   cheekSquint — +0.07 mm bilabial aperture and -9..-17 % rounded narrowing
   *                 at the shipped `happy` / `cheek_raise` amplitudes; enough to
   *                 tip every near-threshold P/B/M on five faces open
   *   cheekPuff   — -0.8 mm aperture, -0.9..-2.6 mm width at 0.5
   *   noseSneer   — +1.7 mm aperture (upper-lip lift) at 0.5
   * The production warmth and presence layers, which write cheekSquint after
   * the mixer, are not affected by this list.
   */
  "cheekSquintLeft",
  "cheekSquintRight",
  "cheekPuff",
  "noseSneerLeft",
  "noseSneerRight"
]);

const PROTECTED = new Set(HYPER3D_EXPRESSION_PROTECTED_CHANNELS);

export const isHyper3dExpressionProtectedChannel = (name: string) => PROTECTED.has(name);

/** Engage early enough that a label after an unlabeled gap is already covered. */
export const HYPER3D_EXPRESSION_GUARD_LEAD_SECONDS = 0.15;
/** Time constant while engaging. 0.15 s of lead reaches ~98 % by label onset. */
export const HYPER3D_EXPRESSION_GUARD_ATTACK_SECONDS = 0.04;
/** Time constant while releasing, so the expression returns as a ramp. */
export const HYPER3D_EXPRESSION_GUARD_RELEASE_SECONDS = 0.2;

/** One-pole follower on the guard weight. One instance per controller. */
export class Hyper3dExpressionSpeechGuard {
  private value = 0;
  private primed = false;

  reset(): void {
    this.value = 0;
    this.primed = false;
  }

  get weight(): number {
    return this.value;
  }

  step(engaged: boolean, deltaSeconds: number): number {
    const target = engaged ? 1 : 0;
    if (!this.primed) {
      this.primed = true;
      this.value = target;
      return this.value;
    }
    const tau = target > this.value ? HYPER3D_EXPRESSION_GUARD_ATTACK_SECONDS : HYPER3D_EXPRESSION_GUARD_RELEASE_SECONDS;
    const dt = Math.max(0, Math.min(0.1, Number.isFinite(deltaSeconds) ? deltaSeconds : 0));
    this.value += (target - this.value) * (1 - Math.exp(-dt / tau));
    if (this.value < 1e-5) this.value = 0;
    if (this.value > 1 - 1e-5) this.value = 1;
    return this.value;
  }
}

/**
 * Scales the protected share of an EXPRESSION pose in place by `1 - weight`.
 * Never adds a key; a weight of 0 leaves the pose byte-identical.
 */
export const attenuateProtectedExpression = (pose: BlendshapePose, weight: number): void => {
  if (weight <= 0) return;
  const keep = 1 - Math.min(1, weight);
  for (const name in pose) {
    if (!PROTECTED.has(name)) continue;
    const value = pose[name] * keep;
    if (value > 1e-6) pose[name] = value;
    else delete pose[name];
  }
};
