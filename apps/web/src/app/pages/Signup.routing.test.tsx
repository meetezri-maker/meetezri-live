import React from 'react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Covers the /signup destination decisions only: the already-authenticated redirect and
 * the end of the trial wizard. Account creation, Stripe, and verification are mocked at
 * their boundaries; the regression block below asserts they still route as they did.
 */

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

// PublicNav reads useLocation from "react-router" while this file drives the router via
// "react-router-dom"; under vitest those are separate module instances/contexts.
vi.mock('../components/PublicNav', () => ({ PublicNav: () => null }));

let authState: Record<string, unknown>;
vi.mock('@/app/contexts/AuthContext', () => ({ useAuth: () => authState }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => authState }));

const checkUserExists = vi.fn();
const apiSignup = vi.fn();
const initProfile = vi.fn();
const updateProfile = vi.fn();
const createSubscription = vi.fn();
const sendInitialVerificationEmail = vi.fn();
vi.mock('@/lib/api', () => ({
  api: {
    checkUserExists: (...a: unknown[]) => checkUserExists(...a),
    signup: (...a: unknown[]) => apiSignup(...a),
    initProfile: (...a: unknown[]) => initProfile(...a),
    updateProfile: (...a: unknown[]) => updateProfile(...a),
    sendInitialVerificationEmail: (...a: unknown[]) => sendInitialVerificationEmail(...a),
    billing: { createSubscription: (...a: unknown[]) => createSubscription(...a) },
  },
}));

const signUp = vi.fn();
const getSession = vi.fn();
const signInWithOAuth = vi.fn();
vi.mock('@/lib/supabase', () => ({
  supabase: {
    auth: {
      signUp: (...a: unknown[]) => signUp(...a),
      getSession: (...a: unknown[]) => getSession(...a),
      signInWithPassword: vi.fn(),
      signInWithOAuth: (...a: unknown[]) => signInWithOAuth(...a),
      signOut: vi.fn().mockResolvedValue({}),
      resend: vi.fn(),
    },
  },
}));

const storePendingVerification = vi.fn();
vi.mock('@/lib/pendingVerification', async () => {
  const actual = await vi.importActual<typeof import('@/lib/pendingVerification')>(
    '@/lib/pendingVerification',
  );
  return { ...actual, storePendingVerification: (...a: unknown[]) => storePendingVerification(...a) };
});

import { Signup } from './Signup';

const TRIAL = { signup_type: 'trial', subscription_plan: 'trial', onboarding_completed: false };
const LEGACY_TRIAL = { signup_type: null, subscription_plan: 'trial', onboarding_completed: false };
const PAID_INCOMPLETE = { signup_type: 'plan', subscription_plan: 'core', onboarding_completed: false };
const PAID_COMPLETE = { signup_type: 'plan', subscription_plan: 'core', onboarding_completed: true };

function LocationProbe() {
  const { pathname } = useLocation();
  return <div data-testid="location">{pathname}</div>;
}

function renderSignup() {
  return render(
    <MemoryRouter initialEntries={['/signup']}>
      <LocationProbe />
      <Routes>
        <Route path="/signup" element={<Signup />} />
        <Route path="*" element={<div>elsewhere</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

const currentPath = () => screen.getByTestId('location').textContent;

async function fillAndSubmitSignupForm(dob = '04/02/1990') {
  const user = userEvent.setup();
  await user.type(screen.getByPlaceholderText('John'), 'Jane');
  await user.type(screen.getByPlaceholderText('Doe'), 'Roe');
  await user.type(screen.getByPlaceholderText('you@example.com'), 'jane@example.com');
  // The DOB field commits its typed value on blur (moving to the password field below).
  if (dob) await user.type(screen.getByLabelText('Date of birth'), dob);
  await user.type(screen.getByPlaceholderText('At least 8 characters'), 'supersecret1');
  await user.type(screen.getByPlaceholderText('Re-enter your password'), 'supersecret1');
  await user.click(screen.getByRole('button', { name: /create account/i }));
  return user;
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  authState = { user: null, profile: null, isLoading: false };
  checkUserExists.mockResolvedValue({ exists: false });
  signUp.mockResolvedValue({ data: { user: { id: 'new-user' } }, error: null });
  getSession.mockResolvedValue({ data: { session: { access_token: 't' } } });
  initProfile.mockResolvedValue({});
  updateProfile.mockResolvedValue({});
  createSubscription.mockResolvedValue({});
  sendInitialVerificationEmail.mockResolvedValue({ success: true });
  apiSignup.mockResolvedValue({ action: 'verification_sent' });
});

describe('Signup redirect for an already-authenticated visitor', () => {
  it('sends a trial user to the dashboard', async () => {
    authState = { ...authState, user: { id: 'u1' }, profile: TRIAL };
    renderSignup();

    await waitFor(() => expect(currentPath()).toBe('/app/dashboard'));
  });

  it('sends a legacy trial user (null signup_type) to the dashboard', async () => {
    authState = { ...authState, user: { id: 'u1' }, profile: LEGACY_TRIAL };
    renderSignup();

    await waitFor(() => expect(currentPath()).toBe('/app/dashboard'));
  });

  it('sends a paid user with incomplete onboarding to onboarding', async () => {
    authState = { ...authState, user: { id: 'u1' }, profile: PAID_INCOMPLETE };
    renderSignup();

    await waitFor(() => expect(currentPath()).toBe('/onboarding/welcome'));
  });

  it('sends a paid user with completed onboarding to the dashboard', async () => {
    authState = { ...authState, user: { id: 'u1' }, profile: PAID_COMPLETE };
    renderSignup();

    await waitFor(() => expect(currentPath()).toBe('/app/dashboard'));
  });

  it('does not default an unresolved profile to onboarding', async () => {
    authState = { ...authState, user: { id: 'u1' }, profile: { onboarding_completed: false } };
    renderSignup();

    await new Promise((r) => setTimeout(r, 50));
    expect(currentPath()).toBe('/signup');
  });

  it('does not redirect an unauthenticated visitor', async () => {
    renderSignup();

    await new Promise((r) => setTimeout(r, 50));
    expect(currentPath()).toBe('/signup');
  });
});

describe('Signup trial flow', () => {
  it('does not redirect away while the trial details step is still open', async () => {
    renderSignup();
    await fillAndSubmitSignupForm();

    // Account now exists, so AuthContext reports an authenticated trial user while the
    // user is still mid-wizard. The effect must not pull them out of it.
    await waitFor(() => expect(screen.getByPlaceholderText('e.g., Jane Doe')).toBeInTheDocument());
    authState = { ...authState, user: { id: 'new-user' }, profile: TRIAL };

    await new Promise((r) => setTimeout(r, 50));
    expect(currentPath()).toBe('/signup');
    expect(screen.getByPlaceholderText('e.g., Jane Doe')).toBeInTheDocument();
  });

  it('sends a completed trial signup to the dashboard', async () => {
    renderSignup();
    const user = await fillAndSubmitSignupForm();

    await waitFor(() => expect(screen.getByPlaceholderText('e.g., Jane Doe')).toBeInTheDocument());
    await user.type(screen.getByPlaceholderText('e.g., Jane Doe'), 'Jane Roe');
    await user.type(screen.getByPlaceholderText('Phone number'), '+14155552671');
    await user.type(screen.getByPlaceholderText('e.g., Sister'), 'Sister');
    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: /start your first talk/i }));

    await waitFor(() => expect(currentPath()).toBe('/app/dashboard'));
    expect(currentPath()).not.toBe('/onboarding/welcome');
  });

  it('still requests email verification during trial signup', async () => {
    renderSignup();
    await fillAndSubmitSignupForm();

    await waitFor(() => expect(signUp).toHaveBeenCalled());
    const options = signUp.mock.calls[0][0].options;
    expect(options.data.signup_type).toBe('trial');
    expect(options.data.email_verification_required).toBe(true);
    expect(options.emailRedirectTo).toContain('/app/user-profile');
  });

  it('still creates the trial subscription', async () => {
    renderSignup();
    const user = await fillAndSubmitSignupForm();

    await waitFor(() => expect(screen.getByPlaceholderText('e.g., Jane Doe')).toBeInTheDocument());
    await user.type(screen.getByPlaceholderText('e.g., Jane Doe'), 'Jane Roe');
    await user.type(screen.getByPlaceholderText('Phone number'), '+14155552671');
    await user.type(screen.getByPlaceholderText('e.g., Sister'), 'Sister');
    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: /start your first talk/i }));

    await waitFor(() =>
      expect(createSubscription).toHaveBeenCalledWith({
        plan_type: 'trial',
        billing_cycle: 'monthly',
      }),
    );
    expect(initProfile).toHaveBeenCalledWith('trial');
  });

  it('sends the initial trial verification email through the backend', async () => {
    renderSignup();
    const user = await fillAndSubmitSignupForm();

    await waitFor(() => expect(screen.getByPlaceholderText('e.g., Jane Doe')).toBeInTheDocument());
    await user.type(screen.getByPlaceholderText('e.g., Jane Doe'), 'Jane Roe');
    await user.type(screen.getByPlaceholderText('Phone number'), '+14155552671');
    await user.type(screen.getByPlaceholderText('e.g., Sister'), 'Sister');
    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: /start your first talk/i }));

    await waitFor(() => expect(sendInitialVerificationEmail).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(currentPath()).toBe('/app/dashboard'));
  });

  it('still reaches the dashboard when the initial verification email fails to send', async () => {
    sendInitialVerificationEmail.mockRejectedValueOnce(new Error('smtp down'));
    renderSignup();
    const user = await fillAndSubmitSignupForm();

    await waitFor(() => expect(screen.getByPlaceholderText('e.g., Jane Doe')).toBeInTheDocument());
    await user.type(screen.getByPlaceholderText('e.g., Jane Doe'), 'Jane Roe');
    await user.type(screen.getByPlaceholderText('Phone number'), '+14155552671');
    await user.type(screen.getByPlaceholderText('e.g., Sister'), 'Sister');
    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: /start your first talk/i }));

    // Email failure must not block dashboard access.
    await waitFor(() => expect(sendInitialVerificationEmail).toHaveBeenCalled());
    await waitFor(() => expect(currentPath()).toBe('/app/dashboard'));
  });
});

describe('Signup paid flow is unchanged', () => {
  beforeEach(() => {
    window.localStorage.setItem('selectedPlan', 'core');
    window.localStorage.setItem('planPurchased', '1');
  });

  it('sends a new paid signup to email verification', async () => {
    renderSignup();
    await fillAndSubmitSignupForm();

    await waitFor(() => expect(currentPath()).toBe('/verify-email'));
    expect(apiSignup).toHaveBeenCalled();
    expect(storePendingVerification).toHaveBeenCalledWith('jane@example.com', 'plan');
    // The trial path must not have been taken.
    expect(signUp).not.toHaveBeenCalled();
  });

  it('forwards a Stripe session id to the paid signup call', async () => {
    window.localStorage.setItem('stripeSessionId', 'cs_test_123');
    renderSignup();
    await fillAndSubmitSignupForm();

    await waitFor(() => expect(apiSignup).toHaveBeenCalled());
    expect(apiSignup.mock.calls[0][0].stripe_session_id).toBe('cs_test_123');
  });

  it('sends a paid user with an incomplete account back to login', async () => {
    apiSignup.mockResolvedValue({ action: 'continue_onboarding' });
    renderSignup();
    await fillAndSubmitSignupForm();

    await waitFor(() => expect(currentPath()).toBe('/login'));
  });
});

describe('Signup regression guards', () => {
  it('sends an existing fully-onboarded account to login', async () => {
    checkUserExists.mockResolvedValue({ exists: true, state: 'FULLY_ONBOARDED' });
    renderSignup();
    await fillAndSubmitSignupForm();

    await waitFor(() => expect(currentPath()).toBe('/login'));
    expect(signUp).not.toHaveBeenCalled();
  });

  it('sends an existing unverified trial account to verification', async () => {
    checkUserExists.mockResolvedValue({ exists: true, state: 'EMAIL_UNVERIFIED' });
    renderSignup();
    await fillAndSubmitSignupForm();

    await waitFor(() => expect(currentPath()).toBe('/verify-email'));
    expect(storePendingVerification).toHaveBeenCalledWith('jane@example.com', 'trial');
  });

  it('does not submit an invalid form', async () => {
    const user = userEvent.setup();
    renderSignup();
    await user.click(screen.getByRole('button', { name: /create account/i }));

    await new Promise((r) => setTimeout(r, 50));
    expect(checkUserExists).not.toHaveBeenCalled();
    expect(currentPath()).toBe('/signup');
  });

  it('keeps the Google OAuth initiation intact', async () => {
    const user = userEvent.setup();
    renderSignup();
    await user.click(screen.getByRole('button', { name: /google/i }));

    await waitFor(() => expect(signInWithOAuth).toHaveBeenCalled());
    expect(signInWithOAuth.mock.calls[0][0].provider).toBe('google');
  });
});

describe('Signup date of birth', () => {
  /** MM/DD/YYYY for today minus `years`, shifted by `dayOffset` days (local calendar). */
  function typedDob(years: number, dayOffset = 0) {
    const now = new Date();
    const d = new Date(now.getFullYear() - years, now.getMonth(), now.getDate() + dayOffset, 12);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${pad(d.getMonth() + 1)}/${pad(d.getDate())}/${d.getFullYear()}`;
  }

  async function expectBlocked() {
    await new Promise((r) => setTimeout(r, 50));
    expect(checkUserExists).not.toHaveBeenCalled();
    expect(signUp).not.toHaveBeenCalled();
    expect(apiSignup).not.toHaveBeenCalled();
    expect(currentPath()).toBe('/signup');
  }

  it('replaces the numeric Age field with a Date of birth picker', () => {
    renderSignup();
    expect(screen.getByLabelText('Date of birth')).toHaveAttribute('placeholder', 'MM/DD/YYYY');
    expect(screen.queryByPlaceholderText('18')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /open calendar/i })).toBeInTheDocument();
  });

  it('shows the calculated age for the selected date', async () => {
    const user = userEvent.setup();
    renderSignup();
    await user.type(screen.getByLabelText('Date of birth'), typedDob(30, -5));
    await user.tab();
    expect(await screen.findByText('30 years old')).toBeInTheDocument();
  });

  it('sends the exact ISO date of birth under the existing age key (trial)', async () => {
    renderSignup();
    await fillAndSubmitSignupForm('04/02/1990');

    await waitFor(() => expect(signUp).toHaveBeenCalled());
    expect(signUp.mock.calls[0][0].options.data.age).toBe('1990-04-02');
  });

  it('sends the exact ISO date of birth under the existing age key (paid)', async () => {
    window.localStorage.setItem('selectedPlan', 'core');
    renderSignup();
    await fillAndSubmitSignupForm('04/02/1990');

    await waitFor(() => expect(apiSignup).toHaveBeenCalled());
    expect(apiSignup.mock.calls[0][0].age).toBe('1990-04-02');
  });

  it('does not add a redundant DOB write to the later trial profile update', async () => {
    renderSignup();
    const user = await fillAndSubmitSignupForm();

    await waitFor(() => expect(screen.getByPlaceholderText('e.g., Jane Doe')).toBeInTheDocument());
    await user.type(screen.getByPlaceholderText('e.g., Jane Doe'), 'Jane Roe');
    await user.type(screen.getByPlaceholderText('Phone number'), '+14155552671');
    await user.type(screen.getByPlaceholderText('e.g., Sister'), 'Sister');
    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: /start your first talk/i }));

    await waitFor(() => expect(updateProfile).toHaveBeenCalled());
    expect(updateProfile.mock.calls[0][0]).not.toHaveProperty('age');
  });

  it('accepts someone who turns 18 today', async () => {
    renderSignup();
    await fillAndSubmitSignupForm(typedDob(18));

    await waitFor(() => expect(signUp).toHaveBeenCalled());
  });

  it('blocks someone who turns 18 tomorrow', async () => {
    renderSignup();
    await fillAndSubmitSignupForm(typedDob(18, 1));
    await expectBlocked();
  });

  it('requires a date of birth', async () => {
    renderSignup();
    await fillAndSubmitSignupForm('');
    await expectBlocked();
    expect(await screen.findByText('Date of birth is required')).toBeInTheDocument();
  });

  it.each([
    ['an impossible date', '02/30/1990'],
    ['a future date', '01/01/2099'],
    ['a malformed value', 'not a date'],
  ])('blocks %s', async (_label, value) => {
    renderSignup();
    await fillAndSubmitSignupForm(value);
    await expectBlocked();
  });

  it('accepts a leap-day birth date', async () => {
    renderSignup();
    await fillAndSubmitSignupForm('02/29/2000');

    await waitFor(() => expect(signUp).toHaveBeenCalled());
    expect(signUp.mock.calls[0][0].options.data.age).toBe('2000-02-29');
  });
});

describe('Signup captures OAuth signup intent before the redirect', () => {
  const readIntent = () => sessionStorage.getItem('ezri_oauth_signup_intent');

  beforeEach(() => {
    sessionStorage.clear();
  });

  it('stores a trial intent when the trial plan is selected', async () => {
    window.localStorage.setItem('selectedPlan', 'trial');
    const user = userEvent.setup();
    renderSignup();
    await user.click(screen.getByRole('button', { name: /google/i }));

    await waitFor(() => expect(signInWithOAuth).toHaveBeenCalled());
    expect(readIntent()).toBe('trial');
  });

  it('stores a plan intent when a paid plan is selected', async () => {
    window.localStorage.setItem('selectedPlan', 'core');
    const user = userEvent.setup();
    renderSignup();
    await user.click(screen.getByRole('button', { name: /google/i }));

    await waitFor(() => expect(signInWithOAuth).toHaveBeenCalled());
    expect(readIntent()).toBe('plan');
  });

  it('stores the intent before OAuth starts, not after', async () => {
    window.localStorage.setItem('selectedPlan', 'pro');
    let intentAtRedirect: string | null = null;
    signInWithOAuth.mockImplementation(async () => {
      // The redirect happens here; whatever is stored now is all that survives.
      intentAtRedirect = readIntent();
      return { error: null };
    });

    const user = userEvent.setup();
    renderSignup();
    await user.click(screen.getByRole('button', { name: /google/i }));

    await waitFor(() => expect(signInWithOAuth).toHaveBeenCalled());
    expect(intentAtRedirect).toBe('plan');
  });

  it('stores no intent for an unrecognised plan and drops a stale one', async () => {
    sessionStorage.setItem('ezri_oauth_signup_intent', 'plan');
    window.localStorage.setItem('selectedPlan', 'price_1A2B3C');
    const user = userEvent.setup();
    renderSignup();
    await user.click(screen.getByRole('button', { name: /google/i }));

    await waitFor(() => expect(signInWithOAuth).toHaveBeenCalled());
    expect(readIntent()).toBeNull();
  });
});

describe('Signup password visibility toggles (UI-004)', () => {
  it('gives both toggles a 44x40 hit area and toggles each field independently', async () => {
    const user = userEvent.setup();
    renderSignup();

    const password = screen.getByPlaceholderText('At least 8 characters') as HTMLInputElement;
    const confirm = screen.getByPlaceholderText('Re-enter your password') as HTMLInputElement;
    const toggles = screen.getAllByRole('button', { name: 'Show password' });
    expect(toggles).toHaveLength(2);
    for (const toggle of toggles) {
      const classes = toggle.className.split(/\s+/);
      expect(classes).toEqual(
        expect.arrayContaining(['absolute', 'inset-y-0', 'right-0', 'w-11', 'pr-0.5', 'focus-visible:outline-2', 'focus-visible:outline-violet-200']),
      );
      expect(classes).not.toContain('top-1/2');
      // The field stays dark in every saved appearance (auth-scene.css), so the light outline fits both.
      expect(classes.filter((c) => c.startsWith('[html[data-theme=light]'))).toEqual([]);
      expect(toggle).toHaveAttribute('type', 'button');
    }
    expect(password.className.split(/\s+/)).toContain('pr-11');

    await user.type(password, 'abcdefgh');
    await user.click(toggles[0]);
    expect(password).toHaveAttribute('type', 'text');
    expect(confirm).toHaveAttribute('type', 'password');
    expect(toggles[0]).toHaveAccessibleName('Hide password');
    expect(password.value).toBe('abcdefgh');
    await user.click(toggles[0]);
    expect(password).toHaveAttribute('type', 'password');
    expect(signUp).not.toHaveBeenCalled();
  });
});

describe('Signup keeps its dark photographic scene under saved Light Appearance', () => {
  it('renders inside the auth-scene root that the shared stylesheet scopes to', () => {
    const { container } = renderSignup();
    const root = container.querySelector('#solace-auth-scene');
    expect(root).not.toBeNull();
    expect(root).toHaveClass('solace-login-page');
    // The form fields and the Google button sit inside the scoped root.
    expect(root).toContainElement(screen.getByPlaceholderText('you@example.com'));
    expect(root).toContainElement(screen.getByRole('button', { name: /google/i }));

    const css = readFileSync(path.resolve(process.cwd(), 'src/app/pages/auth-scene.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const selectors = css.split('{').slice(0, -1).map((block) => block.split('}').pop() as string);
    expect(selectors.length).toBeGreaterThan(0);
    for (const list of selectors) for (const sel of list.split(/,(?![^(]*\))/)) expect(sel).toContain('#solace-auth-scene');
  });
});

describe('Signup focus outlines and text contrast (UI-143)', () => {
  it('gives every control without its own focus style a light keyboard outline', () => {
    const { container } = renderSignup();
    for (const el of [
      screen.getByRole('button', { name: 'Sign up with Google' }),
      screen.getByRole('button', { name: /Create Account/ }),
      screen.getByRole('link', { name: 'Log in' }),
      screen.getByRole('link', { name: 'Terms & Conditions' }),
      screen.getByRole('link', { name: 'Privacy Policy' }),
    ]) {
      expect(el).toHaveClass('focus-visible:outline-2', 'focus-visible:outline-solid', 'focus-visible:outline-[#f7f3ff]');
    }
    // The shared calendar trigger keeps its own classes; Signup brightens its ring from the wrapper only.
    const trigger = screen.getByRole('button', { name: 'Open calendar' });
    expect(trigger).toHaveClass('focus-visible:ring-violet-500/35');
    expect(container.querySelector('[class~="[&_button[aria-haspopup]:focus-visible]:ring-[#f7f3ff]"]')).toContainElement(trigger);
  });

  it('raises placeholders, input boundaries, the input focus ring, toggle icons and the small print', () => {
    renderSignup();
    for (const placeholder of ['you@example.com', 'At least 8 characters', 'Re-enter your password']) {
      const classes = screen.getByPlaceholderText(placeholder).className.split(/\s+/);
      expect(classes).toEqual(expect.arrayContaining(['border-white/[0.36]', 'placeholder:text-violet-200/60', 'focus:ring-[#f472b8]/70', 'focus-visible:border-[#f472b8]', 'focus-visible:ring-[#f472b8]/70']));
      expect(classes).not.toContain('focus-visible:ring-ring/50');
      expect(classes).not.toContain('focus-visible:border-ring');
      expect(classes).not.toContain('border-white/12');
    }
    for (const toggle of screen.getAllByRole('button', { name: 'Show password' })) expect(toggle).toHaveClass('text-violet-200/70');
    expect(screen.getByText('Or sign up with email')).toHaveClass('text-violet-200/70');
    expect(screen.getByText(/By signing up, you agree/).closest('p')).toHaveClass('text-violet-200/70');
  });

  it('lifts unmet strength items from the page wrapper without changing the shared meter', async () => {
    const user = userEvent.setup();
    renderSignup();
    await user.type(screen.getByPlaceholderText('At least 8 characters'), 'samplepass');
    const unmet = screen.getByText('Uppercase letter (A–Z)');
    expect(unmet).toHaveClass('text-gray-500');
    expect(unmet.closest('[class~="[&_li_span.text-gray-500]:text-violet-200/75"]')).not.toBeNull();
    expect(signUp).not.toHaveBeenCalled();
  });
});
