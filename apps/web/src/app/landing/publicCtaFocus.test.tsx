/**
 * Batch 19 (UI-135 / UI-136): public linked CTAs and footer links are one keyboard stop each,
 * contain no nested interactive element, keep their destinations, activate once on Enter,
 * and carry a visible :focus-visible outline.
 */
import { readFileSync } from "fs";
import { resolve } from "path";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, type ReactElement } from "react";
import * as Rr from "react-router";
import * as Dom from "react-router-dom";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { SITE_FOOTER_COLUMNS } from "@meetezri/public-content";
import { PublicFooter } from "../components/PublicFooter";
import { PublicNav } from "../components/PublicNav";
import { About } from "../pages/About";
import { HowItWorks } from "../pages/HowItWorks";
import { Landing } from "../pages/Landing";
import { Pricing } from "../pages/Pricing";

const FOCUSABLE = 'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])';

// jsdom gaps used by motion (whileInView, reduced-motion query, keyboard press events).
const restore: Array<() => void> = [];
beforeAll(() => {
  const g = globalThis as Record<string, unknown>;
  const stub = (key: string, value: unknown) => {
    if (g[key] !== undefined) return;
    g[key] = value;
    restore.push(() => delete g[key]);
  };
  stub(
    "IntersectionObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    },
  );
  stub("PointerEvent", class extends MouseEvent {});
  if (!window.matchMedia) {
    window.matchMedia = ((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
    restore.push(() => delete (window as { matchMedia?: unknown }).matchMedia);
  }
  window.scrollTo = (() => {}) as typeof window.scrollTo;
});
afterAll(() => restore.forEach((r) => r()));
beforeEach(() => localStorage.clear());

// The pages import Link from "react-router-dom"; PublicNav / PublicFooter import from "react-router".
// In the app bundle these are one module; under vitest they load as two instances with separate
// router contexts (see Login.routing.test.tsx). So both routers are mounted, and each probe records
// the navigations of the links built from its own package.
const navigations: string[] = [];
function useProbe(useLoc: typeof Dom.useLocation, id: string) {
  const location = useLoc();
  useEffect(() => {
    navigations.push(`${location.pathname}${location.hash}`);
  }, [location.key, location.pathname, location.hash]);
  return <output data-testid={id}>{`${location.pathname}${location.hash}`}</output>;
}
function DomProbe() {
  return useProbe(Dom.useLocation, "location");
}
function RrProbe() {
  return useProbe(Rr.useLocation as typeof Dom.useLocation, "location-rr");
}

function renderAt(path: string, element: ReactElement) {
  navigations.length = 0;
  return render(
    <Rr.MemoryRouter initialEntries={[path]}>
      <RrProbe />
      <Dom.MemoryRouter initialEntries={[path]}>
        <DomProbe />
        <Dom.Routes>
          <Dom.Route path={path} element={element} />
          <Dom.Route path="*" element={<p>Destination page</p>} />
        </Dom.Routes>
      </Dom.MemoryRouter>
    </Rr.MemoryRouter>,
  );
}

/** Walk the real Tab order (user-event follows tabindex / focusability) and return each stop. */
async function tabStops(user: ReturnType<typeof userEvent.setup>, max = 200) {
  const stops: Element[] = [];
  (document.activeElement as HTMLElement | null)?.blur();
  for (let i = 0; i < max; i++) {
    await user.tab();
    const el = document.activeElement;
    if (!el || el === document.body) break;
    if (stops.includes(el)) break;
    stops.push(el);
  }
  return stops;
}

function expectOneStopEach(stops: Element[]) {
  for (const el of stops) {
    // No stop is nested inside, or wraps, another interactive element.
    expect(el.parentElement?.closest(FOCUSABLE), el.outerHTML.slice(0, 120)).toBeNull();
    expect(el.querySelector(FOCUSABLE), el.outerHTML.slice(0, 120)).toBeNull();
  }
}

const FOCUS_OUTLINE = /focus-visible:outline-2\b.*focus-visible:outline-offset-2\b/;

describe("UI-135 public linked CTAs", () => {
  // Hero / dark-band CTAs sit on surfaces that stay dark in light too, so they use the fixed
  // light outline; CTAs on the theme-aware cards use the text token (measured 9.8-17.7:1 both themes).
  it.each([
    ["/", Landing, 4, 1],
    ["/pricing", Pricing, 1, 2],
    ["/how-it-works", HowItWorks, 1, 1],
  ] as const)("%s: every CTA is a single focusable anchor with a surface-appropriate outline", (path, Page, onDark, onCard) => {
    renderAt(path, <Page />);
    const main = document.querySelector(".solace-landing") as HTMLElement;
    const ctas = within(main)
      .getAllByRole("link")
      .filter((a) => /rounded-xl/.test(a.className));
    expect(ctas).toHaveLength(onDark + onCard);
    for (const a of ctas) {
      expect(a.tagName).toBe("A");
      expect(["/signup", "/how-it-works"]).toContain(a.getAttribute("href"));
      expect(a.querySelector(FOCUSABLE)).toBeNull();
      expect(a.closest("button")).toBeNull();
      expect(a.className).toMatch(FOCUS_OUTLINE);
    }
    const colour = (c: string) => ctas.filter((a) => a.className.includes(`focus-visible:outline-[${c}]`)).length;
    expect(colour("#f7f3ff")).toBe(onDark);
    expect(colour("color:var(--solace-ds-text)")).toBe(onCard);
    // The first CTA in reading order is the hero CTA, on the always-dark hero scene.
    expect(ctas[0].className).toContain("focus-visible:outline-[#f7f3ff]");
  });

  it("Tab reaches each Pricing CTA exactly once and Shift+Tab reverses the order", async () => {
    const user = userEvent.setup();
    renderAt("/pricing", <Pricing />);
    const stops = await tabStops(user);
    expectOneStopEach(stops);
    const signup = stops.filter((el) => el.getAttribute("href") === "/signup");
    expect(signup).toHaveLength(document.querySelectorAll('.solace-landing a[href="/signup"]').length);
    expect(new Set(stops).size).toBe(stops.length);

    // Reverse from the last CTA: Shift+Tab lands on the stop recorded just before it.
    const last = signup[signup.length - 1] as HTMLElement;
    act(() => last.focus());
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(stops[stops.indexOf(last) - 1]);
  });

  it("Enter on the Landing hero CTA navigates once to /signup and keeps the trial selection", async () => {
    const user = userEvent.setup();
    renderAt("/", <Landing />);
    const hero = screen.getAllByRole("link", { name: /Start With 30 Free Minutes/ })[0];
    act(() => hero.focus());
    await user.keyboard("{Enter}");
    expect(screen.getByTestId("location")).toHaveTextContent("/signup");
    expect(navigations.filter((n) => n === "/signup")).toHaveLength(1);
    expect(localStorage.getItem("selectedPlan")).toBe("trial");
  });

  it("a pointer click on a How It Works CTA navigates once and keeps the trial selection", async () => {
    const user = userEvent.setup();
    renderAt("/how-it-works", <HowItWorks />);
    const cta = screen.getAllByRole("link", { name: /Start With 30 Free Minutes/ })[0];
    await user.click(cta);
    expect(screen.getByTestId("location")).toHaveTextContent("/signup");
    expect(navigations.filter((n) => n === "/signup")).toHaveLength(1);
    expect(localStorage.getItem("selectedPlan")).toBe("trial");
  });

  it("authority page CTAs (About) carry the focus outline and stay single anchors", () => {
    renderAt("/about", <About />);
    const pills = Array.from(document.querySelectorAll<HTMLAnchorElement>(".solace-landing main a.rounded-full"));
    expect(pills.length).toBeGreaterThan(0);
    for (const a of pills) {
      expect(a.className).toMatch(FOCUS_OUTLINE);
      expect(a.querySelector(FOCUSABLE)).toBeNull();
    }
  });

  it("default PublicNav: logo, Log In and Get Started are one stop each and Enter reaches /#pricing", async () => {
    const user = userEvent.setup();
    renderAt("/forgot-password", <PublicNav />);
    const stops = await tabStops(user);
    expectOneStopEach(stops);
    const hrefs = stops.map((el) => el.getAttribute("href"));
    expect(hrefs.filter((h) => h === "/")).toHaveLength(1);
    expect(hrefs.filter((h) => h === "/login")).toHaveLength(1);
    expect(hrefs.filter((h) => h === "/#pricing")).toHaveLength(1);
    expect(stops.some((el) => el.tagName === "BUTTON" && /Log In|Get Started/.test(el.textContent ?? ""))).toBe(false);

    const getStarted = stops.find((el) => el.getAttribute("href") === "/#pricing") as HTMLElement;
    expect(getStarted.className).toContain("focus-visible:outline-[#6d28d9]");
    act(() => getStarted.focus());
    await user.keyboard("{Enter}");
    expect(screen.getByTestId("location-rr")).toHaveTextContent("/#pricing");
    expect(navigations.filter((n) => n === "/#pricing")).toHaveLength(1);
  });

  it("cinematic PublicNav Get Started uses the fixed light outline (header stays dark in both themes)", () => {
    renderAt("/about", <PublicNav variant="cinematic" />);
    const cta = screen.getByRole("link", { name: "Get Started" });
    expect(cta.className).toMatch(FOCUS_OUTLINE);
    expect(cta.className).toContain("focus-visible:outline-[#f7f3ff]");
    expect(cta.querySelector(FOCUSABLE)).toBeNull();
  });
});

describe("UI-136 public footer links", () => {
  const expected = SITE_FOOTER_COLUMNS.flatMap((c) => c.links.map((l) => l.href));

  it("every footer link is one Tab stop, in source order, with a fixed light focus outline", async () => {
    const user = userEvent.setup();
    renderAt("/", <PublicFooter />);
    const stops = await tabStops(user);
    expectOneStopEach(stops);
    expect(stops.map((el) => el.getAttribute("href"))).toEqual(expected);
    for (const el of stops) {
      expect(el.className).toMatch(FOCUS_OUTLINE);
      expect(el.className).toContain("focus-visible:outline-[#f7f3ff]");
      // Hover colour is preserved.
      expect(el.className).toContain("hover:text-white");
    }
  });

  it("Shift+Tab walks the footer links in reverse and Enter activates the focused link once", async () => {
    const user = userEvent.setup();
    renderAt("/", <PublicFooter />);
    const links = screen.getAllByRole("link");
    act(() => (links[links.length - 1] as HTMLElement).focus());
    for (let i = links.length - 2; i >= 0; i--) {
      await user.tab({ shift: true });
      expect(document.activeElement).toBe(links[i]);
    }
    const target = links.find((a) => a.getAttribute("href") === "/privacy") as HTMLElement;
    act(() => target.focus());
    await user.keyboard("{Enter}");
    expect(screen.getByTestId("location-rr")).toHaveTextContent("/privacy");
    expect(navigations.filter((n) => n === "/privacy")).toHaveLength(1);
  });

  it("the footer focus style is footer-local: no global anchor outline rule was added", () => {
    const css = ["../../styles/theme.css", "../../styles/solace-light-system.css", "./landing-tokens.css"]
      .map((p) => readFileSync(resolve(__dirname, p), "utf8"))
      .join("\n");
    expect(css).not.toMatch(/(^|[\s,}])a:focus-visible\s*\{/m);
    expect(css).not.toMatch(/footer\s+a:focus/);
  });
});

describe('Batch 21 public focus and navigation (UI-145 / UI-146 / UI-147)', () => {
  it('Pricing hero CTA navigates to /signup exactly once and keeps the trial selection', async () => {
    const user = userEvent.setup();
    renderAt('/pricing', <Pricing />);
    const hero = screen.getAllByRole('link', { name: /Start With 30 Free Minutes/ })[0];
    await user.click(hero);
    expect(screen.getByTestId('location')).toHaveTextContent('/signup');
    expect(navigations.filter((n) => n === '/signup')).toHaveLength(1);
    expect(localStorage.getItem('selectedPlan')).toBe('trial');
  });

  it('every Pricing and Landing plan button carries a solid focus outline', () => {
    for (const [path, el] of [['/pricing', <Pricing />], ['/', <Landing />]] as const) {
      const { unmount } = renderAt(path, el);
      const buttons = screen.getAllByRole('button', { name: /Choose Grow|Choose Thrive|Get Started|Start With 30 Free Minutes/ })
        .filter((b) => b.tagName === 'BUTTON');
      expect(buttons.length).toBeGreaterThan(0);
      for (const b of buttons) {
        expect(b.className).toContain('focus-visible:outline-solid');
        expect(b.className).toContain('focus-visible:outline-[color:var(--solace-ds-text)]');
      }
      unmount();
    }
  });

  it('cinematic nav text links, Log In and the menu button use the fixed light outline', async () => {
    const user = userEvent.setup();
    renderAt('/about', <PublicNav variant="cinematic" />);
    const primary = screen.getByRole('navigation', { name: 'Primary' });
    const links = [...within(primary).getAllByRole('link'), screen.getByRole('link', { name: 'Log In' })];
    const menu = screen.getByRole('button', { name: 'Open menu' });
    for (const el of [...links, menu]) expect(el.className).toContain('focus-visible:outline-[#f7f3ff]');
    await user.click(menu);
    const menuLinks = screen.getAllByRole('link').filter((a) => !links.includes(a) && a.getAttribute('href') !== '/');
    expect(menuLinks.length).toBeGreaterThan(0);
    for (const a of menuLinks) expect(a.className).toContain('focus-visible:outline-[#f7f3ff]');
  });

  it('About secondary CTA text follows the page text token (readable in light)', () => {
    renderAt('/about', <About />);
    const secondary = Array.from(document.querySelectorAll<HTMLAnchorElement>('.solace-landing main a.rounded-full'))
      .filter((a) => !a.className.includes('landing-cta-glow'));
    expect(secondary.length).toBeGreaterThan(0);
    for (const a of secondary) {
      expect(a.className).toContain('text-[color:var(--solace-ds-text)]/85');
      expect(a.className).not.toMatch(/(^|\s)text-white\/85(\s|$)/);
      expect(a.className).not.toMatch(/(^|\s)hover:text-white(\s|$)/);
    }
  });
});
