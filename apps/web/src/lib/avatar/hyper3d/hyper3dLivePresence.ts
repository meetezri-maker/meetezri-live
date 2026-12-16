import type { BlendshapePose, HeadMotionPose, HeadRotationTarget } from "./engine/types/facialAnimation";
import type { Hyper3dAssetId } from "./engine/mappings/avatars/hyper3dAssetSelection";
import { hyper3dGazeCalibration } from "./engine/mappings/avatars/hyper3dCalibration";
import { HYPER3D_SPEECH_MOUTH_CHANNELS } from "./hyper3dFrameOrchestrator";
import { getSentimentLabel, readSentimentCompoundRaw } from "../avatarExpressionUtils";
import type { EzriDelivery, EzriDeliveryIntent } from "../../ezri/emotionalDelivery";

/**
 * ─────────────────────────────────────────────────────────────────────────────
 * ROMY LIVE PRESENCE — the approved B3 human presence, for real conversations.
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * One post-process over the FINAL production frame (the pose handed to
 * `MorphTargetController.write` and the head motion handed to `BoneController`),
 * at the exact point the B3 review was validated. It is created only when
 * `VITE_HYPER3D_ROMY_LIVE_PRESENCE` is on AND the mounted asset is Romy
 * (`hyper3d_arfv2`); otherwise the engine never constructs it and the frame is
 * the production frame, unchanged.
 *
 * Tuning is the approved B3 (frozen; `hyper3dPresenceReview.ts` keeps the DEV
 * reference and a test asserts the numbers match). What this adds for live use:
 *   - five behavioural states from the real lifecycle (idle, listening,
 *     thinking, speaking, post-speech), with a short speaking hold so an audio
 *     gap between chunks is not the end of a turn;
 *   - transitions that always continue from the CURRENT evaluated value and
 *     velocity (critically damped), with a different timing per facial region;
 *   - a conservative per-sentence emotion choice with continuity across
 *     sentences (no neutral resets between sentences);
 *   - thinking that adapts to real latency (no forced gesture when the reply is
 *     quick; back on eye contact before speaking).
 *
 * ARTICULATION SAFETY (unchanged from B3): while audio is actually playing this
 * layer writes no channel in `SPEECH_PROTECTED`; mouth-corner affect is added
 * only outside speech. The single exception is the warm smile gain (≤ 1.4x of
 * what production already let through its speech guard; guarded zeros stay 0).
 */

export const HYPER3D_LIVE_PRESENCE_FLAG = "VITE_HYPER3D_ROMY_LIVE_PRESENCE";
/** Romy. The live presence is never constructed for any other asset. */
export const HYPER3D_LIVE_PRESENCE_ASSET: Hyper3dAssetId = "hyper3d_arfv2";

type EnvLike = Record<string, unknown>;

export function isHyper3dLivePresenceEnabled(assetId: Hyper3dAssetId | undefined, env: EnvLike = import.meta.env): boolean {
  if (assetId !== HYPER3D_LIVE_PRESENCE_ASSET) return false;
  const raw = env[HYPER3D_LIVE_PRESENCE_FLAG];
  const value = typeof raw === "string" ? raw.trim().toLowerCase() : raw;
  return value === "true" || value === "1" || value === true;
}

// ───────────────────────────────────────────────────────────────── inputs
export type Hyper3dLivePresenceInput = {
  elapsedSeconds: number;
  deltaSeconds: number;
  /** Ezri response audio is audible (stays true across WS chunk gaps). */
  isSpeaking: boolean;
  /** The microphone is capturing the user. */
  isListening: boolean;
  /** The user's turn ended; Ezri is preparing a reply. */
  isThinking: boolean;
  /** The sentence currently being spoken (production sentence planner). */
  sentenceText: string | null;
  sentenceIndex: number | null;
  /** Ezri's `avatar_data.sentiment` for that sentence, when it sent one. */
  sentenceSentiment?: unknown;
  /** Ezri's validated structured delivery for that sentence, when it sent one. */
  sentenceDelivery?: EzriDelivery | null;
  /** That planner entry came from audio with no sentence text (streamed continuation or padding). */
  sentenceContinuation?: boolean;
  /** Response turn id from the sentence planner; sentence indices restart per turn. */
  turnId: number;
};

export type Hyper3dLivePhase = "idle" | "listening" | "thinking" | "speaking" | "post";
export type Hyper3dLiveAffect =
  | "neutral"
  | "warm"
  | "happy"
  | "excited"
  | "concerned"
  | "sad"
  | "thoughtful"
  | "reflective";

/** Channels this layer must never write while speech audio plays (articulation). */
export const HYPER3D_LIVE_PRESENCE_SPEECH_PROTECTED: ReadonlySet<string> = new Set<string>([
  ...HYPER3D_SPEECH_MOUTH_CHANNELS,
  "mouthPressLeft", "mouthPressRight", "mouthRollLower", "mouthRollUpper", "mouthShrugLower",
  "mouthShrugUpper", "mouthFrownLeft", "mouthFrownRight", "mouthDimpleLeft", "mouthDimpleRight",
  "mouthLeft", "mouthRight",
]);

// ──────────────────────────────────────────────────────────────── helpers
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const clamp01 = (v: number) => clamp(v, 0, 1);
const approach = (current: number, target: number, tau: number, dt: number) =>
  tau <= 0 ? target : current + (target - current) * (1 - Math.exp(-dt / tau));
const smoothstep = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/**
 * Critically damped follow (the standard SmoothDamp closed form): frame-rate
 * independent, no overshoot, and it eases IN as well as out, so a retarget
 * mid-transition continues from the current value AND velocity — never a
 * restart from a preset source pose, never a velocity step.
 */
class Damped {
  value: number;
  velocity = 0;
  constructor(initial = 0) {
    this.value = initial;
  }
  step(target: number, smoothTime: number, dt: number) {
    if (dt <= 0) return this.value;
    const st = Math.max(1e-4, smoothTime);
    const omega = 2 / st;
    const x = omega * dt;
    const exp = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
    const change = this.value - target;
    const temp = (this.velocity + omega * change) * dt;
    this.velocity = (this.velocity - omega * temp) * exp;
    this.value = target + (change + temp) * exp;
    return this.value;
  }
  snap(value: number) {
    this.value = value;
    this.velocity = 0;
  }
}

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

const H = hyper3dGazeCalibration.degreesPerUnitHorizontal;
const V = hyper3dGazeCalibration.degreesPerUnitVertical;
const DEG = Math.PI / 180;

function readGaze(pose: BlendshapePose) {
  const r = (n: string) => pose[n] ?? 0;
  const left = (r("eyeLookOutLeft") + r("eyeLookInRight")) / 2;
  const right = (r("eyeLookInLeft") + r("eyeLookOutRight")) / 2;
  const up = (r("eyeLookUpLeft") + r("eyeLookUpRight")) / 2;
  const down = (r("eyeLookDownLeft") + r("eyeLookDownRight")) / 2;
  return { yaw: (left - right) * H, pitch: (up - down) * V };
}

function writeGaze(pose: BlendshapePose, yawDeg: number, pitchDeg: number) {
  const cap = hyper3dGazeCalibration.cap;
  const yaw = clamp(yawDeg, -hyper3dGazeCalibration.maxYawDegrees, hyper3dGazeCalibration.maxYawDegrees);
  const pitch = clamp(pitchDeg, -ROMY_LIVE_PRESENCE.gazeMaxDownDeg, ROMY_LIVE_PRESENCE.gazeMaxUpDeg);
  const h = Math.min(cap, Math.abs(yaw) / H);
  const v = Math.min(cap, Math.abs(pitch) / V);
  pose.eyeLookOutLeft = yaw > 0 ? h : 0;
  pose.eyeLookInRight = yaw > 0 ? h : 0;
  pose.eyeLookInLeft = yaw < 0 ? h : 0;
  pose.eyeLookOutRight = yaw < 0 ? h : 0;
  pose.eyeLookUpLeft = pitch > 0 ? v : 0;
  pose.eyeLookUpRight = pitch > 0 ? v : 0;
  pose.eyeLookDownLeft = pitch < 0 ? v : 0;
  pose.eyeLookDownRight = pitch < 0 ? v : 0;
}

function blinkShape(t: number) {
  if (t < 0) return 0;
  if (t < 0.075) return smoothstep(0, 0.075, t);
  if (t < 0.11) return 1;
  if (t < 0.3) return 1 - smoothstep(0.11, 0.3, t);
  return 0;
}

// ─────────────────────────────────────────────────────────────── tuning
/**
 * The approved B3 values (frozen). Idle is the only new state: B3 had no idle,
 * so it borrows listening's lids and a softer, less fixed posture and gaze.
 */
export const ROMY_LIVE_PRESENCE = {
  restLid: { idle: 0.2, listening: 0.2, thinking: 0.195, speaking: 0.2, post: 0.2 },
  restLowerLid: { idle: 0.04, listening: 0.04, thinking: 0.03, speaking: 0.03, post: 0.04 },
  lidPerDegDown: 0.01,
  lidPerDegUp: 0.012,
  gazeMaxUpDeg: 7,
  gazeMaxDownDeg: 9,
  saccadeTau: 0.035,
  headFollowShare: 0.3,
  headFollowMinDeg: 3,
  thinkingHeadFollowShare: 0.4,
  posture: {
    idle: { pitch: 0.4, yaw: 0, roll: 0.4 },
    listening: { pitch: 1.0, yaw: 0, roll: 1.0 },
    thinking: { pitch: -0.3, yaw: 0, roll: 0 },
    speaking: { pitch: 0, yaw: 0, roll: 0.6 },
    post: { pitch: 1.0, yaw: 0, roll: 1.6 },
  },
  nodDeg: 2.4,
  breathDeg: 0.22,
  breathHz: 0.23,
  speechSmileGain: 0.4,
  postSpeechHold: 2.2,
  postEyeExpressionShare: 0.35,
  postEyeTau: 0.6,
  narrowingKnee: 0.3,
  narrowingMax: 0.38,
  listeningContactShare: 0.72,
  fixationYawDeg: 0.6,
  listeningHold: [1.8, 3.6] as [number, number],
  listeningLookAwayChance: 0.1,
  listeningLookAwayHold: [0.4, 0.8] as [number, number],
  thinkingAvertYaw: [6, 9] as [number, number],
  thinkingAvertPitch: [0.5, 2.5] as [number, number],
  thinkingAvertHold: [0.8, 1.2] as [number, number],
  thinkingContactHold: [1.5, 2.5] as [number, number],
  // ── live-only timing (B3's DEV script had fixed timings)
  /** A reply that starts sooner than this after thinking gets no aversion at all. */
  thinkingAvertDelay: [0.35, 0.6] as [number, number],
  /** Not every reply needs a visible thinking gesture. */
  thinkingAvertChance: 0.75,
  /** Audio gaps shorter than this are not the end of Romy's turn. */
  speakingHoldSeconds: 0.35,
  /**
   * Emotional corner lift kept on rounded vowels (1 - cut). Measured on Romy's
   * mesh: smile 0.4 widens the mouth ~5 mm, which undoes rounding, so this
   * mirrors production's accepted 0.8 warmth cut on rounded vowels. Bilabial
   * and F/V frames need no cut: smile does not part the lips (it narrows the
   * aperture by ~0.1 mm per 0.2).
   */
  roundedCornerCut: 0.8,
  /**
   * How long the corner lift takes to come back after a rounded vowel. Long
   * enough that nearby rounded vowels share one dip instead of pumping per vowel.
   */
  roundedReleaseSeconds: 0.35,
  /** A neutral sentence lets the previous feeling relax over this long instead of resetting. */
  carryRelaxSeconds: 1.6,
  /** After empathy or sadness, positive reactions stay gentler for this long. */
  sensitiveSeconds: 12,
};

/**
 * Per-region timing (seconds, critically damped smooth time): brows react
 * first, lids follow, cheeks and mouth corners develop and relax slowest; the
 * head settles slower than the eyes, which saccade. Release is slower than
 * attack so an expression persists and relaxes rather than snapping off.
 */
export const ROMY_LIVE_REGION_TIMING = {
  brow: { attack: 0.22, release: 0.5 },
  lid: { attack: 0.3, release: 0.55 },
  cheek: { attack: 0.38, release: 0.85 },
  mouth: { attack: 0.36, release: 0.85 },
  /**
   * The head's expression offset is NOT smoothed here: it joins the posture
   * target, and the posture follow below is the head's single smoothing (no
   * double smoothing, which made the review head sluggish).
   */
  head: { attack: 0, release: 0 },
  /** Posture between states. */
  posture: 0.65,
  /** Head joining a gaze shift (eyes lead, head lags). */
  headFollow: 0.3,
  /** Mouth-corner affect returning after speech audio stops. */
  mouthReturn: 0.3,
  /** Resting lid between states. */
  restLid: 0.18,
  /** Mouth corners moving from their resting to their speaking emotional shape. */
  speechCorners: 0.12,
  /** ...and back when audio stops: slower, so the expression settles instead of deflating. */
  speechCornersRelease: 0.4,
};

type Region = "brow" | "lid" | "cheek" | "mouth" | "head";
const REGIONS: readonly Region[] = ["brow", "lid", "cheek", "mouth", "head"];
const regionOf = (channel: string): Region =>
  channel.startsWith("brow") ? "brow" : channel.startsWith("eye") ? "lid" : channel.startsWith("cheek") ? "cheek" : "mouth";

/**
 * `face`: brows, lids, cheeks (always). `mouth`: non-speech mouth (listening,
 * post-speech). `speech`: the emotional MOUTH-CORNER shape kept while audio
 * plays, added on top of production articulation (corners only: smile, dimple,
 * frown — never closure, rounding, jaw or lip roll). `headGain` scales the
 * production speaking head motion (excitement a little livelier, sadness calmer).
 */
type Expression = {
  face: BlendshapePose;
  mouth: BlendshapePose;
  speech: BlendshapePose;
  head: HeadRotationTarget;
  lid: number;
  headGain?: number;
};

/** The emotional mouth-corner channels; everything else in the mouth is articulation. */
export const ROMY_LIVE_CORNER_CHANNELS: ReadonlySet<string> = new Set([
  "mouthSmileLeft", "mouthSmileRight", "mouthDimpleLeft", "mouthDimpleRight", "mouthFrownLeft", "mouthFrownRight",
]);

const both = (left: string, value: number): BlendshapePose => ({ [`${left}Left`]: value, [`${left}Right`]: value });

/**
 * Measured on Romy's face (corner height relative to the lip line, per unit):
 * smile +2.8 mm (and +9 mm corner travel), dimple +1.0, frown -1.5, mouthClose
 * -2.2, shrugLower -1.7. The neutral mesh itself is level (+0.4 mm), so neutral
 * needs no smile offset — only a trace while talking so the corners are not
 * flattened by articulation.
 *
 * Neutral, thoughtful and reflective are the approved B3 profiles. Warmth keeps
 * B3's upper face; happy and excited are new, distinctly stronger positive
 * shapes; empathy is softened to compassion (no frown); sadness is restrained.
 */
export const ROMY_LIVE_EXPRESSIONS: Record<Hyper3dLiveAffect, Expression> = {
  neutral: {
    face: { browInnerUp: 0.05, cheekSquintLeft: 0.04, cheekSquintRight: 0.04 },
    mouth: both("mouthSmile", 0.07),
    speech: both("mouthSmile", 0.05),
    head: { pitch: 0, yaw: 0, roll: 0 },
    lid: 0,
  },
  warm: {
    face: {
      cheekSquintLeft: 0.42, cheekSquintRight: 0.42, eyeSquintLeft: 0.15, eyeSquintRight: 0.15,
      browInnerUp: 0.08, browOuterUpLeft: 0.12, browOuterUpRight: 0.12,
    },
    mouth: { ...both("mouthSmile", 0.36), ...both("mouthDimple", 0.12) },
    speech: { ...both("mouthSmile", 0.24), ...both("mouthDimple", 0.06) },
    head: { pitch: -0.8, yaw: 0, roll: 2.2 },
    lid: 0,
  },
  happy: {
    // Happiness is carried by the whole face (cheeks and lower lids); the
    // corners stay moderate while talking so they interfere less with articulation.
    face: {
      cheekSquintLeft: 0.62, cheekSquintRight: 0.62, eyeSquintLeft: 0.2, eyeSquintRight: 0.2,
      browInnerUp: 0.06, browOuterUpLeft: 0.18, browOuterUpRight: 0.18,
    },
    mouth: { ...both("mouthSmile", 0.5), ...both("mouthDimple", 0.14) },
    speech: { ...both("mouthSmile", 0.28), ...both("mouthDimple", 0.1) },
    head: { pitch: -1.0, yaw: 0, roll: 2.2 },
    lid: 0,
  },
  excited: {
    // Excitement is told apart from happiness by raised brows, wider eyes and a
    // livelier head, not by a bigger mouth: corners only slightly above happy.
    face: {
      cheekSquintLeft: 0.58, cheekSquintRight: 0.58, eyeSquintLeft: 0.06, eyeSquintRight: 0.06,
      browInnerUp: 0.26, browOuterUpLeft: 0.42, browOuterUpRight: 0.42, eyeWideLeft: 0.16, eyeWideRight: 0.16,
    },
    mouth: { ...both("mouthSmile", 0.6), ...both("mouthDimple", 0.12) },
    speech: { ...both("mouthSmile", 0.32), ...both("mouthDimple", 0.1) },
    head: { pitch: -2.0, yaw: 0, roll: 1.2 },
    lid: -0.03,
    headGain: 1.3,
  },
  concerned: {
    // Empathy: compassionate, not distressed — oblique brows, soft eyes, relaxed mouth.
    face: { browInnerUp: 0.48, eyeSquintLeft: 0.05, eyeSquintRight: 0.05, cheekSquintLeft: 0.04, cheekSquintRight: 0.04 },
    mouth: { ...both("mouthPress", 0.06), ...both("mouthSmile", 0.08) },
    speech: both("mouthSmile", 0.04),
    head: { pitch: 2.2, yaw: 0, roll: 3.2 },
    lid: 0.02,
  },
  sad: {
    // Compassionate sadness: restrained inner brows, slight knit, corners a little down, calmer head.
    face: { browInnerUp: 0.5, browDownLeft: 0.06, browDownRight: 0.06, eyeSquintLeft: 0.04, eyeSquintRight: 0.04 },
    mouth: { ...both("mouthFrown", 0.2), ...both("mouthPress", 0.06) },
    speech: both("mouthFrown", 0.14),
    head: { pitch: 2.6, yaw: 0, roll: 2.4 },
    lid: 0.03,
    headGain: 0.85,
  },
  thoughtful: {
    face: { browDownLeft: 0.2, browDownRight: 0.08, browInnerUp: 0.12, eyeSquintLeft: 0.06, eyeSquintRight: 0.04 },
    mouth: { mouthPressLeft: 0.08, mouthPressRight: 0.08, mouthLeft: 0.05 },
    speech: {},
    head: { pitch: -0.5, yaw: 0, roll: -0.8 },
    lid: 0,
  },
  reflective: {
    face: { browDownLeft: 0.12, browDownRight: 0.06, browInnerUp: 0.1, eyeSquintLeft: 0.04, eyeSquintRight: 0.03 },
    mouth: both("mouthSmile", 0.04),
    speech: {},
    head: { pitch: 0, yaw: 0, roll: -0.6 },
    lid: 0,
  },
};
const AFFECTS = Object.keys(ROMY_LIVE_EXPRESSIONS) as Hyper3dLiveAffect[];

// ───────────────────────────────────────────────────── emotion selection
/**
 * Small cue groups on the sentence Romy is saying, checked against Ezri's
 * per-sentence sentiment when it is present. Neutral when unsure.
 *   - sadness is about loss or grief; empathy is about the user's difficulty —
 *     a negative word alone ("careful", "can't", "problem") is neither;
 *   - happiness is celebration; excitement needs enthusiastic wording, not just
 *     an exclamation mark; warmth is encouragement and reassurance;
 *   - a question is not thoughtful by itself: only reflective wording is;
 *   - Ezri's sentiment never invents an emotion: it vetoes a positive cue it
 *     contradicts, scales intensity, and on its own only allows gentle warmth.
 */
const SAD =
  /\b(?:sad(?:ness)?|passed away|died|death|lost (?:your|her|his|their|my|a)|losing (?:your|her|his|their|a)|loss|grie(?:f|ving)|heartbr(?:eak|eaking|oken)|really hurts|miss(?:ing)? (?:her|him|them))\b/iu;
const EMPATHY =
  /\b(?:i'?m (?:so |really |very )?sorry|so sorry|sounds? (?:really |so |very )?(?:hard|difficult|painful|heavy|tough|exhausting|overwhelming|lonely|scary|frustrating)|(?:a |such a |really )?(?:hard|difficult|tough|painful) (?:time|day|week|moment|year)|going through|that must (?:be|have been|feel)|hurt(?:s|ing)?|lonely|overwhelm(?:ed|ing)|struggl(?:e|es|ing)|exhausted)\b/iu;
const EXCITED = /\b(?:wow|amazing|incredible|fantastic|awesome|thrilled|so excited|can'?t wait|what a (?:win|day|moment))\b/iu;
const HAPPY =
  /\b(?:congratulations?|congrats|so happy|happy for you|wonderful|great news|delighted|so proud|proud of you|well done|that'?s (?:great|fantastic)|love (?:that|this|hearing))\b/iu;
const WARMTH =
  /\b(?:glad|so good|proud|strong|strength|courage|brave|hope(?:ful)?|believe (?:in you|things|you|it)|(?:can|will) get better|better days|you(?:'re| are) not alone|here for you|thank you for (?:sharing|telling)|beautiful|kind to yourself)\b/iu;
const NEGATED_POSITIVE =
  /\b(?:not|never|isn'?t|wasn'?t|don'?t|didn'?t)\s+(?:\w+\s+)?(?:happy|excited|glad|great|wonderful|amazing)\b/iu;
const REFLECTIVE =
  /\b(?:hmm+|i wonder|wondering|let'?s (?:think|explore|look at)|what (?:might|would|do you think|comes to mind|feels)|how (?:might|would) (?:you|it|that|we)|i'?m curious)\b/iu;

export type Hyper3dLiveAffectChoice = { affect: Hyper3dLiveAffect; intensity: number };

const POSITIVE = new Set<Hyper3dLiveAffect>(["warm", "happy", "excited"]);

function cueAffect(text: string): Hyper3dLiveAffectChoice | null {
  if (SAD.test(text)) return { affect: "sad", intensity: 1 };
  if (EMPATHY.test(text)) return { affect: "concerned", intensity: 1 };
  if (!NEGATED_POSITIVE.test(text)) {
    if (EXCITED.test(text)) return { affect: "excited", intensity: 1 };
    if (HAPPY.test(text)) return { affect: "happy", intensity: /!/u.test(text) ? 1 : 0.9 };
    if (WARMTH.test(text)) return { affect: "warm", intensity: 1 };
  }
  if (REFLECTIVE.test(text)) return { affect: "thoughtful", intensity: 0.85 };
  return null;
}

/**
 * Ezri's delivery intents → the existing expression profiles. `empathy` is the
 * compassionate `concerned` profile; `reflective` stays the frontend-only
 * thinking state and is never selected by Ezri.
 */
export const ROMY_LIVE_DELIVERY_AFFECT: Record<EzriDeliveryIntent, Hyper3dLiveAffect> = {
  neutral: "neutral",
  warm: "warm",
  happy: "happy",
  excited: "excited",
  empathy: "concerned",
  sad: "sad",
  thoughtful: "thoughtful",
};

export function chooseRomyLiveAffect(text: string | null, sentiment?: unknown): Hyper3dLiveAffectChoice {
  const raw = readSentimentCompoundRaw(sentiment);
  const compound = typeof raw === "number" && Number.isFinite(raw) ? clamp(raw, -1, 1) : null;
  const label = getSentimentLabel(sentiment);
  const cue = text ? cueAffect(text) : null;
  if (cue) {
    if (compound === null) return cue;
    // Ezri disagrees with a positive reading (e.g. sarcasm, "not great"): stay neutral.
    if (POSITIVE.has(cue.affect) && compound <= -0.35) return { affect: "neutral", intensity: 1 };
    const strength = POSITIVE.has(cue.affect) ? clamp01(compound) : cue.affect === "sad" || cue.affect === "concerned" ? clamp01(-compound) : 1;
    return { affect: cue.affect, intensity: cue.intensity * (0.75 + 0.25 * strength) };
  }
  // No wording cue: Ezri's signal alone only ever allows gentle warmth.
  if (compound !== null && compound >= 0.6 && !/neg|sad|concern|distress|anx/u.test(label)) return { affect: "warm", intensity: 0.6 };
  return { affect: "neutral", intensity: 1 };
}

// ─────────────────────────────────────────────────────────────── the layer
export type Hyper3dLivePresenceSnapshot = {
  phase: Hyper3dLivePhase;
  affect: Hyper3dLiveAffect;
  intensity: number;
  gazeTarget: { yaw: number; pitch: number };
  weights: Record<Region, Record<Hyper3dLiveAffect, number>>;
};

export class Hyper3dLivePresence {
  private rand: () => number;
  private phase: Hyper3dLivePhase = "idle";
  private previousPhase: Hyper3dLivePhase = "idle";
  private phaseTime = 0;
  private lastSpeakingAt = -1e9;
  private lastAudioAt = -1e9;
  // gaze
  private gazeTarget = { yaw: 0, pitch: 0 };
  private gaze = { yaw: 0, pitch: 0 };
  private nextGazeEventAt = 0;
  private gazeHoldUntil = 0;
  private lastSentenceKey = "";
  private thinkingReflected = false;
  private thoughtThisTurn = false;
  // blink
  private blinkStart = -1;
  private lastBlinkAt = -1e9;
  // head
  private headOffset = { pitch: new Damped(), yaw: new Damped(), roll: new Damped() };
  private headFollow = { yaw: new Damped(), pitch: new Damped() };
  private nodStart = -1;
  private nextNodAt = 0;
  private lastNodDeg = 0;
  private vorWeight = 0;
  // expression
  private affect: Hyper3dLiveAffect = "neutral";
  private intensity = 1;
  private sensitiveUntil = -1e9;
  /** A neutral sentence is relaxing the previous feeling rather than resetting it. */
  private carrying = false;
  /** Turn whose current feeling came from Ezri's structured delivery (null: the fallback chose it). */
  private structuredTurn: number | null = null;
  private speechMix = new Damped(0);
  /** Recent lip rounding: follows a rounded vowel at once, lets go over ~0.2 s. */
  private roundingHeld = 0;
  private weights: Record<Region, Record<Hyper3dLiveAffect, Damped>>;
  private eyeExpressionShare = 1;
  private mouthGate = new Damped(1);
  private faceGain = new Damped(1);
  private restLid = new Damped(ROMY_LIVE_PRESENCE.restLid.idle);
  private restLower = new Damped(ROMY_LIVE_PRESENCE.restLowerLid.idle);
  private started = false;

  constructor(private readonly seed = 0x5eed) {
    this.rand = mulberry32(seed);
    this.weights = this.freshWeights();
  }

  private freshWeights() {
    const w = {} as Record<Region, Record<Hyper3dLiveAffect, Damped>>;
    for (const region of REGIONS) {
      w[region] = {} as Record<Hyper3dLiveAffect, Damped>;
      for (const a of AFFECTS) w[region][a] = new Damped(a === "neutral" ? 1 : 0);
    }
    return w;
  }

  /** Session end / reconnect: back to a relaxed idle start, nothing carried over. */
  reset() {
    const fresh = new Hyper3dLivePresence(this.seed);
    Object.assign(this, fresh);
  }

  snapshot(): Hyper3dLivePresenceSnapshot {
    const weights = {} as Hyper3dLivePresenceSnapshot["weights"];
    for (const region of REGIONS) {
      weights[region] = {} as Record<Hyper3dLiveAffect, number>;
      for (const a of AFFECTS) weights[region][a] = this.weights[region][a].value;
    }
    return { phase: this.phase, affect: this.affect, intensity: this.intensity, gazeTarget: { ...this.gazeTarget }, weights };
  }

  private range(a: number, b: number) {
    return a + (b - a) * this.rand();
  }

  private resolvePhase(t: number, input: Hyper3dLivePresenceInput): Hyper3dLivePhase {
    const P = ROMY_LIVE_PRESENCE;
    if (input.isSpeaking) return "speaking";
    if (input.isThinking) return "thinking";
    // A short silence inside a reply (chunk boundary, buffering) is still her turn.
    if (this.phase === "speaking" && t - this.lastAudioAt < P.speakingHoldSeconds) return "speaking";
    if (t - this.lastSpeakingAt < P.postSpeechHold) return "post";
    return input.isListening ? "listening" : "idle";
  }

  apply(pose: BlendshapePose, headMotion: HeadMotionPose, input: Hyper3dLivePresenceInput) {
    const P = ROMY_LIVE_PRESENCE;
    const T = ROMY_LIVE_REGION_TIMING;
    const t = input.elapsedSeconds;
    const dt = clamp(input.deltaSeconds, 0, 0.1);
    const out: BlendshapePose = { ...pose };
    const productionBlink = Math.max(pose.eyeBlinkLeft ?? 0, pose.eyeBlinkRight ?? 0);
    const audible = input.isSpeaking;

    // ── state
    if (audible) this.lastAudioAt = t;
    const phase = this.resolvePhase(t, input);
    if (phase === "speaking") this.lastSpeakingAt = t;
    if (!this.started) {
      this.started = true;
      this.phase = phase;
      this.nextGazeEventAt = t + 0.6;
    } else if (phase !== this.phase) {
      this.previousPhase = this.phase;
      this.phase = phase;
      this.phaseTime = 0;
      this.onPhaseEntered(t, phase);
    } else this.phaseTime += dt;

    // ── affect (behavioural states are not emotions; speech sets the emotion)
    const sentenceKey = input.sentenceIndex !== null ? `${input.turnId}:${input.sentenceIndex}` : "";
    const newSentence = audible && sentenceKey !== "" && sentenceKey !== this.lastSentenceKey;
    if (newSentence) {
      this.lastSentenceKey = sentenceKey;
      // A continuation piece of a sentence Ezri gave a delivery for keeps that
      // delivery; it is not a new sentence. Everything else selects as before.
      const keepsDelivery = input.sentenceContinuation === true && this.structuredTurn === input.turnId;
      if (!keepsDelivery) {
        this.selectSentenceAffect(t, input.sentenceText, input.sentenceSentiment, input.sentenceDelivery ?? null, input.turnId);
      }
    } else if (phase === "thinking") {
      this.setAffect("reflective", 1);
    } else if ((phase === "listening" || phase === "idle") && this.phaseTime > 1) {
      this.setAffect("neutral", 1);
    }

    if (this.carrying) {
      this.intensity *= Math.exp(-dt / P.carryRelaxSeconds);
      if (this.intensity < 0.15) this.setAffect("neutral", 1);
    }

    // ── gaze events
    if (newSentence) {
      const afterReflection = this.thoughtThisTurn && this.isFirstSentenceOfTurn(input);
      if (!afterReflection && this.rand() < 0.65) {
        // Speakers glance away as a thought begins, then return to the listener.
        const side = this.rand() < 0.5 ? -1 : 1;
        this.gazeTarget = { yaw: side * this.range(5, 9), pitch: this.rand() < 0.5 ? this.range(-4, -2) : this.range(1, 3) };
        this.gazeHoldUntil = t + this.range(0.5, 1.0);
        this.triggerBlink(t, productionBlink, 0.55);
      }
      this.nextGazeEventAt = t + this.range(0.9, 1.6);
    }
    if (t >= this.nextGazeEventAt && t >= this.gazeHoldUntil) this.planGaze(t, productionBlink);

    // ── gaze motion (saccade) and eye-head split
    const prodGaze = readGaze(pose);
    this.gaze.yaw = approach(this.gaze.yaw, this.gazeTarget.yaw, P.saccadeTau, dt);
    this.gaze.pitch = approach(this.gaze.pitch, this.gazeTarget.pitch, P.saccadeTau, dt);
    const shift = Math.hypot(this.gazeTarget.yaw, this.gazeTarget.pitch);
    const headTakes = shift < P.headFollowMinDeg ? 0 : phase === "thinking" ? P.thinkingHeadFollowShare : P.headFollowShare;
    this.headFollow.yaw.step(this.gazeTarget.yaw * headTakes, T.headFollow, dt);
    this.headFollow.pitch.step(this.gazeTarget.pitch * headTakes, T.headFollow, dt);
    // Eyes carry the target minus what the head has turned (VOR).
    const gazeYaw = prodGaze.yaw * 0.6 + this.gaze.yaw - this.headFollow.yaw.value;
    let gazePitch = prodGaze.pitch * 0.6 + this.gaze.pitch - this.headFollow.pitch.value;
    // Hold the listener through posture pitch and nods.
    const hold = phase === "listening" || phase === "thinking" || phase === "idle" ? 1 : 0;
    this.vorWeight = approach(this.vorWeight, hold, 0.35, dt);
    gazePitch += (this.headOffset.pitch.value + this.lastNodDeg) * this.vorWeight;
    writeGaze(out, gazeYaw, gazePitch);

    // ── expression weights, per region, from the current value and velocity
    for (const region of REGIONS) {
      const timing = T[region];
      for (const a of AFFECTS) {
        const w = this.weights[region][a];
        const target = a === this.affect ? this.intensity : 0;
        w.step(target, target > w.value ? timing.attack : timing.release, dt);
      }
    }
    const eyeShareTarget = phase === "post" || phase === "listening" || phase === "idle" ? P.postEyeExpressionShare : 1;
    this.eyeExpressionShare = approach(this.eyeExpressionShare, eyeShareTarget, P.postEyeTau, dt);
    const eyeShare = this.eyeExpressionShare;
    // Articulation owns the mouth the instant audio plays; corners return gently after.
    if (audible) this.mouthGate.snap(0);
    else this.mouthGate.step(1, T.mouthReturn, dt);

    // ── eyelids
    this.restLid.step(P.restLid[phase], T.restLid, dt);
    this.restLower.step(P.restLowerLid[phase], T.restLid, dt);
    let lid = this.restLid.value;
    for (const a of AFFECTS) lid += ROMY_LIVE_EXPRESSIONS[a].lid * this.weights.lid[a].value * eyeShare;
    lid += Math.max(0, -gazePitch) * P.lidPerDegDown;
    lid -= Math.max(0, gazePitch) * P.lidPerDegUp;
    lid = clamp(lid, 0.12, 0.42);
    const blink = this.sampleBlink(t);
    for (const side of ["Left", "Right"] as const) {
      const prod = pose[`eyeBlink${side}`] ?? 0;
      out[`eyeBlink${side}`] = clamp01(Math.max(lid, prod > 0.3 ? prod : 0, blink));
      out[`eyeSquint${side}`] = Math.max(out[`eyeSquint${side}`] ?? 0, this.restLower.value);
      out[`eyeWide${side}`] = (out[`eyeWide${side}`] ?? 0) * 0.35;
    }

    // ── coordinated expression
    // Upper face a little softer while speech competes; eased, so audio
    // starting or stopping never pops the brows.
    const faceGain = this.faceGain.step(audible ? 0.85 : 1, 0.2, dt);
    for (const a of AFFECTS) {
      const e = ROMY_LIVE_EXPRESSIONS[a];
      for (const [name, value] of Object.entries(e.face)) {
        const w = this.weights[regionOf(name)][a].value;
        if (w < 0.002) continue;
        const share = name.startsWith("eye") ? eyeShare : 1;
        out[name] = clamp01(Math.max(out[name] ?? 0, (pose[name] ?? 0) + value * w * faceGain * share));
      }
      if (!audible) {
        const w = this.weights.mouth[a].value * this.mouthGate.value;
        if (w < 0.002) continue;
        for (const [name, value] of Object.entries(e.mouth)) {
          if (ROMY_LIVE_CORNER_CHANNELS.has(name)) continue; // composed below, continuously
          out[name] = clamp01(Math.max(out[name] ?? 0, value * w));
        }
      }
    }
    if (audible) {
      // Hard guarantee: articulation channels are the production values.
      for (const name of HYPER3D_LIVE_PRESENCE_SPEECH_PROTECTED) {
        if (pose[name] !== undefined) out[name] = pose[name];
        else delete out[name];
      }
    }

    // ── mouth corners: the emotion stays readable while she talks.
    // At rest the corners take the larger of production and emotion; while
    // audio plays the emotional corner shape is ADDED to production articulation
    // (corners only), eased between the two so speech onset and end never pop.
    // Rounded vowels keep their rounding (the lift yields as production rounds);
    // in sad or empathic moments production's own incidental smiles are damped.
    const speechMix = this.speechMix.step(audible ? 1 : 0, audible ? T.speechCorners : T.speechCornersRelease, dt);
    // The lift yields the instant a vowel rounds (protecting the rounding) but
    // returns gradually, so it does not pump with every rounded phoneme.
    const rounding = Math.max(pose.mouthFunnel ?? 0, pose.mouthPucker ?? 0);
    this.roundingHeld = Math.max(rounding, this.roundingHeld * Math.exp(-dt / P.roundedReleaseSeconds));
    const roundYield = 1 - P.roundedCornerCut * smoothstep(0.08, 0.3, this.roundingHeld);
    const sensitive = clamp01(this.weights.mouth.sad.value + 0.6 * this.weights.mouth.concerned.value);
    for (const name of ROMY_LIVE_CORNER_CHANNELS) {
      let emotion = 0;
      for (const a of AFFECTS) {
        const w = this.weights.mouth[a].value;
        if (w < 0.002) continue;
        const e = ROMY_LIVE_EXPRESSIONS[a];
        const resting = e.mouth[name] ?? 0;
        emotion += w * (resting + ((e.speech[name] ?? 0) - resting) * speechMix);
      }
      if (!name.startsWith("mouthFrown")) emotion *= roundYield;
      let production = pose[name] ?? 0;
      if (name.startsWith("mouthSmile")) production *= 1 - 0.6 * sensitive;
      const atRest = Math.max(production, emotion);
      const value = atRest + (production + emotion - atRest) * speechMix;
      if (value > 0 || pose[name] !== undefined) out[name] = clamp01(value);
      else delete out[name];
    }

    // ── soft budget on combined NON-BLINK eyelid narrowing
    const ownBlink = this.blinkStart >= 0 ? blinkShape(t - this.blinkStart) : 0;
    const prodBlink = productionBlink > 0.3 ? productionBlink : 0;
    for (const side of ["Left", "Right"] as const) {
      const upper = out[`eyeBlink${side}`] ?? 0;
      if (upper > 0.45 && (ownBlink > 0.2 || prodBlink > 0.3)) continue;
      const lowerLid = out[`eyeSquint${side}`] ?? 0;
      const narrowing = upper + 0.6 * lowerLid + 0.5 * (out[`eyeLookDown${side}`] ?? 0);
      if (narrowing <= P.narrowingKnee) continue;
      const room = P.narrowingMax - P.narrowingKnee;
      const compressed = P.narrowingKnee + room * (1 - Math.exp(-(narrowing - P.narrowingKnee) / room));
      const scale = compressed / narrowing;
      out[`eyeBlink${side}`] = 0.17 + (upper - 0.17) * scale;
      out[`eyeSquint${side}`] = lowerLid * scale;
    }

    // ── head
    const posture = P.posture[phase];
    const target = { ...posture };
    for (const a of AFFECTS) {
      const w = this.weights.head[a].value;
      target.pitch += ROMY_LIVE_EXPRESSIONS[a].head.pitch * w;
      target.yaw += ROMY_LIVE_EXPRESSIONS[a].head.yaw * w;
      target.roll += ROMY_LIVE_EXPRESSIONS[a].head.roll * w;
    }
    this.headOffset.pitch.step(target.pitch, T.posture, dt);
    this.headOffset.yaw.step(target.yaw, T.posture, dt);
    this.headOffset.roll.step(target.roll, T.posture, dt);
    if (phase === "listening" && this.nodStart < 0 && t >= this.nextNodAt && this.phaseTime > 1.5) {
      if (this.nextNodAt > 0) this.nodStart = t;
      this.nextNodAt = t + this.range(6, 11);
    }
    let nod = 0;
    if (this.nodStart >= 0) {
      const k = (t - this.nodStart) / 0.9;
      if (k >= 1) this.nodStart = -1;
      else nod = Math.sin(Math.PI * k) * P.nodDeg * (k < 0.5 ? 1 : 0.9);
    }
    this.lastNodDeg = nod;
    const breath = Math.sin(t * 2 * Math.PI * P.breathHz) * P.breathDeg;
    const yawDeg = this.headOffset.yaw.value + this.headFollow.yaw.value;
    const pitchDeg = this.headOffset.pitch.value - this.headFollow.pitch.value + nod - breath;
    const rollDeg = this.headOffset.roll.value;
    let energy = 0;
    for (const a of AFFECTS) energy += ((ROMY_LIVE_EXPRESSIONS[a].headGain ?? 1) - 1) * this.weights.mouth[a].value;
    const g = 1 + energy * speechMix;
    const head = {
      pitch: headMotion.head.pitch * g + pitchDeg * 0.7 * DEG,
      yaw: headMotion.head.yaw * g + yawDeg * 0.7 * DEG,
      roll: headMotion.head.roll * g + rollDeg * 0.8 * DEG,
    };
    const neck = {
      pitch: headMotion.neck.pitch * g + pitchDeg * 0.3 * DEG,
      yaw: headMotion.neck.yaw * g + yawDeg * 0.3 * DEG,
      roll: headMotion.neck.roll * g + rollDeg * 0.2 * DEG,
    };
    return { pose: out, headMotion: { ...headMotion, active: true, head, neck } as HeadMotionPose, gazeYaw, gazePitch };
  }

  private isFirstSentenceOfTurn(input: Hyper3dLivePresenceInput) {
    return input.sentenceIndex === 0 || this.previousPhase === "thinking";
  }

  private onPhaseEntered(t: number, phase: Hyper3dLivePhase) {
    const P = ROMY_LIVE_PRESENCE;
    if (phase === "thinking") {
      this.thinkingReflected = false;
      this.thoughtThisTurn = true;
      this.gazeHoldUntil = 0;
      this.nextGazeEventAt = t + this.range(...P.thinkingAvertDelay);
      return;
    }
    if (phase === "speaking") {
      // Redirect attention to the listener; the sentence onset may glance away.
      this.gazeTarget = { yaw: 0, pitch: 0 };
      this.gazeHoldUntil = 0;
      this.nextGazeEventAt = t + 0.6;
      return;
    }
    if (phase === "post") {
      this.gazeTarget = { yaw: 0, pitch: 0 };
      this.nextGazeEventAt = t + 0.15;
      return;
    }
    // listening / idle: a new state is not held by the previous state's fixation.
    if (phase === "listening") this.thoughtThisTurn = false;
    this.gazeHoldUntil = 0;
    this.nextGazeEventAt = t + 0.6;
  }

  private setAffect(affect: Hyper3dLiveAffect, intensity: number) {
    this.affect = affect;
    this.intensity = intensity;
    this.carrying = false;
  }

  /**
   * Emotional continuity across sentences: an unchanged intent continues; a
   * neutral sentence inside a reply lets the previous feeling relax gradually
   * (never a reset at the boundary); shortly after empathy or sadness, positive
   * reactions stay gentler (excitement becomes happiness) without being blocked.
   */
  private selectSentenceAffect(
    t: number,
    text: string | null,
    sentiment: unknown,
    delivery: EzriDelivery | null = null,
    turnId: number | null = null,
  ) {
    const P = ROMY_LIVE_PRESENCE;
    // Ezri's structured delivery, when valid, replaces wording + sentiment
    // inference. The rules below (neutral relaxation, post-empathy gentleness)
    // apply to both sources unchanged.
    const choice: Hyper3dLiveAffectChoice = delivery
      ? { affect: ROMY_LIVE_DELIVERY_AFFECT[delivery.intent], intensity: delivery.intensity }
      : chooseRomyLiveAffect(text, sentiment);
    this.structuredTurn = delivery ? turnId : null;
    if (choice.affect === "concerned" || choice.affect === "sad") this.sensitiveUntil = t + P.sensitiveSeconds;
    if (choice.affect === "neutral") {
      const feeling = this.affect !== "neutral" && this.affect !== "reflective" && this.phase === "speaking";
      if (feeling) {
        this.setAffect(this.affect, Math.min(this.intensity, 0.6));
        this.carrying = true;
      } else this.setAffect("neutral", 1);
      return;
    }
    if (t < this.sensitiveUntil && POSITIVE.has(choice.affect)) {
      if (choice.affect === "excited") this.setAffect("happy", 0.75);
      else this.setAffect(choice.affect, choice.intensity * (choice.affect === "happy" ? 0.8 : 0.7));
      return;
    }
    this.setAffect(choice.affect, choice.intensity);
  }

  private planGaze(t: number, productionBlink: number) {
    const P = ROMY_LIVE_PRESENCE;
    const r = this.rand();
    const phase = this.phase;
    const onListener = Math.hypot(this.gazeTarget.yaw, this.gazeTarget.pitch) < 1.5;
    if (phase === "thinking") {
      if (!this.thinkingReflected && onListener) {
        this.thinkingReflected = true;
        if (r < P.thinkingAvertChance) {
          // One sideways, level-to-slightly-up reflection.
          const side = this.rand() < 0.5 ? -1 : 1;
          this.gazeTarget = { yaw: side * this.range(...P.thinkingAvertYaw), pitch: this.range(...P.thinkingAvertPitch) };
          this.gazeHoldUntil = t + this.range(...P.thinkingAvertHold);
          this.triggerBlink(t, productionBlink, 0.6);
        } else {
          this.gazeHoldUntil = t + this.range(...P.thinkingContactHold);
        }
      } else if (!onListener) {
        this.gazeTarget = { yaw: 0, pitch: 0 };
        this.gazeHoldUntil = t + this.range(...P.thinkingContactHold);
      } else {
        // A long wait: reflect again, then come back.
        this.thinkingReflected = false;
        this.gazeHoldUntil = t;
      }
      this.nextGazeEventAt = this.gazeHoldUntil;
      return;
    }
    if (phase === "listening") {
      if (r < P.listeningLookAwayChance && onListener) {
        const side = this.rand() < 0.5 ? -1 : 1;
        this.gazeTarget = { yaw: side * this.range(4, 7), pitch: this.range(-0.5, 1.5) };
        this.gazeHoldUntil = t + this.range(...P.listeningLookAwayHold);
        this.triggerBlink(t, productionBlink, 0.5);
      } else {
        const spot = this.rand();
        const c = P.listeningContactShare;
        this.gazeTarget = spot < c ? { yaw: 0, pitch: 0 } : { yaw: spot < c + (1 - c) / 2 ? P.fixationYawDeg : -P.fixationYawDeg, pitch: 0 };
        this.gazeHoldUntil = t + this.range(...P.listeningHold);
      }
      this.nextGazeEventAt = this.gazeHoldUntil;
      return;
    }
    if (phase === "idle") {
      // Relaxed presence: softer contact, slow unhurried shifts, never down.
      if (r < 0.2 && onListener) {
        const side = this.rand() < 0.5 ? -1 : 1;
        this.gazeTarget = { yaw: side * this.range(3, 6), pitch: this.range(-0.5, 1.5) };
        this.gazeHoldUntil = t + this.range(0.8, 1.6);
      } else {
        this.gazeTarget = { yaw: this.rand() < 0.5 ? 0 : this.range(-1.2, 1.2), pitch: 0 };
        this.gazeHoldUntil = t + this.range(2.2, 4.2);
      }
      this.nextGazeEventAt = this.gazeHoldUntil;
      return;
    }
    if (phase === "post") {
      // Approved B3 post-speech: face-scanning fixations on the listener.
      const spot = this.rand();
      this.gazeTarget = spot < 0.38 ? { yaw: 1.4, pitch: 0 } : spot < 0.76 ? { yaw: -1.4, pitch: 0 } : { yaw: 0, pitch: -2.2 };
      this.gazeHoldUntil = t + this.range(0.7, 2.2);
      this.nextGazeEventAt = this.gazeHoldUntil;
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
