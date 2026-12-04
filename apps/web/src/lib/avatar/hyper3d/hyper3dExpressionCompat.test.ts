import { describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import {
  HYPER3D_EXPRESSION_GUARD_ATTACK_SECONDS,
  HYPER3D_EXPRESSION_GUARD_LEAD_SECONDS,
  HYPER3D_EXPRESSION_GUARD_RELEASE_SECONDS,
  HYPER3D_EXPRESSION_PROTECTED_CHANNELS,
  Hyper3dExpressionSpeechGuard,
  attenuateProtectedExpression
} from "./engine/engine/avatar/Hyper3dExpressionSpeechGuard";
import { emotionToBlendshape } from "./engine/mappings/emotionToBlendshape";
import { facialCueToBlendshape } from "./engine/mappings/facialCueToBlendshape";
import type { AvatarModelId } from "./engine/mappings/avatarModelConfig";
import { hyper3dPhonemeToBlendshape } from "./engine/mappings/phonemeToBlendshape";
import { getMouthTransitionProfile } from "./engine/mappings/avatarBlendshapeConfig";
import { setHyper3dWarmthRoundingReviewCut } from "./hyper3dWarmthRoundingReview";
import { lipLandmarks, loadLipModel, measureLips, type LipLandmarks, type LipModel } from "./hyper3dLipGeometry";
import { LIP_BASELINE_ASSETS, type LipBaselineAssetId } from "./hyper3dLipBaseline";
import { createHyper3dPerformance, resolveHyper3dFrame } from "./hyper3dFrameOrchestrator";
import { AvatarController } from "./engine/engine/avatar/AvatarController";
import { ActivePresenceDirector } from "./engine/engine/avatar/hyper3dActivePresence";
import { Hyper3dWarmthYieldFollower } from "./engine/engine/avatar/hyper3dFacialLiveliness";
import { buildThreejsTalkingAvatarHeadPlan } from "./engine/engine/avatar/hyper3dThreejsTalkingAvatarHead";
import type { HeadPerformancePlan } from "./engine/engine/avatar/upstream/threejs-talking-avatar/performance";
import { analyzeSpeechAudio, type SpeechAcousticFrame } from "./engine/engine/avatar/upstream/threejs-talking-avatar/audioAnalysis";
import { avatarModelConfigs } from "./engine/mappings/avatarModelConfig";
import { ACCEPTED_LIVE_BEHAVIOUR, ACCEPTED_LIVE_BEHAVIOUR_SETTINGS, ACCEPTED_LIVE_PLAYBACK } from "./liveAvatarPayload";
import { CORPUS_PAYLOADS, loadPayload } from "./hyper3dDeadlineCorpus";
import { readWavAsPcm } from "./staticEquivalence.harness";
import { countJawCycles } from "./hyper3dDeadlineInstrumentation";
import type { AvatarPayload, EmotionName, FacialCueType, TimedEmotion, TimedFacialCue } from "./engine/types/avatarPayload";
import type { BlendshapePose } from "./engine/types/facialAnimation";

/**
 * ─────────────────────────────────────────────────────────────────────────────
 * STAGE 2, STEP 4d — EXPRESSION / LIP-SYNC COMPATIBILITY REGRESSIONS.
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * One file on purpose: the helpers read GLBs through the lip-measurement
 * tooling, which `hyper3dLipBaseline.test.ts` forbids any non-test module from
 * importing, and a single file keeps this suite in one worker. Node-only.
 *
 * Two parts: the production WARMTH layer under real acoustics (with production
 * equivalence of the guard), then the Hyper3D EXPRESSION SPEECH GUARD itself.
 *
 * It drives the REAL production frame, `resolveHyper3dFrame`, exactly as
 * `hyper3dBilabialClosure.test.ts` does — with one difference that is the
 * reason this file exists: the head plan is built from REAL ACOUSTIC FRAMES
 * analysed from the corpus WAVs, so the upstream performer produces an affect
 * frame and the production warmth layer actually runs. The older closure test
 * passes no acoustics, so its plan is `null` and the warmth layer is skipped;
 * that test is kept as it is.
 *
 * Overrides are instance-level only (a wrapped `evaluate`, the performer's own
 * `setAffectEnabled`, a stubbed presence `sample`) and exist only for the
 * EXPRESSIONS-OFF comparison. No module state is changed.
 */

const STEP_60 = 1 / 60;
const CLOSED_MM = 0.5;
const BILABIAL = new Set(["P", "B", "M"]);
const LABIODENTAL = new Set(["F", "V"]);
const ROUNDED = new Set(["UW", "OW", "AO", "UH", "W", "OY"]);
const WIDE = new Set(["IY", "EY", "AE", "EH", "IH"]);
const norm = (p: string) => p.replace(/[0-2]$/, "").toUpperCase();

const CONFIG = avatarModelConfigs["hyper3d-usc"];

const wavPathFor = (payloadPath: string) =>
  payloadPath.replace("/src/data/tuning/generated/", "/public/audio/tuning/").replace(".payload.json", ".wav");

const corpusAvailable = CORPUS_PAYLOADS.every((e) => existsSync(e.path) && existsSync(wavPathFor(e.path)));
const facesAvailable = Object.values(LIP_BASELINE_ASSETS).every((file) => existsSync(file));

type CorpusRecording = { id: string; payload: AvatarPayload; acoustics: SpeechAcousticFrame[] };
let corpusCache: CorpusRecording[] | null = null;
const loadCorpus = (): CorpusRecording[] =>
  (corpusCache ??= CORPUS_PAYLOADS.map((e) => ({
    id: e.id,
    payload: loadPayload(e.path),
    acoustics: analyzeSpeechAudio(readWavAsPcm(wavPathFor(e.path)))
  })));

// ───────────────────────────────────────────────────────────────── faces
/**
 * A face with its lip landmarks pre-resolved and the morph deltas of those
 * vertices copied into compact arrays, so measuring a frame costs a few hundred
 * multiply-adds instead of a walk over the whole mesh.
 */
type Face = {
  id: LipBaselineAssetId;
  model: LipModel;
  lm: LipLandmarks;
  seal: number;
  restWidth: number;
  region: Map<string, Float32Array>;
  regionCount: number;
};
let facesCache: Face[] | null = null;
const loadFaces = (): Face[] =>
  (facesCache ??= (Object.keys(LIP_BASELINE_ASSETS) as LipBaselineAssetId[]).map((id) => {
    const model = loadLipModel(LIP_BASELINE_ASSETS[id]);
    const lm = lipLandmarks(model);
    const region = new Map<string, Float32Array>();
    for (const [name, delta] of Object.entries(model.deltas)) {
      const out = new Float32Array(lm.region.length * 3);
      lm.region.forEach((v, i) => {
        out[i * 3] = delta[v * 3];
        out[i * 3 + 1] = delta[v * 3 + 1];
        out[i * 3 + 2] = delta[v * 3 + 2];
      });
      region.set(name, out);
    }
    return {
      id,
      model,
      lm,
      seal: measureLips(model, lm, { mouthClose: 0.1 }).apertureMM,
      restWidth: measureLips(model, lm, {}).widthMM,
      region,
      regionCount: lm.region.length
    };
  }));

/** Lip-region displacement from rest for one pose, flattened. Units: asset units. */
const regionDisplacement = (face: Face, pose: BlendshapePose, out: Float32Array) => {
  out.fill(0);
  for (const name in pose) {
    const weight = pose[name];
    const delta = weight ? face.region.get(name) : undefined;
    if (!delta) continue;
    for (let i = 0; i < out.length; i += 1) out[i] += weight * delta[i];
  }
};

/** P90 of lip-region RMS speed, mm/s, over the frames up to `untilSeconds`. */
function velocityP90(face: Face, frames: readonly RenderedFrame[], untilSeconds: number): number {
  const a = new Float32Array(face.regionCount * 3);
  const b = new Float32Array(face.regionCount * 3);
  const speeds: number[] = [];
  let previous = a;
  let current = b;
  for (let i = 0; i < frames.length && frames[i].t <= untilSeconds; i += 1) {
    regionDisplacement(face, frames[i].pose, current);
    if (i > 0) {
      let sum = 0;
      for (let k = 0; k < current.length; k += 1) {
        const d = current[k] - previous[k];
        sum += d * d;
      }
      const dt = frames[i].t - frames[i - 1].t;
      speeds.push((Math.sqrt(sum / face.regionCount) * 10) / dt);
    }
    const swap = previous;
    previous = current;
    current = swap;
  }
  return percentile(speeds, 0.9);
}

const percentile = (values: readonly number[], q: number) => {
  if (!values.length) return Number.NaN;
  const sorted = [...values].sort((x, y) => x - y);
  return sorted[Math.min(sorted.length - 1, Math.floor(q * (sorted.length - 1)))];
};
const mean = (values: readonly number[]) =>
  values.length ? values.reduce((x, y) => x + y, 0) / values.length : Number.NaN;

// ───────────────────────────────────────────────────────────────── payloads
type Label = { phoneme: string; start_time: number; end_time: number };

/** A synthetic label sequence framed by silence, built like the closure test's. */
function syntheticPayload(id: string, sequence: readonly (readonly [string, number])[], text = id): AvatarPayload {
  const phonemes: (Label & { intensity: number; id: string })[] = [];
  let t = 0;
  const push = (phoneme: string, seconds: number) => {
    phonemes.push({ id: `p${phonemes.length}`, phoneme, start_time: +t.toFixed(4), end_time: +(t + seconds).toFixed(4), intensity: 1 });
    t += seconds;
  };
  push("SIL", 0.3);
  for (const [phoneme, seconds] of sequence) push(phoneme, seconds);
  push("SIL", 0.4);
  return {
    version: "1.0", id, text, language: "en-US", audio_owned_by: "live-stream", audio_duration: t,
    phoneme_set: "arpabet", time_unit: "seconds", playback: { ...ACCEPTED_LIVE_PLAYBACK }, phonemes,
    emotions: [], facial_cues: [], pauses: [], behaviour: ACCEPTED_LIVE_BEHAVIOUR,
    behaviour_settings: ACCEPTED_LIVE_BEHAVIOUR_SETTINGS, markers: [],
    metadata: { avatar_id: "hyper3d-usc", created_at: new Date(0).toISOString(), source: "test", description: id },
    performance_seed: id
  } as unknown as AvatarPayload;
}

/**
 * Acoustic frames for a SYNTHETIC sequence, derived from its labels so the
 * upstream planner has something to plan from. Not audio and not a claim about
 * audio: the connected-speech assertions use the corpus WAVs instead.
 */
function syntheticAcoustics(payload: AvatarPayload): SpeechAcousticFrame[] {
  const out: SpeechAcousticFrame[] = [];
  const voiceless = new Set(["P", "T", "K", "F", "S", "SH", "TH", "CH", "HH"]);
  for (let t = 0; t < payload.audio_duration; t += 0.01) {
    const label = payload.phonemes.find((p) => t >= p.start_time && t < p.end_time);
    const name = label ? norm(label.phoneme) : "SIL";
    const speech = name !== "SIL";
    const voiced = speech && !voiceless.has(name);
    out.push({
      time: +t.toFixed(3),
      energy: speech ? (voiced ? 0.55 : 0.25) : 0.01,
      voicing: voiced ? 0.9 : 0.05,
      pitchHz: voiced ? 190 + 20 * Math.sin(t * 5) : 0,
      transient: speech && ["P", "B", "T", "D", "K", "G"].includes(name) ? 0.6 : 0.05,
      highFrequency: speech && ["S", "F", "SH", "V", "Z"].includes(name) ? 0.6 : 0.1
    });
  }
  return out;
}

const SEQUENCES: readonly (readonly [string, readonly (readonly [string, number])[]])[] = [
  ["held P", [["AA", 0.18], ["P", 0.3], ["AA", 0.18]]],
  ["held B", [["AA", 0.18], ["B", 0.3], ["AA", 0.18]]],
  ["held M", [["AA", 0.18], ["M", 0.3], ["AA", 0.18]]],
  ["P·B·M·P 70", [["AA", 0.15], ["P", 0.07], ["B", 0.07], ["M", 0.07], ["P", 0.07], ["AA", 0.15]]],
  ["P·B·M·P 90", [["AA", 0.15], ["P", 0.09], ["B", 0.09], ["M", 0.09], ["P", 0.09], ["AA", 0.15]]],
  ["P·B·M·P 150", [["AA", 0.15], ["P", 0.15], ["B", 0.15], ["M", 0.15], ["P", 0.15], ["AA", 0.15]]],
  ["AA·P", [["AA", 0.2], ["P", 0.09], ["SIL", 0.05]]],
  ["AA·B", [["AA", 0.2], ["B", 0.09], ["SIL", 0.05]]],
  ["AA·M", [["AA", 0.2], ["M", 0.09], ["SIL", 0.05]]],
  ["B·IY·B", [["B", 0.09], ["IY", 0.14], ["B", 0.09]]],
  ["F·AY·V", [["F", 0.1], ["AY", 0.2], ["V", 0.1]]],
  ["V·EH·R·IY", [["V", 0.09], ["EH", 0.12], ["R", 0.08], ["IY", 0.16]]],
  ["rounded W·UW·OW·AO", [["W", 0.08], ["UW", 0.18], ["OW", 0.18], ["AO", 0.18]]],
  ["wide IY·EY·AE·EH", [["IY", 0.16], ["EY", 0.16], ["AE", 0.16], ["EH", 0.16]]]
];

// ───────────────────────────────────────────────────────────────── render
type ExpressionConfig = {
  /** Upstream requested-affect text. Absent is the live path (text-only affect). */
  userText?: string;
  /** EXPRESSIONS OFF: affect, behaviour layer and Active Presence disabled. */
  expressionsOff?: boolean;
  emotion?: { name: EmotionName; intensity: number; start?: number; end?: number };
  cue?: { type: FacialCueType; intensity?: number; start?: number; end?: number };
  /** `false` runs the pre-Step-4d path (DEV comparison option). */
  guard?: boolean;
  /** Seconds rendered after the audio ends, with the conversation flags below. */
  tailSeconds?: number;
  tailState?: "listening" | "thinking" | "idle";
  /** Hold `isSpeaking` at this value for the whole run (never-speaking states). */
  speakingOverride?: boolean;
  fps?: number;
  /**
   * STEP 4f. The warmth rounded-vowel cut, through its DEV review switch. Absent
   * is production (0.80). `0` is the pre-4f warmth, used ONLY by the two
   * historical characterisation checks that pin pre-4f behaviour.
   */
  warmRoundCut?: number;
};

type RenderedFrame = { t: number; pose: BlendshapePose; guardWeight: number };
type RenderedRun = { frames: RenderedFrame[]; plan: HeadPerformancePlan | null; speechEnd: number };

function renderExpression(
  source: AvatarPayload,
  acoustics: readonly SpeechAcousticFrame[],
  config: ExpressionConfig = {}
): RenderedRun {
  const tail = config.tailSeconds ?? 0;
  const total = source.audio_duration + tail;
  const emotions: TimedEmotion[] = config.emotion
    ? [{ id: "e", emotion: config.emotion.name, start_time: config.emotion.start ?? 0, end_time: config.emotion.end ?? total, intensity: config.emotion.intensity, transition_in: 0.3, transition_out: 0.3 }]
    : [];
  const cues: TimedFacialCue[] = config.cue
    ? [{ id: "c", type: config.cue.type, start_time: config.cue.start ?? 0, end_time: config.cue.end ?? total, intensity: config.cue.intensity ?? 1 }]
    : [];
  const payload = { ...source, emotions, facial_cues: cues } as AvatarPayload;
  const controller = new AvatarController(payload);
  const evaluate = controller.evaluate.bind(controller);
  controller.evaluate = ((t: number, delta: number, options: Parameters<typeof evaluate>[2] = {}) =>
    evaluate(t, delta, {
      ...options,
      ...(config.guard === false ? { expressionSpeechGuard: false } : null),
      ...(config.expressionsOff
        ? { idleExpressionSettings: { ...(options.idleExpressionSettings as object), intensity: 0 } as never }
        : null)
    })) as typeof controller.evaluate;
  const performance = createHyper3dPerformance();
  if (config.expressionsOff) performance.setAffectEnabled(false);
  const activePresence = new ActivePresenceDirector(payload.performance_seed ?? payload.id);
  if (config.expressionsOff) (activePresence as unknown as { sample: () => unknown }).sample = () => ({ owns: false });
  const warmthYield = new Hyper3dWarmthYieldFollower();
  const plan = buildThreejsTalkingAvatarHeadPlan({
    text: payload.text,
    userText: config.userText,
    phonemes: payload.phonemes,
    acousticFrames: acoustics,
    durationSeconds: payload.audio_duration,
    segmentIntent: true
  });
  const step = 1 / (config.fps ?? 60);
  const frames: RenderedFrame[] = [];
  setHyper3dWarmthRoundingReviewCut(config.warmRoundCut ?? null);
  try {
    for (let i = 0; i * step <= total + 1e-9; i += 1) {
      const t = i * step;
      const speaking = config.speakingOverride ?? t <= payload.audio_duration;
      const resolved = resolveHyper3dFrame(
        { config: CONFIG, controller, performance, activePresence, warmthYield, headSupported: true },
        {
          timeSeconds: t,
          deltaSeconds: step,
          isSpeaking: speaking,
          isListening: !speaking && config.tailState === "listening",
          isThinking: !speaking && config.tailState === "thinking",
          plan,
          acousticFrames: acoustics
        }
      );
      frames.push({ t, pose: { ...resolved.pose }, guardWeight: controller.expressionGuardWeight() });
    }
  } finally {
    setHyper3dWarmthRoundingReviewCut(null);
  }
  return { frames, plan, speechEnd: payload.audio_duration };
}

// ───────────────────────────────────────────────────────────────── metrics
type LipMetrics = {
  closed: number;
  total: number;
  byPhoneme: Record<"P" | "B" | "M", [number, number]>;
  /** Per bilabial label: min aperture vs the face's seal reference, mm. */
  perLabel: number[];
  /** Mean jawOpen influence at each bilabial's deepest frame. */
  closureJaw: number;
  /** Mean lip-width change at closure, mm (corner spread of the closed mouth). */
  closureWidth: number;
  /** Deepest compression: lowest aperture vs seal across bilabials, mm. */
  deepestCompression: number;
  /** Mean minimum aperture over F/V labels, mm. */
  fvAperture: number;
  /** Mean F/V lower-lip drop (negative = raised toward the teeth), mm. */
  fvLowerLip: number;
  /** Mean minimum width change over rounded labels, mm (negative = narrower). */
  roundedNarrowing: number;
  /** Mean maximum protrusion over rounded labels, mm. */
  roundedProtrusion: number;
  /** Mean maximum width change over wide vowels, mm. */
  wideWidth: number;
};

const framesIn = (frames: readonly RenderedFrame[], label: Label) =>
  frames.filter((f) => f.t >= label.start_time && f.t < label.end_time);

function lipMetrics(face: Face, frames: readonly RenderedFrame[], labels: readonly Label[]): LipMetrics {
  const byPhoneme: LipMetrics["byPhoneme"] = { P: [0, 0], B: [0, 0], M: [0, 0] };
  const perLabel: number[] = [];
  const jaw: number[] = [];
  const width: number[] = [];
  const fv: number[] = [];
  const fvLow: number[] = [];
  const roundW: number[] = [];
  const roundP: number[] = [];
  const wideW: number[] = [];
  let closed = 0;
  for (const label of labels) {
    const name = norm(label.phoneme);
    const inside = framesIn(frames, label);
    if (!inside.length) continue;
    const measured = () => inside.map((f) => ({ f, m: measureLips(face.model, face.lm, f.pose) }));
    if (BILABIAL.has(name)) {
      const rows = measured();
      let best = rows[0];
      for (const row of rows) if (row.m.apertureMM < best.m.apertureMM) best = row;
      const aperture = best.m.apertureMM - face.seal;
      const isClosed = aperture <= CLOSED_MM;
      perLabel.push(aperture);
      jaw.push(best.f.pose.jawOpen ?? 0);
      width.push(best.m.widthMM - face.restWidth);
      const bucket = byPhoneme[name as "P" | "B" | "M"];
      bucket[1] += 1;
      if (isClosed) {
        bucket[0] += 1;
        closed += 1;
      }
    } else if (LABIODENTAL.has(name)) {
      const rows = measured();
      fv.push(Math.min(...rows.map((r) => r.m.apertureMM)));
      fvLow.push(Math.min(...rows.map((r) => r.m.lowerLipDropMM)));
    } else if (ROUNDED.has(name)) {
      const rows = measured();
      roundW.push(Math.min(...rows.map((r) => r.m.widthMM - face.restWidth)));
      roundP.push(Math.max(...rows.map((r) => r.m.protrusionMM)));
    } else if (WIDE.has(name)) {
      wideW.push(Math.max(...measured().map((r) => r.m.widthMM - face.restWidth)));
    }
  }
  return {
    closed,
    total: perLabel.length,
    byPhoneme,
    perLabel,
    closureJaw: mean(jaw),
    closureWidth: mean(width),
    deepestCompression: perLabel.length ? Math.min(...perLabel) : Number.NaN,
    fvAperture: mean(fv),
    fvLowerLip: mean(fvLow),
    roundedNarrowing: mean(roundW),
    roundedProtrusion: mean(roundP),
    wideWidth: mean(wideW)
  };
}

const jawCycles = (frames: readonly RenderedFrame[]) => countJawCycles(frames.map((f) => f.pose.jawOpen ?? 0));

/** Largest per-frame change of any listed channel in the final pose. */
function maxStep(frames: readonly RenderedFrame[], channels: readonly string[], from = 0, to = Infinity): number {
  let max = 0;
  for (let i = 1; i < frames.length; i += 1) {
    if (frames[i].t < from || frames[i].t > to) continue;
    for (const name of channels) {
      const step = Math.abs((frames[i].pose[name] ?? 0) - (frames[i - 1].pose[name] ?? 0));
      if (step > max) max = step;
    }
  }
  return max;
}

/** Peak and mean of one channel over a time window, final pose. */
function channelStats(frames: readonly RenderedFrame[], name: string, from = 0, to = Infinity) {
  const values = frames.filter((f) => f.t >= from && f.t <= to).map((f) => f.pose[name] ?? 0);
  return { max: values.length ? Math.max(...values) : 0, mean: mean(values) };
}

const SMILE_CHANNELS = ["mouthSmileLeft", "mouthSmileRight", "mouthDimpleLeft", "mouthDimpleRight"] as const;
const LOWER_FACE_CHANNELS = [
  "jawOpen", "mouthClose", "mouthFunnel", "mouthPucker", "mouthRollUpper", "mouthRollLower",
  "mouthUpperUpLeft", "mouthUpperUpRight", "mouthLowerDownLeft", "mouthLowerDownRight",
  "mouthShrugUpper", "mouthShrugLower", "mouthPressLeft", "mouthPressRight",
  "mouthStretchLeft", "mouthStretchRight", "mouthFrownLeft", "mouthFrownRight", ...SMILE_CHANNELS
] as const;


// ══════════════════════════ WARMTH UNDER REAL ACOUSTICS ══════════════════════════

/**
 * ─────────────────────────────────────────────────────────────────────────────
 * STAGE 2, STEP 4d — THE PRODUCTION WARMTH LAYER UNDER REAL ACOUSTICS.
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * `hyper3dBilabialClosure.test.ts` renders with no acoustic frames, so the head
 * plan is `null`, the performer produces no affect frame and the production
 * warmth layer never runs there. That test is unchanged. This file renders the
 * same four aligned recordings with acoustic frames analysed from their real
 * WAVs, so the plan exists and the affect path is the one a live session runs.
 *
 * It covers, across all eight evaluated faces:
 *   - the neutral production affect (the live path: assistant text only),
 *   - requested warm, concerned, question and emphatic affects,
 *   - EXPRESSIONS OFF as the comparison,
 * and pins production equivalence of the Step 4d guard: with no emotion or cue
 * authored, the guarded and pre-guard paths render identical FINAL weights.
 *
 * THE WARMTH ROUNDING TRADE-OFF is recorded here, not changed: warm keeps the
 * mouth corners up through rounded vowels (yield floor 0.40), which measurably
 * reduces rounded narrowing. The bounds pin today's behaviour so a later change
 * to it is a deliberate one.
 */

const AFFECTS: Record<string, ExpressionConfig> = {
  off: { expressionsOff: true },
  neutral: {},
  warm: { userText: "please sound warm and friendly" },
  concerned: { userText: "please sound concerned" },
  question: { userText: "please sound curious" },
  emphatic: { userText: "please sound serious" },
  /**
   * STEP 4f. The same warm request with the warmth rounded-vowel cut disabled —
   * the pre-4f warmth. Used ONLY by the two historical characterisation checks
   * below, which pin pre-4f behaviour; every other check in this suite runs the
   * production configuration (cut 0.80), so Step 4d and Step 4f are exercised
   * together everywhere else. The corrected warmth is asserted in
   * `hyper3dWarmthRounding.test.ts`.
   */
  warmPre4f: { userText: "please sound warm and friendly", warmRoundCut: 0 }
};
const EXPECTED_AFFECT: Record<string, string> = {
  neutral: "neutral",
  warm: "warm",
  concerned: "concerned",
  question: "question",
  emphatic: "emphatic"
};
const EXPECTED_CYCLES: Record<string, number> = {
  "david-natural-speech-paragraph": 44,
  "14-natural-mixed": 5,
  "15-fast-mixed": 3,
  "16-slow-mixed": 5
};

const available = corpusAvailable && facesAvailable;
const describeCorpus = available ? describe : describe.skip;

describe("approved lip-sync constants this file depends on", () => {
  it("B intensity is 0.90 and the jaw seal speed is 40/s on hyper3d-usc", () => {
    expect((hyper3dPhonemeToBlendshape as Record<string, { defaultIntensity: number }>).B.defaultIntensity).toBe(0.9);
    expect(getMouthTransitionProfile("hyper3d-usc")?.sealSpeed).toBe(40);
  });
});

describeCorpus("production warmth with real WAV acoustics — four recordings, eight faces", () => {
  const corpus = available ? loadCorpus() : [];
  const faces = available ? loadFaces() : [];
  const runs = new Map<string, Map<string, RenderedRun>>();
  for (const [name, config] of Object.entries(AFFECTS)) {
    const byRecording = new Map<string, RenderedRun>();
    for (const recording of corpus) byRecording.set(recording.id, renderExpression(recording.payload, recording.acoustics, config));
    runs.set(name, byRecording);
  }
  /** Per affect, per face, summed over the four recordings. */
  const summary = (affect: string) =>
    faces.map((face) => {
      let closed = 0;
      let total = 0;
      const sums = { P: [0, 0], B: [0, 0], M: [0, 0] } as Record<string, number[]>;
      const lists: Record<string, number[]> = {};
      for (const recording of corpus) {
        const run = runs.get(affect)!.get(recording.id)!;
        const m = lipMetrics(face, run.frames, recording.payload.phonemes);
        closed += m.closed;
        total += m.total;
        for (const p of ["P", "B", "M"] as const) {
          sums[p][0] += m.byPhoneme[p][0];
          sums[p][1] += m.byPhoneme[p][1];
        }
        for (const key of ["closureJaw", "closureWidth", "deepestCompression", "fvAperture", "fvLowerLip", "roundedNarrowing", "roundedProtrusion", "wideWidth"] as const)
          (lists[key] ??= []).push(m[key]);
      }
      const avg = (key: string) => {
        const values = lists[key].filter(Number.isFinite);
        return values.reduce((a, b) => a + b, 0) / values.length;
      };
      return {
        face: face.id,
        closed,
        total,
        P: sums.P,
        B: sums.B,
        M: sums.M,
        closureJaw: avg("closureJaw"),
        closureWidth: avg("closureWidth"),
        deepestCompression: Math.min(...lists.deepestCompression),
        fvAperture: avg("fvAperture"),
        fvLowerLip: avg("fvLowerLip"),
        roundedNarrowing: avg("roundedNarrowing"),
        roundedProtrusion: avg("roundedProtrusion"),
        wideWidth: avg("wideWidth")
      };
    });
  const summaries = new Map(Object.keys(AFFECTS).map((affect) => [affect, available ? summary(affect) : []]));
  const david = corpus.find((r) => r.id === "david-natural-speech-paragraph");
  const velocityMemo = new Map<string, number>();
  /** Velocity P90 on the david paragraph, computed once per affect and face. */
  const velocity = (affect: string, faceIndex: number) => {
    const key = `${affect}:${faceIndex}`;
    if (!velocityMemo.has(key))
      velocityMemo.set(key, velocityP90(faces[faceIndex], runs.get(affect)!.get(david!.id)!.frames, david!.payload.audio_duration));
    return velocityMemo.get(key)!;
  };

  it("resolves the intended affect on every recording — nothing silently falls back to neutral", () => {
    for (const [affect, expected] of Object.entries(EXPECTED_AFFECT)) {
      for (const recording of corpus) {
        const plan = runs.get(affect)!.get(recording.id)!.plan;
        expect(plan, `${affect}/${recording.id} has a plan`).not.toBeNull();
        expect(plan!.affect, `${affect}/${recording.id}`).toBe(expected);
      }
    }
  });

  it("the warmth layer is genuinely active under warm and absent under neutral", () => {
    for (const recording of corpus) {
      const end = recording.payload.audio_duration;
      const warm = runs.get("warm")!.get(recording.id)!;
      const neutral = runs.get("neutral")!.get(recording.id)!;
      const off = runs.get("off")!.get(recording.id)!;
      // Warm puts real smile, cheek and lid softening on the rendered face…
      expect(channelStats(warm.frames, "mouthSmileLeft", 0, end).max, recording.id).toBeGreaterThan(0.3);
      expect(channelStats(warm.frames, "cheekSquintLeft", 0, end).max, recording.id).toBeGreaterThan(0.3);
      expect(channelStats(warm.frames, "eyeSquintLeft", 0, end).max, recording.id).toBeGreaterThan(0.1);
      // …neutral does not, and neither does expressions-off.
      expect(channelStats(neutral.frames, "cheekSquintLeft", 0, end).max, recording.id).toBeLessThan(0.06);
      expect(channelStats(off.frames, "cheekSquintLeft", 0, end).max, recording.id).toBeLessThan(0.06);
    }
  });

  it("neutral production renders the approved Romy baseline and matches expressions-off on every face", () => {
    const neutral = summaries.get("neutral")!;
    const off = summaries.get("off")!;
    const romy = neutral.find((row) => row.face === "hyper3d_arfv2")!;
    expect(`${romy.closed}/${romy.total}`).toBe("28/50");
    expect(romy.P).toEqual([13, 20]);
    expect(romy.B).toEqual([3, 14]);
    expect(romy.M).toEqual([12, 16]);
    neutral.forEach((row, i) => {
      expect(row.closed, row.face).toBe(off[i].closed);
      expect(row.closureJaw, row.face).toBeCloseTo(off[i].closureJaw, 6);
      expect(row.fvAperture, row.face).toBeCloseTo(off[i].fvAperture, 1);
      expect(row.roundedNarrowing, row.face).toBeCloseTo(off[i].roundedNarrowing, 1);
    });
  });

  it("keeps the approved jaw cycles (44 / 5 / 3 / 5) under every affect", () => {
    for (const affect of Object.keys(AFFECTS)) {
      for (const recording of corpus) {
        expect(jawCycles(runs.get(affect)!.get(recording.id)!.frames), `${affect}/${recording.id}`).toBe(EXPECTED_CYCLES[recording.id]);
      }
    }
  });

  it("no affect reduces P/B/M closure or adds jaw at closure on any face", () => {
    const neutral = summaries.get("neutral")!;
    for (const affect of ["warm", "concerned", "question", "emphatic"]) {
      summaries.get(affect)!.forEach((row, i) => {
        expect(row.closed, `${affect}/${row.face}`).toBeGreaterThanOrEqual(neutral[i].closed);
        expect(row.closureJaw, `${affect}/${row.face}`).toBeLessThanOrEqual(neutral[i].closureJaw + 1e-3);
        // Compression stays within 0.25 mm of neutral's deepest bilabial.
        expect(row.deepestCompression, `${affect}/${row.face}`).toBeGreaterThan(neutral[i].deepestCompression - 0.25);
      });
    }
  });

  it("concerned, question and emphatic leave the lips exactly where neutral puts them", () => {
    const neutral = summaries.get("neutral")!;
    for (const affect of ["concerned", "question", "emphatic"]) {
      summaries.get(affect)!.forEach((row, i) => {
        expect(row.closed, `${affect}/${row.face}`).toBe(neutral[i].closed);
        expect(row.fvAperture, `${affect}/${row.face}`).toBeCloseTo(neutral[i].fvAperture, 1);
        expect(row.roundedNarrowing, `${affect}/${row.face}`).toBeCloseTo(neutral[i].roundedNarrowing, 1);
        expect(row.wideWidth, `${affect}/${row.face}`).toBeCloseTo(neutral[i].wideWidth, 1);
      });
    }
  });

  it("records the pre-4f warm F/V and rounded-vowel trade-off without changing it", () => {
    const neutral = summaries.get("neutral")!;
    // STEP 4f: this characterisation pins the PRE-4f warmth, so it reads the
    // correction-disabled run. Its assertions are unchanged.
    summaries.get("warmPre4f")!.forEach((row, i) => {
      const base = neutral[i];
      // F/V: lower lip at least as close to the teeth as neutral, aperture within 0.5 mm.
      expect(row.fvLowerLip, row.face).toBeLessThanOrEqual(base.fvLowerLip + 0.05);
      expect(Math.abs(row.fvAperture - base.fvAperture), row.face).toBeLessThan(0.5);
      /**
       * ROUNDING — THE RECORDED TRADE-OFF, MEASURED STEP 4d (real acoustics).
       * In connected speech warm cancels essentially all rounded-vowel narrowing:
       * neutral narrows the mouth 2.4-3.4 mm below rest; warm leaves it between
       * -0.45 and +0.77 mm — a loss of 87-132 % of the narrowing, and about half
       * the protrusion (ratio 0.47-0.56). Far larger than the 31 % the synthetic
       * W·UW·OW·AO sequence shows, because corpus rounded labels are short and
       * the warmth yield floor (0.40) never lets the corners fully release.
       * PINNED AS IT IS. Changing it is warmth tuning, which is out of scope.
       */
      const loss = 1 - row.roundedNarrowing / base.roundedNarrowing;
      expect(loss, row.face).toBeGreaterThan(0.75);
      expect(loss, row.face).toBeLessThan(1.45);
      expect(row.roundedProtrusion / base.roundedProtrusion, row.face).toBeGreaterThan(0.4);
      expect(row.roundedProtrusion / base.roundedProtrusion, row.face).toBeLessThan(0.65);
      // Closed mouth is wider under warm — the smile through the seal.
      expect(row.closureWidth, row.face).toBeGreaterThan(base.closureWidth);
      expect(row.closureWidth - base.closureWidth, row.face).toBeLessThan(3.5);
    });
  });

  it("mouth movement velocity stays within the Step 3d limit (+3.5 %) on every face", () => {
    if (!david) return;
    faces.forEach((face, i) => {
      const neutral = velocity("neutral", i);
      expect(neutral, face.id).toBeCloseTo(velocity("off", i), 6);
      for (const affect of ["warm", "concerned", "question", "emphatic"]) {
        expect(velocity(affect, i) / neutral, `${affect}/${face.id}`).toBeLessThan(1.035);
      }
    });
  }, 300_000);

  it("pre-4f expression transitions stay smooth: no smile, cheek or lid step above the warmth follower's", () => {
    for (const recording of corpus) {
      const end = recording.payload.audio_duration;
      // STEP 4f: the 0.07 smile bound characterises the PRE-4f warmth (measured
      // 0.060), so it reads the correction-disabled run; its bounds are unchanged.
      // The corrected warmth carries the separately approved 0.112 bound in
      // `hyper3dWarmthRounding.test.ts`.
      const warm = runs.get("warmPre4f")!.get(recording.id)!.frames;
      expect(maxStep(warm, SMILE_CHANNELS, 0, end), recording.id).toBeLessThan(0.07);
      expect(maxStep(warm, ["cheekSquintLeft", "cheekSquintRight"], 0, end), recording.id).toBeLessThan(0.08);
      expect(maxStep(warm, ["eyeSquintLeft", "eyeSquintRight"], 0, end), recording.id).toBeLessThan(0.12);
    }
  });

  it("prints the per-face table", () => {
    const lines = ["", "=== STEP 4d — production warmth, real acoustics (sum of 4 recordings) ==="];
    lines.push("affect".padEnd(10) + "face".padEnd(16) + "closed".padStart(8) + "P".padStart(7) + "B".padStart(7) + "M".padStart(7) + "jaw@cl".padStart(8) + "widthCl".padStart(9) + "deepest".padStart(9) + "fvAp".padStart(7) + "fvLow".padStart(7) + "rndW".padStart(7) + "rndP".padStart(7) + "wideW".padStart(7));
    for (const [affect, rows] of summaries) {
      for (const row of rows) {
        lines.push(
          affect.padEnd(10) + row.face.padEnd(16) + `${row.closed}/${row.total}`.padStart(8) + row.P.join("/").padStart(7) + row.B.join("/").padStart(7) + row.M.join("/").padStart(7) +
          row.closureJaw.toFixed(3).padStart(8) + row.closureWidth.toFixed(2).padStart(9) + row.deepestCompression.toFixed(2).padStart(9) +
          row.fvAperture.toFixed(2).padStart(7) + row.fvLowerLip.toFixed(2).padStart(7) + row.roundedNarrowing.toFixed(2).padStart(7) + row.roundedProtrusion.toFixed(2).padStart(7) + row.wideWidth.toFixed(2).padStart(7)
        );
      }
    }
    if (david) {
      lines.push("", "velocity P90 mm/s, david paragraph:");
      faces.forEach((face, i) => {
        lines.push(face.id.padEnd(16) + Object.keys(AFFECTS).map((a) => `${a} ${velocity(a, i).toFixed(1)}`).join("  "));
      });
    }
    console.info(lines.join("\n"));
    expect(lines.length).toBeGreaterThan(10);
  }, 300_000);
});

/**
 * PRODUCTION EQUIVALENCE. Every Hyper3D live frame has no emotion and no cue,
 * so the guard must not change a single rendered weight. The pre-guard path is
 * `expressionSpeechGuard: false`, which skips the guard block entirely.
 */
describeCorpus("Step 4d production equivalence — final weights, guarded vs pre-guard", () => {
  const corpus = available ? loadCorpus() : [];
  const same = (a: RenderedRun, b: RenderedRun) => expect(a.frames.map((f) => f.pose)).toEqual(b.frames.map((f) => f.pose));

  it("neutral production text, all four recordings, including a 3 s listening tail", () => {
    for (const recording of corpus) {
      const config: ExpressionConfig = { tailSeconds: 3, tailState: "listening" };
      same(renderExpression(recording.payload, recording.acoustics, config), renderExpression(recording.payload, recording.acoustics, { ...config, guard: false }));
    }
  });

  it("warm, concerned, question and emphatic text, with a thinking tail", () => {
    const recording = corpus.find((r) => r.id === "14-natural-mixed")!;
    for (const userText of ["please sound warm and friendly", "please sound concerned", "please sound curious", "please sound serious"]) {
      const config: ExpressionConfig = { userText, tailSeconds: 2, tailState: "thinking" };
      same(renderExpression(recording.payload, recording.acoustics, config), renderExpression(recording.payload, recording.acoustics, { ...config, guard: false }));
    }
  });

  it("warm reached through the live text-only path, as a positive sentence would", () => {
    const recording = corpus.find((r) => r.id === "15-fast-mixed")!;
    const payload = { ...recording.payload, text: "I am so glad you are here. That is great to hear." };
    const guarded = renderExpression(payload, recording.acoustics, {});
    expect(guarded.plan?.affect).toBe("warm");
    expect(guarded.plan?.intent.source).toBe("text-fallback");
    same(guarded, renderExpression(payload, recording.acoustics, { guard: false }));
  });

  it("listening, thinking and idle without speech", () => {
    const silent = syntheticPayload("silence", [["SIL", 4]]);
    for (const tailState of ["listening", "thinking", "idle"] as const) {
      const config: ExpressionConfig = { speakingOverride: false, tailState };
      same(renderExpression(silent, [], config), renderExpression(silent, [], { ...config, guard: false }));
    }
  });

  it("speech ending: the lower face settles identically and the guard never moves a weight", () => {
    const recording = corpus.find((r) => r.id === "16-slow-mixed")!;
    const guarded = renderExpression(recording.payload, recording.acoustics, { tailSeconds: 3, tailState: "listening" });
    const end = recording.payload.audio_duration;
    expect(maxStep(guarded.frames, LOWER_FACE_CHANNELS, end, end + 3)).toBeLessThan(0.05);
  });
});


// ══════════════════════════ THE EXPRESSION SPEECH GUARD ══════════════════════════

/**
 * ─────────────────────────────────────────────────────────────────────────────
 * STAGE 2, STEP 4d — THE HYPER3D EXPRESSION SPEECH GUARD.
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * The emotion and facial-cue layers are unused by live Hyper3D sessions today,
 * but on this model nothing stopped them writing the articulation channels
 * (`protectLipsync` keys off the coordinated layer, which `hyper3d-usc` does not
 * run). Step 4c measured the consequences. These tests drive both layers
 * through the REAL production frame and compare each against the IDENTICAL
 * production render without the expression — so warmth, presence and every
 * lip-sync correction are on both sides and are never attributed to the guard.
 *
 * Every guarded result is also checked to still SHOW the expression where it
 * safely can (lids during speech; the mouth region once speech ends) — passing
 * lip-sync by blanking the face would not count. And the unguarded path is kept as a control, so a test that cannot
 * detect the defect fails here rather than passing vacuously.
 */

// ──────────────────────────────────────────────────────────────── unit
describe("the guard itself", () => {
  it("protects every articulation channel, plus the shared corner shapes, and nothing above the mouth", () => {
    const set = new Set(HYPER3D_EXPRESSION_PROTECTED_CHANNELS);
    for (const name of [
      "jawOpen", "jawForward", "jawLeft", "jawRight", "mouthClose", "mouthFunnel", "mouthPucker",
      "mouthRollUpper", "mouthRollLower", "mouthUpperUpLeft", "mouthUpperUpRight", "mouthLowerDownLeft",
      "mouthLowerDownRight", "mouthShrugUpper", "mouthShrugLower", "mouthPressLeft", "mouthPressRight",
      "mouthStretchLeft", "mouthStretchRight", "mouthSmileLeft", "mouthSmileRight", "mouthDimpleLeft",
      "mouthDimpleRight", "mouthFrownLeft", "mouthFrownRight",
      // measured to reach the lips through the production frame
      "cheekSquintLeft", "cheekSquintRight", "cheekPuff", "noseSneerLeft", "noseSneerRight"
    ]) expect(set.has(name), name).toBe(true);
    for (const name of [
      "browInnerUp", "browOuterUpLeft", "browOuterUpRight", "browDownLeft", "browDownRight", "eyeWideLeft",
      "eyeWideRight", "eyeSquintLeft", "eyeSquintRight", "eyeBlinkLeft", "eyeBlinkRight", "eyeLookUpLeft",
      "eyeLookDownLeft", "eyeLookInLeft", "eyeLookOutLeft"
    ]) expect(set.has(name), name).toBe(false);
  });

  it("covers every speech channel any emotion or facial cue in the shipped tables writes", () => {
    const upper = /^(brow|eye)/;
    for (const definition of Object.values(emotionToBlendshape))
      for (const name of Object.keys(definition.pose))
        if (!upper.test(name)) expect(HYPER3D_EXPRESSION_PROTECTED_CHANNELS, `${definition.emotion}.${name}`).toContain(name);
    for (const [type, definition] of Object.entries(facialCueToBlendshape))
      for (const name of Object.keys(definition.pose))
        if (!upper.test(name)) expect(HYPER3D_EXPRESSION_PROTECTED_CHANNELS, `${type}.${name}`).toContain(name);
  });

  it("is a ramp, not a switch: attack, release and the per-frame step at 30/60/120 Hz", () => {
    for (const hz of [30, 60, 120]) {
      const guard = new Hyper3dExpressionSpeechGuard();
      // The first step after construction or reset primes to its target.
      expect(guard.step(false, 1 / hz)).toBe(0);
      let previous = 0;
      let maxStepUp = 0;
      for (let i = 0; i < hz; i += 1) {
        const w = guard.step(true, 1 / hz);
        maxStepUp = Math.max(maxStepUp, w - previous);
        previous = w;
      }
      expect(guard.weight).toBe(1);
      // One frame of attack moves at most 1 - exp(-dt / tau).
      expect(maxStepUp).toBeLessThanOrEqual(1 - Math.exp(-1 / hz / HYPER3D_EXPRESSION_GUARD_ATTACK_SECONDS) + 1e-9);
      let maxStepDown = 0;
      for (let i = 0; i < hz * 3; i += 1) {
        const w = guard.step(false, 1 / hz);
        maxStepDown = Math.max(maxStepDown, previous - w);
        previous = w;
      }
      expect(guard.weight).toBe(0);
      expect(maxStepDown).toBeLessThanOrEqual(1 - Math.exp(-1 / hz / HYPER3D_EXPRESSION_GUARD_RELEASE_SECONDS) + 1e-9);
    }
    // The lead is long enough for the attack to finish before a label starts.
    expect(1 - Math.exp(-HYPER3D_EXPRESSION_GUARD_LEAD_SECONDS / HYPER3D_EXPRESSION_GUARD_ATTACK_SECONDS)).toBeGreaterThan(0.97);
    // A primed-engaged guard after reset protects from its very first frame.
    const fresh = new Hyper3dExpressionSpeechGuard();
    expect(fresh.step(true, 1 / 60)).toBe(1);
    fresh.reset();
    expect(fresh.weight).toBe(0);
    expect(fresh.step(true, 1 / 60)).toBe(1);
  });

  it("scales only protected keys, never adds one, and is the identity at weight 0", () => {
    const pose = { jawOpen: 0.08, mouthSmileLeft: 0.2, eyeWideLeft: 0.35, browInnerUp: 0.2, eyeSquintLeft: 0.1 };
    const untouched = { ...pose };
    attenuateProtectedExpression(pose, 0);
    expect(pose).toEqual(untouched);
    attenuateProtectedExpression(pose, 0.5);
    expect(pose).toEqual({ jawOpen: 0.04, mouthSmileLeft: 0.1, eyeWideLeft: 0.35, browInnerUp: 0.2, eyeSquintLeft: 0.1 });
    attenuateProtectedExpression(pose, 1);
    expect(pose).toEqual({ eyeWideLeft: 0.35, browInnerUp: 0.2, eyeSquintLeft: 0.1 });
  });
});

// ──────────────────────────────────────────────────────────────── non-Hyper3D
describe("non-Hyper3D models are untouched", () => {
  it("female and miniface-male render identically with the option on or off, and never step the guard", () => {
    const payload = syntheticPayload("non-hyper3d", [["AA", 0.18], ["B", 0.09], ["UW", 0.18], ["M", 0.09], ["IY", 0.18]]);
    const withExpression = {
      ...payload,
      emotions: [{ id: "e", emotion: "surprised" as EmotionName, start_time: 0, end_time: payload.audio_duration, intensity: 1, transition_in: 0.3, transition_out: 0.3 }],
      facial_cues: [{ id: "c", type: "full_smile" as FacialCueType, start_time: 0, end_time: payload.audio_duration, intensity: 1 }]
    };
    for (const modelId of ["female", "miniface-male"] as AvatarModelId[]) {
      const a = new AvatarController(withExpression);
      const b = new AvatarController(withExpression);
      for (let t = 0; t <= payload.audio_duration; t += 1 / 60) {
        const fa = a.evaluate(t, 1 / 60, { modelId, playbackActive: true, audioPlaying: true });
        const fb = b.evaluate(t, 1 / 60, { modelId, playbackActive: true, audioPlaying: true, expressionSpeechGuard: false });
        expect(fa.outputPose, `${modelId} @${t.toFixed(3)}`).toEqual(fb.outputPose);
        expect(a.expressionGuardWeight()).toBe(0);
      }
    }
  });
});

// ──────────────────────────────────────────────────────────────── corpus
const EMOTIONS: EmotionName[] = ["surprised", "happy", "sad", "concerned"];
const INTENSITIES = [0.3, 0.6, 1];
/** Every shipped cue that writes a mouth channel, plus the two upper-face controls. */
const CUES: FacialCueType[] = ["full_smile", "small_smile", "lip_press", "frown", "cheek_raise", "brow_raise"];


describeCorpus("emotions and facial cues through the production frame — four recordings, eight faces", () => {
  const corpus = available ? loadCorpus() : [];
  const faces = available ? loadFaces() : [];
  const render = (config: ExpressionConfig) => new Map(corpus.map((r) => [r.id, renderExpression(r.payload, r.acoustics, config)] as const));
  const baseline = render({});
  const configs: Record<string, ExpressionConfig> = {};
  for (const name of EMOTIONS) for (const intensity of INTENSITIES) configs[`${name}@${intensity}`] = { emotion: { name, intensity } };
  for (const type of CUES) configs[`cue:${type}`] = { cue: { type } };
  const guarded = new Map(Object.entries(configs).map(([key, config]) => [key, render(config)] as const));
  const unguarded = new Map(
    ["surprised@1", "happy@1", "cue:full_smile"].map(
      (key) => [key, render({ ...configs[key], guard: false })] as const
    )
  );

  /** Sum of the four recordings' lip metrics, per face. */
  const perFace = (runs: Map<string, RenderedRun>) =>
    faces.map((face) => {
      const rows = corpus.map((r) => lipMetrics(face, runs.get(r.id)!.frames, r.payload.phonemes));
      const avg = (key: "closureJaw" | "fvAperture" | "fvLowerLip" | "roundedNarrowing" | "roundedProtrusion" | "wideWidth") => {
        const values = rows.map((row) => row[key]).filter(Number.isFinite);
        return values.reduce((a, b) => a + b, 0) / values.length;
      };
      return {
        face: face.id,
        closed: rows.reduce((s, row) => s + row.closed, 0),
        labels: rows.flatMap((row) => row.perLabel),
        closureJaw: avg("closureJaw"),
        deepest: Math.min(...rows.map((row) => row.deepestCompression)),
        fvAperture: avg("fvAperture"),
        fvLowerLip: avg("fvLowerLip"),
        roundedNarrowing: avg("roundedNarrowing"),
        roundedProtrusion: avg("roundedProtrusion"),
        wideWidth: avg("wideWidth")
      };
    });
  const base = available ? perFace(baseline) : [];
  const guardedRows = new Map([...guarded].map(([key, runs]) => [key, perFace(runs)] as const));

  it("the control: unguarded surprised, happy and full_smile still show the Step 4c defects", () => {
    const romy = faces.findIndex((f) => f.id === "hyper3d_arfv2");
    expect(perFace(unguarded.get("surprised@1")!)[romy].closed).toBeLessThan(base[romy].closed - 10);
    expect(perFace(unguarded.get("happy@1")!)[romy].roundedNarrowing).toBeGreaterThan(base[romy].roundedNarrowing + 0.5);
    const david = corpus.find((r) => r.id === "david-natural-speech-paragraph")!;
    expect(maxStep(unguarded.get("cue:full_smile")!.get(david.id)!.frames, SMILE_CHANNELS, 0, david.payload.audio_duration)).toBeGreaterThan(0.1);
  }, 120_000);

  it("no guarded emotion or cue reduces closure, opens the jaw at closure or over-compresses — any face", () => {
    for (const [key, rows] of guardedRows) {
      rows.forEach((row, i) => {
        const b = base[i];
        const where = `${key}/${row.face}`;
        /**
         * Closure may not drop — with one measurement-level exception, measured
         * and pinned rather than tolerated in general: a label may change state
         * only if its aperture moved by less than 0.01 mm. The one case is
         * Bianca's `eyeWide` target, which carries a stray 0.003-0.004 mm weight
         * on her lip-margin landmark vertices; `surprised` widens the eyes, and
         * a B that sits 0.003 mm inside the 0.5 mm line (0.497 -> 0.501) reads
         * as open. That is an asset weight, not lip articulation, and the lids
         * are deliberately unguarded.
         */
        row.labels.forEach((aperture, n) => {
          const wasClosed = b.labels[n] <= 0.5;
          if (wasClosed && aperture > 0.5) expect(Math.abs(aperture - b.labels[n]), `${where} label ${n} reopened`).toBeLessThan(0.01);
        });
        expect(row.closed, where).toBeGreaterThanOrEqual(b.closed - row.labels.filter((a, n) => b.labels[n] <= 0.5 && a > 0.5).length);
        expect(row.closureJaw, where).toBeLessThanOrEqual(b.closureJaw + 1e-4);
        expect(row.deepest, where).toBeGreaterThan(b.deepest - 0.1);
        // Every bilabial label within 0.1 mm of the production aperture.
        row.labels.forEach((aperture, n) => expect(Math.abs(aperture - b.labels[n]), `${where} label ${n}`).toBeLessThan(0.1));
      });
    }
  });

  it("no guarded emotion or cue costs rounded-vowel, F/V or wide-vowel articulation — any face", () => {
    for (const [key, rows] of guardedRows) {
      rows.forEach((row, i) => {
        const b = base[i];
        const where = `${key}/${row.face}`;
        expect(row.roundedNarrowing, where).toBeLessThan(b.roundedNarrowing + 0.1);
        expect(row.roundedProtrusion, where).toBeGreaterThan(b.roundedProtrusion - 0.1);
        expect(Math.abs(row.fvAperture - b.fvAperture), where).toBeLessThan(0.1);
        expect(row.fvLowerLip, where).toBeLessThan(b.fvLowerLip + 0.1);
        expect(Math.abs(row.wideWidth - b.wideWidth), where).toBeLessThan(0.5);
      });
    }
  });

  it("keeps the approved jaw cycles and adds no mouth oscillation or abrupt smile step", () => {
    const expected: Record<string, number> = { "david-natural-speech-paragraph": 44, "14-natural-mixed": 5, "15-fast-mixed": 3, "16-slow-mixed": 5 };
    for (const [key, runs] of guarded) {
      for (const recording of corpus) {
        const run = runs.get(recording.id)!;
        const end = recording.payload.audio_duration;
        const where = `${key}/${recording.id}`;
        expect(jawCycles(run.frames), where).toBe(expected[recording.id]);
        const baseFrames = baseline.get(recording.id)!.frames;
        expect(maxStep(run.frames, SMILE_CHANNELS, 0, end), where).toBeLessThanOrEqual(maxStep(baseFrames, SMILE_CHANNELS, 0, end) + 0.005);
        expect(maxStep(run.frames, LOWER_FACE_CHANNELS, 0, end), where).toBeLessThanOrEqual(maxStep(baseFrames, LOWER_FACE_CHANNELS, 0, end) + 0.005);
      }
    }
  });

  it("mouth movement velocity is unchanged within 1 % on Romy and Andre", () => {
    const david = corpus.find((r) => r.id === "david-natural-speech-paragraph")!;
    for (const face of faces.filter((f) => f.id === "hyper3d_arfv2" || f.id === "hyper3d_jordan")) {
      const ref = velocityP90(face, baseline.get(david.id)!.frames, david.payload.audio_duration);
      for (const key of ["surprised@1", "happy@1", "sad@1", "concerned@1", "cue:full_smile", "cue:lip_press"]) {
        const value = velocityP90(face, guarded.get(key)!.get(david.id)!.frames, david.payload.audio_duration);
        expect(value / ref, `${key}/${face.id}`).toBeLessThan(1.01);
      }
    }
  }, 300_000);

  /**
   * WHAT STILL RENDERS, measured on the FINAL weights rather than assumed from
   * the emotion table. During speech the guard leaves the lids: surprised keeps
   * its eye widening. Brows are the face-ownership seam's (unchanged), and
   * happy's smile and cheek are now withheld while speaking — production warmth
   * is unaffected and still owns the speaking smile. When speech ends the guard
   * releases and the mouth-region expressions come back.
   */
  it("does not blank the face: lids carry it during speech, the mouth carries it after", () => {
    const recording = corpus.find((r) => r.id === "14-natural-mixed")!;
    const end = recording.payload.audio_duration;
    for (const r of corpus) {
      const surprised = guarded.get("surprised@1")!.get(r.id)!.frames;
      expect(channelStats(surprised, "eyeWideLeft", 0.5, r.payload.audio_duration).mean, r.id).toBeGreaterThan(0.08);
      expect(channelStats(surprised, "eyeWideRight", 0.5, r.payload.audio_duration).mean, r.id).toBeGreaterThan(0.08);
    }
    const tail = { tailSeconds: 3, tailState: "listening" as const };
    const base = renderExpression(recording.payload, recording.acoustics, tail).frames;
    const after = (config: ExpressionConfig, name: string) =>
      channelStats(renderExpression(recording.payload, recording.acoustics, { ...config, ...tail }).frames, name, end + 1.5, end + 3).mean -
      channelStats(base, name, end + 1.5, end + 3).mean;
    expect(after({ emotion: { name: "sad", intensity: 1 } }, "mouthFrownLeft")).toBeGreaterThan(0.06);
    expect(after({ emotion: { name: "concerned", intensity: 1 } }, "mouthPressLeft")).toBeGreaterThan(0.04);
    expect(after({ cue: { type: "frown" } }, "mouthFrownLeft")).toBeGreaterThan(0.2);
    expect(after({ cue: { type: "lip_press" } }, "mouthPressLeft")).toBeGreaterThan(0.2);
    expect(after({ emotion: { name: "surprised", intensity: 1 } }, "eyeWideLeft")).toBeGreaterThan(0.08);
  }, 120_000);

  it("prints the per-face comparison", () => {
    const lines = ["", "=== STEP 4d — guarded emotion / cue vs production (sum of 4 recordings) ==="];
    lines.push("config".padEnd(18) + "face".padEnd(16) + "closed".padStart(8) + "jaw@cl".padStart(8) + "deepest".padStart(9) + "fvAp".padStart(7) + "fvLow".padStart(7) + "rndW".padStart(7) + "rndP".padStart(7) + "wideW".padStart(7));
    const print = (label: string, rows: ReturnType<typeof perFace>) => {
      for (const row of rows)
        lines.push(label.padEnd(18) + row.face.padEnd(16) + String(row.closed).padStart(8) + row.closureJaw.toFixed(3).padStart(8) + row.deepest.toFixed(2).padStart(9) + row.fvAperture.toFixed(2).padStart(7) + row.fvLowerLip.toFixed(2).padStart(7) + row.roundedNarrowing.toFixed(2).padStart(7) + row.roundedProtrusion.toFixed(2).padStart(7) + row.wideWidth.toFixed(2).padStart(7));
    };
    print("PRODUCTION", base);
    for (const [key, rows] of guardedRows) print(key, rows);
    for (const [key, runs] of unguarded) print(`UNGUARDED ${key}`, perFace(runs));
    console.info(lines.join("\n"));
    expect(lines.length).toBeGreaterThan(10);
  }, 120_000);
});

// ──────────────────────────────────────────────────────────────── onset / release
describeCorpus("expression onset, sustain, release and speech ending", () => {
  const corpus = available ? loadCorpus() : [];
  const recording = corpus.find((r) => r.id === "14-natural-mixed");

  it("an expression that starts and ends mid-speech moves no protected channel beyond production", () => {
    if (!recording) return;
    const end = recording.payload.audio_duration;
    const base = renderExpression(recording.payload, recording.acoustics, {});
    for (const name of EMOTIONS) {
      const run = renderExpression(recording.payload, recording.acoustics, { emotion: { name, intensity: 1, start: 0.8, end: end - 0.8 } });
      expect(maxStep(run.frames, LOWER_FACE_CHANNELS, 0, end), name).toBeLessThanOrEqual(maxStep(base.frames, LOWER_FACE_CHANNELS, 0, end) + 0.005);
      // The guard is fully engaged while the recording is articulating.
      const inside = run.frames.filter((f) => f.t > 0.4 && f.t < end - 0.4);
      expect(Math.min(...inside.map((f) => f.guardWeight)), name).toBeGreaterThan(0.95);
    }
  });

  it("at speech end the guard releases as a ramp and the expression returns without a snap", () => {
    if (!recording) return;
    const end = recording.payload.audio_duration;
    for (const name of ["sad", "concerned", "surprised"] as EmotionName[]) {
      const run = renderExpression(recording.payload, recording.acoustics, { emotion: { name, intensity: 1 }, tailSeconds: 3, tailState: "listening" });
      const base = renderExpression(recording.payload, recording.acoustics, { tailSeconds: 3, tailState: "listening" });
      // Released to under 1 % within a second of the audio ending, and fully by 3 s.
      expect(run.frames.find((f) => f.t >= end + 1)!.guardWeight, name).toBeLessThan(0.01);
      expect(run.frames[run.frames.length - 1].guardWeight, name).toBe(0);
      // Lower-face steps across the boundary stay at production's scale.
      expect(maxStep(run.frames, LOWER_FACE_CHANNELS, end - 0.3, end + 3), name).toBeLessThanOrEqual(maxStep(base.frames, LOWER_FACE_CHANNELS, end - 0.3, end + 3) + 0.01);
    }
    // And the guarded expression is visible again once speech has ended.
    const sad = renderExpression(recording.payload, recording.acoustics, { emotion: { name: "sad", intensity: 1 }, tailSeconds: 3, tailState: "listening" });
    expect(channelStats(sad.frames, "mouthFrownLeft", end + 1.5, end + 3).mean).toBeGreaterThan(0.06);
  });
});

// ──────────────────────────────────────────────────────────────── sequences
const describeFaces = facesAvailable ? describe : describe.skip;

describeFaces("articulation sequences — eight faces, 30 / 60 / 120 Hz", () => {
  const faces = facesAvailable ? loadFaces() : [];
  const SEQUENCE_CONFIGS: Record<string, ExpressionConfig> = {
    "surprised@1": { emotion: { name: "surprised", intensity: 1 } },
    "happy@1": { emotion: { name: "happy", intensity: 1 } },
    "sad@1": { emotion: { name: "sad", intensity: 1 } },
    "concerned@1": { emotion: { name: "concerned", intensity: 1 } },
    "cue:full_smile": { cue: { type: "full_smile" } },
    "cue:lip_press": { cue: { type: "lip_press" } },
    "cue:frown": { cue: { type: "frown" } }
  };

  /**
   * 60 Hz runs every sequence against every config. 30 and 120 Hz — the
   * representative low and high frame rates — run the closure-critical subset
   * (the P·B·M·P continuity set, AA·B, F·AY·V) against the three expressions
   * Step 4c measured breaking it.
   */
  const FRAME_RATE_SEQUENCES = new Set(["P·B·M·P 70", "P·B·M·P 90", "P·B·M·P 150", "AA·B", "F·AY·V"]);
  const FRAME_RATE_CONFIGS = new Set(["surprised@1", "happy@1", "cue:full_smile"]);
  for (const fps of [30, 60, 120]) {
    it(`every sequence keeps production's per-label closure and lip shape at ${fps} Hz`, () => {
      for (const [name, sequence] of SEQUENCES) {
        if (fps !== 60 && !FRAME_RATE_SEQUENCES.has(name)) continue;
        const payload = syntheticPayload(name, sequence);
        const acoustics = syntheticAcoustics(payload);
        const base = renderExpression(payload, acoustics, { fps });
        for (const [key, config] of Object.entries(SEQUENCE_CONFIGS)) {
          if (fps !== 60 && !FRAME_RATE_CONFIGS.has(key)) continue;
          const run = renderExpression(payload, acoustics, { ...config, fps });
          for (const face of faces) {
            const b = lipMetrics(face, base.frames, payload.phonemes);
            const m = lipMetrics(face, run.frames, payload.phonemes);
            const where = `${name}/${key}/${face.id}/${fps}Hz`;
            expect(m.closed, where).toBeGreaterThanOrEqual(b.closed);
            m.perLabel.forEach((aperture, n) => expect(Math.abs(aperture - b.perLabel[n]), `${where} label ${n}`).toBeLessThan(0.1));
            if (Number.isFinite(b.closureJaw)) expect(m.closureJaw, where).toBeLessThanOrEqual(b.closureJaw + 1e-4);
            if (Number.isFinite(b.roundedNarrowing)) expect(m.roundedNarrowing, where).toBeLessThan(b.roundedNarrowing + 0.1);
            if (Number.isFinite(b.fvAperture)) expect(Math.abs(m.fvAperture - b.fvAperture), where).toBeLessThan(0.1);
            if (Number.isFinite(b.wideWidth)) expect(Math.abs(m.wideWidth - b.wideWidth), where).toBeLessThan(0.5);
          }
          expect(maxStep(run.frames, SMILE_CHANNELS), `${name}/${key}/${fps}Hz`).toBeLessThanOrEqual(maxStep(base.frames, SMILE_CHANNELS) + 0.005);
        }
      }
    }, 600_000);
  }
});
