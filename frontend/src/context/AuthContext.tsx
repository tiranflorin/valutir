import React, { createContext, startTransition, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { loginRequest, type AuthUser } from '../services/auth';
import { ApiError, fetchProfile, logoutRequest, type AccountProfile } from '../services/account';

/**
 * `loading`: this browser may hold a session cookie, and the API hasn't answered yet. Screens that
 * need an account wait; public pages render as signed out meanwhile.
 */
export type AuthStatus = 'loading' | 'signedIn' | 'signedOut';

type AuthContextValue = {
    status: AuthStatus;
    user: AuthUser | null;
    isAuthenticated: boolean;
    login: (email: string, password: string) => Promise<void>;
    /**
     * Ends the session on the server, then here. Rejects and stays signed in when the server can't be
     * reached: only its response can remove the HttpOnly cookie.
     */
    logout: () => Promise<void>;
    /** Clears the local session only, e.g. after the server already ended it. */
    clearSession: () => void;
    /** Applies profile data returned by the API. */
    applyProfile: (profile: AccountProfile) => void;
};

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

/**
 * The sign-in token lives in an HttpOnly cookie that scripts can't read. This flag only says the browser
 * signed in, so signed-out visitors don't ask the API who they are on every page.
 */
const SIGNED_IN_KEY = 'valutir_signed_in';
/** Where the token was kept before it moved to the cookie; removed on sight. */
const LEGACY_TOKEN_KEY = 'valutir_auth_token';

const userOf = (profile: AccountProfile): AuthUser => ({
    email: profile.email,
    name: profile.name ?? profile.email.split('@')[0],
    admin: profile.admin,
    defaultCurrency: profile.defaultCurrency,
    timezone: profile.timezone,
    remindersEnabled: profile.remindersEnabled,
    pendingEmail: profile.pendingEmail,
    emailVerified: profile.emailVerified,
});

const initialStatus = (): AuthStatus => {
    // Prerendering at build time (src/entry-server.tsx) runs without a browser: signed out.
    if (typeof window === 'undefined') {
        return 'signedOut';
    }
    window.localStorage.removeItem(LEGACY_TOKEN_KEY);

    return window.localStorage.getItem(SIGNED_IN_KEY) === '1' ? 'loading' : 'signedOut';
};

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const [status, setStatus] = useState<AuthStatus>(initialStatus);
    const [user, setUser] = useState<AuthUser | null>(null);

    const clearSession = useCallback(() => {
        window.localStorage.removeItem(SIGNED_IN_KEY);
        setUser(null);
        setStatus('signedOut');
    }, []);

    const applyProfile = useCallback((profile: AccountProfile) => {
        window.localStorage.setItem(SIGNED_IN_KEY, '1');
        setUser(userOf(profile));
        setStatus('signedIn');
    }, []);

    // A returning visitor: ask the API whether the session cookie still works.
    useEffect(() => {
        if (status !== 'loading') {
            return;
        }
        let cancelled = false;
        fetchProfile()
            .then((profile) => {
                if (!cancelled) {
                    applyProfile(profile);
                }
            })
            .catch((error: unknown) => {
                if (cancelled) {
                    return;
                }
                if (error instanceof ApiError && error.status === 401) {
                    clearSession();
                } else {
                    // The API couldn't be reached: show the signed-out site, and ask again on the next visit.
                    setStatus('signedOut');
                }
            });

        return () => {
            cancelled = true;
        };
    }, [status, applyProfile, clearSession]);

    const login = useCallback(async (email: string, password: string) => {
        await loginRequest({ email, password });
        applyProfile(await fetchProfile());
    }, [applyProfile]);

    const logout = useCallback(async () => {
        try {
            await logoutRequest();
        } catch (error) {
            // 401: the session had already ended, and the API expired its cookie.
            if (!(error instanceof ApiError && error.status === 401)) {
                throw error;
            }
        }
        // The router navigates in a transition. Clearing in one too lets a caller's navigate() land in the
        // same render; otherwise ProtectedRoute redirects to /login first.
        startTransition(clearSession);
    }, [clearSession]);

    const value = useMemo(
        () => ({
            status,
            user,
            isAuthenticated: status === 'signedIn',
            login,
            logout,
            clearSession,
            applyProfile,
        }),
        [status, user, login, logout, clearSession, applyProfile]
    );

    return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export function useAuth() {
    const context = useContext(AuthContext);

    if (!context) {
        throw new Error('useAuth must be used within AuthProvider');
    }

    return context;
}
