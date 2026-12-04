import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

/**
 * The shared Founding Member signup dialog: Batch 14 accessibility regressions.
 * Rendered contrast (UI-127) can only be measured in a real browser; these tests
 * pin the scoped dark-lock classes and the focus-return behaviour (UI-128).
 */

vi.mock("@/lib/api", () => ({ api: { joinFoundingCircle: vi.fn() } }));
vi.mock("./prelaunch.analytics", () => ({ trackPrelaunchEvent: vi.fn() }));

import { FoundingMemberSignupProvider, useFoundingMemberSignup } from "./FoundingMemberSignupContext";
import { FOUNDING_FORM } from "./prelaunch.content";

function Openers() {
  const { openSignup } = useFoundingMemberSignup();
  const [showTransient, setShowTransient] = useState(true);
  return (
    <>
      <button type="button" onClick={() => openSignup("first")}>
        First opener
      </button>
      <button type="button" onClick={() => openSignup("second")}>
        Second opener
      </button>
      {showTransient ? (
        <button
          type="button"
          onClick={() => {
            // Mirrors the mobile menu: the opener unmounts as the dialog opens.
            setShowTransient(false);
            openSignup("transient");
          }}
        >
          Transient opener
        </button>
      ) : null}
    </>
  );
}

/** Mirrors PrelaunchNav's mobile menu: a toggle discloses a menu whose CTA closes it. */
function MenuOpener() {
  const { openSignup } = useFoundingMemberSignup();
  const [menuOpen, setMenuOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        aria-controls="qa-menu"
        aria-expanded={menuOpen}
        onClick={() => setMenuOpen((value) => !value)}
      >
        Menu toggle
      </button>
      {menuOpen ? (
        <div id="qa-menu">
          <button
            type="button"
            onClick={() => {
              setMenuOpen(false);
              openSignup("nav_mobile");
            }}
          >
            Menu opener
          </button>
        </div>
      ) : null}
    </>
  );
}

function renderWithOpeners() {
  return render(
    <MemoryRouter>
      <FoundingMemberSignupProvider>
        <Openers />
      </FoundingMemberSignupProvider>
    </MemoryRouter>,
  );
}

async function openWith(user: ReturnType<typeof userEvent.setup>, name: string) {
  const opener = screen.getByRole("button", { name });
  await user.click(opener);
  const dialog = await screen.findByRole("dialog");
  // The form is code-split (DeferredFoundingMemberForm); allow its first load.
  await screen.findByLabelText(FOUNDING_FORM.emailLabel, undefined, { timeout: 5000 });
  return { opener, dialog };
}

describe("Founding Member signup dialog", () => {
  it("returns focus to the exact opener after Escape (UI-128)", async () => {
    const user = userEvent.setup();
    renderWithOpeners();

    const { opener } = await openWith(user, "Second opener");
    await user.keyboard("{Escape}");

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(opener).toHaveFocus();
  });

  it("returns focus to the opener after the Close button (UI-128)", async () => {
    const user = userEvent.setup();
    renderWithOpeners();

    const { opener } = await openWith(user, "First opener");
    await user.click(screen.getByRole("button", { name: "Close" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(opener).toHaveFocus();
  });

  it("keeps focus inside the dialog while typing and closes safely when the opener has unmounted", async () => {
    const user = userEvent.setup();
    renderWithOpeners();

    await openWith(user, "Transient opener");
    const email = screen.getByLabelText(FOUNDING_FORM.emailLabel);
    await user.click(email);
    await user.keyboard("qa@example");
    expect(email).toHaveFocus();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.queryByRole("button", { name: "Transient opener" })).not.toBeInTheDocument();
    expect(document.activeElement === document.body || document.activeElement === null).toBe(true);
  });

  it("falls back to the menu toggle when the menu's opener has unmounted (UI-131)", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <FoundingMemberSignupProvider>
          <MenuOpener />
        </FoundingMemberSignupProvider>
      </MemoryRouter>,
    );

    const toggle = screen.getByRole("button", { name: "Menu toggle" });
    // jsdom has no layout; the fallback is only used when it is rendered, so report one box.
    vi.spyOn(toggle, "getClientRects").mockReturnValue([new DOMRect(0, 0, 40, 40)] as unknown as DOMRectList);
    await user.click(toggle);
    await openWith(user, "Menu opener");
    expect(screen.queryByRole("button", { name: "Menu opener" })).not.toBeInTheDocument();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(toggle).toHaveFocus();
    expect(toggle).toHaveAttribute("aria-expanded", "false");
  });

  it("keeps the approved dark dialog styling under a saved light appearance (UI-127)", async () => {
    const user = userEvent.setup();
    renderWithOpeners();

    const { dialog } = await openWith(user, "First opener");
    // Page-local important utilities that outrank the global light-theme remaps;
    // rendered contrast itself is verified in the browser (see the audit report).
    for (const cls of [
      "!bg-[#080b1a]/95",
      "!bg-none",
      "!border-white/10",
      "[--solace-ds-text-muted:#a7a1b8]!",
      "[&_.text-white]:!text-white",
    ]) {
      expect(dialog.className.split(/\s+/)).toContain(cls);
    }
  });
});
