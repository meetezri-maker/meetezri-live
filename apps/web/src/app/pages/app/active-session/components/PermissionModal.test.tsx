import { useState } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { PermissionModal, type PermissionModalProps } from "./PermissionModal";

const permissionModalCss = readFileSync(resolve(__dirname, "PermissionModal.css"), "utf8");

/**
 * The Camera & Microphone Access modal: the panel stays inside the viewport and scrolls internally on short
 * screens, and its actions keep their existing contract. The modal never requests devices itself; Allow Access only
 * calls the handler `ActiveSession` passes in (its permission, denial and session logic is not exercised here).
 */
const base: PermissionModalProps = {
  open: true,
  companionName: "Sasha",
  pendingMediaEntry: false,
  ezriWarmupStatus: "idle",
  ezriWsStatus: "disconnected",
  hasBrowserSpeechRecognition: true,
  onCancel: () => {},
  onAllowAccess: () => {},
};

const getUserMedia = vi.fn();

beforeEach(() => {
  getUserMedia.mockReset();
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia } });
});
afterEach(() => vi.restoreAllMocks());

describe("PermissionModal", () => {
  it("caps the panel to the overlay and scrolls inside it instead of clipping", () => {
    render(<PermissionModal {...base} />);
    const dialog = screen.getByRole("dialog", { name: "Camera & Microphone Access" });
    for (const c of ["max-h-full", "overflow-auto", "overflow-x-hidden", "overscroll-contain", "max-w-lg", "p-8"]) {
      expect(dialog).toHaveClass(c);
    }
    expect(dialog).not.toHaveClass("overflow-hidden");
    // The overlay stays fixed, padded and stacked above the session.
    expect(dialog.parentElement).toHaveClass("fixed", "inset-0", "z-50", "p-4", "items-center");
  });

  it("Cancel calls onCancel once and the parent can close and reopen it", async () => {
    const user = userEvent.setup();
    const onCancel = vi.fn();
    function Parent() {
      const [open, setOpen] = useState(true);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            reopen
          </button>
          <PermissionModal
            {...base}
            open={open}
            onCancel={() => {
              onCancel();
              setOpen(false);
            }}
          />
        </>
      );
    }
    render(<Parent />);
    await user.click(screen.getByRole("button", { name: /cancel/i }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "reopen" }));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /allow access/i })).toBeEnabled();
  });

  it("Allow Access calls the existing handler once and never requests devices itself", async () => {
    const user = userEvent.setup();
    const onAllowAccess = vi.fn();
    render(<PermissionModal {...base} onAllowAccess={onAllowAccess} />);
    await user.click(screen.getByRole("button", { name: /allow access/i }));
    expect(onAllowAccess).toHaveBeenCalledTimes(1);
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it("stays open with both actions when the parent's request is denied", async () => {
    const user = userEvent.setup();
    getUserMedia.mockRejectedValue(new DOMException("denied", "NotAllowedError"));
    const onAllowAccess = vi.fn(() => {
      void navigator.mediaDevices.getUserMedia({ video: true, audio: true }).catch(() => {});
    });
    render(<PermissionModal {...base} onAllowAccess={onAllowAccess} />);
    await user.click(screen.getByRole("button", { name: /allow access/i }));
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /cancel/i })).toBeEnabled();
    expect(screen.getByRole("button", { name: /allow access/i })).toBeEnabled();
  });

  it("keeps Allow Access disabled while media entry is pending", async () => {
    const user = userEvent.setup();
    const onAllowAccess = vi.fn();
    render(<PermissionModal {...base} pendingMediaEntry onAllowAccess={onAllowAccess} />);
    const allow = screen.getByRole("button", { name: /setting up/i });
    expect(allow).toBeDisabled();
    await user.click(allow);
    expect(onAllowAccess).not.toHaveBeenCalled();
  });

  it("reaches Cancel then Allow Access with the keyboard", async () => {
    const user = userEvent.setup();
    render(<PermissionModal {...base} />);
    await user.tab();
    expect(screen.getByRole("button", { name: /cancel/i })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: /allow access/i })).toHaveFocus();
  });

  it("scopes its thin accent scrollbar to the panel only", () => {
    render(<PermissionModal {...base} />);
    expect(screen.getByRole("dialog")).toHaveClass("solace-permission-scroll");

    // Every selector in the stylesheet targets the panel class; nothing global (html, body, *, bare ::-webkit-scrollbar).
    const css = permissionModalCss.replace(/\/\*[\s\S]*?\*\//g, "");
    const selectors = [...css.matchAll(/([^{}@;]+)\{/g)]
      .map((m) => m[1].trim())
      .filter((s) => s && !s.startsWith("supports"));
    expect(selectors.length).toBeGreaterThan(0);
    for (const s of selectors) expect(s.startsWith(".solace-permission-scroll")).toBe(true);

    // Blink/WebKit: 6px rounded accent thumb on a transparent track; inherited standard props reset so it applies.
    expect(css).toMatch(/@supports selector\(::-webkit-scrollbar\)/);
    expect(css).toMatch(/::-webkit-scrollbar\s*\{[^}]*width:\s*6px/);
    expect(css).toMatch(/::-webkit-scrollbar-track\s*\{[^}]*background:\s*transparent/);
    expect(css).toMatch(/::-webkit-scrollbar-thumb\s*\{[^}]*var\(--solace-scrollbar-thumb,[^}]*border-radius:\s*999px/);
    expect(css).toMatch(/::-webkit-scrollbar-thumb:hover\s*\{[^}]*var\(--solace-scrollbar-thumb-hover/);
    expect(css).toMatch(/scrollbar-color:\s*auto/);
    // Other engines: the standard thin scrollbar in the same colours.
    expect(css).toMatch(/@supports not selector\(::-webkit-scrollbar\)\s*\{[\s\S]*scrollbar-width:\s*thin/);
  });
});

/** Batch 18: focus containment, visible focus and the (deliberately unbound) Escape key. */
describe("PermissionModal keyboard accessibility", () => {
  // motion's keyboard press handling (Enter on a motion.button) constructs PointerEvent, which jsdom lacks.
  const hadPointerEvent = "PointerEvent" in globalThis;
  beforeAll(() => {
    if (!hadPointerEvent) {
      (globalThis as unknown as { PointerEvent: typeof MouseEvent }).PointerEvent = MouseEvent;
    }
  });
  afterAll(() => {
    if (!hadPointerEvent) delete (globalThis as { PointerEvent?: unknown }).PointerEvent;
  });

  // Session controls behind the modal, plus the element that had focus before it opened.
  function Page({ pending = false, onCancel = vi.fn(), onAllowAccess = vi.fn() }) {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          open permissions
        </button>
        <button type="button">End session</button>
        <PermissionModal
          {...base}
          open={open}
          pendingMediaEntry={pending}
          onCancel={() => {
            onCancel();
            setOpen(false);
          }}
          onAllowAccess={onAllowAccess}
        />
      </>
    );
  }

  async function openFromKeyboard() {
    const user = userEvent.setup();
    const utils = render(<Page />);
    const opener = screen.getByRole("button", { name: "open permissions" });
    opener.focus();
    await user.keyboard("{Enter}");
    const dialog = await screen.findByRole("dialog");
    return { user, dialog, opener, ...utils };
  }

  it("moves focus to the dialog itself on open, without pre-selecting an action", async () => {
    const { dialog } = await openFromKeyboard();
    expect(dialog).toHaveFocus();
    expect(dialog).toHaveAttribute("tabindex", "-1");
  });

  it("wraps Tab and Shift+Tab between Cancel and Allow Access and never reaches the page behind", async () => {
    const { user } = await openFromKeyboard();
    const cancel = screen.getByRole("button", { name: /cancel/i });
    const allow = screen.getByRole("button", { name: /allow access/i });
    const behind = screen.getByRole("button", { name: "End session" });
    const seen: Element[] = [];
    for (let i = 0; i < 6; i++) {
      await user.tab();
      seen.push(document.activeElement!);
    }
    expect(seen).toEqual([cancel, allow, cancel, allow, cancel, allow]);
    seen.length = 0;
    for (let i = 0; i < 6; i++) {
      await user.tab({ shift: true });
      seen.push(document.activeElement!);
    }
    expect(seen).toEqual([cancel, allow, cancel, allow, cancel, allow]);
    expect(seen).not.toContain(behind);
  });

  it("pulls a stray Tab from the page back into the dialog", async () => {
    const { user } = await openFromKeyboard();
    screen.getByRole("button", { name: "End session" }).focus();
    await user.tab();
    expect(screen.getByRole("button", { name: /cancel/i })).toHaveFocus();
  });

  it("returns focus to the opener after closing with Cancel", async () => {
    const { user, opener } = await openFromKeyboard();
    await user.tab();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(opener).toHaveFocus();
  });

  it("does not bind Escape: no cancel, no permission request, the dialog stays", async () => {
    const user = userEvent.setup();
    const onCancel = vi.fn();
    const onAllowAccess = vi.fn();
    render(<Page onCancel={onCancel} onAllowAccess={onAllowAccess} />);
    await user.click(screen.getByRole("button", { name: "open permissions" }));
    await screen.findByRole("dialog");
    await user.keyboard("{Escape}");
    await user.tab();
    await user.keyboard("{Escape}");
    expect(onCancel).not.toHaveBeenCalled();
    expect(onAllowAccess).not.toHaveBeenCalled();
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("keeps focus in the dialog when Allow Access becomes disabled during setup", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<PermissionModal {...base} />);
    const dialog = screen.getByRole("dialog");
    await user.tab();
    await user.tab();
    const allow = screen.getByRole("button", { name: /allow access/i });
    expect(allow).toHaveFocus();
    allow.blur(); // browsers drop focus from a button that becomes disabled
    rerender(<PermissionModal {...base} pendingMediaEntry />);
    expect(dialog).toHaveFocus();
    // Only Cancel is focusable now (the disabled button keeps motion's tabindex="0" but is skipped).
    await user.tab();
    expect(screen.getByRole("button", { name: /cancel/i })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: /cancel/i })).toHaveFocus();
    await user.tab({ shift: true });
    expect(screen.getByRole("button", { name: /cancel/i })).toHaveFocus();
  });

  it("gives both actions a 2px offset focus ring in each theme, and the panel none", () => {
    render(<PermissionModal {...base} />);
    for (const name of [/cancel/i, /allow access/i]) {
      const b = screen.getByRole("button", { name });
      for (const c of [
        "focus-visible:outline-2",
        "focus-visible:outline-offset-2",
        "focus-visible:outline-solid",
        "focus-visible:outline-[#c4b5fd]",
        "[html[data-theme=light]_&]:focus-visible:outline-[#6d28d9]",
        "[html[data-ezri-theme=light]_&]:focus-visible:outline-[#6d28d9]",
      ]) {
        expect(b).toHaveClass(c);
      }
    }
    expect(screen.getByRole("dialog")).toHaveClass("focus:outline-none");
  });
});
