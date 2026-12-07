import type { BlendshapePose, HeadMotionPose, HeadRotationTarget } from "./engine/types/facialAnimation";
import { hyper3dGazeCalibration } from "./engine/mappings/avatars/hyper3dCalibration";
import { textualAffect } from "./engine/engine/avatar/upstream/threejs-talking-avatar/performanceIntent";
import { HYPER3D_SPEECH_MOUTH_CHANNELS } from "./hyper3dFrameOrchestrator";

/**
 * ─────────────────────────────────────────────────────────────────────────────
 * ROMY HUMAN-PRESENCE REVIEW — DEV-ONLY VARIANT "B". Experimental, reversible.
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * One post-process over the FINAL production frame (the pose handed to
 * `MorphTargetController.write` and the head motion handed to `BoneController`).
 * With no layer enabled — the default, and the only state production can reach,
 * because every entry point is behind `import.meta.env.DEV` — the engine factory
 * never calls it, so variant A is byte-for-byte the production frame.
 *
 * Three independently switchable layers, so a review can attribute any visible
 * difference to one of them:
 *
 *   eyes  resting lids, lid-follows-gaze, state-aware gaze (fixation shifts,
 *         thinking aversion, speaking look-aways), saccade-linked blinks.
 *   head  state posture (attentive tilt, thinking tilt), rare single listening
 *         nods, eye-head coordination on large gaze shifts, breath-coupled pitch.
 *   expr  coordinated warmth / empathy / thoughtfulness across brows, lids,
 *         cheeks and (only when NOT speaking) mouth corners, plus a relaxed
 *         attentive neutral.
 *
 * ARTICULATION SAFETY: while speaking, this layer never writes any channel in
 * `HYPER3D_SPEECH_MOUTH_CHANNELS` (nor mouthClose/Press/Roll/Funnel/Pucker), so
 * F/V, P/B/M seal, jaw closure, rounding and trailing quiet are the production
 * values. Mouth-corner affect is added only outside speech. The ONE exception is
 * `PRESENCE.speechSmileGain`: under warmth it scales mouthSmile by at most 1.4x
 * of what production already let through its guard, so guarded zeros stay zero.
 */
export const hyper3dPresenceReviewAvailable = import.meta.env.DEV === true;

export const HYPER3D_PRESENCE_LAYERS = ["eyes", "head", "expr"] as const;
export type Hyper3dPresenceLayer = (typeof HYPER3D_PRESENCE_LAYERS)[number];

let enabledLayers: ReadonlySet<Hyper3dPresenceLayer> = new Set();
/** True only on the DEV review page (which owns the frame, even for variant A). */
let reviewPage = false;

export function setHyper3dPresenceReviewLayers(layers: readonly Hyper3dPresenceLayer[]): void {
  if (!hyper3dPresenceReviewAvailable) return;
  enabledLayers = new Set(layers);
  reviewPage = true;
}

export function isHyper3dPresenceReviewPage(): boolean {
  return hyper3dPresenceReviewAvailable && reviewPage;
}

export function getHyper3dPresenceReviewLayers(): ReadonlySet<Hyper3dPresenceLayer> {
  return hyper3dPresenceReviewAvailable ? enabledLayers : new Set();
}

/**
 * Which tuning the enabled layers use. "b" is the first review variant, kept
 * unchanged as the comparison baseline; "b2" is the eye correction (relaxed but
 * alert). Only the eyelid-related values differ; head, gaze timing, brows,
 * cheeks and mouth are shared.
 */
export type Hyper3dPresenceVariant = "b" | "b2" | "b3";
let presenceVariant: Hyper3dPresenceVariant = "b";

export function setHyper3dPresenceReviewVariant(next: Hyper3dPresenceVariant): void {
  if (!hyper3dPresenceReviewAvailable) return;
  presenceVariant = next;
}

export function getHyper3dPresenceReviewVariant(): Hyper3dPresenceVariant {
  return presenceVariant;
}

export function isHyper3dPresenceReviewActive(): boolean {
  return hyper3dPresenceReviewAvailable && enabledLayers.size > 0;
}

// ───────────────────────────────────────────────────────────────── inputs
export type Hyper3dPresenceInput = {
  elapsedSeconds: number;
  deltaSeconds: number;
  isSpeaking: boolean;
  isListening: boolean;
  isThinking: boolean;
  /** Text of the sentence being spoken, if any (production sentence planner). */
  sentenceText: string | null;
  sentenceIndex: number | null;
  sentenceLocalTime: number;
};

export type Hyper3dPresenceTelemetry = {
  layers: string;
  state: string;
  affect: string;
  pose: Record<string, number>;
  head: HeadRotationTarget;
  neck: HeadRotationTarget;
  gazeYawDeg: number;
  gazePitchDeg: number;
};

const TELEMETRY_CHANNELS = [
  "eyeBlinkLeft", "eyeBlinkRight", "eyeWideLeft", "eyeWideRight", "eyeSquintLeft", "eyeSquintRight",
  "browInnerUp", "browDownLeft", "browDownRight", "browOuterUpLeft", "browOuterUpRight",
  "cheekSquintLeft", "cheekSquintRight", "mouthSmileLeft", "mouthSmileRight", "jawOpen", "mouthClose",
  "eyeLookUpLeft", "eyeLookDownLeft", "eyeLookInLeft", "eyeLookOutLeft",
] as const;

/** Channels this layer must never write while speech is on (articulation). */
const SPEECH_PROTECTED = new Set<string>([
  ...HYPER3D_SPEECH_MOUTH_CHANNELS,
  "mouthPressLeft", "mouthPressRight", "mouthRollLower", "mouthRollUpper", "mouthShrugLower",
  "mouthShrugUpper", "mouthFrownLeft", "mouthFrownRight", "mouthDimpleLeft", "mouthDimpleRight",
  "mouthLeft", "mouthRight",
]);

// ──────────────────────────────────────────────────────────────── helpers
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const clamp01 = (v: number) => clamp(v, 0, 1);
/** Frame-rate independent first-order approach. */
const approach = (current: number, target: number, tau: number, dt: number) =>
  tau <= 0 ? target : current + (target - current) * (1 - Math.exp(-dt / tau));
const smoothstep = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const H = hyper3dGazeCalibration.degreesPerUnitHorizontal; // 22.02 deg / unit
const V = hyper3dGazeCalibration.degreesPerUnitVertical; // 13.24 deg / unit

/** Real eyeball yaw/pitch (deg) currently encoded in the eyeLook channels. */
function readGaze(pose: BlendshapePose) {
  const r = (n: string) => pose[n] ?? 0;
  const left = (r("eyeLookOutLeft") + r("eyeLookInRight")) / 2;
  const right = (r("eyeLookInLeft") + r("eyeLookOutRight")) / 2;
  const up = (r("eyeLookUpLeft") + r("eyeLookUpRight")) / 2;
  const down = (r("eyeLookDownLeft") + r("eyeLookDownRight")) / 2;
  return { yaw: (left - right) * H, pitch: (up - down) * V };
}

/** Writes real-degree gaze back into the eyeLook channels (inverse of readGaze). */
function writeGaze(pose: BlendshapePose, yawDeg: number, pitchDeg: number) {
  const cap = hyper3dGazeCalibration.cap;
  const yaw = clamp(yawDeg, -hyper3dGazeCalibration.maxYawDegrees, hyper3dGazeCalibration.maxYawDegrees);
  const pitch = clamp(pitchDeg, -PRESENCE.gazeMaxDownDeg, PRESENCE.gazeMaxUpDeg);
  const h = Math.min(cap, Math.abs(yaw) / H);
  const v = Math.min(cap, Math.abs(pitch) / V);
  // Positive yaw = subject's left: left eye looks OUT, right eye looks IN.
  pose.eyeLookOutLeft = yaw > 0 ? h : 0;
  pose.eyeLookInRight = yaw > 0 ? h : 0;
  pose.eyeLookInLeft = yaw < 0 ? h : 0;
  pose.eyeLookOutRight = yaw < 0 ? h : 0;
  pose.eyeLookUpLeft = pitch > 0 ? v : 0;
  pose.eyeLookUpRight = pitch > 0 ? v : 0;
  pose.eyeLookDownLeft = pitch < 0 ? v : 0;
  pose.eyeLookDownRight = pitch < 0 ? v : 0;
}

/** Upstream blink shape: fast close, brief hold, slower open. 0..1. */
function blinkShape(t: number) {
  if (t < 0) return 0;
  if (t < 0.075) return smoothstep(0, 0.075, t);
  if (t < 0.11) return 1;
  if (t < 0.3) return 1 - smoothstep(0.11, 0.3, t);
  return 0;
}

// ─────────────────────────────────────────────────────────────── tuning
/**
 * Every number the B variant uses, in one place, so the A/B review can be
 * re-tuned without touching logic. Gaze in REAL eyeball degrees; head in the
 * HeadMotionPose units (radians, measured: see the review notes).
 */
export const PRESENCE = {
  // Resting upper lid (eyeBlink influence) by state. Production rest is 0.17.
  restLid: { listening: 0.25, thinking: 0.27, speaking: 0.23, post: 0.25 },
  // Lower-lid lift (eyeSquint) that relaxes the stare, by state.
  restLowerLid: { listening: 0.06, thinking: 0.12, speaking: 0.05, post: 0.06 },
  // Extra upper-lid per degree of downward gaze (lid follows eye), per deg up removed.
  lidPerDegDown: 0.035,
  lidPerDegUp: 0.02,
  gazeMaxUpDeg: 7,
  gazeMaxDownDeg: 9,
  // Saccade time constant (s) and head follow.
  saccadeTau: 0.035,
  headFollowTau: 0.42,
  /** Fraction of a gaze shift the head takes up (eyes counter-rotate the rest). */
  headFollowShare: 0.3,
  // Head posture offsets (degrees, converted to rig units below).
  posture: {
    listening: { pitch: 1.6, yaw: 0, roll: 2.2 },
    thinking: { pitch: -0.8, yaw: 0, roll: -0.6 },
    speaking: { pitch: 0, yaw: 0, roll: 0.8 },
    post: { pitch: 1.0, yaw: 0, roll: 1.6 },
  },
  postureTau: 0.9,
  nodDeg: 2.4,
  breathDeg: 0.22,
  breathHz: 0.23,
  exprTau: 0.45,
  /**
   * Warmth while speaking: scales the smile production ALREADY let through its
   * speech guard (warmth yield, bilabial yield, rounded-vowel cut). A frame the
   * guard drives to zero stays zero; no other mouth channel is touched.
   */
  speechSmileGain: 0.4,
  postSpeechHold: 2.2,
};

/**
 * B2 — TARGETED EYE CORRECTION. Measured cause of B's sleepy look: eyelid terms
 * that are each modest ACCUMULATE on the final pose —
 *   upper lid  rest 0.25-0.27 + expression lid (≤0.05) + lidPerDegDown on a
 *              downward gaze whose eyeLookDown morph ALREADY lowers the lid
 *              (9.48 mm at 1.0) → double-counted, sustained 0.36-0.42;
 *   lower lid  rest lift 0.06-0.12 PLUS expression eyeSquint added on top
 *              (thoughtful 0.28, warm 0.26) → 0.3-0.4 before calibration gain;
 *   post       the lingering affect kept ALL of that on the eyes for 2+ s.
 * B2 lowers each term, stops the double count, keeps brows/head/cheeks/mouth,
 * fades the eye share of an expression after speech, and caps the combined
 * non-blink narrowing with a soft (continuous) budget.
 */
export const PRESENCE_B2 = {
  ...PRESENCE,
  restLid: { listening: 0.2, thinking: 0.21, speaking: 0.2, post: 0.2 },
  restLowerLid: { listening: 0.04, thinking: 0.05, speaking: 0.03, post: 0.04 },
  /** eyeLookDown already carries the lid; only a trace is added on top. */
  lidPerDegDown: 0.01,
  lidPerDegUp: 0.012,
  /** Thinking aversion stays mostly up/aside; downward looks are shallower and shorter. */
  thinkingDownShare: 0.3,
  thinkingDownDeg: [-4, -2.5] as [number, number],
  /** Eye share of a lingering expression after speech (cheeks/mouth keep theirs). */
  postEyeExpressionShare: 0.35,
  postEyeTau: 0.6,
  /**
   * Soft budget on non-blink narrowing: upper lid + 0.6 x lower lid + 0.5 x the
   * lid travel eyeLookDown implies. Above `narrowingKnee` the excess is
   * compressed (not clipped) toward `narrowingMax`, so nothing snaps.
   */
  narrowingKnee: 0.3,
  narrowingMax: 0.38,
};

/**
 * B3 — ATTENTIVENESS AND THINKING. Built on B2 (lids, budget, warmth, empathy and
 * post-speech unchanged). Measured on B2, the remaining "dizzy / not attentive"
 * read came from gaze and head, not lid weights:
 *   - listening gaze was never centred: eye-to-eye fixations at +/-1.4 deg plus
 *     mouth glances at -2.2 deg every 0.7-2.2 s (in motion ~19% of frames);
 *   - the head's posture pitch (+1.6 deg chin-down) and nods moved the line of
 *     sight with no eye compensation, so gaze sat low on the listener;
 *   - gaze pointed down 22-35% of listening, and eyeLookDown lowers the lid;
 *   - head roll swung from -1.4 to +5.1 deg between states;
 *   - thinking ended on eye contact only 0-11% of the time.
 * Listening and thinking become behaviour (stable contact, brief purposeful
 * breaks, one sideways reflection), not facial expression.
 */
export const PRESENCE_B3 = {
  ...PRESENCE_B2,
  restLid: { ...PRESENCE_B2.restLid, thinking: 0.195 },
  restLowerLid: { ...PRESENCE_B2.restLowerLid, thinking: 0.03 },
  posture: {
    ...PRESENCE.posture,
    listening: { pitch: 1.0, yaw: 0, roll: 1.0 },
    thinking: { pitch: -0.3, yaw: 0, roll: 0 },
    speaking: { pitch: 0, yaw: 0, roll: 0.6 },
  },
  /** Listening: share of fixations ON the listener's eyes (the rest are +/- `fixationYawDeg`). */
  listeningContactShare: 0.72,
  fixationYawDeg: 0.6,
  listeningHold: [1.8, 3.6] as [number, number],
  listeningLookAwayChance: 0.1,
  listeningLookAwayHold: [0.4, 0.8] as [number, number],
  /** Head follows only real gaze shifts, never micro-fixations. */
  headFollowMinDeg: 3,
  thinkingHeadFollowShare: 0.4,
  /** Thinking: one sideways reflection, then back to the listener. */
  thinkingAvertYaw: [6, 9] as [number, number],
  thinkingAvertPitch: [0.5, 2.5] as [number, number],
  thinkingAvertHold: [0.8, 1.2] as [number, number],
  thinkingContactHold: [1.5, 2.5] as [number, number],
};

const DEG = Math.PI / 180;

type Affect = "neutral" | "warm" | "concerned" | "thoughtful" | "reflective";
type Phase = "listening" | "thinking" | "speaking" | "post";

/** Coordinated expression targets. `mouth` keys apply only outside speech. */
const EXPRESSIONS: Record<Affect, { face: BlendshapePose; mouth: BlendshapePose; head: HeadRotationTarget; lid: number }> = {
  neutral: {
    // Relaxed, attentive: a trace of inner brow lift and a soft lower lid.
    face: { browInnerUp: 0.05, cheekSquintLeft: 0.04, cheekSquintRight: 0.04 },
    mouth: { mouthSmileLeft: 0.07, mouthSmileRight: 0.07 },
    head: { pitch: 0, yaw: 0, roll: 0 },
    lid: 0,
  },
  warm: {
    // Duchenne: cheeks and lower lids lift with the smile, brows relax upward.
    face: {
      cheekSquintLeft: 0.42, cheekSquintRight: 0.42, eyeSquintLeft: 0.26, eyeSquintRight: 0.26,
      browInnerUp: 0.08, browOuterUpLeft: 0.12, browOuterUpRight: 0.12,
    },
    mouth: { mouthSmileLeft: 0.36, mouthSmileRight: 0.36, mouthDimpleLeft: 0.12, mouthDimpleRight: 0.12 },
    head: { pitch: -0.8, yaw: 0, roll: 2.2 },
    lid: 0.02,
  },
  concerned: {
    // Empathy: oblique brows (inner up + slight knit), softened lids, tilt in.
    face: {
      browInnerUp: 0.52, eyeSquintLeft: 0.1, eyeSquintRight: 0.1, cheekSquintLeft: 0.04, cheekSquintRight: 0.04,
    },
    mouth: { mouthPressLeft: 0.14, mouthPressRight: 0.14, mouthFrownLeft: 0.1, mouthFrownRight: 0.1, mouthSmileLeft: 0.05, mouthSmileRight: 0.05 },
    head: { pitch: 2.2, yaw: 0, roll: 3.2 },
    lid: 0.05,
  },
  thoughtful: {
    // Considering: asymmetric knit, narrowed lids, lips gently pressed to one side.
    face: {
      browDownLeft: 0.3, browDownRight: 0.1, browInnerUp: 0.16, eyeSquintLeft: 0.28, eyeSquintRight: 0.2,
    },
    mouth: { mouthPressLeft: 0.12, mouthPressRight: 0.12, mouthLeft: 0.1, mouthRollLower: 0.06 },
    head: { pitch: -0.6, yaw: 0, roll: -1.2 },
    lid: 0.04,
  },
  // B and B2 never select "reflective" (thinking uses "thoughtful" there).
  get reflective() {
    return this.thoughtful;
  },
};

/**
 * B2 expressions: identical brows, cheeks, mouth and head; less eye narrowing.
 * Thoughtfulness moves from the lids to the brows (stronger asymmetric knit and
 * inner lift), gaze and head.
 */
const EXPRESSIONS_B2: typeof EXPRESSIONS = {
  neutral: EXPRESSIONS.neutral,
  warm: {
    ...EXPRESSIONS.warm,
    face: { ...EXPRESSIONS.warm.face, eyeSquintLeft: 0.15, eyeSquintRight: 0.15 },
    lid: 0,
  },
  concerned: {
    ...EXPRESSIONS.concerned,
    face: { ...EXPRESSIONS.concerned.face, eyeSquintLeft: 0.05, eyeSquintRight: 0.05 },
    lid: 0.02,
  },
  thoughtful: {
    ...EXPRESSIONS.thoughtful,
    face: { browDownLeft: 0.36, browDownRight: 0.12, browInnerUp: 0.22, eyeSquintLeft: 0.1, eyeSquintRight: 0.06 },
    head: { pitch: -0.9, yaw: 0, roll: -1.5 },
    lid: 0,
  },
  get reflective() {
    return this.thoughtful;
  },
};

/**
 * B3 expressions: warmth and empathy are B2's, untouched. "reflective" is the
 * THINKING state — calm, nearly neutral; the gaze and head carry it. The
 * "thoughtful" SPEECH expression (questions) is B2's, softened: B2 overacted.
 */
export const EXPRESSIONS_B3: typeof EXPRESSIONS = {
  neutral: EXPRESSIONS_B2.neutral,
  warm: EXPRESSIONS_B2.warm,
  concerned: EXPRESSIONS_B2.concerned,
  thoughtful: {
    face: { browDownLeft: 0.2, browDownRight: 0.08, browInnerUp: 0.12, eyeSquintLeft: 0.06, eyeSquintRight: 0.04 },
    mouth: { mouthPressLeft: 0.08, mouthPressRight: 0.08, mouthLeft: 0.05 },
    head: { pitch: -0.5, yaw: 0, roll: -0.8 },
    lid: 0,
  },
  reflective: {
    face: { browDownLeft: 0.12, browDownRight: 0.06, browInnerUp: 0.1, eyeSquintLeft: 0.04, eyeSquintRight: 0.03 },
    mouth: { mouthSmileLeft: 0.04, mouthSmileRight: 0.04 },
    head: { pitch: 0, yaw: 0, roll: -0.6 },
    lid: 0,
  },
};

const EYE_CHANNELS = new Set(["eyeSquintLeft", "eyeSquintRight", "eyeBlinkLeft", "eyeBlinkRight"]);

function affectForText(text: string | null): Affect {
  if (!text) return "neutral";
  const a = textualAffect(text);
  if (a === "warm") return "warm";
  if (a === "concerned") return "concerned";
  if (a === "question") return "thoughtful";
  return "neutral";
}

// ─────────────────────────────────────────────────────────────── the layer
export class Hyper3dPresenceReviewLayer {
  private rand: () => number;
  private phase: Phase = "listening";
  private phaseTime = 0;
  private lastSpeakingAt = -1e9;
  // gaze
  private gazeTarget = { yaw: 0, pitch: 0 };
  private gaze = { yaw: 0, pitch: 0 };
  private nextGazeEventAt = 0;
  private gazeHoldUntil = 0;
  private lastSentenceIndex: number | null = null;
  // blink
  private blinkStart = -1;
  private lastBlinkAt = -1e9;
  // head
  private headOffset = { pitch: 0, yaw: 0, roll: 0 };
  private headGazeFollow = { yaw: 0, pitch: 0 };
  private nodStart = -1;
  private nextNodAt = 0;
  // expression
  private affect: Affect = "neutral";
  private exprWeights: Record<Affect, number> = { neutral: 1, warm: 0, concerned: 0, thoughtful: 0, reflective: 0 };
  /** B3: last nod angle (deg), so the eyes can hold the listener through it. */
  private lastNodDeg = 0;
  private vorWeight = 0;
  private telemetry: Hyper3dPresenceTelemetry | null = null;
  /** B2: share of the expression the eyes carry (1 while speaking, fades after). */
  private eyeExpressionShare = 1;

  constructor(seed = 0x5eed) {
    this.rand = mulberry32(seed);
  }

  private range(a: number, b: number) {
    return a + (b - a) * this.rand();
  }

  getTelemetry() {
    return this.telemetry;
  }

  apply(pose: BlendshapePose, headMotion: HeadMotionPose, input: Hyper3dPresenceInput, layers: ReadonlySet<Hyper3dPresenceLayer>) {
    const t = input.elapsedSeconds;
    const dt = clamp(input.deltaSeconds, 0, 0.1);
    const b3 = presenceVariant === "b3";
    // B3 is built on B2: every B2 correction (lids, budget, eye share) stays on.
    const b2 = presenceVariant === "b2" || b3;
    const P = b3 ? PRESENCE_B3 : b2 ? PRESENCE_B2 : PRESENCE;
    const E = b3 ? EXPRESSIONS_B3 : b2 ? EXPRESSIONS_B2 : EXPRESSIONS;
    const out: BlendshapePose = { ...pose };
    const productionBlink = Math.max(pose.eyeBlinkLeft ?? 0, pose.eyeBlinkRight ?? 0);

    // ── phase
    if (input.isSpeaking) this.lastSpeakingAt = t;
    const phase: Phase = input.isSpeaking
      ? "speaking"
      : input.isThinking
        ? "thinking"
        : t - this.lastSpeakingAt < P.postSpeechHold
          ? "post"
          : "listening";
    if (phase !== this.phase) {
      this.phase = phase;
      this.phaseTime = 0;
      this.nextGazeEventAt = t + (phase === "thinking" ? 0.25 : phase === "post" ? 0.15 : 0.6);
      if (phase === "post") this.gazeTarget = { yaw: 0, pitch: 0 }; // come back to the listener
      // B3: a new state is not held hostage by the previous state's long fixation.
      if (b3 && (phase === "thinking" || phase === "listening")) this.gazeHoldUntil = 0;
    } else this.phaseTime += dt;

    // ── affect: from the production sentence text; lingers after speech.
    if (input.isSpeaking && input.sentenceText) this.affect = affectForText(input.sentenceText);
    else if (phase === "thinking") this.affect = b3 ? "reflective" : "thoughtful";
    else if (phase === "listening" && this.phaseTime > 1) this.affect = "neutral";
    const newSentence = input.isSpeaking && input.sentenceIndex !== null && input.sentenceIndex !== this.lastSentenceIndex;
    if (input.sentenceIndex !== null) this.lastSentenceIndex = input.sentenceIndex;

    // ── gaze events
    if (layers.has("eyes")) {
      if (newSentence) {
        // Speakers glance away as they start a thought, then return to the listener.
        if (this.rand() < 0.65) {
          const side = this.rand() < 0.5 ? -1 : 1;
          this.gazeTarget = { yaw: side * this.range(5, 9), pitch: this.rand() < 0.5 ? this.range(-4, -2) : this.range(1, 3) };
          this.gazeHoldUntil = t + this.range(0.5, 1.0);
          this.triggerBlink(t, productionBlink, 0.55);
        }
        this.nextGazeEventAt = t + this.range(0.9, 1.6);
      }
      if (t >= this.nextGazeEventAt && t >= this.gazeHoldUntil) this.planGaze(t, productionBlink);
    }

    // ── gaze motion (saccade) and eye-head split
    const prodGaze = readGaze(pose);
    this.gaze.yaw = approach(this.gaze.yaw, this.gazeTarget.yaw, PRESENCE.saccadeTau, dt);
    this.gaze.pitch = approach(this.gaze.pitch, this.gazeTarget.pitch, PRESENCE.saccadeTau, dt);
    let headTakes = layers.has("head") ? PRESENCE.headFollowShare : 0;
    if (b3 && headTakes > 0) {
      // The head joins only real gaze shifts; micro-fixations are eyes alone.
      const shift = Math.hypot(this.gazeTarget.yaw, this.gazeTarget.pitch);
      headTakes = shift < PRESENCE_B3.headFollowMinDeg ? 0 : phase === "thinking" ? PRESENCE_B3.thinkingHeadFollowShare : headTakes;
    }
    this.headGazeFollow.yaw = approach(this.headGazeFollow.yaw, this.gazeTarget.yaw * headTakes, PRESENCE.headFollowTau, dt);
    this.headGazeFollow.pitch = approach(this.headGazeFollow.pitch, this.gazeTarget.pitch * headTakes, PRESENCE.headFollowTau, dt);
    let gazeYaw = prodGaze.yaw;
    let gazePitch = prodGaze.pitch;
    if (layers.has("eyes")) {
      // Eyes carry the gaze target minus whatever the head has already turned (VOR).
      gazeYaw = prodGaze.yaw * 0.6 + this.gaze.yaw - this.headGazeFollow.yaw;
      gazePitch = prodGaze.pitch * 0.6 + this.gaze.pitch - this.headGazeFollow.pitch;
      if (b3) {
        // Hold the listener through posture pitch and nods (B2 let them drop the
        // line of sight 1-2.4 deg low). Eased in/out so state changes do not jump.
        const hold = layers.has("head") && (phase === "listening" || phase === "thinking") ? 1 : 0;
        this.vorWeight = approach(this.vorWeight, hold, 0.35, dt);
        gazePitch += (this.headOffset.pitch + this.lastNodDeg) * this.vorWeight;
      }
      writeGaze(out, gazeYaw, gazePitch);
    }

    // ── expression weights
    for (const key of Object.keys(this.exprWeights) as Affect[]) {
      this.exprWeights[key] = approach(this.exprWeights[key], key === this.affect ? 1 : 0, P.exprTau, dt);
    }
    // B2: after speech the eyes return to the alert rest while the rest of the
    // face keeps the expression; thinking keeps a small eye share as well.
    const eyeShareTarget = !b2 ? 1 : phase === "post" || phase === "listening" ? PRESENCE_B2.postEyeExpressionShare : 1;
    this.eyeExpressionShare = approach(this.eyeExpressionShare, eyeShareTarget, PRESENCE_B2.postEyeTau, dt);
    const eyeShare = b2 ? this.eyeExpressionShare : 1;

    // ── eyelids
    if (layers.has("eyes")) {
      let lid = P.restLid[phase];
      const lower = P.restLowerLid[phase];
      if (layers.has("expr")) {
        for (const key of Object.keys(E) as Affect[]) lid += E[key].lid * this.exprWeights[key] * eyeShare;
      }
      lid += Math.max(0, -gazePitch) * P.lidPerDegDown;
      lid -= Math.max(0, gazePitch) * P.lidPerDegUp;
      lid = clamp(lid, 0.12, 0.42);
      const blink = this.sampleBlink(t);
      for (const side of ["Left", "Right"] as const) {
        const prod = pose[`eyeBlink${side}`] ?? 0;
        // Production blinks (values above its resting lid) still pass through.
        out[`eyeBlink${side}`] = clamp01(Math.max(lid, prod > 0.3 ? prod : 0, blink));
        out[`eyeSquint${side}`] = Math.max(out[`eyeSquint${side}`] ?? 0, lower);
        // The stare: drop any eyeWide the speaking layers leave at rest.
        out[`eyeWide${side}`] = (out[`eyeWide${side}`] ?? 0) * 0.35;
      }
    }

    // ── coordinated expression
    if (layers.has("expr")) {
      const speaking = input.isSpeaking;
      for (const key of Object.keys(E) as Affect[]) {
        const w = this.exprWeights[key];
        if (w < 0.002) continue;
        const e = E[key];
        // Upper face is a little stronger outside speech, where nothing competes.
        const faceGain = speaking ? 0.85 : 1;
        for (const [name, value] of Object.entries(e.face)) {
          const share = EYE_CHANNELS.has(name) ? eyeShare : 1;
          out[name] = clamp01(Math.max(out[name] ?? 0, (pose[name] ?? 0) + value * w * faceGain * share));
        }
        if (!speaking) {
          for (const [name, value] of Object.entries(e.mouth)) {
            out[name] = clamp01(Math.max(out[name] ?? 0, value * w));
          }
        }
      }
      if (speaking) {
        // Hard guarantee: articulation channels are the production values.
        for (const name of SPEECH_PROTECTED) {
          if (pose[name] !== undefined) out[name] = pose[name];
          else delete out[name];
        }
        const gain = 1 + P.speechSmileGain * this.exprWeights.warm;
        for (const name of ["mouthSmileLeft", "mouthSmileRight"]) {
          if (pose[name] !== undefined) out[name] = clamp01(pose[name] * gain);
        }
      }
    }

    // ── B2: soft budget on combined NON-BLINK eyelid narrowing (final pose)
    if (b2 && layers.has("eyes")) {
      const blink = this.blinkStart >= 0 ? blinkShape(t - this.blinkStart) : 0;
      const prodBlink = productionBlink > 0.3 ? productionBlink : 0;
      for (const side of ["Left", "Right"] as const) {
        const upper = out[`eyeBlink${side}`] ?? 0;
        // A genuine blink (ours or production's) owns the frame: leave it alone.
        if (upper > 0.45 && (blink > 0.2 || prodBlink > 0.3)) continue;
        const lowerLid = out[`eyeSquint${side}`] ?? 0;
        const downLid = 0.5 * (out[`eyeLookDown${side}`] ?? 0);
        const narrowing = upper + 0.6 * lowerLid + downLid;
        const knee = PRESENCE_B2.narrowingKnee;
        if (narrowing <= knee) continue;
        const room = PRESENCE_B2.narrowingMax - knee;
        const compressed = knee + room * (1 - Math.exp(-(narrowing - knee) / room));
        const scale = compressed / narrowing;
        // Scale only the parts above an alert floor, so the lid never pops open.
        out[`eyeBlink${side}`] = 0.17 + (upper - 0.17) * scale;
        out[`eyeSquint${side}`] = lowerLid * scale;
      }
    }

    // ── head
    let head = headMotion.head;
    let neck = headMotion.neck;
    if (layers.has("head")) {
      const posture = P.posture[phase];
      let target = { ...posture };
      if (layers.has("expr")) {
        for (const key of Object.keys(E) as Affect[]) {
          const w = this.exprWeights[key];
          target = {
            pitch: target.pitch + E[key].head.pitch * w,
            yaw: target.yaw + E[key].head.yaw * w,
            roll: target.roll + E[key].head.roll * w,
          };
        }
      }
      this.headOffset.pitch = approach(this.headOffset.pitch, target.pitch, PRESENCE.postureTau, dt);
      this.headOffset.yaw = approach(this.headOffset.yaw, target.yaw, PRESENCE.postureTau, dt);
      this.headOffset.roll = approach(this.headOffset.roll, target.roll, PRESENCE.postureTau, dt);
      // Rare, single acknowledging nod while listening (never a continuous bob).
      if (phase === "listening" && this.nodStart < 0 && t >= this.nextNodAt && this.phaseTime > 1.5) {
        if (this.nextNodAt > 0) this.nodStart = t;
        this.nextNodAt = t + this.range(6, 11);
      }
      let nod = 0;
      if (this.nodStart >= 0) {
        const k = (t - this.nodStart) / 0.9;
        if (k >= 1) this.nodStart = -1;
        else nod = Math.sin(Math.PI * k) * PRESENCE.nodDeg * (k < 0.5 ? 1 : 0.9);
      }
      this.lastNodDeg = nod;
      const breath = Math.sin(t * 2 * Math.PI * PRESENCE.breathHz) * PRESENCE.breathDeg;
      const yawDeg = this.headOffset.yaw + this.headGazeFollow.yaw;
      // Gaze up = chin up = negative pitch in this rig.
      const pitchDeg = this.headOffset.pitch - this.headGazeFollow.pitch + nod - breath;
      const rollDeg = this.headOffset.roll;
      // 70/30 head/neck split, as the production performer distributes.
      head = {
        pitch: headMotion.head.pitch + pitchDeg * 0.7 * DEG,
        yaw: headMotion.head.yaw + yawDeg * 0.7 * DEG,
        roll: headMotion.head.roll + rollDeg * 0.8 * DEG,
      };
      neck = {
        pitch: headMotion.neck.pitch + pitchDeg * 0.3 * DEG,
        yaw: headMotion.neck.yaw + yawDeg * 0.3 * DEG,
        roll: headMotion.neck.roll + rollDeg * 0.2 * DEG,
      };
    }

    const nextHead: HeadMotionPose = layers.has("head") ? { ...headMotion, active: true, head, neck } : headMotion;
    this.publish(layers, phase, out, nextHead, gazeYaw, gazePitch);
    return { pose: out, headMotion: nextHead };
  }

  /** Records the telemetry for any frame, A or B, so both can be measured identically. */
  publish(layers: ReadonlySet<Hyper3dPresenceLayer>, phase: string, pose: BlendshapePose, headMotion: HeadMotionPose, gazeYaw?: number, gazePitch?: number) {
    const sample: Record<string, number> = {};
    for (const n of TELEMETRY_CHANNELS) sample[n] = +(pose[n] ?? 0).toFixed(4);
    const g = gazeYaw === undefined ? readGaze(pose) : { yaw: gazeYaw, pitch: gazePitch ?? 0 };
    this.telemetry = {
      layers: layers.size ? `${presenceVariant}:${[...layers].join(",")}` : "A",
      state: phase,
      affect: this.affect,
      pose: sample,
      head: { ...headMotion.head },
      neck: { ...headMotion.neck },
      gazeYawDeg: +g.yaw.toFixed(3),
      gazePitchDeg: +g.pitch.toFixed(3),
    };
  }

  private planGaze(t: number, productionBlink: number) {
    const r = this.rand();
    const phase = this.phase;
    if (presenceVariant === "b3" && (phase === "thinking" || phase === "listening")) {
      this.planGazeB3(t, productionBlink, phase, r);
      return;
    }
    if (phase === "thinking") {
      // Classic cognitive aversion: up-and-aside or down-and-aside, held.
      const side = this.rand() < 0.5 ? -1 : 1;
      const b2 = presenceVariant === "b2";
      const up = this.rand() >= (b2 ? PRESENCE_B2.thinkingDownShare : 0.45);
      const down = b2 ? PRESENCE_B2.thinkingDownDeg : ([-6, -3.5] as [number, number]);
      this.gazeTarget = { yaw: side * this.range(7, 12), pitch: up ? this.range(3, 6) : this.range(down[0], down[1]) };
      this.gazeHoldUntil = t + (b2 && !up ? this.range(0.8, 1.4) : this.range(1.2, 2.4));
      this.nextGazeEventAt = this.gazeHoldUntil;
      this.triggerBlink(t, productionBlink, 0.7);
      return;
    }
    if (phase === "listening" || phase === "post") {
      if (r < 0.14 && phase === "listening") {
        // Brief look-away, mostly down/aside, then back.
        const side = this.rand() < 0.5 ? -1 : 1;
        this.gazeTarget = { yaw: side * this.range(5, 9), pitch: this.range(-4.5, 0.5) };
        this.gazeHoldUntil = t + this.range(0.6, 1.2);
        this.nextGazeEventAt = this.gazeHoldUntil;
        this.triggerBlink(t, productionBlink, 0.5);
      } else {
        // Fixation shifts across the listener's face: eye to eye, to mouth.
        const spot = this.rand();
        this.gazeTarget =
          spot < 0.38 ? { yaw: 1.4, pitch: 0 } : spot < 0.76 ? { yaw: -1.4, pitch: 0 } : { yaw: 0, pitch: -2.2 };
        this.gazeHoldUntil = t + this.range(0.7, 2.2);
        this.nextGazeEventAt = this.gazeHoldUntil;
      }
      return;
    }
    // speaking: mostly on the listener with face-scanning, occasional glance.
    if (r < 0.18) {
      const side = this.rand() < 0.5 ? -1 : 1;
      this.gazeTarget = { yaw: side * this.range(4, 7), pitch: this.range(-3, 2) };
      this.gazeHoldUntil = t + this.range(0.4, 0.8);
      this.triggerBlink(t, productionBlink, 0.4);
    } else {
      const spot = this.rand();
      this.gazeTarget = spot < 0.45 ? { yaw: 1.2, pitch: 0 } : spot < 0.9 ? { yaw: -1.2, pitch: 0 } : { yaw: 0, pitch: -1.8 };
      this.gazeHoldUntil = t + this.range(0.6, 1.6);
    }
    this.nextGazeEventAt = this.gazeHoldUntil;
  }

  /**
   * B3 listening and thinking gaze. Listening: mostly ON the listener, long
   * stable holds, rare brief level look-aways (never down). Thinking: one
   * sideways, level-to-slightly-up reflection, then back to the listener and
   * held, so she is on eye contact again before she speaks.
   */
  private planGazeB3(t: number, productionBlink: number, phase: Phase, r: number) {
    const B3 = PRESENCE_B3;
    if (phase === "thinking") {
      // The first move of a thinking spell is always the reflection, so it lands early
      // and she is back on the listener well before speaking.
      const onListener = this.phaseTime < 0.5 || Math.hypot(this.gazeTarget.yaw, this.gazeTarget.pitch) < 1.5;
      if (onListener) {
        const side = this.rand() < 0.5 ? -1 : 1;
        this.gazeTarget = { yaw: side * this.range(...B3.thinkingAvertYaw), pitch: this.range(...B3.thinkingAvertPitch) };
        this.gazeHoldUntil = t + this.range(...B3.thinkingAvertHold);
        this.triggerBlink(t, productionBlink, 0.6);
      } else {
        this.gazeTarget = { yaw: 0, pitch: 0 };
        this.gazeHoldUntil = t + this.range(...B3.thinkingContactHold);
      }
      this.nextGazeEventAt = this.gazeHoldUntil;
      return;
    }
    if (r < B3.listeningLookAwayChance && Math.hypot(this.gazeTarget.yaw, this.gazeTarget.pitch) < 1.5) {
      const side = this.rand() < 0.5 ? -1 : 1;
      this.gazeTarget = { yaw: side * this.range(4, 7), pitch: this.range(-0.5, 1.5) };
      this.gazeHoldUntil = t + this.range(...B3.listeningLookAwayHold);
      this.triggerBlink(t, productionBlink, 0.5);
    } else {
      const spot = this.rand();
      const c = B3.listeningContactShare;
      this.gazeTarget = spot < c ? { yaw: 0, pitch: 0 } : { yaw: spot < c + (1 - c) / 2 ? B3.fixationYawDeg : -B3.fixationYawDeg, pitch: 0 };
      this.gazeHoldUntil = t + this.range(...B3.listeningHold);
    }
    this.nextGazeEventAt = this.gazeHoldUntil;
  }

  /** Gaze-shift blink, suppressed when a production blink is in progress or recent. */
  private triggerBlink(t: number, productionBlink: number, probability: number) {
    if (productionBlink > 0.4 || t - this.lastBlinkAt < 1.2 || this.rand() > probability) return;
    this.blinkStart = t;
    this.lastBlinkAt = t;
  }

  private sampleBlink(t: number) {
    if (this.blinkStart < 0) return 0;
    const v = blinkShape(t - this.blinkStart);
    if (t - this.blinkStart > 0.3) this.blinkStart = -1;
    return v;
  }
}
