import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { api, onSessionExpired, parseApiError, setAccessToken } from '../services/api';
import type { AuthUser, GuestScanResponse } from '../types/battguard';

type Permission =
  | 'datasets:manage'
  | 'training:manage'
  | 'models:manage'
  | 'inspection:run'
  | 'sop:override'
  | 'audit:read'
  | 'users:manage'
  | 'settings:manage'
  | 'admin:access'
  | 'own:read'
  | 'own:write';

const ROLE_PERMISSIONS: Record<AuthUser['role'], Permission[]> = {
  Administrator: [
    'datasets:manage',
    'training:manage',
    'models:manage',
    'inspection:run',
    'sop:override',
    'audit:read',
    'users:manage',
    'settings:manage',
    'admin:access',
    'own:read',
    'own:write',
  ],
  'AI Engineer': ['datasets:manage', 'training:manage', 'models:manage', 'inspection:run', 'audit:read', 'own:read', 'own:write'],
  'Quality Inspector': ['inspection:run', 'sop:override', 'audit:read', 'own:read', 'own:write'],
  Technician: ['inspection:run', 'own:read', 'own:write'],
  Auditor: ['audit:read', 'own:read'],
  User: ['inspection:run', 'own:read', 'own:write'],
};

interface AuthContextValue {
  user: AuthUser | null;
  isAuthenticated: boolean;
  isAdmin: boolean;
  isLoading: boolean;
  bootstrapRequired: boolean;
  selfRegistrationEnabled: boolean;
  adminConfigured: boolean;
  adminMfaRequired: boolean;
  authBackendOnline: boolean;
  authError: string | null;
  sessionExpiredNotice: boolean;
  clearSessionExpiredNotice: () => void;
  // Ephemeral guest scan reference kept strictly in memory for optional post-login explicit save
  pendingGuestScan: GuestScanResponse | null;
  setPendingGuestScan: (scan: GuestScanResponse | null) => void;
  refreshAuthStatus: () => Promise<void>;
  refreshUserProfile: () => Promise<void>;
  login: (email: string, password: string, rememberMe?: boolean) => Promise<AuthUser>;
  adminLogin: (email: string, password: string, mfaCode?: string, rememberMe?: boolean) => Promise<AuthUser>;
  register: (payload: {
    full_name: string;
    email: string;
    password: string;
    confirm_password: string;
    organization?: string;
    employee_id?: string;
    accept_terms: boolean;
  }) => Promise<string>;
  bootstrapAdmin: (payload: {
    email: string;
    full_name: string;
    operator_code: string;
    password: string;
  }) => Promise<AuthUser>;
  logout: () => Promise<void>;
  can: (permission: Permission) => boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [bootstrapRequired, setBootstrapRequired] = useState(false);
  const [adminConfigured, setAdminConfigured] = useState(true);
  const [adminMfaRequired, setAdminMfaRequired] = useState(false);
  const [selfRegistrationEnabled, setSelfRegistrationEnabled] = useState(true);
  const [authBackendOnline, setAuthBackendOnline] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [sessionExpiredNotice, setSessionExpiredNotice] = useState(false);
  const [pendingGuestScan, setPendingGuestScan] = useState<GuestScanResponse | null>(null);

  // Hook automatic 401 expiry callback from Axios response interceptor
  useEffect(() => {
    onSessionExpired(() => {
      setUser(null);
      setSessionExpiredNotice(true);
    });
    return () => onSessionExpired(null);
  }, []);

  const refreshAuthStatus = useCallback(async () => {
    setIsLoading(true);
    setAuthError(null);
    try {
      const status = await api.authStatus();
      setAuthBackendOnline(true);
      setBootstrapRequired(status.bootstrap_required);
      setAdminConfigured(status.admin_configured ?? !status.bootstrap_required);
      setAdminMfaRequired(Boolean(status.admin_mfa_required));
      setSelfRegistrationEnabled(status.self_registration_enabled);
      // Attempt silent cookie-based session refresh if user previously signed in with HttpOnly cookie
      try {
        const refreshed = await api.refreshSession();
        setAccessToken(refreshed.access_token);
        setUser(refreshed.user);
      } catch {
        // No active refresh cookie — remain guest
      }
    } catch (err) {
      const parsed = parseApiError(err);
      setAuthBackendOnline(false);
      setAuthError(parsed.message);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshAuthStatus();
  }, [refreshAuthStatus]);

  const refreshUserProfile = useCallback(async () => {
    if (!user) return;
    const latest = await api.me();
    setUser(latest);
  }, [user]);

  const login = useCallback(async (email: string, password: string, rememberMe = false) => {
    const res = await api.login(email, password, rememberMe);
    setAccessToken(res.access_token);
    setUser(res.user);
    setBootstrapRequired(false);
    setSessionExpiredNotice(false);
    return res.user;
  }, []);

  const adminLogin = useCallback(async (email: string, password: string, mfaCode?: string, rememberMe = false) => {
    const res = await api.adminLogin(email, password, mfaCode, rememberMe);
    setAccessToken(res.access_token);
    setUser(res.user);
    setSessionExpiredNotice(false);
    return res.user;
  }, []);

  const register = useCallback(
    async (payload: {
      full_name: string;
      email: string;
      password: string;
      confirm_password: string;
      organization?: string;
      employee_id?: string;
      accept_terms: boolean;
    }) => {
      const res = await api.register(payload);
      return res.message;
    },
    []
  );

  const bootstrapAdmin = useCallback(
    async (payload: { email: string; full_name: string; operator_code: string; password: string }) => {
      const res = await api.bootstrapAdmin(payload);
      setAccessToken(res.access_token);
      setUser(res.user);
      setBootstrapRequired(false);
      setAdminConfigured(true);
      setSessionExpiredNotice(false);
      return res.user;
    },
    []
  );

  const logout = useCallback(async () => {
    try {
      await api.logout();
    } catch {
      // Clear local session even if backend unreachable
    }
    setAccessToken(null);
    setUser(null);
    setSessionExpiredNotice(false);
  }, []);

  const can = useCallback(
    (permission: Permission) => {
      if (!user) return false;
      return ROLE_PERMISSIONS[user.role]?.includes(permission) ?? false;
    },
    [user]
  );

  return (
    <AuthContext.Provider
      value={{
        user,
        isAuthenticated: Boolean(user),
        isAdmin: user?.role === 'Administrator',
        isLoading,
        bootstrapRequired,
        selfRegistrationEnabled,
        adminConfigured,
        adminMfaRequired,
        authBackendOnline,
        authError,
        sessionExpiredNotice,
        clearSessionExpiredNotice: () => setSessionExpiredNotice(false),
        pendingGuestScan,
        setPendingGuestScan,
        refreshAuthStatus,
        refreshUserProfile,
        login,
        adminLogin,
        register,
        bootstrapAdmin,
        logout,
        can,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
