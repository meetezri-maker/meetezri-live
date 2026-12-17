/**
 * UI-151: in the light appearance the article shell drops its dark gradient image (so its designed
 * white surface shows) and the always-dark hero keeps light text. Both classes must be written
 * literally, because Tailwind cannot see classes composed from the `${light}` template.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { resourcesArticleShell } from "./resourcesLibraryUi";

const src = (p: string) => readFileSync(path.resolve(process.cwd(), p), "utf8");

describe("Resource article light appearance (UI-151)", () => {
  it("removes the shell gradient image in light, with literal class names", () => {
    expect(resourcesArticleShell).toContain("[html[data-ezri-theme=light]_&]:bg-none");
    expect(resourcesArticleShell).toContain("[html[data-theme=light]_&]:bg-none");
    expect(src("src/app/pages/app/resources-library/resourcesLibraryUi.ts")).toContain(
      '"[html[data-ezri-theme=light]_&]:bg-none [html[data-theme=light]_&]:bg-none"',
    );
  });

  it("scopes the dark-appearance text tokens to the hero header in light", () => {
    const page = src("src/app/pages/app/ResourceArticlePage.tsx");
    for (const attr of ["data-ezri-theme", "data-theme"]) {
      expect(page).toContain(`[html[${attr}=light]_&]:[--text-primary:rgba(244,244,245,0.96)]`);
      expect(page).toContain(`[html[${attr}=light]_&]:[--text-muted:rgba(161,161,170,0.88)]`);
    }
  });
});
