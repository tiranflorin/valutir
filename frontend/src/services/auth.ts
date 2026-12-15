import { apiRequest, type DefaultCurrency } from './account';

export type LoginPayload = {
    email: string;
    password: string;
};

export type RegisterPayload = {
    name: string;
    email: string;
    password: string;
};

/** The signed-in account, from GET /api/profile. */
export type AuthUser = {
    email: string;
    name: string;
    admin: boolean;
    defaultCurrency: DefaultCurrency;
    timezone: string;
    remindersEnabled: boolean;
    pendingEmail: string | null;
    emailVerified: boolean;
};

/** Signs in: the API answers with the HttpOnly session cookie and no token in the body. */
export const loginRequest = (payload: LoginPayload) =>
    apiRequest<null>('/api/login_check', {
        method: 'POST',
        body: { email: payload.email, password: payload.password },
        fallbackError: 'Login failed',
    });

export const registerRequest = (payload: RegisterPayload) =>
    apiRequest<unknown>('/api/register', { method: 'POST', body: payload, fallbackError: 'Registration failed' });

export const requestPasswordReset = (email: string) =>
    apiRequest<unknown>('/api/reset-password/request', {
        method: 'POST',
        body: { email },
        fallbackError: 'Password reset request failed',
    });

/** Public: the emailed reset token is the credential. */
export const submitNewPassword = (resetToken: string, newPassword: string) =>
    apiRequest<unknown>('/api/reset-password/new', {
        method: 'POST',
        body: { token: resetToken, newPassword },
        fallbackError: 'Password reset failed',
    });
