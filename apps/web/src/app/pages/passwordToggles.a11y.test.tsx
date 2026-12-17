/**
 * UI-144 / UI-148: Reset Password and Admin Login password visibility toggles are keyboard
 * reachable, named by state and never submit; Admin Login role cards are keyboard operable.
 * Supabase and the API are mocked: nothing is sent anywhere.
 */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

vi.mock("../components/PublicNav", () => ({ PublicNav: () => null }));
vi.mock("@/app/contexts/AuthContext", () => ({ useAuth: () => ({ user: null, profile: null, isLoading: false }) }));
vi.mock("../../contexts/AuthContext", () => ({ useAuth: () => ({ user: null, profile: null, isLoading: false }) }));
vi.mock("@/app/admin/useAdminThemeScope", () => ({ useAdminThemeScope: () => undefined }));
vi.mock("@/lib/api", () => ({ api: { clearMeCache: vi.fn(), getMe: vi.fn() } }));

const updateUser = vi.fn();
const signInWithPassword = vi.fn();
const getSession = vi.fn();
vi.mock("@/lib/supabase", () => ({
  supabase: {
    auth: {
      getSession: (...a: unknown[]) => getSession(...a),
      exchangeCodeForSession: vi.fn().mockResolvedValue({ error: null }),
      updateUser: (...a: unknown[]) => updateUser(...a),
      signInWithPassword: (...a: unknown[]) => signInWithPassword(...a),
      signOut: vi.fn().mockResolvedValue({}),
      refreshSession: vi.fn(),
      mfa: { listFactors: vi.fn(), getAuthenticatorAssuranceLevel: vi.fn(), challenge: vi.fn(), verify: vi.fn() },
    },
  },
}));

import { ResetPassword } from "./ResetPassword";
import { AdminLogin } from "./admin/AdminLogin";

beforeEach(() => {
  vi.clearAllMocks();
  getSession.mockResolvedValue({ data: { session: { access_token: "synthetic", expires_at: 4102444800 } } });
});

function renderAt(path: string, element: React.ReactElement) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path={path.split("?")[0]} element={element} />
        <Route path="*" element={<p>elsewhere</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("Reset Password toggles (UI-144)", () => {
  it("each field has its own keyboard-reachable toggle that reveals and hides without submitting", async () => {
    renderAt("/reset-password", <ResetPassword />);
    const pw = document.getElementById("password") as HTMLInputElement;
    const confirm = document.getElementById("confirmPassword") as HTMLInputElement;
    await waitFor(() => expect(pw).not.toBeDisabled());

    const user = userEvent.setup();
    await user.click(pw);
    await user.keyboard("secret-1");
    await user.tab();
    const first = document.activeElement as HTMLButtonElement;
    expect(first).toHaveAccessibleName("Show password");
    expect(first).toHaveAttribute("aria-controls", "password");
    expect(first).toHaveAttribute("type", "button");
    await user.keyboard("{Enter}");
    expect(pw).toHaveAttribute("type", "text");
    expect(confirm).toHaveAttribute("type", "password");
    expect(first).toHaveAccessibleName("Hide password");
    await user.keyboard(" ");
    expect(pw).toHaveAttribute("type", "password");
    expect(pw).toHaveValue("secret-1");

    // Strength meter may hold no focusable controls; the next toggle follows the confirm field.
    await user.click(confirm);
    await user.tab();
    const second = document.activeElement as HTMLButtonElement;
    expect(second).toHaveAttribute("aria-controls", "confirmPassword");
    await user.keyboard("{Enter}");
    expect(confirm).toHaveAttribute("type", "text");
    expect(updateUser).not.toHaveBeenCalled();
    for (const b of [first, second]) {
      expect(b.className.split(/\s+/)).toEqual(expect.arrayContaining(["w-10", "focus-visible:outline-2", "focus-visible:outline-current"]));
      expect(b).not.toHaveAttribute("tabindex", "-1");
    }
  });
});

describe("Admin Login role cards and password toggle (UI-148 / UI-144)", () => {
  it("selects a role with the keyboard and reaches a working, named toggle", async () => {
    getSession.mockResolvedValue({ data: { session: null } });
    renderAt("/admin/login", <AdminLogin />);
    const user = userEvent.setup();
    const card = screen.getByRole("button", { name: "Select role: Super Admin" });
    expect(card).toHaveAttribute("tabindex", "0");
    expect(card.className).toMatch(/focus-visible:outline-2/);
    card.focus();
    await user.keyboard("{Enter}");

    const pw = await screen.findByPlaceholderText("Enter admin password");
    await user.click(pw);
    await user.keyboard("synthetic");
    await user.tab();
    const toggle = document.activeElement as HTMLButtonElement;
    expect(toggle).toHaveAccessibleName("Show password");
    expect(toggle).toHaveAttribute("aria-controls", "password");
    await user.keyboard(" ");
    expect(pw).toHaveAttribute("type", "text");
    await user.keyboard("{Enter}");
    expect(pw).toHaveAttribute("type", "password");
    expect(signInWithPassword).not.toHaveBeenCalled();
  });

  it("Space also activates a role card", async () => {
    getSession.mockResolvedValue({ data: { session: null } });
    renderAt("/admin/login", <AdminLogin />);
    const user = userEvent.setup();
    screen.getByRole("button", { name: "Select role: Team Admin" }).focus();
    await user.keyboard(" ");
    expect(await screen.findByPlaceholderText("Enter admin password")).toBeInTheDocument();
  });
});
