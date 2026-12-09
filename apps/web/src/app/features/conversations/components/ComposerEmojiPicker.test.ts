import { describe, expect, it } from "vitest";
import { COMPOSER_EMOJI, insertAtSelection } from "./ComposerEmojiPicker";

describe("insertAtSelection", () => {
  it("inserts at a collapsed caret", () => {
    expect(insertAtSelection("Hello world", 5, 5, "😀")).toEqual({ value: "Hello😀 world", caret: 7 });
  });
  it("replaces a selection", () => {
    expect(insertAtSelection("Hello world", 6, 11, "🌱")).toEqual({ value: "Hello 🌱", caret: 8 });
  });
  it("inserts into empty text and clamps out-of-range positions", () => {
    expect(insertAtSelection("", 0, 0, "💜")).toEqual({ value: "💜", caret: 2 });
    expect(insertAtSelection("ab", 9, 9, "✨")).toEqual({ value: "ab✨", caret: 3 });
  });
});

describe("COMPOSER_EMOJI", () => {
  it("has unique emoji with names", () => {
    expect(new Set(COMPOSER_EMOJI.map((e) => e.emoji)).size).toBe(COMPOSER_EMOJI.length);
    expect(COMPOSER_EMOJI.every((e) => e.name.length > 0)).toBe(true);
  });
});
