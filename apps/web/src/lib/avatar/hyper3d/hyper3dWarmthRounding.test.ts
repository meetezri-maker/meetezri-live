import { afterEach, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { lipLandmarks, loadLipModel, measureLips, type LipLandmarks, type LipModel } from "./hyper3dLipGeometry";
import { LIP_BASELINE_ASSETS, type LipBaselineAssetId } from "./hyper3dLipBaseline";
import { createHyper3dPerformance, resolveHyper3dFrame } from "./hyper3dFrameOrchestrator";
import { AvatarController } from "./engine/engine/avatar/AvatarController";
import { ActivePresenceDirector } from "./engine/engine/avatar/hyper3dActivePresence";
import {
  HYPER3D_WARMTH_ROUNDED_LABELS,
  HYPER3D_WARMTH_ROUNDED_LOOKAHEAD_SECONDS,
  HYPER3D_WARMTH_ROUNDED_SMILE_CUT,
  HYPER3D_WARMTH_YIELD_ATTACK_SECONDS,
  HYPER3D_WARMTH_YIELD_RELEASE_SECONDS,
  Hyper3dWarmthYieldFollower,
  hyper3dAffectPose,
  warmthRoundedLabelTarget,
  type UpstreamAffectFrame
} from "./engine/engine/avatar/hyper3dFacialLiveliness";
import { buildThreejsTalkingAvatarHeadPlan } from "./engine/engine/avatar/hyper3dThreejsTalkingAvatarHead";
import type { HeadPerformancePlan } from "./engine/engine/avatar/upstream/threejs-talking-avatar/performance";
import { analyzeSpeechAudio, type SpeechAcousticFrame } from "./engine/engine/avatar/upstream/threejs-talking-avatar/audioAnalysis";
import { avatarModelConfigs } from "./engine/mappings/avatarModelConfig";
import { ACCEPTED_LIVE_BEHAVIOUR, ACCEPTED_LIVE_BEHAVIOUR_SETTINGS, ACCEPTED_LIVE_PLAYBACK } from "./liveAvatarPayload";
import { CORPUS_PAYLOADS, loadPayload } from "./hyper3dDeadlineCorpus";
import { readWavAsPcm } from "./staticEquivalence.harness";
import { countJawCycles } from "./hyper3dDeadlineInstrumentation";
import { setHyper3dWarmthRoundingReviewCut } from "./hyper3dWarmthRoundingReview";
import type { AvatarPayload } from "./engine/types/avatarPayload";
import type { BlendshapePose } from "./engine/types/facialAnimation";

/**
 * ─────────────────────────────────────────────────────────────────────────────
 * STAGE 2, STEP 4f — THE WARMTH SMILE YIELDS TO ROUNDED VOWELS.
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * Real production frame (`resolveHyper3dFrame`), real WAV acoustics, all four
 * aligned recordings, all eight evaluated faces. The comparison baseline is the
 * SAME frame with the correction switched off through the DEV review switch
 * (cut 0), which is the pre-Step-4f warmth exactly — so warmth, presence and
 * every lip-sync correction are on both sides and nothing is attributed to the
 * correction that it did not do.
 *
 * Self-contained on purpose: it depends on none of the Step 4d files, so the two
 * changes stay independently reviewable.
 *
 * Acceptance criteria approved for Step 4f (new; every earlier limit stands):
 *   rounding loss <= 35 % and protrusion >= 0.85 of neutral, every face
 *   zero warm closures lost (240 kept), F/V aperture within 0.1 mm
 *   jaw cycles 44 / 5 / 3 / 5, lip velocity P90 <= +3.5 % of neutral
 *   smile step <= 0.112 per 60 Hz frame
 *   neutral speech, listening / thinking / idle, and the speech-ending tail unchanged
 */

const CONFIG = avatarModelConfigs["hyper3d-usc"];
const WARM = "please sound warm and friendly";
const BILABIAL = new Set(["P", "B", "M"]);
const ROUNDED = new Set(["UW", "OW", "AO", "UH", "W", "OY"]);
const norm = (p: string) => p.replace(/[0-2]$/, "").toUpperCase();
const SMILE = ["mouthSmileLeft", "mouthSmileRight", "mouthDimpleLeft", "mouthDimpleRight"];

const wavFor = (p: string) => p.replace("/src/data/tuning/generated/", "/public/audio/tuning/").replace(".payload.json", ".wav");
const corpusAvailable = CORPUS_PAYLOADS.every((e) => existsSync(e.path) && existsSync(wavFor(e.path)));
const facesAvailable = Object.values(LIP_BASELINE_ASSETS).every((f) => existsSync(f));
const available = corpusAvailable && facesAvailable;

afterEach(() => setHyper3dWarmthRoundingReviewCut(null));

// ───────────────────────────────────────────────────────────────── unit
const affectFrame = (smile: number): UpstreamAffectFrame => ({
  smileMouth: smile, cheekRaise: 0.6, eyeSquint: 0.3, eyeWiden: 0, browConcern: 0, browLift: 0, browFurrow: 0
});

describe("the rounded-label target and follower", () => {
  it("uses exactly UW UH OW AO W OY, a 60 ms look-ahead from inside a label, and a 0.80 cut", () => {
    expect([...HYPER3D_WARMTH_ROUNDED_LABELS].sort()).toEqual(["AO", "OW", "OY", "UH", "UW", "W"]);
    expect(HYPER3D_WARMTH_ROUNDED_LOOKAHEAD_SECONDS).toBe(0.06);
    expect(HYPER3D_WARMTH_ROUNDED_SMILE_CUT).toBe(0.8);
    expect(warmthRoundedLabelTarget("UW1", "IY", 0.1)).toBe(1);
    expect(warmthRoundedLabelTarget("IY", "OW", 0.06)).toBe(1);
    expect(warmthRoundedLabelTarget("IY", "OW", 0.061)).toBe(0);
    for (const ph of ["AW", "AA", "IY", "M", "SIL"]) expect(warmthRoundedLabelTarget(ph, "IY", 0.01)).toBe(0);
  });

  it("falls back to the existing behaviour on missing or invalid context", () => {
    expect(warmthRoundedLabelTarget(null, "UW", 0.01)).toBe(0); // gap: no look-ahead
    expect(warmthRoundedLabelTarget(undefined, undefined, undefined)).toBe(0);
    expect(warmthRoundedLabelTarget("IY", "UW", null)).toBe(0);
    expect(warmthRoundedLabelTarget("IY", "UW", Number.NaN)).toBe(0);
    expect(warmthRoundedLabelTarget("", "UW", 0)).toBe(0);
  });

  it("starts at 0, follows with the warmth layer's own 35 / 110 ms timing, and resets to 0", () => {
    const f = new Hyper3dWarmthYieldFollower();
    expect(f.roundedWeight).toBe(0);
    const up = f.stepRounded(1, 1 / 60);
    expect(up).toBeCloseTo(1 - Math.exp(-1 / 60 / HYPER3D_WARMTH_YIELD_ATTACK_SECONDS), 12);
    for (let i = 0; i < 60; i += 1) f.stepRounded(1, 1 / 60);
    const top = f.roundedWeight;
    const down = f.stepRounded(0, 1 / 60);
    expect(down).toBeCloseTo(top * Math.exp(-1 / 60 / HYPER3D_WARMTH_YIELD_RELEASE_SECONDS), 12);
    f.resetRounded();
    expect(f.roundedWeight).toBe(0);
    f.stepRounded(1, 1 / 60);
    f.reset();
    expect(f.roundedWeight).toBe(0);
    // The articulation-yield follower itself is untouched by the new state.
    const g = new Hyper3dWarmthYieldFollower();
    const h = new Hyper3dWarmthYieldFollower();
    h.stepRounded(1, 1 / 60);
    expect(h.step(0.3, 1 / 60)).toBe(g.step(0.3, 1 / 60));
  });

  it("scales only the warmth smile and dimple; weight 0 is the previous pose exactly", () => {
    const pose = { mouthPucker: 0.2 };
    const before = hyper3dAffectPose(affectFrame(0.4), 0, pose, undefined, 1);
    expect(hyper3dAffectPose(affectFrame(0.4), 0, pose, undefined, 1, 0)).toEqual(before);
    const cut = hyper3dAffectPose(affectFrame(0.4), 0, pose, undefined, 1, 1) as Record<string, number>;
    const b = before as Record<string, number>;
    // Scaled to 20 %, or dropped when that falls under the channel's measured
    // useful minimum (the layer's own existing gate) — never anything else.
    const usefulMin: Record<string, number> = { mouthSmileLeft: 0.03, mouthSmileRight: 0.03, mouthDimpleLeft: 0.04, mouthDimpleRight: 0.04 };
    for (const ch of SMILE) {
      if (!b[ch]) continue;
      const expected = b[ch] * 0.2;
      if (expected <= usefulMin[ch]) expect(cut[ch]).toBeUndefined();
      else expect(cut[ch]).toBeCloseTo(expected, 12);
    }
    for (const ch of ["cheekSquintLeft", "cheekSquintRight", "eyeSquintLeft", "eyeSquintRight"]) expect(cut[ch]).toBe(b[ch]);
  });
});

// ───────────────────────────────────────────────────────────────── harness
type Face = { id: LipBaselineAssetId; model: LipModel; lm: LipLandmarks; seal: number; restWidth: number; region: Map<string, Float32Array> };
type Frame = { t: number; pose: BlendshapePose };
type Run = { frames: Frame[]; plan: HeadPerformancePlan | null };
type RunConfig = { userText?: string; cut?: number | null; fps?: number; tail?: number; tailState?: "listening" | "thinking" | "idle"; speaking?: boolean };

let facesCache: Face[] | null = null;
const loadFaces = (): Face[] =>
  (facesCache ??= (Object.keys(LIP_BASELINE_ASSETS) as LipBaselineAssetId[]).map((id) => {
    const model = loadLipModel(LIP_BASELINE_ASSETS[id]);
    const lm = lipLandmarks(model);
    const region = new Map<string, Float32Array>();
    for (const [name, delta] of Object.entries(model.deltas)) {
      const out = new Float32Array(lm.region.length * 3);
      lm.region.forEach((v, i) => { out[i * 3] = delta[v * 3]; out[i * 3 + 1] = delta[v * 3 + 1]; out[i * 3 + 2] = delta[v * 3 + 2]; });
      region.set(name, out);
    }
    return { id, model, lm, seal: measureLips(model, lm, { mouthClose: 0.1 }).apertureMM, restWidth: measureLips(model, lm, {}).widthMM, region };
  }));

type Rec = { id: string; payload: AvatarPayload; acoustics: SpeechAcousticFrame[] };
let corpusCache: Rec[] | null = null;
const loadCorpus = (): Rec[] =>
  (corpusCache ??= CORPUS_PAYLOADS.map((e) => ({ id: e.id, payload: loadPayload(e.path), acoustics: analyzeSpeechAudio(readWavAsPcm(wavFor(e.path))) })));

function render(payload: AvatarPayload, acoustics: readonly SpeechAcousticFrame[], config: RunConfig = {}): Run {
  setHyper3dWarmthRoundingReviewCut(config.cut ?? null);
  try {
    const controller = new AvatarController(payload);
    const pieces = {
      config: CONFIG, controller, performance: createHyper3dPerformance(),
      activePresence: new ActivePresenceDirector(payload.performance_seed ?? payload.id),
      warmthYield: new Hyper3dWarmthYieldFollower(), headSupported: true
    };
    const plan = buildThreejsTalkingAvatarHeadPlan({ text: payload.text, userText: config.userText, phonemes: payload.phonemes, acousticFrames: acoustics, durationSeconds: payload.audio_duration, segmentIntent: true });
    const step = 1 / (config.fps ?? 60);
    const total = payload.audio_duration + (config.tail ?? 0);
    const frames: Frame[] = [];
    for (let i = 0; i * step <= total + 1e-9; i += 1) {
      const t = i * step;
      const speaking = config.speaking ?? t <= payload.audio_duration;
      const resolved = resolveHyper3dFrame(pieces, {
        timeSeconds: t, deltaSeconds: step, isSpeaking: speaking,
        isListening: !speaking && config.tailState === "listening", isThinking: !speaking && config.tailState === "thinking",
        plan, acousticFrames: acoustics
      });
      frames.push({ t, pose: { ...resolved.pose } });
    }
    return { frames, plan };
  } finally {
    setHyper3dWarmthRoundingReviewCut(null);
  }
}

function synthetic(id: string, sequence: [string, number][]): AvatarPayload {
  const phonemes: { id: string; phoneme: string; start_time: number; end_time: number; intensity: number }[] = [];
  let t = 0;
  const push = (phoneme: string, s: number) => { phonemes.push({ id: `p${phonemes.length}`, phoneme, start_time: +t.toFixed(4), end_time: +(t + s).toFixed(4), intensity: 1 }); t += s; };
  push("SIL", 0.3);
  for (const [p, s] of sequence) push(p, s);
  push("SIL", 0.4);
  return {
    version: "1.0", id, text: "neutral text", language: "en-US", audio_owned_by: "live-stream", audio_duration: t, phoneme_set: "arpabet",
    time_unit: "seconds", playback: { ...ACCEPTED_LIVE_PLAYBACK }, phonemes, emotions: [], facial_cues: [], pauses: [],
    behaviour: ACCEPTED_LIVE_BEHAVIOUR, behaviour_settings: ACCEPTED_LIVE_BEHAVIOUR_SETTINGS, markers: [],
    metadata: { avatar_id: "hyper3d-usc", created_at: new Date(0).toISOString(), source: "test", description: id }, performance_seed: id
  } as unknown as AvatarPayload;
}
/** Label-derived acoustic frames for synthetic sequences only. Not audio. */
function syntheticAcoustics(p: AvatarPayload): SpeechAcousticFrame[] {
  const out: SpeechAcousticFrame[] = [];
  const voiceless = new Set(["P", "T", "K", "F", "S", "SH", "TH", "CH", "HH"]);
  for (let t = 0; t < p.audio_duration; t += 0.01) {
    const l = p.phonemes.find((x) => t >= x.start_time && t < x.end_time);
    const n = l ? norm(l.phoneme) : "SIL";
    const sp = n !== "SIL";
    const v = sp && !voiceless.has(n);
    out.push({ time: +t.toFixed(3), energy: sp ? (v ? 0.55 : 0.25) : 0.01, voicing: v ? 0.9 : 0.05, pitchHz: v ? 190 + 20 * Math.sin(t * 5) : 0, transient: sp && ["P", "B", "T", "D", "K", "G"].includes(n) ? 0.6 : 0.05, highFrequency: sp && ["S", "F", "SH", "V", "Z"].includes(n) ? 0.6 : 0.1 });
  }
  return out;
}

type Metrics = { closedLabels: boolean[]; apertures: number[]; fv: number[]; rounded: number[]; protr: number[]; byPhoneme: Record<string, number[]> };
function metrics(face: Face, frames: Frame[], labels: AvatarPayload["phonemes"]): Metrics {
  const m: Metrics = { closedLabels: [], apertures: [], fv: [], rounded: [], protr: [], byPhoneme: {} };
  for (const l of labels) {
    const ph = norm(l.phoneme);
    const inside = frames.filter((f) => f.t >= l.start_time && f.t < l.end_time);
    if (!inside.length) continue;
    const ms = () => inside.map((f) => measureLips(face.model, face.lm, f.pose));
    if (BILABIAL.has(ph)) {
      const a = Math.min(...ms().map((x) => x.apertureMM)) - face.seal;
      m.apertures.push(a);
      m.closedLabels.push(a <= 0.5);
    } else if (ph === "F" || ph === "V") {
      m.fv.push(Math.min(...ms().map((x) => x.apertureMM)));
    } else if (ROUNDED.has(ph) || ph === "AW") {
      const rows = ms();
      const w = Math.min(...rows.map((x) => x.widthMM - face.restWidth));
      (m.byPhoneme[ph] ??= []).push(w);
      if (ROUNDED.has(ph)) {
        m.rounded.push(w);
        m.protr.push(Math.max(...rows.map((x) => x.protrusionMM)));
      }
    }
  }
  return m;
}
const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / Math.max(1, a.length);
const pct = (a: number[], q: number) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(q * (s.length - 1)))]; };
function maxStep(frames: Frame[], channels: string[], from = 0, to = Infinity) {
  let max = 0;
  for (let i = 1; i < frames.length; i += 1) {
    if (frames[i].t < from || frames[i].t > to) continue;
    for (const c of channels) max = Math.max(max, Math.abs((frames[i].pose[c] ?? 0) - (frames[i - 1].pose[c] ?? 0)));
  }
  return max;
}
function velocityP90(face: Face, frames: Frame[], until: number) {
  const n = face.lm.region.length * 3;
  let prev = new Float32Array(n), cur = new Float32Array(n);
  const speeds: number[] = [];
  for (let i = 0; i < frames.length && frames[i].t <= until; i += 1) {
    cur.fill(0);
    for (const ch in frames[i].pose) { const w = frames[i].pose[ch]; const d = w ? face.region.get(ch) : undefined; if (d) for (let k = 0; k < n; k += 1) cur[k] += w * d[k]; }
    if (i > 0) { let s = 0; for (let k = 0; k < n; k += 1) { const d = cur[k] - prev[k]; s += d * d; } speeds.push((Math.sqrt(s / face.lm.region.length) * 10) / (frames[i].t - frames[i - 1].t)); }
    [prev, cur] = [cur, prev];
  }
  return pct(speeds, 0.9);
}
/** Mouth-corner speed P90 (mm/s) and smile direction reversals >= 0.03 per second. */
function cornerDynamics(face: Face, frames: Frame[], until: number) {
  const corners = [...face.lm.cornerL, ...face.lm.cornerR];
  const pos = (pose: BlendshapePose) => {
    let x = 0, z = 0;
    for (const v of corners) for (const ch in pose) { const d = face.model.deltas[ch]; if (d && pose[ch]) { x += pose[ch] * Math.abs(d[v * 3]); z += pose[ch] * d[v * 3 + 2]; } }
    return [(x / corners.length) * 10, (z / corners.length) * 10];
  };
  const speeds: number[] = [];
  let p = pos(frames[0].pose);
  for (let i = 1; i < frames.length && frames[i].t <= until; i += 1) { const c = pos(frames[i].pose); speeds.push(Math.hypot(c[0] - p[0], c[1] - p[1]) / (frames[i].t - frames[i - 1].t)); p = c; }
  const smile = frames.filter((f) => f.t <= until).map((f) => f.pose.mouthSmileLeft ?? 0);
  let rev = 0, dir = 0, anchor = smile[0];
  for (const v of smile) { const d = v - anchor; if (Math.abs(d) >= 0.03) { const nd = Math.sign(d); if (dir && nd !== dir) rev += 1; dir = nd; anchor = v; } }
  return { cornerSpeedP90: pct(speeds, 0.9), reversalsPerSec: rev / until };
}

// ───────────────────────────────────────────────────────────────── corpus
const describeCorpus = available ? describe : describe.skip;

describeCorpus("Step 4f under real acoustics — four recordings, eight faces", () => {
  const recs = available ? loadCorpus() : [];
  const faces = available ? loadFaces() : [];
  const runAll = (config: RunConfig) => new Map(recs.map((r) => [r.id, render(r.payload, r.acoustics, config)] as const));
  const tail = { tail: 3, tailState: "listening" as const };
  const neutral = available ? runAll(tail) : new Map<string, Run>();
  const neutralOff = available ? runAll({ ...tail, cut: 0 }) : new Map<string, Run>();
  const warm = available ? runAll({ ...tail, userText: WARM }) : new Map<string, Run>();
  const warmOff = available ? runAll({ ...tail, userText: WARM, cut: 0 }) : new Map<string, Run>();
  const perFace = (runs: Map<string, Run>) =>
    faces.map((face) => {
      const ms = recs.map((r) => metrics(face, runs.get(r.id)!.frames, r.payload.phonemes));
      const byPhoneme: Record<string, number[]> = {};
      for (const m of ms) for (const [ph, v] of Object.entries(m.byPhoneme)) (byPhoneme[ph] ??= []).push(...v);
      // Same aggregation as the Step 4f investigation: each recording's mean, then the mean of the four.
      const perRec = (pick: (m: Metrics) => number[]) => mean(ms.map((m) => pick(m)).filter((v) => v.length).map(mean));
      return {
        face: face.id, closed: ms.flatMap((m) => m.closedLabels), apertures: ms.flatMap((m) => m.apertures),
        fv: perRec((m) => m.fv), rounded: perRec((m) => m.rounded), protr: perRec((m) => m.protr), byPhoneme
      };
    });
  const N = available ? perFace(neutral) : [];
  const W = available ? perFace(warm) : [];
  const WO = available ? perFace(warmOff) : [];
  const david = recs.find((r) => r.id === "david-natural-speech-paragraph");

  it("warmth is genuinely active in the warm runs and absent in the neutral ones", () => {
    for (const r of recs) {
      expect(warm.get(r.id)!.plan?.affect, r.id).toBe("warm");
      expect(neutral.get(r.id)!.plan?.affect, r.id).toBe("neutral");
      const smileMax = Math.max(...warm.get(r.id)!.frames.filter((f) => f.t <= r.payload.audio_duration).map((f) => f.pose.mouthSmileLeft ?? 0));
      expect(smileMax, r.id).toBeGreaterThan(0.3);
    }
  });

  it("neutral speech, including its listening tail, is byte-identical with the correction on or off", () => {
    for (const r of recs) expect(neutral.get(r.id)!.frames).toEqual(neutralOff.get(r.id)!.frames);
  });

  it("listening, thinking and idle without speech are byte-identical", () => {
    const silent = synthetic("silence", [["SIL", 4]]);
    for (const tailState of ["listening", "thinking", "idle"] as const) {
      expect(render(silent, [], { speaking: false, tailState, userText: WARM }).frames).toEqual(render(silent, [], { speaking: false, tailState, userText: WARM, cut: 0 }).frames);
    }
  });

  it("rounded narrowing loss <= 35 % and protrusion >= 0.85 of neutral on every face", () => {
    W.forEach((row, i) => {
      expect(1 - row.rounded / N[i].rounded, row.face).toBeLessThanOrEqual(0.35);
      expect(row.protr / N[i].protr, row.face).toBeGreaterThanOrEqual(0.85);
    });
  });

  it("keeps every warm closure (240 across the eight faces) and adds no jaw cycle", () => {
    let kept = 0;
    W.forEach((row, i) => {
      row.closed.forEach((closed, n) => { if (WO[i].closed[n]) expect(closed, `${row.face} label ${n}`).toBe(true); });
      kept += row.closed.filter(Boolean).length;
    });
    expect(kept).toBe(WO.reduce((s, row) => s + row.closed.filter(Boolean).length, 0));
    expect(kept).toBe(240);
    const romy = W.find((r) => r.face === "hyper3d_arfv2")!;
    expect(romy.closed.filter(Boolean).length).toBe(32);
    expect(N.find((r) => r.face === "hyper3d_arfv2")!.closed.filter(Boolean).length).toBe(28);
    const expected: Record<string, number> = { "david-natural-speech-paragraph": 44, "14-natural-mixed": 5, "15-fast-mixed": 3, "16-slow-mixed": 5 };
    for (const r of recs) {
      const upToEnd = (run: Run) => countJawCycles(run.frames.filter((f) => f.t <= r.payload.audio_duration).map((f) => f.pose.jawOpen ?? 0));
      expect(upToEnd(warm.get(r.id)!), r.id).toBe(expected[r.id]);
      expect(upToEnd(neutral.get(r.id)!), r.id).toBe(expected[r.id]);
    }
  });

  it("F/V aperture moves by at most 0.1 mm on every face", () => {
    W.forEach((row, i) => expect(Math.abs(row.fv - WO[i].fv), row.face).toBeLessThanOrEqual(0.1));
  });

  it("lip velocity P90 stays within +3.5 % of neutral on every face", () => {
    if (!david) return;
    const end = david.payload.audio_duration;
    for (const face of faces) {
      const v = velocityP90(face, warm.get(david.id)!.frames, end);
      const n = velocityP90(face, neutral.get(david.id)!.frames, end);
      expect(v / n, face.id).toBeLessThanOrEqual(1.035);
    }
  }, 300_000);

  it("smile step stays <= 0.112 per 60 Hz frame, and the speech-ending tail is unchanged", () => {
    for (const r of recs) {
      const end = r.payload.audio_duration;
      expect(maxStep(warm.get(r.id)!.frames, SMILE, 0, end), r.id).toBeLessThanOrEqual(0.112);
      // The tail: report how the handoff differs, then require the same settled
      // face and no larger step than the uncorrected tail across the boundary.
      const a = warm.get(r.id)!.frames, b = warmOff.get(r.id)!.frames;
      const diffAfter = (from: number, to: number) => {
        let d = 0;
        a.forEach((f, i) => { if (f.t < from || f.t > to) return; for (const k of new Set([...Object.keys(f.pose), ...Object.keys(b[i].pose)])) d = Math.max(d, Math.abs((f.pose[k] ?? 0) - (b[i].pose[k] ?? 0))); });
        return d;
      };
      console.info(`[step 4f tail] ${r.id}: max weight diff vs uncorrected  end..+0.5 s ${diffAfter(end, end + 0.5).toFixed(4)}  +0.5..+1.5 s ${diffAfter(end + 0.5, end + 1.5).toFixed(4)}  +1.5..+3 s ${diffAfter(end + 1.5, end + 3).toFixed(4)}`);
      expect(a[a.length - 1].pose, r.id).toEqual(b[b.length - 1].pose);
      const keys = [...SMILE, "cheekSquintLeft", "cheekSquintRight"];
      expect(maxStep(warm.get(r.id)!.frames, keys, end - 0.3, end + 3), r.id).toBeLessThanOrEqual(maxStep(warmOff.get(r.id)!.frames, keys, end - 0.3, end + 3) + 1e-9);
    }
  });

  it("prints per-face, per-phoneme and smile-dynamics measurements at 60 and 30 fps", () => {
    const lines = ["", "=== STEP 4f — warm rounding, real acoustics (4 recordings) ==="];
    W.forEach((row, i) => lines.push(`${row.face.padEnd(16)} closed ${row.closed.filter(Boolean).length}/${row.closed.length} (off ${WO[i].closed.filter(Boolean).length}, neutral ${N[i].closed.filter(Boolean).length})  loss ${((1 - row.rounded / N[i].rounded) * 100).toFixed(0)}% (off ${((1 - WO[i].rounded / N[i].rounded) * 100).toFixed(0)}%)  protr ${(row.protr / N[i].protr).toFixed(2)} (off ${(WO[i].protr / N[i].protr).toFixed(2)})  fv ${row.fv.toFixed(2)} (off ${WO[i].fv.toFixed(2)})`));
    const romy = 1;
    lines.push("", "per-phoneme min width vs rest, Romy (neutral / warm off / warm):");
    for (const ph of ["UW", "UH", "OW", "AO", "W", "OY", "AW"]) {
      const v = (rows: typeof W) => mean(rows[romy].byPhoneme[ph] ?? []);
      lines.push(`  ${ph.padEnd(3)} n=${(W[romy].byPhoneme[ph] ?? []).length}  ${v(N).toFixed(2)} / ${v(WO).toFixed(2)} / ${v(W).toFixed(2)}${ph === "AW" ? "   (not in the label set: residual)" : ""}`);
    }
    if (david) {
      const end = david.payload.audio_duration;
      for (const fps of [60, 30]) {
        const on = fps === 60 ? warm.get(david.id)! : render(david.payload, david.acoustics, { userText: WARM, fps });
        const off = fps === 60 ? warmOff.get(david.id)! : render(david.payload, david.acoustics, { userText: WARM, fps, cut: 0 });
        for (const face of faces.filter((f) => f.id === "hyper3d_arfv2" || f.id === "hyper3d_jordan")) {
          const a = cornerDynamics(face, on.frames, end), b = cornerDynamics(face, off.frames, end);
          lines.push(`${fps} fps ${face.id.padEnd(15)} smile step ${maxStep(on.frames, SMILE, 0, end).toFixed(3)} (off ${maxStep(off.frames, SMILE, 0, end).toFixed(3)})  corner P90 ${a.cornerSpeedP90.toFixed(1)} (off ${b.cornerSpeedP90.toFixed(1)}) mm/s  reversals ${a.reversalsPerSec.toFixed(2)} (off ${b.reversalsPerSec.toFixed(2)})/s`);
        }
      }
    }
    console.info(lines.join("\n"));
    expect(lines.length).toBeGreaterThan(10);
  }, 300_000);
});

// ───────────────────────────────────────────────────────────────── sequences
const describeFaces = facesAvailable ? describe : describe.skip;

describeFaces("articulation and transition sequences — eight faces, 30 and 60 fps", () => {
  const faces = facesAvailable ? loadFaces() : [];
  const SEQUENCES: [string, [string, number][]][] = [
    ["held UW", [["AH", 0.15], ["UW", 0.4], ["AH", 0.15]]],
    ["held UH", [["AH", 0.15], ["UH", 0.4], ["AH", 0.15]]],
    ["held OW", [["AH", 0.15], ["OW", 0.4], ["AH", 0.15]]],
    ["held AO", [["AH", 0.15], ["AO", 0.4], ["AH", 0.15]]],
    ["UW·IY×3", [["UW", 0.14], ["IY", 0.14], ["UW", 0.14], ["IY", 0.14], ["UW", 0.14], ["IY", 0.14]]],
    ["OW·AE×3", [["OW", 0.16], ["AE", 0.16], ["OW", 0.16], ["AE", 0.16], ["OW", 0.16], ["AE", 0.16]]],
    ["UW·EY", [["UW", 0.18], ["EY", 0.18]]],
    ["IY·UW", [["IY", 0.18], ["UW", 0.18]]],
    ["short pause", [["AH", 0.12], ["UW", 0.12], ["SIL", 0.12], ["OW", 0.14], ["AE", 0.14]]],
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
    ["V·EH·R·IY", [["V", 0.09], ["EH", 0.12], ["R", 0.08], ["IY", 0.16]]]
  ];
  for (const fps of [60, 30]) {
    it(`closure, F/V and rounding never regress, and rounding never worsens, at ${fps} fps`, () => {
      for (const [name, seq] of SEQUENCES) {
        const p = synthetic(name, seq);
        const ac = syntheticAcoustics(p);
        const on = render(p, ac, { userText: WARM, fps });
        const off = render(p, ac, { userText: WARM, fps, cut: 0 });
        for (const face of faces) {
          const a = metrics(face, on.frames, p.phonemes), b = metrics(face, off.frames, p.phonemes);
          const where = `${name}/${face.id}/${fps}`;
          b.closedLabels.forEach((c, n) => { if (c) expect(a.closedLabels[n], `${where} label ${n}`).toBe(true); });
          a.apertures.forEach((x, n) => expect(Math.abs(x - b.apertures[n]), `${where} label ${n}`).toBeLessThan(0.1));
          if (b.fv.length) expect(Math.abs(mean(a.fv) - mean(b.fv)), where).toBeLessThanOrEqual(0.1);
          if (b.rounded.length) expect(mean(a.rounded), where).toBeLessThanOrEqual(mean(b.rounded) + 1e-6);
        }
        if (fps === 60) expect(maxStep(on.frames, SMILE), `${name}`).toBeLessThanOrEqual(0.112);
      }
    }, 300_000);
  }
});
