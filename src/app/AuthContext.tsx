import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { AuthUser, SystemModeInfo } from '../types/erp';
import { apiRequest, setAuthToken, setUnauthorizedHandler } from '../services/api';
import { isSupabaseConfigured, supabase } from '../lib/supabase';

interface AuthContextValue {
  user: AuthUser | null;
  systemInfo: SystemModeInfo | null;
  loading: boolean;
  sessionExpired: boolean;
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

  const refreshSystemInfo = useCallback(async () => {
    try {
      const info = await apiRequest<SystemModeInfo>('/api/system/info');
      setSystemInfo(info);
    } catch {
      setSystemInfo({
        mode: isSupabaseConfigured ? 'supabase' : 'unconfigured',
        supabase_configured: isSupabaseConfigured,
        pg_configured: false,
        needs_bootstrap: false,
        ai_configured: false,
        app_name: 'EduVista',
        brand_tagline: 'Learn • Practice • Excel',
        institutes_count: 0,
      });
    }
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setAuthToken(null);
      setUser(null);
      setSessionExpired(true);
    });

    (async () => {
      await refreshSystemInfo();
      // If real Supabase Auth is active, check for existing authenticated session
      if (isSupabaseConfigured && supabase) {
        const { data } = await supabase.auth.getSession();
        if (data.session?.access_token) {
          setAuthToken(data.session.access_token);
        }
      }
      setLoading(false);
    })();
  }, [refreshSystemInfo]);

  const signIn = useCallback(async (email: string, password: string, rememberMe = false) => {
    setSessionExpired(false);
    if (isSupabaseConfigured && supabase) {
      const { data, error } = await supabase.auth.signInWithPassword({ email, password });
      if (error || !data.session) throw new Error(error?.message || 'Invalid credentials');
      setAuthToken(data.session.access_token);
      const { data: roleRow } = await supabase.from('user_roles').select('role').eq('user_id', data.user.id).maybeSingle();
      const { data: prof } = await supabase.from('profiles').select('full_name, status').eq('id', data.user.id).maybeSingle();
      if (prof?.status && prof.status !== 'active') {
        await supabase.auth.signOut();
        setAuthToken(null);
        throw new Error('Your account is deactivated.');
      }
      const { data: memberships } = await supabase.from('institute_memberships').select('institute_id').eq('user_id', data.user.id).eq('is_active', true);
      setUser({
        id: data.user.id,
        email: data.user.email || email,
        full_name: prof?.full_name || data.user.user_metadata?.full_name || email,
        role: (roleRow?.role as AuthUser['role']) || 'student',
        status: 'active',
        institute_ids: (memberships || []).map((m) => m.institute_id),
      });
      return;
    }
    const res = await apiRequest<{ token: string; user: AuthUser }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password, rememberMe }),
    });
    setAuthToken(res.token);
    setUser(res.user);
  }, []);

  const bootstrapAdmin = useCallback(
    async (data: { full_name: string; email: string; password: string }) => {
      const res = await apiRequest<{ token: string; user: AuthUser }>('/api/auth/bootstrap', {
        method: 'POST',
        body: JSON.stringify(data),
      });
      setAuthToken(res.token);
      setUser(res.user);
      await refreshSystemInfo();
    },
    [refreshSystemInfo]
  );

  const signOut = useCallback(async () => {
    try {
      if (isSupabaseConfigured && supabase) {
        await supabase.auth.signOut();
      } else {
        await apiRequest('/api/auth/logout', { method: 'POST' });
      }
    } catch {
      // ignore network failure during logout
    }
    setAuthToken(null);
    setUser(null);
    setSessionExpired(false);
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        systemInfo,
        loading,
        sessionExpired,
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
