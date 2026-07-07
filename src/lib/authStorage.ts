const AUTH_TOKEN_KEY = "melody_mixer_auth_token";

const isBrowser = () => typeof window !== "undefined" && typeof window.localStorage !== "undefined";

export const authStorage = {
  getToken() {
    if (!isBrowser()) return null;
    return window.localStorage.getItem(AUTH_TOKEN_KEY);
  },

  setToken(token?: string) {
    if (!isBrowser()) return;
    if (token) {
      window.localStorage.setItem(AUTH_TOKEN_KEY, token);
    } else {
      window.localStorage.removeItem(AUTH_TOKEN_KEY);
    }
  },

  clearToken() {
    this.setToken();
  },
};

// TODO(auth-hardening): replace this legacy localStorage token with a secure
// HTTP-only cookie/session flow once the Rails API and Vercel frontend are
// configured for same-site production cookies. Do not add new sensitive values
// to localStorage.
