import { describe, expect, it } from "vitest";
import type { BlendshapePose, HeadMotionPose } from "./engine/types/facialAnimation";
import {
  HYPER3D_LIVE_PRESENCE_FLAG,
  HYPER3D_LIVE_PRESENCE_SPEECH_PROTECTED,
  Hyper3dLivePresence,
  ROMY_LIVE_EXPRESSIONS,
  ROMY_LIVE_PRESENCE,
  chooseRomyLiveAffect,
  isHyper3dLivePresenceEnabled,
  type Hyper3dLivePhase,
} from "./hyper3dLivePresence";
import { EXPRESSIONS_B3, PRESENCE_B3 } from "./hyper3dPresenceReview";

const R2D = 180 / Math.PI;
const zero = { pitch: 0, yaw: 0, roll: 0 };
const head = (): HeadMotionPose => ({ head: { ...zero }, neck: { ...zero }, active: true, manualActive: false });
/** A speech frame carrying distinctive articulation values (P/B/M, F/V, rounding). */
const speechPose = (t: number): BlendshapePose => ({
  jawOpen: 0.07 + 0.05 * Math.sin(t * 9), mouthClose: 0.31, mouthFunnel: 0.12, mouthPucker: 0.18, mouthRollLower: 0.42,
  mouthRollUpper: 0.11, mouthPressLeft: 0.26, mouthPressRight: 0.25, mouthUpperUpLeft: 0.09, mouthUpperUpRight: 0.08,
  mouthLowerDownLeft: 0.05, mouthLowerDownRight: 0.05, mouthSmileLeft: 0.1, mouthSmileRight: 0.1,
  eyeBlinkLeft: 0.17, eyeBlinkRight: 0.17,
});
const restPose = (): BlendshapePose => ({ eyeBlinkLeft: 0.17, eyeBlinkRight: 0.17 });

type Seg = { state: "idle" | "listening" | "thinking" | "speaking" | "gap"; dur: number; text?: string; index?: number; turn?: number };
type Frame = { t: number; seg: Seg; phase: Hyper3dLivePhase; input: BlendshapePose; pose: BlendshapePose; yaw: number; pitch: number; roll: number; worldYaw: number; worldPitch: number };

/** Drives the layer through a lifecycle script at a given frame rate. */
function drive(segs: Seg[], fps = 60, layer = new Hyper3dLivePresence(7)) {
  const frames: Frame[] = [];
  let t = 0;
  for (const seg of segs) {
    const end = t + seg.dur;
    while (t < end - 1e-9) {
      const speaking = seg.state === "speaking";
      const input = speaking ? speechPose(t) : restPose();
      const r = layer.apply(input, head(), {
        elapsedSeconds: t, deltaSeconds: 1 / fps, isSpeaking: speaking,
        isListening: seg.state === "listening" || seg.state === "gap", isThinking: seg.state === "thinking",
        sentenceText: speaking ? seg.text ?? null : null, sentenceIndex: speaking ? seg.index ?? 0 : null, turnId: seg.turn ?? 1,
      });
      const h = r.headMotion;
      const yaw = (h.head.yaw + h.neck.yaw) * R2D;
      const pitch = (h.head.pitch + h.neck.pitch) * R2D;
      frames.push({
        t, seg, phase: layer.snapshot().phase, input, pose: r.pose, yaw, pitch, roll: (h.head.roll + h.neck.roll) * R2D,
        worldYaw: r.gazeYaw + yaw, worldPitch: r.gazePitch - pitch,
      });
      t += 1 / fps;
    }
  }
  return frames;
}

const SORRY = "I'm sorry you've been going through such a difficult time.";
const STRONG = "But the fact that you're still trying shows how strong you are.";
const BETTER = "I believe things can get better for you.";
const PLAIN = "Tell me a little more about your week.";

const CONVERSATION: Seg[] = [
  { state: "idle", dur: 3 },
  { state: "listening", dur: 5 },
  { state: "thinking", dur: 1.4 },
  { state: "speaking", dur: 3.2, text: SORRY, index: 0 },
  { state: "speaking", dur: 2.8, text: STRONG, index: 1 },
  { state: "speaking", dur: 2.6, text: BETTER, index: 2 },
  { state: "listening", dur: 6 },
];

const isBlinkFrame = (f: Frame) => (f.pose.eyeBlinkLeft ?? 0) > 0.45;

describe("Romy live presence — flag and isolation", () => {
  it("is off by default, Romy-only, and opt-in by the documented flag", () => {
    expect(HYPER3D_LIVE_PRESENCE_FLAG).toBe("VITE_HYPER3D_ROMY_LIVE_PRESENCE");
    expect(isHyper3dLivePresenceEnabled("hyper3d_arfv2")).toBe(false); // unset in the test env
    expect(isHyper3dLivePresenceEnabled("hyper3d_arfv2", {})).toBe(false);
    expect(isHyper3dLivePresenceEnabled("hyper3d_arfv2", { VITE_HYPER3D_ROMY_LIVE_PRESENCE: "false" })).toBe(false);
    expect(isHyper3dLivePresenceEnabled("hyper3d_arfv2", { VITE_HYPER3D_ROMY_LIVE_PRESENCE: "true" })).toBe(true);
    expect(isHyper3dLivePresenceEnabled("hyper3d_arfv2", { VITE_HYPER3D_ROMY_LIVE_PRESENCE: "1" })).toBe(true);
    for (const other of ["hyper3d_sara", "hyper3d_frankie", "hyper3d_jordan", "hyper3d_afr"] as const) {
      expect(isHyper3dLivePresenceEnabled(other, { VITE_HYPER3D_ROMY_LIVE_PRESENCE: "true" })).toBe(false);
    }
    expect(isHyper3dLivePresenceEnabled(undefined, { VITE_HYPER3D_ROMY_LIVE_PRESENCE: "true" })).toBe(false);
  });

  it("carries the approved B3 tuning and expression profiles unchanged", () => {
    for (const phase of ["listening", "thinking", "speaking", "post"] as const) {
      expect(ROMY_LIVE_PRESENCE.restLid[phase]).toBe(PRESENCE_B3.restLid[phase]);
      expect(ROMY_LIVE_PRESENCE.restLowerLid[phase]).toBe(PRESENCE_B3.restLowerLid[phase]);
      expect(ROMY_LIVE_PRESENCE.posture[phase]).toEqual(PRESENCE_B3.posture[phase]);
    }
    for (const key of [
      "lidPerDegDown", "lidPerDegUp", "gazeMaxUpDeg", "gazeMaxDownDeg", "saccadeTau", "headFollowShare", "headFollowMinDeg",
      "thinkingHeadFollowShare", "nodDeg", "breathDeg", "breathHz", "speechSmileGain", "postSpeechHold", "postEyeExpressionShare",
      "postEyeTau", "narrowingKnee", "narrowingMax", "listeningContactShare", "fixationYawDeg", "listeningHold",
      "listeningLookAwayChance", "listeningLookAwayHold", "thinkingAvertYaw", "thinkingAvertPitch", "thinkingAvertHold", "thinkingContactHold",
    ] as const) {
      expect(ROMY_LIVE_PRESENCE[key], key).toEqual(PRESENCE_B3[key]);
    }
    for (const affect of ["neutral", "warm", "concerned", "thoughtful", "reflective"] as const) {
      expect(ROMY_LIVE_EXPRESSIONS[affect], affect).toEqual(EXPRESSIONS_B3[affect]);
    }
  });

  it("reset leaves nothing from a previous session", () => {
    const layer = new Hyper3dLivePresence(7);
    drive(CONVERSATION.slice(0, 5), 60, layer);
    expect(layer.snapshot().affect).not.toBe("neutral");
    layer.reset();
    expect(layer.snapshot()).toEqual(new Hyper3dLivePresence(7).snapshot());
  });
});

describe("Romy live presence — conversation states", () => {
  it("follows idle → listening → thinking → speaking → post → listening", () => {
    const frames = drive(CONVERSATION);
    const order: Hyper3dLivePhase[] = [];
    for (const f of frames) if (order[order.length - 1] !== f.phase) order.push(f.phase);
    expect(order).toEqual(["idle", "listening", "thinking", "speaking", "post", "listening"]);
  });

  it("does not end Romy's turn on a short audio gap between chunks, but does on a real end", () => {
    const frames = drive([
      { state: "listening", dur: 2 },
      { state: "speaking", dur: 2, text: PLAIN, index: 0 },
      { state: "gap", dur: 0.25 },
      { state: "speaking", dur: 2, text: SORRY, index: 1 },
      { state: "gap", dur: 3 },
    ]);
    const gap1 = frames.filter((f) => f.t >= 4 && f.t < 4.25);
    expect(gap1.every((f) => f.phase === "speaking")).toBe(true);
    // The 0.35 s speaking hold, then post-speech.
    expect(frames.filter((f) => f.t > 6.7 && f.t < 8.5).every((f) => f.phase === "post")).toBe(true);
    expect(frames[frames.length - 1].phase).toBe("listening");
  });

  it("makes no thinking gesture when the reply comes quickly, and starts speech on eye contact", () => {
    const frames = drive([
      { state: "listening", dur: 3 },
      { state: "thinking", dur: 0.3 },
      { state: "speaking", dur: 1.2, text: PLAIN, index: 0 },
    ]);
    const window = frames.filter((f) => f.t >= 3 && f.t < 4.0);
    for (const f of window) expect(Math.hypot(f.worldYaw, f.worldPitch)).toBeLessThan(2);
  });

  it("reflects during a long wait and is back on eye contact when the reply starts", () => {
    for (const seed of [3, 7, 11, 19]) {
      const frames = drive([
        { state: "listening", dur: 3 },
        { state: "thinking", dur: 6 },
        { state: "speaking", dur: 0.4, text: PLAIN, index: 0 },
      ], 60, new Hyper3dLivePresence(seed));
      const thinking = frames.filter((f) => f.phase === "thinking");
      expect(Math.max(...thinking.map((f) => Math.abs(f.worldYaw)))).toBeGreaterThan(4);
      // Thinking never looks down (no heavy, sleepy lids).
      expect(Math.min(...thinking.map((f) => f.worldPitch))).toBeGreaterThan(-1.5);
      const firstSpeech = frames.filter((f) => f.phase === "speaking").slice(6, 24);
      for (const f of firstSpeech) expect(Math.hypot(f.worldYaw, f.worldPitch), `seed ${seed}`).toBeLessThan(2.5);
    }
  });
});

describe("Romy live presence — visual transitions", () => {
  /** Largest per-frame change of the non-articulation face and head, outside blinks. */
  const maxSteps = (frames: Frame[]) => {
    const steps = { brow: 0, cheek: 0, corner: 0, head: 0, lid: 0 };
    // A blink (ours or production's) is intentional: skip its whole 0.3 s shape.
    const inBlink = frames.map((f) => (f.pose.eyeBlinkLeft ?? 0) > 0.45);
    const nearBlink = (i: number) => inBlink.slice(Math.max(0, i - 12), i + 12).some(Boolean);
    for (let i = 1; i < frames.length; i += 1) {
      const a = frames[i - 1];
      const b = frames[i];
      if (nearBlink(i)) continue;
      const d = (n: string) => Math.abs((b.pose[n] ?? 0) - (a.pose[n] ?? 0));
      steps.brow = Math.max(steps.brow, d("browInnerUp"), d("browDownLeft"), d("browOuterUpLeft"));
      steps.cheek = Math.max(steps.cheek, d("cheekSquintLeft"));
      if (b.phase !== "speaking" && a.phase !== "speaking" && b.seg.state !== "speaking" && a.seg.state !== "speaking") {
        steps.corner = Math.max(steps.corner, d("mouthSmileLeft"), d("mouthPressLeft"), d("mouthFrownLeft"));
      }
      steps.head = Math.max(steps.head, Math.abs(b.pitch - a.pitch), Math.abs(b.yaw - a.yaw), Math.abs(b.roll - a.roll));
      steps.lid = Math.max(steps.lid, Math.abs((b.pose.eyeBlinkLeft ?? 0) - (a.pose.eyeBlinkLeft ?? 0)));
    }
    return steps;
  };

  it("keeps face and head continuous through a whole conversation, including after speech", () => {
    const s = maxSteps(drive([...CONVERSATION, { state: "gap", dur: 0.1 }]));
    expect(s.brow).toBeLessThan(0.03);
    expect(s.cheek).toBeLessThan(0.03);
    expect(s.corner).toBeLessThan(0.03);
    expect(s.head).toBeLessThan(0.25);
    expect(s.lid).toBeLessThan(0.03);
  });

  it("continues from the current pose when transitions interrupt each other", () => {
    // listening → thinking → speaking within a second; speaking → listening (barge-in) →
    // thinking; post-speech interrupted by listening before it relaxes.
    const frames = drive([
      { state: "listening", dur: 2 },
      { state: "thinking", dur: 0.4 },
      { state: "speaking", dur: 0.9, text: SORRY, index: 0 },
      { state: "listening", dur: 0.6 },
      { state: "thinking", dur: 0.5 },
      { state: "speaking", dur: 1.5, text: BETTER, index: 0, turn: 2 },
      { state: "gap", dur: 0.5 },
      { state: "listening", dur: 2 },
    ]);
    const s = maxSteps(frames);
    expect(s.brow).toBeLessThan(0.03);
    expect(s.cheek).toBeLessThan(0.03);
    expect(s.head).toBeLessThan(0.25);
    expect(s.lid).toBeLessThan(0.03);
  });

  it("never exceeds the eyelid narrowing budget outside blinks", () => {
    for (const f of drive(CONVERSATION)) {
      if (isBlinkFrame(f)) continue;
      const narrowing = (f.pose.eyeBlinkLeft ?? 0) + 0.6 * (f.pose.eyeSquintLeft ?? 0) + 0.5 * (f.pose.eyeLookDownLeft ?? 0);
      expect(narrowing).toBeLessThanOrEqual(ROMY_LIVE_PRESENCE.narrowingMax + 1e-6);
      expect(f.pose.eyeBlinkLeft ?? 0).toBeGreaterThan(0.12);
    }
  });

  it("behaves the same at 30, 60 and 144 fps", () => {
    const sample = (fps: number) => {
      const frames = drive(CONVERSATION, fps);
      return [6, 10, 14, 17, 22].map((at) => frames.reduce((best, f) => (Math.abs(f.t - at) < Math.abs(best.t - at) ? f : best)));
    };
    const ref = sample(60);
    for (const fps of [30, 144]) {
      const other = sample(fps);
      other.forEach((f, i) => {
        expect(Math.abs((f.pose.browInnerUp ?? 0) - (ref[i].pose.browInnerUp ?? 0)), `brow @${fps}`).toBeLessThan(0.04);
        expect(Math.abs((f.pose.cheekSquintLeft ?? 0) - (ref[i].pose.cheekSquintLeft ?? 0)), `cheek @${fps}`).toBeLessThan(0.04);
        expect(Math.abs(f.roll - ref[i].roll), `roll @${fps}`).toBeLessThan(0.3);
      });
    }
  });
});

describe("Romy live presence — emotion", () => {
  it("chooses conservatively from the sentence and falls back to neutral", () => {
    expect(chooseRomyLiveAffect(SORRY).affect).toBe("concerned");
    expect(chooseRomyLiveAffect(STRONG).affect).toBe("warm");
    expect(chooseRomyLiveAffect(BETTER).affect).toBe("warm");
    expect(chooseRomyLiveAffect("Hmm, what might help you most?").affect).toBe("thoughtful");
    // Not every negative word is empathy, not every question is thoughtful, not every "yes" is warmth.
    expect(chooseRomyLiveAffect("Be careful not to skip meals.").affect).toBe("neutral");
    expect(chooseRomyLiveAffect("That can't be scheduled today.").affect).toBe("neutral");
    expect(chooseRomyLiveAffect("What time works for you?").affect).toBe("neutral");
    expect(chooseRomyLiveAffect("Yes, certainly.").affect).toBe("neutral");
    expect(chooseRomyLiveAffect(null).affect).toBe("neutral");
  });

  it("evolves empathy → reassurance → gentle warmth without resetting between sentences", () => {
    const frames = drive(CONVERSATION);
    const at = (t: number) => frames.reduce((best, f) => (Math.abs(f.t - t) < Math.abs(best.t - t) ? f : best));
    // Empathy is visible in the first sentence.
    expect(at(12.2).pose.browInnerUp ?? 0).toBeGreaterThan(0.3);
    // Across both sentence boundaries the upper face never drops to neutral.
    for (const f of frames.filter((x) => x.t > 12 && x.t < 18 && !isBlinkFrame(x))) {
      const expressive = Math.max(f.pose.browInnerUp ?? 0, f.pose.cheekSquintLeft ?? 0);
      expect(expressive, `t=${f.t.toFixed(2)}`).toBeGreaterThan(0.12);
    }
    // Warmth after empathy stays gentle: cheeks rise, but well below full warmth.
    expect(at(17.5).pose.cheekSquintLeft ?? 0).toBeGreaterThan(0.12);
    expect(at(17.5).pose.cheekSquintLeft ?? 0).toBeLessThan(0.42 * 0.75);
  });

  it("lets a neutral sentence continue the current feeling instead of resetting the face", () => {
    const frames = drive([
      { state: "listening", dur: 2 },
      { state: "speaking", dur: 2.5, text: SORRY, index: 0 },
      { state: "speaking", dur: 2.5, text: PLAIN, index: 1 },
    ]);
    const end = frames[frames.length - 1];
    expect(end.pose.browInnerUp ?? 0).toBeGreaterThan(0.2);
  });

  it("relaxes the expression gradually after speaking rather than vanishing", () => {
    const frames = drive([
      { state: "listening", dur: 2 },
      { state: "speaking", dur: 3, text: BETTER, index: 0 },
      { state: "gap", dur: 4 },
    ]);
    const at = (t: number) => frames.reduce((best, f) => (Math.abs(f.t - t) < Math.abs(best.t - t) ? f : best));
    const ended = at(5.6).pose.cheekSquintLeft ?? 0;
    expect(ended).toBeGreaterThan(0.25); // still warm shortly after
    expect(at(8.9).pose.cheekSquintLeft ?? 0).toBeLessThan(ended); // relaxing
  });
});

describe("Romy live presence — articulation", () => {
  it("leaves every articulation channel at the production value while audio plays", () => {
    const frames = drive(CONVERSATION);
    let checked = 0;
    for (const f of frames) {
      if (f.seg.state !== "speaking") continue;
      for (const name of HYPER3D_LIVE_PRESENCE_SPEECH_PROTECTED) {
        if (name === "mouthSmileLeft" || name === "mouthSmileRight") continue;
        expect(f.pose[name] ?? 0, name).toBe(f.input[name] ?? 0);
      }
      // The warm gain only scales what production let through, never above 1.4x.
      expect(f.pose.mouthSmileLeft ?? 0).toBeLessThanOrEqual((f.input.mouthSmileLeft ?? 0) * 1.4 + 1e-9);
      checked += 1;
    }
    expect(checked).toBeGreaterThan(400);
  });

  it("starts articulation on the first audible frame, even straight out of thinking", () => {
    const frames = drive([
      { state: "thinking", dur: 0.2 },
      { state: "speaking", dur: 0.2, text: SORRY, index: 0 },
    ]);
    const first = frames.find((f) => f.seg.state === "speaking")!;
    expect(first.pose.jawOpen).toBe(first.input.jawOpen);
    expect(first.pose.mouthClose).toBe(first.input.mouthClose);
  });
});
