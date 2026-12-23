import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { AuthUser, SystemModeInfo } from '../types/erp';
import { apiRequest, setAuthToken, setTabScopedMode, setUnauthorizedHandler } from '../services/api';
import { getTabSupabaseClient, isSupabaseConfigured } from '../lib/supabase';
import {
  clearCurrentTabAuthStorage,
  getTabPgToken,
  initTabSession,
  setTabPgToken,
} from '../lib/tabSession';
import { queryCache } from '../services/queryCache';

interface AuthContextValue {
  user: AuthUser | null;
  systemInfo: SystemModeInfo | null;
  loading: boolean;
  sessionExpired: boolean;
  tabId: string;
  signIn: (email: string, password: string, rememberMe?: boolean) => Promise<void>;
  bootstrapAdmin: (data: { full_name: string; email: string; password: string }) => Promise<void>;
  signOut: () => Promise<void>;
  refreshSystemInfo: () => Promise<void>;
  clearSessionExpired: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [systemInfo, setSystemInfo] = useState<SystemModeInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [sessionExpired, setSessionExpired] = useState(false);
  const [tabId, setTabId] = useState('');

  const applyUser = useCallback((nextUser: AuthUser | null) => {
    queryCache.setScope(nextUser?.id || null);
    setUser(nextUser);
  }, []);

  const refreshSystemInfo = useCallback(async () => {
    const fetchInfo = () => apiRequest<SystemModeInfo>('/api/system/info', { suppressUnauthorized: true });
    try {
      const info = await fetchInfo();
      setSystemInfo(info);
    } catch (firstErr) {
      // Retry once after a short delay to avoid false "Database connection required" banners on cold starts
      await new Promise((r) => setTimeout(r, 900));
      try {
        const info = await fetchInfo();
        setSystemInfo(info);
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : firstErr instanceof Error
            ? firstErr.message
            : 'Unable to reach /api/system/info.';
        setSystemInfo({
          mode: isSupabaseConfigured ? 'supabase' : 'unconfigured',
          supabase_configured: isSupabaseConfigured,
          pg_configured: false,
          pg_error: msg,
          needs_bootstrap: false,
          ai_configured: false,
          app_name: 'EduVista',
          brand_tagline: 'Learn • Practice • Excel',
          institutes_count: 0,
        });
      }
    }
  }, []);

  useEffect(() => {
    let active = true;
    setTabScopedMode(true);
    setUnauthorizedHandler(() => {
      clearCurrentTabAuthStorage();
      setAuthToken(null);
      queryCache.clearAll();
      queryCache.setScope(null);
      setUser(null);
      setSessionExpired(true);
    });

    (async () => {
      const resolvedTabId = await initTabSession();
      if (!active) return;
      setTabId(resolvedTabId);

      // Load system info in parallel with checking THIS tab's session only
      const infoPromise = refreshSystemInfo();

      // 1. Supabase Auth mode (tab-scoped sessionStorage key)
      if (isSupabaseConfigured) {
        const sb = getTabSupabaseClient();
        if (sb) {
          const { data } = await sb.auth.getSession();
          if (data.session?.access_token) {
            setAuthToken(data.session.access_token);
            try {
              const me = await apiRequest<{ user: AuthUser }>('/api/auth/me', { suppressUnauthorized: true });
              await infoPromise;
              if (active && me?.user) {
                applyUser(me.user);
                setLoading(false);
                return;
              }
            } catch {
              setAuthToken(null);
              clearCurrentTabAuthStorage(resolvedTabId);
            }
          }
        }
      }

      // 2. PostgreSQL tab-scoped session token (stored strictly in this tab's sessionStorage)
      const tabToken = getTabPgToken(resolvedTabId);
      if (tabToken) {
        setAuthToken(tabToken);
        try {
          const me = await apiRequest<{ user: AuthUser }>('/api/auth/me', { suppressUnauthorized: true });
          await infoPromise;
          if (active && me?.user) {
            applyUser(me.user);
            setLoading(false);
            return;
          }
        } catch {
          setTabPgToken(null, resolvedTabId);
          setAuthToken(null);
        }
      }

      await infoPromise;
      if (active) setLoading(false);
    })();

    return () => {
      active = false;
    };
  }, [applyUser, refreshSystemInfo]);

  const signIn = useCallback(
    async (email: string, password: string, rememberMe = false) => {
      setSessionExpired(false);
      const currentTabId = await initTabSession();
      setTabId(currentTabId);
      setTabScopedMode(true);

      if (isSupabaseConfigured) {
        const sb = getTabSupabaseClient();
        if (sb) {
          const { data, error } = await sb.auth.signInWithPassword({ email, password });
          if (error || !data.session) throw new Error(error?.message || 'Invalid credentials');
          setAuthToken(data.session.access_token);
          try {
            const me = await apiRequest<{ user: AuthUser }>('/api/auth/me');
            queryCache.clearAll();
            applyUser(me.user);
            return;
          } catch (err) {
            await sb.auth.signOut({ scope: 'local' }).catch(() => {});
            clearCurrentTabAuthStorage(currentTabId);
            setAuthToken(null);
            throw err instanceof Error ? err : new Error('Failed to verify session with the server.');
          }
        }
      }

      const res = await apiRequest<{ token: string; user: AuthUser }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password, rememberMe, tabScoped: true, tabId: currentTabId }),
      });
      setTabPgToken(res.token, currentTabId);
      setAuthToken(res.token);
      queryCache.clearAll();
      applyUser(res.user);
    },
    [applyUser]
  );

  const bootstrapAdmin = useCallback(
    async (data: { full_name: string; email: string; password: string }) => {
      const currentTabId = await initTabSession();
      setTabId(currentTabId);
      setTabScopedMode(true);
      const res = await apiRequest<{ token: string; user: AuthUser }>('/api/auth/bootstrap', {
        method: 'POST',
        body: JSON.stringify({ ...data, tabScoped: true, tabId: currentTabId }),
      });
      setTabPgToken(res.token, currentTabId);
      setAuthToken(res.token);
      queryCache.clearAll();
      applyUser(res.user);
      await refreshSystemInfo();
    },
    [applyUser, refreshSystemInfo]
  );

  const signOut = useCallback(async () => {
    const currentTabId = tabId || (await initTabSession());
    try {
      if (isSupabaseConfigured) {
        const sb = getTabSupabaseClient();
        if (sb) {
          // scope: 'local' logs out ONLY this browser tab without revoking other tabs' sessions
          await sb.auth.signOut({ scope: 'local' });
        }
      } else {
        await apiRequest('/api/auth/logout', { method: 'POST', suppressUnauthorized: true });
      }
    } catch {
      // ignore network failure during logout
    }
    clearCurrentTabAuthStorage(currentTabId);
    setAuthToken(null);
    queryCache.clearAll();
    queryCache.setScope(null);
    setUser(null);
    setSessionExpired(false);
  }, [tabId]);

  return (
    <AuthContext.Provider
      value={{
        user,
        systemInfo,
        loading,
        sessionExpired,
        tabId,
        signIn,
        bootstrapAdmin,
        signOut,
        refreshSystemInfo,
        clearSessionExpired: () => setSessionExpired(false),
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
