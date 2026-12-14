import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Invite: the scoped auth-scene root on both the loading and the form roots, plus the
 * existing invitation behaviour (session check, error links, password update) with
 * Supabase mocked at its boundary. No real token or invitation is involved.
 */

vi.mock('../components/PublicNav', () => ({ PublicNav: () => null }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ user: null }) }));

const toastError = vi.fn();
const toastSuccess = vi.fn();
vi.mock('sonner', () => ({ toast: { error: (...a: unknown[]) => toastError(...a), success: (...a: unknown[]) => toastSuccess(...a) } }));

const getSession = vi.fn();
const setSession = vi.fn();
const exchangeCodeForSession = vi.fn();
const updateUser = vi.fn();
vi.mock('@/lib/supabase', () => ({
  supabase: {
    auth: {
      getSession: (...a: unknown[]) => getSession(...a),
      setSession: (...a: unknown[]) => setSession(...a),
      exchangeCodeForSession: (...a: unknown[]) => exchangeCodeForSession(...a),
      updateUser: (...a: unknown[]) => updateUser(...a),
    },
  },
}));

import { InviteCreatePassword } from './InviteCreatePassword';

const INVITED_SESSION = { user: { id: 'u-invite', email: 'invitee@example.test', user_metadata: {} } };

function LocationProbe() {
  const { pathname } = useLocation();
  return <div data-testid="location">{pathname}</div>;
}

function renderInvite(entry = '/invite/create-password') {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <LocationProbe />
      <Routes>
        <Route path="/invite/create-password" element={<InviteCreatePassword />} />
        <Route path="*" element={<div>elsewhere</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

const currentPath = () => screen.getByTestId('location').textContent;

beforeEach(() => {
  vi.clearAllMocks();
  getSession.mockResolvedValue({ data: { session: INVITED_SESSION } });
});

describe('Invite keeps its dark scene under saved Light Appearance', () => {
  it('scopes the loading root while the invitation session is resolving', () => {
    getSession.mockReturnValue(new Promise(() => {}));
    const { container } = renderInvite();
    const root = container.querySelector('#solace-auth-scene');
    expect(root).not.toBeNull();
    expect(root).toHaveClass('solace-login-page');
    expect(root?.querySelector('svg.animate-spin')).not.toBeNull();
  });

  it('scopes the form root once the invitation session is ready', async () => {
    const { container } = renderInvite();
    const heading = await screen.findByRole('heading', { name: 'Create your password' });
    const root = container.querySelector('#solace-auth-scene');
    expect(root).toHaveClass('solace-login-page');
    expect(root).toContainElement(heading);
    expect(root).toContainElement(screen.getByLabelText('Password'));
    expect(container.querySelectorAll('#solace-auth-scene')).toHaveLength(1);
  });
});

describe('Invite behaviour (mocked Supabase)', () => {
  it('shows the invited email read-only', async () => {
    renderInvite();
    const email = (await screen.findByLabelText('Email')) as HTMLInputElement;
    expect(email.value).toBe('invitee@example.test');
    expect(email).toHaveAttribute('readonly');
  });

  it('sends an expired or invalid link back to login with its message', async () => {
    renderInvite('/invite/create-password#error=access_denied&error_description=Email+link+is+invalid+or+has+expired');
    await waitFor(() => expect(currentPath()).toBe('/login'));
    expect(toastError).toHaveBeenCalledWith('Email link is invalid or has expired');
    expect(getSession).not.toHaveBeenCalled();
  });

  it('sends a visitor without an invitation session back to login', async () => {
    getSession.mockResolvedValue({ data: { session: null } });
    renderInvite();
    await waitFor(() => expect(currentPath()).toBe('/login'));
    expect(toastError).toHaveBeenCalledWith(expect.stringMatching(/invalid or has expired/));
  });

  it('blocks mismatched passwords without updating the user', async () => {
    const user = userEvent.setup();
    renderInvite();
    await user.type(await screen.findByLabelText('Password'), 'Sample-pass-123');
    await user.type(screen.getByLabelText('Confirm password'), 'Sample-pass-12');
    await user.click(screen.getByRole('button', { name: /Create password/ }));
    expect(toastError).toHaveBeenCalledWith('Passwords do not match');
    expect(updateUser).not.toHaveBeenCalled();
  });

  it('sets the password and shows the success state', async () => {
    updateUser.mockResolvedValue({ error: null });
    const user = userEvent.setup();
    renderInvite();
    await user.type(await screen.findByLabelText('Password'), 'Sample-pass-123');
    await user.type(screen.getByLabelText('Confirm password'), 'Sample-pass-123');
    await user.click(screen.getByRole('button', { name: /Create password/ }));
    await screen.findByRole('heading', { name: /all set/ });
    expect(updateUser).toHaveBeenCalledWith({ password: 'Sample-pass-123', data: { invite_password_set: true, invite_flow: null } });
    expect(toastSuccess).toHaveBeenCalled();
    expect(document.querySelector('#solace-auth-scene')).not.toBeNull();
  });
});

describe('Invite password visibility toggles are keyboard operable (UI-142)', () => {
  it('puts both toggles in the Tab order with names that follow their state', async () => {
    const user = userEvent.setup();
    renderInvite();
    const password = (await screen.findByLabelText('Password')) as HTMLInputElement;
    const confirm = screen.getByLabelText('Confirm password') as HTMLInputElement;
    const toggles = screen.getAllByRole('button', { name: 'Show password' });
    expect(toggles).toHaveLength(2);
    expect(toggles[0]).toHaveAttribute('aria-controls', 'password');
    expect(toggles[1]).toHaveAttribute('aria-controls', 'confirmPassword');
    // The shared Input's built-in toggle (tabIndex -1) is no longer rendered on this page.
    expect(document.querySelector('button[tabindex="-1"]')).toBeNull();
    for (const toggle of toggles) {
      const classes = toggle.className.split(/\s+/);
      // A 40x40 target filling the input's reserved right padding (pr-10); the 16px icon keeps its place.
      expect(classes).toEqual(expect.arrayContaining(['absolute', 'inset-y-0', 'right-0', 'w-10', 'focus-visible:outline-2', 'focus-visible:outline-violet-200']));
      expect(toggle.querySelector('svg')).toHaveClass('h-4', 'w-4');
      expect(toggle).toHaveAttribute('type', 'button');
      expect(toggle.tabIndex).toBe(0);
    }
    expect(password.className.split(/\s+/)).toContain('pr-10');
    expect(confirm.className.split(/\s+/)).toContain('pr-10');

    password.focus();
    await user.tab();
    expect(toggles[0]).toHaveFocus();
    await user.tab();
    expect(confirm).toHaveFocus();
    await user.tab();
    expect(toggles[1]).toHaveFocus();
    await user.tab({ shift: true });
    expect(confirm).toHaveFocus();
    await user.tab({ shift: true });
    expect(toggles[0]).toHaveFocus();
  });

  it('reveals with Enter and Space without submitting, and keeps the strength checklist', async () => {
    const user = userEvent.setup();
    renderInvite();
    const password = (await screen.findByLabelText('Password')) as HTMLInputElement;
    await user.type(password, 'samplepass');
    // Unmet items are lifted from this page's wrapper; the shared meter keeps its own classes.
    const unmet = screen.getByText('Uppercase letter (A–Z)');
    expect(unmet).toHaveClass('text-gray-500');
    expect(unmet.closest('[class~="[&_li_span.text-gray-500]:text-violet-200/75"]')).not.toBeNull();

    const [toggle] = screen.getAllByRole('button', { name: 'Show password' });
    toggle.focus();
    await user.keyboard('{Enter}');
    expect(password).toHaveAttribute('type', 'text');
    expect(toggle).toHaveAccessibleName('Hide password');
    await user.keyboard(' ');
    expect(password).toHaveAttribute('type', 'password');
    expect(toggle).toHaveAccessibleName('Show password');
    expect(password.value).toBe('samplepass');
    expect(screen.getByLabelText('Confirm password')).toHaveAttribute('type', 'password');
    expect(updateUser).not.toHaveBeenCalled();
  });
});

describe('Invite contrast and focus (UI-143)', () => {
  it('uses the raised placeholder, boundary and helper colours and a keyboard outline on submit', async () => {
    renderInvite();
    const password = await screen.findByLabelText('Password');
    const classes = password.className.split(/\s+/);
    expect(classes).toEqual(expect.arrayContaining(['border-white/[0.36]', 'placeholder:text-violet-200/60', 'focus:border-[#f472b8]', 'focus:ring-[#f472b8]/70', 'focus-visible:border-[#f472b8]', 'focus-visible:ring-[#f472b8]/70']));
    // The shared Input's faint focus-visible colours are replaced, not stacked.
    expect(classes).not.toContain('focus-visible:ring-ring/50');
    expect(classes).not.toContain('focus-visible:border-ring');
    expect(classes).not.toContain('border-white/12');
    expect(screen.getByText('This is the account your admin invited.')).toHaveClass('text-violet-200/75');
    expect(screen.getByRole('button', { name: /Create password & continue/ })).toHaveClass('focus-visible:outline-solid', 'focus-visible:outline-[#f7f3ff]');
  });
});
