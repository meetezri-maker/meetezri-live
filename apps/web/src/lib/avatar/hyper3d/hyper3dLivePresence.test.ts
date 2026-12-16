import { describe, expect, it } from "vitest";
import type { BlendshapePose, HeadMotionPose } from "./engine/types/facialAnimation";
import {
  HYPER3D_LIVE_PRESENCE_FLAG,
  HYPER3D_LIVE_PRESENCE_SPEECH_PROTECTED,
  Hyper3dLivePresence,
  ROMY_LIVE_CORNER_CHANNELS,
  ROMY_LIVE_DELIVERY_AFFECT,
  ROMY_LIVE_EXPRESSIONS,
  ROMY_LIVE_PRESENCE,
  chooseRomyLiveAffect,
  isHyper3dLivePresenceEnabled,
  type Hyper3dLiveAffect,
  type Hyper3dLivePhase,
  type Hyper3dLivePresenceSnapshot,
} from "./hyper3dLivePresence";
import type { EzriDelivery } from "../../ezri/emotionalDelivery";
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
    // Approved B3 shapes stay; empathy (concerned) was deliberately softened so
    // that it no longer reads as sadness (no frown), which now has its own profile.
    for (const affect of ["neutral", "warm", "thoughtful", "reflective"] as const) {
      const { face, mouth, head, lid } = ROMY_LIVE_EXPRESSIONS[affect];
      expect({ face, mouth, head, lid }, affect).toEqual(EXPRESSIONS_B3[affect]);
    }
    expect(ROMY_LIVE_EXPRESSIONS.concerned.mouth.mouthFrownLeft ?? 0).toBe(0);
    expect(ROMY_LIVE_EXPRESSIONS.concerned.face.browInnerUp).toBeGreaterThan(0.4);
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

  it("lets a neutral sentence relax the current feeling gradually instead of resetting or holding it", () => {
    const frames = drive([
      { state: "listening", dur: 2 },
      { state: "speaking", dur: 2.5, text: SORRY, index: 0 },
      { state: "speaking", dur: 4, text: PLAIN, index: 1 },
    ]);
    const at = (t: number) => frames.reduce((best, f) => (Math.abs(f.t - t) < Math.abs(best.t - t) ? f : best));
    // No reset at the boundary…
    expect(at(5).pose.browInnerUp ?? 0).toBeGreaterThan(0.2);
    // …but the neutral sentence does not keep empathy on her face to its end.
    expect(at(8.4).pose.browInnerUp ?? 0).toBeLessThan(0.15);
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
        if (ROMY_LIVE_CORNER_CHANNELS.has(name)) continue;
        expect(f.pose[name] ?? 0, name).toBe(f.input[name] ?? 0);
      }
      // Corners: production articulation plus a bounded emotional shape.
      expect(f.pose.mouthSmileLeft ?? 0).toBeLessThanOrEqual((f.input.mouthSmileLeft ?? 0) + 0.55);
      expect(f.pose.mouthFrownLeft ?? 0).toBeLessThanOrEqual(0.2);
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

/** Corner height relative to the lip line, mm per unit, measured on Romy's face mesh. */
const TURN_MM: Record<string, number> = {
  mouthSmileLeft: 1.42, mouthSmileRight: 1.42, mouthDimpleLeft: 0.505, mouthDimpleRight: 0.505,
  mouthFrownLeft: -0.74, mouthFrownRight: -0.74,
};
const cornerTurn = (pose: BlendshapePose) => Object.entries(TURN_MM).reduce((sum, [n, k]) => sum + (pose[n] ?? 0) * k, 0);

/** An unrounded articulation frame (no funnel/pucker) so corners show the emotion alone. */
const openSpeech = (t: number): BlendshapePose => ({
  jawOpen: 0.15 + 0.1 * Math.sin(t * 9), mouthClose: 0.05 + 0.05 * Math.max(0, Math.sin(t * 7)), mouthSmileLeft: 0.02, mouthSmileRight: 0.02,
  mouthStretchLeft: 0.1, mouthStretchRight: 0.1, eyeBlinkLeft: 0.17, eyeBlinkRight: 0.17,
});

function speak(text: string, pose: (t: number) => BlendshapePose = openSpeech, sentiment?: unknown) {
  const layer = new Hyper3dLivePresence(7);
  const frames: { t: number; input: BlendshapePose; out: BlendshapePose; affect: Hyper3dLiveAffect }[] = [];
  for (let t = 0; t < 5; t += 1 / 60) {
    const speaking = t >= 1.5;
    const input = speaking ? pose(t) : restPose();
    const r = layer.apply(input, head(), {
      elapsedSeconds: t, deltaSeconds: 1 / 60, isSpeaking: speaking, isListening: !speaking, isThinking: false,
      sentenceText: speaking ? text : null, sentenceIndex: speaking ? 0 : null, sentenceSentiment: sentiment, turnId: 1,
    });
    frames.push({ t, input, out: r.pose, affect: layer.snapshot().affect });
  }
  return frames;
}
const meanTurn = (frames: ReturnType<typeof speak>) => {
  const late = frames.filter((f) => f.t > 3 && f.t < 5);
  return late.reduce((s, f) => s + cornerTurn(f.out), 0) / late.length;
};

describe("Romy live presence — distinguishable emotions while speaking", () => {
  const FIXTURES: Record<string, string> = {
    neutral: "We can pick this up again on Monday.",
    warm: "I believe things can get better for you.",
    happy: "That is wonderful news, congratulations!",
    excited: "Wow, you got the job, that is amazing!",
    concerned: "That sounds really hard, and your feelings make sense.",
    sad: "I am so sad to hear that your dog passed away.",
  };

  it("selects happiness, excitement, empathy and sadness from the sentence", () => {
    for (const [affect, text] of Object.entries(FIXTURES)) expect(chooseRomyLiveAffect(text).affect, text).toBe(affect);
    expect(chooseRomyLiveAffect("I can't wait to hear all about it!").affect).toBe("excited");
    expect(chooseRomyLiveAffect("I am so happy for you, you worked hard for this.").affect).toBe("happy");
    expect(chooseRomyLiveAffect("Losing a friend like that really hurts.").affect).toBe("sad");
    expect(chooseRomyLiveAffect("I'm so sorry you're going through this.").affect).toBe("concerned");
    expect(chooseRomyLiveAffect("But you have handled so much, and I believe it will get better.").affect).toBe("warm");
    // Negated positives are not celebrations.
    expect(chooseRomyLiveAffect("It's not great that they cancelled again.").affect).toBe("neutral");
    expect(chooseRomyLiveAffect("You don't sound happy about it.").affect).toBe("neutral");
  });

  it("uses Ezri's per-sentence sentiment to veto or scale, never to invent a strong emotion", () => {
    expect(chooseRomyLiveAffect(FIXTURES.happy, { compound: -0.6 }).affect).toBe("neutral");
    expect(chooseRomyLiveAffect(FIXTURES.happy, { compound: 0.9 }).intensity).toBeGreaterThan(
      chooseRomyLiveAffect(FIXTURES.happy, { compound: 0.1 }).intensity,
    );
    expect(chooseRomyLiveAffect("Here is your plan for tomorrow.", { compound: 0.8, label: "positive" })).toEqual({ affect: "warm", intensity: 0.6 });
    expect(chooseRomyLiveAffect("Here is your plan for tomorrow.", { compound: 0.3 }).affect).toBe("neutral");
    expect(chooseRomyLiveAffect("Here is your plan for tomorrow.", "positive").affect).toBe("neutral");
    expect(chooseRomyLiveAffect(FIXTURES.sad, null).affect).toBe("sad");
  });

  it("keeps the emotion readable in the mouth corners during speech, and in the right order", () => {
    const turn = Object.fromEntries(Object.entries(FIXTURES).map(([a, text]) => [a, meanTurn(speak(text))]));
    expect(turn.excited).toBeGreaterThanOrEqual(turn.happy);
    expect(turn.happy).toBeGreaterThan(turn.warm);
    expect(turn.warm).toBeGreaterThan(turn.neutral);
    expect(turn.neutral).toBeGreaterThan(turn.concerned - 1e-9);
    expect(turn.concerned).toBeGreaterThan(turn.sad);
    // Happiness is visible over neutral talking in the corners (moderate, ~0.75 mm;
    // the cheeks and lower lids carry the rest — see the whole-face test below)…
    expect(turn.happy - turn.neutral).toBeGreaterThan(0.6);
    // …neutral is relaxed, neither downturned nor a permanent smile…
    expect(turn.neutral).toBeGreaterThan(0);
    expect(turn.neutral).toBeLessThan(0.25);
    // …and sadness is restrained.
    expect(turn.sad).toBeLessThan(0);
    expect(turn.sad).toBeGreaterThan(-0.3);
  });

  it("separates empathy from sadness in the brows as well as the mouth", () => {
    const at4 = (text: string) => speak(text).find((f) => f.t > 4)!.out;
    const empathy = at4(FIXTURES.concerned);
    const sad = at4(FIXTURES.sad);
    expect(empathy.mouthFrownLeft ?? 0).toBe(0);
    expect(sad.mouthFrownLeft ?? 0).toBeGreaterThan(0.08);
    expect(sad.browDownLeft ?? 0).toBeGreaterThan(empathy.browDownLeft ?? 0);
  });

  it("brightens the eyes for excitement without a stare", () => {
    const excited = speak(FIXTURES.excited).find((f) => f.t > 4)!.out;
    const happy = speak(FIXTURES.happy).find((f) => f.t > 4)!.out;
    expect(excited.browOuterUpLeft ?? 0).toBeGreaterThan((happy.browOuterUpLeft ?? 0) + 0.15);
    expect(excited.eyeWideLeft ?? 0).toBeGreaterThan(0);
    expect(excited.eyeWideLeft ?? 0).toBeLessThan(0.15);
    expect(excited.eyeSquintLeft ?? 0).toBeLessThan(happy.eyeSquintLeft ?? 0);
  });

  it("carries positive emotion across the whole face, not only the mouth corners", () => {
    const at4 = (text: string) => speak(text).find((f) => f.t > 4)!.out;
    const happy = at4(FIXTURES.happy);
    const excited = at4(FIXTURES.excited);
    const warm = at4(FIXTURES.warm);
    // Happiness: cheeks and lower lids clearly above warmth while talking.
    expect(happy.cheekSquintLeft ?? 0).toBeGreaterThan((warm.cheekSquintLeft ?? 0) + 0.1);
    expect(happy.eyeSquintLeft ?? 0).toBeGreaterThan(warm.eyeSquintLeft ?? 0);
    // Excitement is told apart by the upper face, not by a much bigger smile.
    expect(excited.browInnerUp ?? 0).toBeGreaterThan((happy.browInnerUp ?? 0) + 0.1);
    expect((excited.mouthSmileLeft ?? 0) - (happy.mouthSmileLeft ?? 0)).toBeLessThan(0.08);
  });

  it("livens the speaking head a little for excitement and calms it for sadness", () => {
    const run = (text: string) => {
      const layer = new Hyper3dLivePresence(7);
      let yaw = 0;
      for (let t = 0; t < 4; t += 1 / 60) {
        const r = layer.apply(openSpeech(t), { ...head(), head: { pitch: 0, yaw: 0.05, roll: 0 } }, {
          elapsedSeconds: t, deltaSeconds: 1 / 60, isSpeaking: true, isListening: false, isThinking: false,
          sentenceText: text, sentenceIndex: 0, turnId: 1,
        });
        yaw = r.headMotion.head.yaw; // same seed, so only the emotional gain differs
      }
      return yaw;
    };
    const neutral = run(FIXTURES.neutral);
    expect(run(FIXTURES.excited)).toBeGreaterThan(neutral);
    expect(run(FIXTURES.sad)).toBeLessThan(neutral);
  });

  it("never lets a positive emotion widen a rounded vowel", () => {
    const rounded = (t: number): BlendshapePose => ({ ...openSpeech(t), mouthFunnel: 0.35, mouthPucker: 0.4 });
    const open = speak(FIXTURES.happy).filter((f) => f.t > 3);
    const round = speak(FIXTURES.happy, rounded).filter((f) => f.t > 3);
    const lift = (fs: typeof open) => fs.reduce((s, f) => s + (f.out.mouthSmileLeft ?? 0) - (f.input.mouthSmileLeft ?? 0), 0) / fs.length;
    expect(lift(round)).toBeLessThan(lift(open) * 0.25);
    // Rounding, closure and jaw are untouched.
    for (const f of round) {
      for (const n of ["mouthFunnel", "mouthPucker", "mouthClose", "jawOpen"]) expect(f.out[n]).toBe(f.input[n]);
    }
  });

  it("keeps P/B/M, F/V and rounded articulation exactly at production values for every emotion", () => {
    for (const text of Object.values(FIXTURES)) {
      for (const f of speak(text, speechPose).filter((x) => x.t >= 1.5)) {
        for (const name of HYPER3D_LIVE_PRESENCE_SPEECH_PROTECTED) {
          if (ROMY_LIVE_CORNER_CHANNELS.has(name)) continue;
          expect(f.out[name] ?? 0, `${name}: ${text}`).toBe(f.input[name] ?? 0);
        }
      }
    }
  });

  it("moves the corners smoothly into speech, between emotions and out of speech (no flicker)", () => {
    const layer = new Hyper3dLivePresence(7);
    const script: [number, boolean, string | null, number | null][] = [
      [1.5, false, null, null],
      [2.5, true, FIXTURES.happy, 0],
      [2.5, true, "Tomorrow, maybe write down one thing you want to keep doing.", 1],
      [2.5, true, FIXTURES.sad, 2],
      [3, false, null, null],
    ];
    let t = 0;
    let prev: BlendshapePose | null = null;
    let worst = 0;
    for (const [dur, speaking, text, index] of script) {
      for (const end = t + dur; t < end; t += 1 / 60) {
        const input = speaking ? openSpeech(t) : restPose();
        const out = layer.apply(input, head(), {
          elapsedSeconds: t, deltaSeconds: 1 / 60, isSpeaking: speaking, isListening: !speaking, isThinking: false,
          sentenceText: text, sentenceIndex: index, turnId: 1,
        }).pose;
        if (prev) for (const n of ["mouthSmileLeft", "mouthFrownLeft", "mouthDimpleLeft"]) worst = Math.max(worst, Math.abs((out[n] ?? 0) - (prev[n] ?? 0)));
        prev = out;
      }
    }
    expect(worst).toBeLessThan(0.03);
  });

  it("lets reassurance after empathy show, gently, instead of blocking positivity", () => {
    const layer = new Hyper3dLivePresence(7);
    let cheek = 0;
    let t = 0;
    for (const [text, index] of [["I'm sorry it has been such a difficult week.", 0], ["But you have handled so much, and I believe it will get better.", 1]] as const) {
      for (const end = t + 3; t < end; t += 1 / 60) {
        cheek = layer.apply(openSpeech(t), head(), {
          elapsedSeconds: t, deltaSeconds: 1 / 60, isSpeaking: true, isListening: false, isThinking: false,
          sentenceText: text, sentenceIndex: index, turnId: 1,
        }).pose.cheekSquintLeft ?? 0;
      }
      if (index === 1) expect(layer.snapshot().affect).toBe("warm");
    }
    expect(cheek).toBeGreaterThan(0.15);
    expect(cheek).toBeLessThan(0.42 * 0.85);
  });
});

describe("Romy live presence — corners around rounded vowels", () => {
  it("drops the lift at once on a rounded vowel but does not pump it back between phonemes", () => {
    // Rounded vowels every ~170 ms, each onset a single-frame jump in pucker.
    const pulsed = (t: number): BlendshapePose => {
      const on = (t * 6) % 1 < 0.35;
      return { ...openSpeech(t), mouthFunnel: on ? 0.25 : 0.03, mouthPucker: on ? 0.3 : 0.02 };
    };
    const frames = speak("That is wonderful news, congratulations!", pulsed).filter((f) => f.t > 3);
    let worstRise = 0;
    for (let i = 1; i < frames.length; i += 1) {
      const lift = (f: (typeof frames)[number]) => (f.out.mouthSmileLeft ?? 0) - (f.input.mouthSmileLeft ?? 0);
      worstRise = Math.max(worstRise, lift(frames[i]) - lift(frames[i - 1]));
    }
    expect(worstRise).toBeLessThan(0.04);
    // On a rounded frame the emotional lift is small.
    for (const f of frames.filter((x) => (x.input.mouthPucker ?? 0) > 0.25)) {
      expect((f.out.mouthSmileLeft ?? 0) - (f.input.mouthSmileLeft ?? 0)).toBeLessThan(0.12);
    }
  });
});

// ───────────────────────────────────────────── Ezri structured delivery
type DSeg = Seg & { delivery?: EzriDelivery | null; continuation?: boolean; sentiment?: unknown };
type DFrame = { t: number; seg: DSeg; snap: Hyper3dLivePresenceSnapshot; input: BlendshapePose; out: BlendshapePose };

/** `drive`, with the planner fields the engine factory hands over for the active sentence. */
function driveDelivery(segs: DSeg[], fps = 60, layer = new Hyper3dLivePresence(7)) {
  const frames: DFrame[] = [];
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
        sentenceSentiment: speaking ? seg.sentiment : undefined,
        // The factory passes the active sentence's fields even when nothing is speaking.
        sentenceDelivery: seg.delivery ?? null,
        sentenceContinuation: seg.continuation === true,
      });
      frames.push({ t, seg, snap: layer.snapshot(), input, out: r.pose });
      t += 1 / fps;
    }
  }
  return frames;
}
const lastOf = (frames: DFrame[], index: number) => frames.filter((f) => f.seg.state === "speaking" && f.seg.index === index).at(-1)!;
const firstOf = (frames: DFrame[], index: number) => frames.find((f) => f.seg.state === "speaking" && f.seg.index === index)!;
const lead: DSeg[] = [{ state: "listening", dur: 2 }, { state: "thinking", dur: 1 }];
const HAPPY_TEXT = "That is wonderful news, congratulations!";

describe("Romy live presence — Ezri structured delivery", () => {
  it("maps every intent to an existing profile; empathy is the concerned profile, reflective stays frontend-only", () => {
    expect(ROMY_LIVE_DELIVERY_AFFECT).toEqual({
      neutral: "neutral", warm: "warm", happy: "happy", excited: "excited",
      empathy: "concerned", sad: "sad", thoughtful: "thoughtful",
    });
    for (const affect of Object.values(ROMY_LIVE_DELIVERY_AFFECT)) expect(ROMY_LIVE_EXPRESSIONS[affect]).toBeDefined();
    expect(Object.values(ROMY_LIVE_DELIVERY_AFFECT)).not.toContain("reflective");
  });

  it("valid delivery takes precedence over wording and sentiment", () => {
    const sorrow = driveDelivery([...lead, { state: "speaking", dur: 2.5, text: SORRY, index: 0, delivery: { intent: "warm", intensity: 0.6 } }]);
    expect(lastOf(sorrow, 0).snap).toMatchObject({ affect: "warm", intensity: 0.6 });
    const glad = driveDelivery([...lead, {
      state: "speaking", dur: 2.5, text: HAPPY_TEXT, index: 0,
      sentiment: { label: "happy", compound: 0.8 }, delivery: { intent: "thoughtful", intensity: 0.7 },
    }]);
    expect(lastOf(glad, 0).snap).toMatchObject({ affect: "thoughtful", intensity: 0.7 });
    // The same sentence without delivery keeps the existing selection.
    expect(lastOf(driveDelivery([...lead, { state: "speaking", dur: 2.5, text: HAPPY_TEXT, index: 0 }]), 0).snap.affect).toBe("happy");
  });

  it("intensity scales the existing profile weight, and zero adds none of it", () => {
    const at = (intensity: number) =>
      lastOf(driveDelivery([...lead, { state: "speaking", dur: 4, text: PLAIN, index: 0, delivery: { intent: "happy", intensity } }]), 0);
    const low = at(0.3), high = at(0.9), none = at(0);
    for (const region of ["brow", "cheek", "mouth"] as const) {
      expect(high.snap.weights[region].happy).toBeGreaterThan(low.snap.weights[region].happy * 2.5);
      expect(none.snap.weights[region].happy).toBeLessThan(1e-6);
    }
    expect(none.snap.intensity).toBe(0);
  });

  it("delivery cannot act before its sentence is audible", () => {
    const frames = driveDelivery([
      { state: "listening", dur: 2 },
      { state: "thinking", dur: 1.5, delivery: { intent: "excited", intensity: 1 } },
      { state: "speaking", dur: 2, text: PLAIN, index: 0, delivery: { intent: "excited", intensity: 1 } },
    ]);
    for (const f of frames.filter((x) => x.seg.state !== "speaking")) expect(f.snap.affect).not.toBe("excited");
    expect(firstOf(frames, 0).snap.affect).toBe("excited");
  });

  it("a continuation entry keeps its sentence's delivery and selects nothing new", () => {
    const frames = driveDelivery([
      ...lead,
      { state: "speaking", dur: 2, text: PLAIN, index: 0, delivery: { intent: "empathy", intensity: 0.7 } },
      { state: "speaking", dur: 1, text: "…", index: 1, continuation: true },
    ]);
    const kept = frames.filter((f) => f.seg.index === 1);
    for (const f of kept) expect(f.snap).toMatchObject({ affect: "concerned", intensity: 0.7 });
  });

  it("a new sentence without delivery uses the fallback, not the previous delivery", () => {
    const frames = driveDelivery([
      ...lead,
      { state: "speaking", dur: 2, text: PLAIN, index: 0, delivery: { intent: "thoughtful", intensity: 0.8 } },
      { state: "speaking", dur: 2, text: HAPPY_TEXT, index: 1 },
    ]);
    expect(lastOf(frames, 1).snap.affect).toBe(chooseRomyLiveAffect(HAPPY_TEXT).affect);
  });

  it("transitions between delivered intents use the existing gradual blend", () => {
    const pairs: Array<[EzriDelivery, EzriDelivery]> = [
      [{ intent: "neutral", intensity: 1 }, { intent: "happy", intensity: 0.8 }],
      [{ intent: "happy", intensity: 0.8 }, { intent: "excited", intensity: 0.9 }],
      [{ intent: "empathy", intensity: 0.7 }, { intent: "warm", intensity: 0.6 }],
      [{ intent: "sad", intensity: 0.6 }, { intent: "thoughtful", intensity: 0.7 }],
      [{ intent: "excited", intensity: 0.9 }, { intent: "neutral", intensity: 1 }],
      [{ intent: "empathy", intensity: 0.8 }, { intent: "excited", intensity: 1 }],
      [{ intent: "warm", intensity: 0.2 }, { intent: "warm", intensity: 1 }],
    ];
    for (const [a, b] of pairs) {
      const frames = driveDelivery([
        ...lead,
        { state: "speaking", dur: 2.5, text: PLAIN, index: 0, delivery: a },
        { state: "speaking", dur: 2.5, text: PLAIN, index: 1, delivery: b },
      ]);
      const boundary = frames.indexOf(firstOf(frames, 1));
      let maxStep = 0, maxCorner = 0;
      for (let i = boundary - 5; i < boundary + 60; i += 1) {
        // Face regions. The `head` region weight is the existing per-sentence posture
        // selector (it switches on every affect change, fallback included); the head
        // pose itself is smoothed downstream and is not part of this integration.
        for (const region of ["brow", "lid", "cheek", "mouth"] as const) {
          for (const affect of Object.keys(ROMY_LIVE_EXPRESSIONS) as Hyper3dLiveAffect[]) {
            maxStep = Math.max(maxStep, Math.abs(frames[i].snap.weights[region][affect] - frames[i - 1].snap.weights[region][affect]));
          }
        }
        maxCorner = Math.max(maxCorner, Math.abs((frames[i].out.mouthSmileLeft ?? 0) - (frames[i - 1].out.mouthSmileLeft ?? 0) - ((frames[i].input.mouthSmileLeft ?? 0) - (frames[i - 1].input.mouthSmileLeft ?? 0))));
      }
      expect(maxStep, `${a.intent}→${b.intent}`).toBeLessThan(0.12);
      expect(maxCorner, `${a.intent}→${b.intent}`).toBeLessThan(0.12);
      // The blend begins at the boundary rather than snapping to the new target.
      const target = ROMY_LIVE_DELIVERY_AFFECT[b.intent];
      if (target !== ROMY_LIVE_DELIVERY_AFFECT[a.intent] && b.intensity > 0) {
        expect(frames[boundary].snap.weights.mouth[target]).toBeLessThan(b.intensity * 0.5);
      }
    }
  });

  it("documents existing rules that still shape delivered intents (unchanged by this integration)", () => {
    // Post-empathy sensitivity: for 12 s after empathy or sad, positive intents are softened.
    expect(ROMY_LIVE_PRESENCE.sensitiveSeconds).toBe(12);
    const celebrate = driveDelivery([
      ...lead,
      { state: "speaking", dur: 3, text: SORRY, index: 0, delivery: { intent: "empathy", intensity: 0.8 } },
      { state: "speaking", dur: 2.5, text: "You finally did it!", index: 1, delivery: { intent: "excited", intensity: 1 } },
      { state: "speaking", dur: 2.5, text: "I'm so happy for you.", index: 2, delivery: { intent: "happy", intensity: 0.9 } },
    ]);
    expect(firstOf(celebrate, 1).snap).toMatchObject({ affect: "happy", intensity: 0.75 });
    expect(firstOf(celebrate, 2).snap.affect).toBe("happy");
    expect(firstOf(celebrate, 2).snap.intensity).toBeCloseTo(0.72, 6);
    // Neutral after a feeling relaxes that feeling rather than resetting the face.
    const relax = driveDelivery([
      ...lead,
      { state: "speaking", dur: 2, text: PLAIN, index: 0, delivery: { intent: "warm", intensity: 0.9 } },
      { state: "speaking", dur: 2, text: PLAIN, index: 1, delivery: { intent: "neutral", intensity: 1 } },
    ]);
    expect(firstOf(relax, 1).snap.affect).toBe("warm");
    expect(firstOf(relax, 1).snap.intensity).toBeLessThanOrEqual(0.6);
  });
});
