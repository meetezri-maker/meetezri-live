import { describe, expect, it } from "vitest";
import {
  EZRI_DELIVERY_DEFAULT_INTENSITY,
  EZRI_DELIVERY_INTENTS,
  parseEzriDelivery,
} from "./emotionalDelivery";

describe("parseEzriDelivery", () => {
  it("accepts all seven supported intents", () => {
    expect([...EZRI_DELIVERY_INTENTS]).toEqual(["neutral", "warm", "happy", "excited", "empathy", "sad", "thoughtful"]);
    for (const intent of EZRI_DELIVERY_INTENTS) {
      expect(parseEzriDelivery({ intent, intensity: 0.4 })).toEqual({ intent, intensity: 0.4 });
    }
  });

  it("treats missing and null delivery as absent", () => {
    expect(parseEzriDelivery(undefined)).toBeNull();
    expect(parseEzriDelivery(null)).toBeNull();
  });

  it("rejects malformed objects", () => {
    for (const raw of [
      "empathy",
      0.6,
      true,
      [],
      [{ intent: "warm", intensity: 0.5 }],
      {},
      { intensity: 0.5 },
      { intent: null, intensity: 0.5 },
      { intent: 3, intensity: 0.5 },
      { intent: { name: "warm" }, intensity: 0.5 },
    ]) {
      expect(parseEzriDelivery(raw)).toBeNull();
    }
  });

  it("rejects unknown intents, including near misses and internal profile names", () => {
    for (const intent of ["joyful", "Warm", " warm", "concerned", "reflective", "empathetic", ""]) {
      expect(parseEzriDelivery({ intent, intensity: 0.5 })).toBeNull();
    }
  });

  it("defaults an omitted intensity to 0.5", () => {
    expect(EZRI_DELIVERY_DEFAULT_INTENSITY).toBe(0.5);
    expect(parseEzriDelivery({ intent: "warm" })).toEqual({ intent: "warm", intensity: 0.5 });
    expect(parseEzriDelivery({ intent: "warm", intensity: undefined })).toEqual({ intent: "warm", intensity: 0.5 });
  });

  it("keeps zero and maximum intensity", () => {
    expect(parseEzriDelivery({ intent: "happy", intensity: 0 })).toEqual({ intent: "happy", intensity: 0 });
    expect(parseEzriDelivery({ intent: "happy", intensity: 1 })).toEqual({ intent: "happy", intensity: 1 });
  });

  it("clamps negative and above-range intensity", () => {
    expect(parseEzriDelivery({ intent: "sad", intensity: -0.3 })).toEqual({ intent: "sad", intensity: 0 });
    expect(parseEzriDelivery({ intent: "excited", intensity: 1.7 })).toEqual({ intent: "excited", intensity: 1 });
  });

  it("does not coerce numeric strings and does not treat null as omitted", () => {
    expect(parseEzriDelivery({ intent: "warm", intensity: "0.6" })).toBeNull();
    expect(parseEzriDelivery({ intent: "warm", intensity: "" })).toBeNull();
    expect(parseEzriDelivery({ intent: "warm", intensity: null })).toBeNull();
    expect(parseEzriDelivery({ intent: "warm", intensity: true })).toBeNull();
  });

  it("rejects NaN and Infinity", () => {
    for (const intensity of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(parseEzriDelivery({ intent: "warm", intensity })).toBeNull();
    }
  });

  it("returns a fresh object holding only intent and intensity", () => {
    const raw = { intent: "empathy", intensity: 0.65, extra: "ignored" };
    const parsed = parseEzriDelivery(raw);
    expect(parsed).toEqual({ intent: "empathy", intensity: 0.65 });
    expect(parsed).not.toBe(raw);
  });
});
