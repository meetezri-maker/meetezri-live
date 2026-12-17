/**
 * UI-150: the support-strip links must keep a visible keyboard focus in the light appearance,
 * where talk-it-out-ui.css forces `box-shadow: none !important` (so a ring cannot be used).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { SolaceSupportStrip } from "./SolaceSupportStrip";

const LINKS = ["Emergency Resources", "Talk It Out", "Safety Plan", "Reading Library"];

describe("SolaceSupportStrip focus (UI-150)", () => {
  it("uses an outline (not a box-shadow ring) in the label colour on every link", () => {
    render(
      <MemoryRouter>
        <SolaceSupportStrip getSupportSlot={null} />
      </MemoryRouter>,
    );
    for (const name of LINKS) {
      const classes = screen.getByRole("link", { name }).className.split(/\s+/);
      expect(classes).toEqual(
        expect.arrayContaining(["focus-visible:outline-2", "focus-visible:outline-offset-2", "focus-visible:outline-solid", "focus-visible:outline-current"]),
      );
      expect(classes).not.toContain("focus-visible:outline-none");
      expect(classes.some((c) => c.startsWith("focus-visible:ring"))).toBe(false);
    }
  });

  it("the light rule still removes box-shadow, which is why an outline is required", () => {
    const css = readFileSync(path.resolve(process.cwd(), "src/app/pages/app/talk-it-out/talk-it-out-ui.css"), "utf8");
    expect(css).toMatch(/\.talk-it-out-support-link\s*\{[^}]*box-shadow:\s*none\s*!important/);
    expect(css).not.toMatch(/\.talk-it-out-support-link[^{]*\{[^}]*outline:\s*none/);
  });

  it("Dashboard Brain health card and Challenges filter tabs keep their keyboard outlines (UI-150 / UI-149)", () => {
    const dash = readFileSync(path.resolve(process.cwd(), "src/app/pages/app/dashboard/SolaceDashboardView.tsx"), "utf8");
    expect(dash).toMatch(/to="\/app\/brain-health"\s+className="block rounded-2xl focus-visible:outline-2[^"]*focus-visible:outline-current"/);
    const ch = readFileSync(path.resolve(process.cwd(), "src/app/pages/app/Challenges.tsx"), "utf8");
    expect(ch).toContain('className="flex gap-2 overflow-x-auto border-b border-border');
    expect(ch).toContain("shrink-0 whitespace-nowrap px-4 py-2");
  });

  it("Brain Health secondary buttons use an outline, since the light rule removes box-shadow (UI-152)", () => {
    const css = readFileSync(path.resolve(process.cwd(), "src/app/pages/app/brain-health/brain-health-ui.css"), "utf8");
    expect(css).toMatch(/\.brain-health-btn-secondary\s*\{[^}]*box-shadow:\s*none\s*!important/);
    const page = readFileSync(path.resolve(process.cwd(), "src/app/pages/app/brain-health/BrainHealthPage.tsx"), "utf8");
    const secondary = page.match(/className="brain-health-btn-secondary[^"]*"/g) ?? [];
    expect(secondary.length).toBe(2);
    for (const cls of secondary) {
      expect(cls).toContain("focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-current");
      expect(cls).not.toMatch(/focus-visible:(outline-none|ring)/);
    }
  });
});
