import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter, MemoryRouter } from 'react-router';
import App from '../App';
import { SIGNED_IN_KEY, bodyOf, callsTo, mockApi, profile, sendsSession, signIn } from './api';

/** The whole app (real routes, providers, and route guards) starting at the given URL. */
const renderApp = (route: string) => render(<MemoryRouter initialEntries={[route]}><App /></MemoryRouter>);

const signInWith = async (email: string, password: string) => {
    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/email address/i), email);
    await user.type(screen.getByLabelText(/^password/i), password);
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
};

describe('signing in', () => {
    it('sends a visitor to sign in, then back to the page they asked for', async () => {
        const calls = mockApi({
            // The API sets the HttpOnly session cookie and sends no token in the body.
            'POST /api/login_check': () => ({ status: 204 }),
            'GET /api/profile': () => ({ status: 200, body: profile() }),
        });
        renderApp('/subscriptions/new');

        expect(screen.getByRole('heading', { name: /welcome back/i })).toBeInTheDocument();
        await signInWith('ada@example.test', 'Str0ng-pass');

        expect(await screen.findByRole('heading', { name: /add a subscription/i })).toBeInTheDocument();
        expect(bodyOf(callsTo(calls, 'POST /api/login_check')[0])).toEqual({ email: 'ada@example.test', password: 'Str0ng-pass' });
        expect(calls.every(sendsSession)).toBe(true);
        // Nothing but the signed-in flag is kept in the browser's storage.
        expect({ ...window.localStorage }).toEqual({ [SIGNED_IN_KEY]: '1' });
    });

    it('shows the error and stays signed out when the credentials are wrong', async () => {
        mockApi({ 'POST /api/login_check': () => ({ status: 401, body: { message: 'Invalid credentials.' } }) });
        renderApp('/my-subs');

        await signInWith('ada@example.test', 'wrong-pass');

        expect(await screen.findByText('Invalid credentials.')).toBeInTheDocument();
        expect(screen.getByRole('heading', { name: /welcome back/i })).toBeInTheDocument();
        expect(window.localStorage.getItem(SIGNED_IN_KEY)).toBeNull();
    });
});

describe('coming back', () => {
    it('opens the account when the session cookie still works', async () => {
        signIn();
        mockApi({
            'GET /api/profile': () => ({ status: 200, body: profile() }),
            'GET /api/billing': () => ({ status: 200, body: {} }),
        });
        renderApp('/subscriptions/new');

        expect(await screen.findByRole('heading', { name: /add a subscription/i })).toBeInTheDocument();
    });

    it('signs out and asks to sign in when the session has expired', async () => {
        signIn();
        mockApi({ 'GET /api/profile': () => ({ status: 401, body: { message: 'Expired JWT Token' } }) });
        renderApp('/my-subs');

        expect(await screen.findByRole('heading', { name: /welcome back/i })).toBeInTheDocument();
        expect(window.localStorage.getItem(SIGNED_IN_KEY)).toBeNull();
    });

    it('asks the API nothing when this browser never signed in', () => {
        const calls = mockApi({});
        renderApp('/');

        expect(calls).toEqual([]);
    });

    it('removes a token left in storage by the earlier version of the app', () => {
        window.localStorage.setItem('valutir_auth_token', 'header.payload.signature');
        mockApi({});
        renderApp('/');

        expect(window.localStorage.getItem('valutir_auth_token')).toBeNull();
    });
});

describe('logging out', () => {
    afterEach(() => window.history.replaceState(null, '', '/'));

    const logOut = async () => {
        const user = userEvent.setup();
        await user.click(await screen.findByRole('button', { name: 'Open account menu' }));
        await user.click(screen.getByRole('menuitem', { name: 'Log out' }));
    };

    const renderSignedIn = (logoutStatus: number) => {
        signIn();
        mockApi({
            'GET /api/profile': () => ({ status: 200, body: profile() }),
            'GET /api/billing': () => ({ status: 200, body: {} }),
            'POST /api/logout': () => ({ status: logoutStatus }),
        });
        // The router production uses, so the redirects match the real app's.
        window.history.replaceState(null, '', '/subscriptions/new');
        render(<BrowserRouter><App /></BrowserRouter>);
    };

    it.each([
        ['the server ends the session', 204],
        ['the session had already ended', 401],
    ])('opens the homepage signed out when %s', async (_case, status) => {
        renderSignedIn(status);
        const redirects = vi.spyOn(window.history, 'replaceState');
        await logOut();

        expect(await screen.findByRole('heading', { name: /what you pay for, and when it charges/i })).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Sign in' })).toBeInTheDocument();
        expect(window.localStorage.getItem(SIGNED_IN_KEY)).toBeNull();
        // Never by way of /login, where a real browser would stay.
        expect(redirects).not.toHaveBeenCalled();
        redirects.mockRestore();
    });

    it('stays signed in and says so when the server could not end the session', async () => {
        renderSignedIn(503);
        await logOut();

        expect(await screen.findByText(/logging out failed/i)).toBeInTheDocument();
        expect(screen.getByRole('heading', { name: /add a subscription/i })).toBeInTheDocument();
        expect(window.localStorage.getItem(SIGNED_IN_KEY)).toBe('1');
    });
});

describe('resetting a forgotten password', () => {
    it('emails a reset link', async () => {
        const calls = mockApi({ 'POST /api/reset-password/request': () => ({ status: 202, body: { message: 'Check your inbox.' } }) });
        const user = userEvent.setup();
        renderApp('/request-password-reset');

        await user.type(screen.getByLabelText(/email address/i), 'ada@example.test');
        await user.click(screen.getByRole('button', { name: 'Send reset link' }));

        expect(await screen.findByText(/reset instructions have been sent to ada@example.test/i)).toBeInTheDocument();
        expect(bodyOf(callsTo(calls, 'POST /api/reset-password/request')[0])).toEqual({ email: 'ada@example.test' });
    });

    it('sets a new password from the emailed link', async () => {
        const token = 'a'.repeat(64);
        const calls = mockApi({ 'POST /api/reset-password/new': () => ({ status: 200, body: { message: 'Password updated.' } }) });
        const user = userEvent.setup();
        renderApp(`/reset-password?token=${token}`);

        await user.type(screen.getByLabelText(/^new password/i), 'Newer-pass1');
        await user.type(screen.getByLabelText(/^confirm new password/i), 'Newer-pass1');
        await user.click(screen.getByRole('button', { name: 'Save new password' }));

        expect(await screen.findByRole('heading', { name: 'Password updated' })).toBeInTheDocument();
        expect(bodyOf(callsTo(calls, 'POST /api/reset-password/new')[0])).toEqual({ token, newPassword: 'Newer-pass1' });
    });
});
