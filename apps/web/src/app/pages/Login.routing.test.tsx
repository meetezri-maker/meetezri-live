import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Covers only the post-login destination. Credential/MFA/2FA mechanics are mocked at
 * their boundaries so a routing regression cannot hide behind them. Uses a real router
 * and asserts the resulting location rather than spying on useNavigate.
 */

// The MFA step renders an OTP input that observes its own size; jsdom has no
// ResizeObserver.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

// PublicNav pulls useLocation from "react-router" while this file drives the router
// through "react-router-dom"; under vitest those resolve to separate module instances
// (and separate contexts). The nav is irrelevant to routing, so stub it out.
vi.mock('../components/PublicNav', () => ({ PublicNav: () => null }));

let authState: Record<string, unknown>;
const refreshProfile = vi.fn();
vi.mock('@/app/contexts/AuthContext', () => ({ useAuth: () => authState }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => authState }));

const getMe = vi.fn();
const getKnowledgeTwoFactorStatus = vi.fn();
vi.mock('@/lib/api', () => ({
  api: {
    getMe: (...args: unknown[]) => getMe(...args),
    getKnowledgeTwoFactorStatus: (...args: unknown[]) => getKnowledgeTwoFactorStatus(...args),
    requestKnowledgeTwoFactorLoginCode: vi.fn(),
    clearMeCache: vi.fn(),
  },
}));

const signInWithPassword = vi.fn();
const listFactors = vi.fn();
const getAuthenticatorAssuranceLevel = vi.fn();
vi.mock('@/lib/supabase', () => ({
  supabase: {
    auth: {
      signInWithPassword: (...a: unknown[]) => signInWithPassword(...a),
      signInWithOAuth: vi.fn(),
      signOut: vi.fn().mockResolvedValue({}),
      resend: vi.fn(),
      mfa: {
        listFactors: (...a: unknown[]) => listFactors(...a),
        getAuthenticatorAssuranceLevel: (...a: unknown[]) => getAuthenticatorAssuranceLevel(...a),
        challenge: vi.fn(),
        verify: vi.fn(),
      },
    },
  },
}));

const toastError = vi.fn();
vi.mock('sonner', async (importOriginal) => {
  const actual = await importOriginal<typeof import('sonner')>();
  return { ...actual, toast: Object.assign(actual.toast, { error: (...a: unknown[]) => toastError(...a) }) };
});

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Login } from './Login';

// Vitest skips CSS processing (`?raw` of a .css file is empty), so read the stylesheet from disk
// (vitest runs from apps/web; import.meta.url is not a file URL under jsdom).
const authSceneCss = readFileSync(path.resolve(process.cwd(), 'src/app/pages/auth-scene.css'), 'utf8');

const TRIAL = { signup_type: 'trial', subscription_plan: 'trial', onboarding_completed: false };
const LEGACY_TRIAL = { signup_type: null, subscription_plan: 'trial', onboarding_completed: false };
const PAID_INCOMPLETE = { signup_type: 'plan', subscription_plan: 'core', onboarding_completed: false };
const PAID_COMPLETE = { signup_type: 'plan', subscription_plan: 'core', onboarding_completed: true };

function LocationProbe() {
  const { pathname } = useLocation();
  return <div data-testid="location">{pathname}</div>;
}

function renderLogin() {
  return render(
    <MemoryRouter initialEntries={['/login']}>
      <LocationProbe />
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route path="*" element={<div>elsewhere</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

function currentPath() {
  return screen.getByTestId('location').textContent;
}

async function submitCredentials() {
  const user = userEvent.setup();
  await user.type(screen.getByPlaceholderText('you@example.com'), 'someone@example.com');
  await user.type(screen.getByPlaceholderText('Enter your password'), 'correct-horse');
  await user.click(screen.getByRole('button', { name: /log in/i }));
}

beforeEach(() => {
  vi.clearAllMocks();
  authState = {
    user: null,
    profile: null,
    isLoading: false,
    refreshProfile,
  };
  signInWithPassword.mockResolvedValue({ error: null });
  listFactors.mockResolvedValue({ data: { totp: [] }, error: null });
  getKnowledgeTwoFactorStatus.mockResolvedValue({ enabled: false });
  getAuthenticatorAssuranceLevel.mockResolvedValue({
    data: { currentLevel: 'aal1', nextLevel: 'aal1' },
    error: null,
  });
});

describe('Login post-login destination', () => {
  it('sends a trial user to the dashboard', async () => {
    getMe.mockResolvedValue(TRIAL);
    renderLogin();
    await submitCredentials();

    await waitFor(() => expect(currentPath()).toBe('/app/dashboard'));
  });

  it('sends a legacy trial user (null signup_type) to the dashboard', async () => {
    getMe.mockResolvedValue(LEGACY_TRIAL);
    renderLogin();
    await submitCredentials();

    await waitFor(() => expect(currentPath()).toBe('/app/dashboard'));
  });

  it('sends a paid user with incomplete onboarding to onboarding', async () => {
    getMe.mockResolvedValue(PAID_INCOMPLETE);
    renderLogin();
    await submitCredentials();

    await waitFor(() => expect(currentPath()).toBe('/onboarding/welcome'));
  });

  it('sends a paid user with completed onboarding to the dashboard', async () => {
    getMe.mockResolvedValue(PAID_COMPLETE);
    renderLogin();
    await submitCredentials();

    await waitFor(() => expect(currentPath()).toBe('/app/dashboard'));
  });

  it('does not route to onboarding when the profile is temporarily unavailable', async () => {
    // getMe 404s, then /users/init (via refreshProfile) produces the real trial profile.
    getMe.mockRejectedValue(new Error('Profile not found'));
    refreshProfile.mockResolvedValue(TRIAL);
    renderLogin();
    await submitCredentials();

    await waitFor(() => expect(refreshProfile).toHaveBeenCalled());
    await waitFor(() => expect(currentPath()).toBe('/app/dashboard'));
  });

  it('does not strand the user when the profile never resolves', async () => {
    getMe.mockRejectedValue(new Error('Profile not found'));
    refreshProfile.mockResolvedValue(null);
    renderLogin();
    await submitCredentials();

    // Hands off to ProtectedRoute instead of guessing "paid" and forcing onboarding.
    await waitFor(() => expect(currentPath()).toBe('/app/dashboard'));
  });

  it('waits for MFA instead of routing when a second factor is still required', async () => {
    listFactors.mockResolvedValue({ data: { totp: [{ id: 'factor-1' }] }, error: null });
    getMe.mockResolvedValue(TRIAL);
    renderLogin();
    await submitCredentials();

    await waitFor(() => expect(listFactors).toHaveBeenCalled());
    expect(currentPath()).toBe('/login');
    expect(getMe).not.toHaveBeenCalled();
  });
});

describe('Login does not carry a signup intent', () => {
  it('clears a stale OAuth signup intent when starting Google login', async () => {
    // An abandoned signup in this tab must not classify the account being logged into.
    sessionStorage.setItem('ezri_oauth_signup_intent', 'plan');
    const user = userEvent.setup();
    renderLogin();
    await user.click(screen.getByRole('button', { name: /google/i }));

    await waitFor(() => expect(sessionStorage.getItem('ezri_oauth_signup_intent')).toBeNull());
  });
});

describe('Login redirect for an already-authenticated visitor', () => {
  it('routes a trial user to the dashboard', async () => {
    authState = { ...authState, user: { id: 'u1' }, profile: TRIAL };
    renderLogin();

    await waitFor(() => expect(currentPath()).toBe('/app/dashboard'));
  });

  it('routes a legacy trial user to the dashboard', async () => {
    authState = { ...authState, user: { id: 'u1' }, profile: LEGACY_TRIAL };
    renderLogin();

    await waitFor(() => expect(currentPath()).toBe('/app/dashboard'));
  });

  it('routes an incomplete paid user to onboarding', async () => {
    authState = { ...authState, user: { id: 'u1' }, profile: PAID_INCOMPLETE };
    renderLogin();

    await waitFor(() => expect(currentPath()).toBe('/onboarding/welcome'));
  });

  it('does not navigate while the profile is still loading', async () => {
    authState = { ...authState, user: { id: 'u1' }, profile: null, isLoading: true };
    renderLogin();

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(currentPath()).toBe('/login');
  });
});

describe('Login password visibility toggle (UI-004)', () => {
  it('gives the toggle a 44x40 hit area inside the reserved padding and keeps it working', async () => {
    const user = userEvent.setup();
    renderLogin();

    const input = screen.getByPlaceholderText('Enter your password') as HTMLInputElement;
    const toggle = screen.getByRole('button', { name: 'Show password' });
    const classes = toggle.className.split(/\s+/);
    // Fills the input's right padding (pr-11 = 44px) top to bottom instead of an 18px icon.
    expect(classes).toEqual(expect.arrayContaining(['absolute', 'inset-y-0', 'right-0', 'w-11', 'pr-0.5']));
    expect(input.className.split(/\s+/)).toContain('pr-11');
    expect(classes).not.toContain('top-1/2');
    // Keyboard focus is an outline, and the toggle stays in the tab order. The field stays dark in
    // every saved appearance (auth-scene.css), so the light outline colour fits both.
    expect(classes).toEqual(expect.arrayContaining(['focus-visible:outline-2', 'focus-visible:outline-violet-200']));
    expect(classes.filter((c) => c.startsWith('[html[data-theme=light]'))).toEqual([]);
    expect(toggle).toHaveAttribute('type', 'button');
    expect(toggle.tabIndex).toBe(0);

    await user.type(input, 'abc123');
    expect(input).toHaveAttribute('type', 'password');
    await user.click(toggle);
    expect(input).toHaveAttribute('type', 'text');
    expect(toggle).toHaveAccessibleName('Hide password');
    expect(input.value).toBe('abc123');
    await user.click(toggle);
    expect(input).toHaveAttribute('type', 'password');
    expect(toggle).toHaveAccessibleName('Show password');
    expect(signInWithPassword).not.toHaveBeenCalled();
  });
});

describe('Login keeps its dark photographic scene under saved Light Appearance', () => {
  it('scopes a page-local revert of the global light overrides to the Login root', () => {
    const { container } = renderLogin();
    const root = container.querySelector('#solace-auth-scene');
    expect(root).not.toBeNull();
    expect(root).toHaveClass('solace-login-page');

    const css = authSceneCss.replace(/\/\*[\s\S]*?\*\//g, '');
    for (const theme of ['html[data-theme="light"]', 'html[data-ezri-theme="light"]']) {
      expect(css).toContain(`${theme} #solace-auth-scene *`);
    }
    expect(css).toMatch(/color: revert-layer !important;/);
    expect(css).toMatch(/border-color: revert-layer !important;/);
    // Backgrounds revert only where the global rules repaint them; the photo scrim (inline style)
    // and star layer keep theirs.
    const bgRule = css.slice(css.indexOf(':is('));
    expect(bgRule).toContain(':is([class*="bg-white/"], input, textarea, select)');
    expect(bgRule).toContain('background: revert-layer !important;');
    expect(css.match(/background: revert-layer/g)).toHaveLength(1);
    // Nothing global: every selector is scoped to the Login root.
    const selectors = css.split('{').slice(0, -1).map((block) => block.split('}').pop() as string);
    for (const list of selectors) for (const sel of list.split(/,(?![^(]*\))/)) expect(sel).toContain('#solace-auth-scene');
  });
});

describe('Login form behaviour (mocked auth)', () => {
  it('keeps keyboard order through the form and its links', async () => {
    const user = userEvent.setup();
    renderLogin();
    await user.click(screen.getByPlaceholderText('you@example.com'));
    const order: string[] = [];
    for (let i = 0; i < 5; i++) {
      await user.tab();
      const a = document.activeElement as HTMLElement;
      order.push(a.getAttribute('aria-label') ?? a.getAttribute('href') ?? a.getAttribute('placeholder') ?? a.textContent?.trim() ?? '');
    }
    expect(order).toEqual(['/forgot-password', 'Enter your password', 'Show password', 'Log In', '/signup']);
  });

  it('shows validation messages without calling sign-in', async () => {
    const user = userEvent.setup();
    renderLogin();
    await user.click(screen.getByRole('button', { name: /log in/i }));
    expect(await screen.findByText('Invalid email address')).toBeInTheDocument();
    expect(screen.getByText('Password is required')).toBeInTheDocument();
    expect(signInWithPassword).not.toHaveBeenCalled();
  });

  it('shows a loading state while sign-in is pending, then reports the error', async () => {
    let reject!: (e: Error) => void;
    signInWithPassword.mockReturnValue(new Promise((_, r) => { reject = r; }));
    renderLogin();
    await submitCredentials();
    const busy = await screen.findByRole('button', { name: /logging in/i });
    expect(busy).toBeDisabled();
    reject(new Error('Invalid login credentials'));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith('Invalid login credentials'));
    expect(screen.getByRole('button', { name: /log in/i })).toBeEnabled();
    expect(currentPath()).toBe('/login');
  });

  it('presents Google sign-in and the Sign up / Forgot links', async () => {
    const user = userEvent.setup();
    renderLogin();
    const google = screen.getByRole('button', { name: /continue with google/i });
    expect(google).toHaveAttribute('type', 'button');
    expect(screen.getByRole('link', { name: 'Forgot?' })).toHaveAttribute('href', '/forgot-password');
    const signup = screen.getByRole('link', { name: 'Sign up' });
    expect(signup).toHaveAttribute('href', '/signup');
    await user.click(signup);
    expect(currentPath()).toBe('/signup');
    expect(signInWithPassword).not.toHaveBeenCalled();
  });
});

describe('Login focus outlines and text contrast (UI-143)', () => {
  it('gives every control without its own focus style a light keyboard outline', () => {
    renderLogin();
    for (const el of [
      screen.getByRole('button', { name: 'Continue with Google' }),
      screen.getByRole('link', { name: 'Forgot?' }),
      screen.getByRole('button', { name: 'Log In' }),
      screen.getByRole('link', { name: 'Sign up' }),
      screen.getByRole('link', { name: 'Terms & Conditions' }),
      screen.getByRole('link', { name: 'Privacy Policy' }),
    ]) {
      expect(el).toHaveClass('focus-visible:outline-2', 'focus-visible:outline-solid', 'focus-visible:outline-[#f7f3ff]');
    }
  });

  it('raises placeholders, input boundaries, the input focus ring, the toggle icon and the small print', () => {
    renderLogin();
    for (const input of [screen.getByPlaceholderText('you@example.com'), screen.getByPlaceholderText('Enter your password')]) {
      const classes = input.className.split(/\s+/);
      expect(classes).toEqual(expect.arrayContaining(['border-white/[0.36]', 'placeholder:text-violet-200/60', 'focus:ring-[#f472b8]/70', 'focus-visible:border-[#f472b8]', 'focus-visible:ring-[#f472b8]/70']));
      expect(classes).not.toContain('focus-visible:ring-ring/50');
      expect(classes).not.toContain('focus-visible:border-ring');
      expect(classes).not.toContain('border-white/12');
    }
    expect(screen.getByRole('button', { name: 'Show password' })).toHaveClass('text-violet-200/70');
    expect(screen.getByText('OR')).toHaveClass('text-violet-200/70');
    expect(screen.getByText(/By logging in, you agree/).closest('p')).toHaveClass('text-violet-200/70');
    expect(screen.getByText(/Don.t have an account\?/)).toHaveClass('text-violet-200/80');
  });
});

describe('Login PIN/answer visibility toggle in the knowledge step (UI-144)', () => {
  it('is a named, keyboard-reachable button that reveals and hides the code without submitting', async () => {
    getKnowledgeTwoFactorStatus.mockResolvedValue({ enabled: true, email_code_enabled: false });
    renderLogin();
    await submitCredentials();
    const field = await screen.findByPlaceholderText('Enter PIN or answer');
    expect(field).toHaveAttribute('type', 'password');
    expect(field).toHaveAccessibleName('PIN or security answer');

    const user = userEvent.setup();
    await user.type(field, '4321');
    await user.tab();
    const toggle = screen.getByRole('button', { name: 'Show password' });
    expect(document.activeElement).toBe(toggle);
    expect(toggle).toHaveAttribute('type', 'button');
    expect(toggle).toHaveAttribute('aria-controls', field.id);
    expect(toggle).not.toHaveAttribute('tabindex', '-1');
    expect(toggle.className.split(/\s+/)).toEqual(expect.arrayContaining(['w-11', 'focus-visible:outline-2', 'focus-visible:outline-violet-200']));

    await user.keyboard('{Enter}');
    expect(field).toHaveAttribute('type', 'text');
    expect(screen.getByRole('button', { name: 'Hide password' })).toBe(toggle);
    await user.keyboard(' ');
    expect(field).toHaveAttribute('type', 'password');
    expect(field).toHaveValue('4321');
    expect(signInWithPassword).toHaveBeenCalledTimes(1);
  });
});
