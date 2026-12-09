import { useState } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
