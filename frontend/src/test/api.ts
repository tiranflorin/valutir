import { vi } from 'vitest';

/** Shared fakes for tests that talk to the API through `fetch`. */

/** Set by the app once signed in; the session itself is an HttpOnly cookie the app never sees. */
export const SIGNED_IN_KEY = 'valutir_signed_in';

/**
 * Starts the test signed in, the way a returning visitor's browser would be: the app asks
 * GET /api/profile, so the test's handlers must answer it.
 */
export const signIn = () => window.localStorage.setItem(SIGNED_IN_KEY, '1');

export const profile = (overrides: Record<string, unknown> = {}) => ({
    email: 'ada@example.test',
    emailVerified: true,
    admin: false,
    name: 'Ada',
    defaultCurrency: 'EUR',
    timezone: 'Europe/Berlin',
    remindersEnabled: true,
    pendingEmail: null,
    ...overrides,
});

export type ApiCall = { key: string; url: string; init: RequestInit };
/** A string body is sent as it is (a file download); anything else as JSON. */
export type Reply = { status: number; body?: unknown; headers?: Record<string, string> };
export type Handlers = Record<string, (call: ApiCall) => Reply>;

/**
 * Replaces `fetch` with handlers keyed by "METHOD /path" (query string ignored) and records every call.
 * Unexpected requests get a 500, so a test fails loudly instead of silently hitting nothing.
 */
export const mockApi = (handlers: Handlers) => {
    const calls: ApiCall[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
        const url = String(input);
        const call = { key: `${init.method ?? 'GET'} ${new URL(url, 'http://api.test').pathname}`, url, init };
        calls.push(call);
        const handler = handlers[call.key];
        const { status, body, headers }: Reply = handler ? handler(call) : { status: 500, body: { message: `Unexpected ${call.key}` } };
        const payload = status === 204 ? null : typeof body === 'string' ? body : JSON.stringify(body ?? {});

        return new Response(payload, { status, headers });
    }));

    return calls;
};

export const bodyOf = (call: ApiCall) => JSON.parse(String(call.init.body));
/** The session cookie goes with a request only when it's sent with credentials. */
export const sendsSession = (call: ApiCall) => call.init.credentials === 'include';
export const callsTo = (calls: ApiCall[], key: string) => calls.filter((call) => call.key === key);
