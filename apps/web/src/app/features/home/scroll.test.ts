import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APP_REDUCED_MOTION_CLASSES } from "./layoutModes";
import { scrollToSection } from "./scroll";

const root = document.documentElement;
let osReducedMotion = false;
let scrollTo: ReturnType<typeof vi.fn>;
const originalMatchMedia = window.matchMedia;
const originalScrollTo = window.scrollTo;

/** A section whose top sits `top` px below the current viewport top; optionally a sticky stage. */
function addSection(id: string, top: number, { sticky = false } = {}) {
  const section = document.createElement("section");
  section.id = id;
  const stage = document.createElement("div");
  stage.className = "home-pin-stage";
  if (sticky) stage.style.position = "sticky";
  section.appendChild(stage);
  section.getBoundingClientRect = () => ({ top }) as DOMRect;
  document.body.appendChild(section);
  return section;
}

function setScrollY(y: number) {
  Object.defineProperty(window, "scrollY", { configurable: true, value: y });
}

function lastBehavior() {
  return scrollTo.mock.calls.at(-1)?.[0]?.behavior;
}

beforeEach(() => {
  osReducedMotion = false;
  window.matchMedia = ((query: string) => ({
    matches: query === "(prefers-reduced-motion: reduce)" ? osReducedMotion : false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
  scrollTo = vi.fn();
  window.scrollTo = scrollTo as unknown as typeof window.scrollTo;
  setScrollY(0);
  history.replaceState(null, "", "/landing-page");
});

afterEach(() => {
  window.matchMedia = originalMatchMedia;
  window.scrollTo = originalScrollTo;
  root.classList.remove(...APP_REDUCED_MOTION_CLASSES);
  document.body.innerHTML = "";
  setScrollY(0);
});

describe("scrollToSection motion", () => {
  it("scrolls smoothly with default settings", () => {
    addSection("pricing", 500);
    scrollToSection("pricing");
    expect(lastBehavior()).toBe("smooth");
  });

  it("jumps when the OS asks for reduced motion", () => {
    osReducedMotion = true;
    addSection("pricing", 500);
    scrollToSection("pricing");
    expect(lastBehavior()).toBe("auto");
  });

  it.each(APP_REDUCED_MOTION_CLASSES)("jumps when the in-app `%s` setting is on", (name) => {
    root.classList.add(name);
    addSection("pricing", 500);
    scrollToSection("pricing");
    expect(lastBehavior()).toBe("auto");
  });

  it("jumps with every setting on together", () => {
    osReducedMotion = true;
    root.classList.add(...APP_REDUCED_MOTION_CLASSES);
    addSection("pricing", 500);
    scrollToSection("pricing");
    expect(lastBehavior()).toBe("auto");
  });

  it("jumps to the top for `hero` under an in-app setting", () => {
    root.classList.add("reduced-motion");
    scrollToSection("hero");
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 0, behavior: "auto" });
  });

  it("reads the settings on every call, so a change applies without a reload", () => {
    addSection("pricing", 500);
    scrollToSection("pricing", { updateHash: false });
    expect(lastBehavior()).toBe("smooth");

    root.classList.add("reduced-motion");
    scrollToSection("pricing", { updateHash: false });
    expect(lastBehavior()).toBe("auto");

    root.classList.remove("reduced-motion");
    root.classList.add("appearance-no-animations");
    scrollToSection("pricing", { updateHash: false });
    expect(lastBehavior()).toBe("auto");

    root.classList.remove("appearance-no-animations");
    scrollToSection("pricing", { updateHash: false });
    expect(lastBehavior()).toBe("smooth");

    osReducedMotion = true;
    scrollToSection("pricing", { updateHash: false });
    expect(lastBehavior()).toBe("auto");
  });
});

describe("scrollToSection targets", () => {
  it.each([false, true])("keeps the same targets and offsets (reduced motion: %s)", (reduced) => {
    if (reduced) root.classList.add("reduced-motion");
    const behavior = reduced ? "auto" : "smooth";
    setScrollY(1000);

    // A pinned section (sticky stage) is scrolled to its absolute top.
    addSection("how-it-works", 400, { sticky: true });
    scrollToSection("how-it-works", { updateHash: false });
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 1400, behavior });

    // A section in flow is offset 70px to clear the floating navigation.
    addSection("pricing", 400);
    scrollToSection("pricing", { updateHash: false });
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 1330, behavior });

    // A pinnable section laid out in flow (stage not sticky) takes the flow offset too.
    addSection("features", 600);
    scrollToSection("features", { updateHash: false });
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 1530, behavior });

    // The offset never scrolls above the page top.
    addSection("companions", -990);
    scrollToSection("companions", { updateHash: false });
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 0, behavior });

    // `hero` goes to the top.
    scrollToSection("hero", { updateHash: false });
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 0, behavior });
  });

  it("still updates the hash, and leaves it when asked to", () => {
    root.classList.add("reduced-motion");
    addSection("faq", 300);
    scrollToSection("faq", { updateHash: false });
    expect(window.location.hash).toBe("");
    scrollToSection("faq");
    expect(window.location.hash).toBe("#faq");
  });

  it("does nothing for a missing section", () => {
    scrollToSection("contact");
    expect(scrollTo).not.toHaveBeenCalled();
  });
});
