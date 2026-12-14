import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Covers only the post-verification destination. Verification state, resend, and
 * token handling are untouched by Phase 2 and are exercised only far enough to reach
 * the routing decision.
 */

let authState: Record<string, unknown>;
vi.mock('@/app/contexts/AuthContext', () => ({ useAuth: () => authState }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => authState }));

vi.mock('@/lib/api', () => ({
  api: {
    resendVerificationEmail: vi.fn(),
    resendVerificationEmailPublic: vi.fn(),
  },
}));

vi.mock('@/lib/pendingVerification', async () => {
  const actual = await vi.importActual<typeof import('@/lib/pendingVerification')>(
    '@/lib/pendingVerification',
  );
  return { ...actual, getPendingVerificationEmail: () => 'someone@example.com' };
});

import { VerifyEmail } from './VerifyEmail';

const VERIFIED_USER = { id: 'u1', email: 'someone@example.com', email_confirmed_at: '2026-07-01T00:00:00Z' };

const VERIFIED_TRIAL = {
  signup_type: 'trial',
  subscription_plan: 'trial',
  onboarding_completed: false,
  email_verified: true,
  needs_email_verification: false,
};
const VERIFIED_LEGACY_TRIAL = { ...VERIFIED_TRIAL, signup_type: null };
const VERIFIED_PAID_INCOMPLETE = {
  signup_type: 'plan',
  subscription_plan: 'core',
  onboarding_completed: false,
  email_verified: true,
};
const VERIFIED_PAID_COMPLETE = { ...VERIFIED_PAID_INCOMPLETE, onboarding_completed: true };

function LocationProbe() {
  const { pathname } = useLocation();
  return <div data-testid="location">{pathname}</div>;
}

function renderVerifyEmail() {
  return render(
    <MemoryRouter initialEntries={['/verify-email']}>
      <LocationProbe />
      <Routes>
        <Route path="/verify-email" element={<VerifyEmail />} />
        <Route path="*" element={<div>elsewhere</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

function currentPath() {
  return screen.getByTestId('location').textContent;
}

beforeEach(() => {
  vi.clearAllMocks();
  authState = { user: VERIFIED_USER, profile: null };
});

describe('VerifyEmail post-verification destination', () => {
  it('sends a verified trial user to the dashboard', async () => {
    authState = { ...authState, profile: VERIFIED_TRIAL };
    renderVerifyEmail();

    await waitFor(() => expect(currentPath()).toBe('/app/dashboard'));
  });

  it('sends a verified legacy trial user (null signup_type) to the dashboard', async () => {
    authState = { ...authState, profile: VERIFIED_LEGACY_TRIAL };
    renderVerifyEmail();

    await waitFor(() => expect(currentPath()).toBe('/app/dashboard'));
  });

  it('sends a verified paid user with incomplete onboarding to onboarding', async () => {
    authState = { ...authState, profile: VERIFIED_PAID_INCOMPLETE };
    renderVerifyEmail();

    await waitFor(() => expect(currentPath()).toBe('/onboarding/welcome'));
  });

  it('sends a verified paid user with completed onboarding to the dashboard', async () => {
    authState = { ...authState, profile: VERIFIED_PAID_COMPLETE };
    renderVerifyEmail();

    await waitFor(() => expect(currentPath()).toBe('/app/dashboard'));
  });

  it('does not default an unresolved profile to onboarding', async () => {
    // Session says verified, but the profile carries no account-type evidence.
    authState = { ...authState, profile: { email_verified: true } };
    renderVerifyEmail();

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(currentPath()).toBe('/verify-email');
  });

  it('does not route while the profile has not loaded', async () => {
    authState = { ...authState, profile: null };
    renderVerifyEmail();

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(currentPath()).toBe('/verify-email');
  });

  it('keeps an unverified user on the verification screen', async () => {
    authState = {
      user: { id: 'u1', email: 'someone@example.com', email_confirmed_at: null },
      profile: { ...VERIFIED_TRIAL, email_verified: false, needs_email_verification: true },
    };
    renderVerifyEmail();

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(currentPath()).toBe('/verify-email');
  });
});

describe('VerifyEmail keeps its dark photographic scene under saved Light Appearance', () => {
  it('renders inside the auth-scene root that the shared stylesheet scopes to', () => {
    authState = { user: null, profile: null };
    const { container } = renderVerifyEmail();
    const root = container.querySelector('#solace-auth-scene');
    expect(root).not.toBeNull();
    expect(root).toHaveClass('solace-login-page');
    expect(root).toContainElement(screen.getByRole('heading', { name: 'Check your email' }));
    expect(root).toContainElement(screen.getByRole('button', { name: 'Resend email' }));
    expect(root).toContainElement(screen.getByRole('link', { name: /Back to Login/ }));
  });

  it('still resends to the pending address and starts the cooldown', async () => {
    authState = { user: null, profile: null };
    const { api } = await import('@/lib/api');
    vi.mocked(api.resendVerificationEmailPublic).mockResolvedValue(undefined as never);
    renderVerifyEmail();

    screen.getByRole('button', { name: 'Resend email' }).click();
    await waitFor(() => expect(api.resendVerificationEmailPublic).toHaveBeenCalledWith('someone@example.com'));
    const cooling = await screen.findByRole('button', { name: /Resend email in 60s/ });
    expect(cooling).toBeDisabled();
    expect(api.resendVerificationEmail).not.toHaveBeenCalled();
  });
});

describe('VerifyEmail keyboard access and contrast (UI-143)', () => {
  it('reaches Back to Login once, as a link that carries the pill and a focus outline', async () => {
    authState = { user: null, profile: null };
    const user = (await import('@testing-library/user-event')).default.setup();
    renderVerifyEmail();
    const link = screen.getByRole('link', { name: /Back to Login/ });
    expect(link).toHaveAttribute('href', '/login');
    expect(link).toHaveClass('h-[60px]', 'focus-visible:outline-[#f7f3ff]');
    // motion's whileTap used to sit on an inner span, which made it a second Tab stop.
    expect(link.querySelectorAll('[tabindex]')).toHaveLength(0);

    // One full pass of the Tab order (stop when focus comes back round to the first stop).
    const stops: Element[] = [];
    for (let i = 0; i < 40; i++) {
      await user.tab();
      const active = document.activeElement;
      if (!active || active === document.body) continue;
      if (stops.includes(active)) break;
      stops.push(active);
    }
    const backStops = stops.filter((e) => /Back to Login/.test(e.textContent ?? ''));
    expect(backStops).toHaveLength(1);
    expect(backStops[0]).toBe(link);
  });

  it('gives Resend and the sign-up link a focus outline and raises the supporting copy', () => {
    authState = { user: null, profile: null };
    renderVerifyEmail();
    expect(screen.getByRole('button', { name: 'Resend email' })).toHaveClass('focus-visible:outline-2', 'focus-visible:outline-[#f7f3ff]');
    expect(screen.getByRole('link', { name: 'try signing up again' })).toHaveClass('focus-visible:outline-[#f7f3ff]');
    expect(screen.getByText(/Didn.t receive the email\?/)).toHaveClass('text-white/[0.66]');
  });
});
