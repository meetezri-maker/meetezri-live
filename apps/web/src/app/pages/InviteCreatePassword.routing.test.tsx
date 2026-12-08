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
