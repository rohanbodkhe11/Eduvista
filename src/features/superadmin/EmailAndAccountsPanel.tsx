import React, { useCallback, useEffect, useState } from 'react';
import { Loader2, Mail, RefreshCw, RotateCcw, Send, ShieldAlert, ShieldOff, X } from 'lucide-react';
import { apiRequest } from '../../services/api';
import { formatDate, roleLabel } from '../../utils/format';

interface EmailSettingsPayload {
  config: {
    configured: boolean;
    provider: string;
    sender_address: string;
    app_base_url: string;
    test_mode: boolean;
    test_recipients_configured: boolean;
    daily_soft_limit: number;
    monthly_soft_limit: number;
  };
  stats: {
    sent_total: number;
    failed_total: number;
    blocked_total: number;
    sent_today: number;
    sent_month: number;
  };
  logs: Array<{
    id: string;
    recipient_email: string;
    template_type: string;
    subject: string;
    status: string;
    test_mode: boolean;
    error_message?: string | null;
    provider_message_id?: string | null;
    attempt_count: number;
    created_at: string;
  }>;
}

export function EmailSettingsPanel({ onNotify }: { onNotify: (msg: string) => void }) {
  const [data, setData] = useState<EmailSettingsPayload | null>(null);
  const [testTo, setTestTo] = useState('');
  const [sending, setSending] = useState(false);

  const load = useCallback(async () => {
    const res = await apiRequest<EmailSettingsPayload>('/api/admin/email/settings');
    setData(res);
  }, []);

  useEffect(() => { load(); }, [load]);

  const handleTest = async (e: React.FormEvent) => {
    e.preventDefault();
    setSending(true);
    try {
      const res = await apiRequest<{ ok: boolean; result: { status: string; error?: string | null; provider_message_id?: string | null } }>(
        '/api/admin/email/test',
        { method: 'POST', body: JSON.stringify({ to: testTo.trim() }) }
      );
      onNotify(res.ok ? `Test email sent! Provider ID: ${res.result.provider_message_id || 'OK'}` : `Test failed: ${res.result.error}`);
      await load();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Test email failed.');
    } finally {
      setSending(false);
    }
  };

  const handleRetry = async (id: string) => {
    try {
      const res = await apiRequest<{ ok: boolean; result?: { error?: string | null } }>(`/api/admin/email/logs/${id}/retry`, { method: 'POST' });
      onNotify(res.ok ? 'Email retried and sent.' : `Retry failed: ${res.result?.error || 'Check provider configuration.'}`);
      await load();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Retry failed.');
    }
  };

  if (!data) return <div className="text-xs text-slate-500">Loading Resend email settings...</div>;

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-1.5">
          <div className="text-xs text-slate-500">Provider &amp; Status</div>
          <div className="font-display text-lg font-bold capitalize text-[#101B3D] dark:text-white">{data.config.provider}</div>
          <div className="text-xs font-semibold">
            {data.config.configured ? (
              <span className="text-emerald-600">API Key Configured (server-only)</span>
            ) : (
              <span className="text-rose-600">RESEND_API_KEY Missing</span>
            )}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-1.5">
          <div className="text-xs text-slate-500">Sender &amp; Mode</div>
          <div className="font-mono text-xs font-semibold break-all">{data.config.sender_address}</div>
          <div className={`text-xs font-semibold ${data.config.test_mode ? 'text-amber-600' : 'text-emerald-600'}`}>
            {data.config.test_mode ? 'Free Testing Mode (onboarding@resend.dev)' : 'Verified Custom Domain Mode'}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-1.5">
          <div className="text-xs text-slate-500">Delivery Quota &amp; Usage</div>
          <div className="font-mono text-sm font-bold tabular-nums">
            Today: {data.stats.sent_today} / {data.config.daily_soft_limit} · Month: {data.stats.sent_month} / {data.config.monthly_soft_limit}
          </div>
          <div className="text-xs text-slate-500">Sent: {data.stats.sent_total} · Failed: {data.stats.failed_total} · Test-Blocked: {data.stats.blocked_total}</div>
        </div>
      </div>

      {data.config.test_mode && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 dark:border-amber-900 dark:bg-amber-950/30 p-3.5 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2.5">
          <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5 text-amber-600" />
          <div>
            <strong>Resend Free Testing Mode Notice:</strong> With <code className="font-mono">onboarding@resend.dev</code>, Resend only delivers to your own verified Resend account email unless you verify a custom domain. Never assume emails reached arbitrary students while in testing mode.
          </div>
        </div>
      )}

      <form onSubmit={handleTest} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-col sm:flex-row gap-2.5 items-stretch sm:items-center">
        <input required type="email" value={testTo} onChange={(e) => setTestTo(e.target.value)} placeholder="Enter permitted test recipient email..." className="flex-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs" />
        <button type="submit" disabled={sending} className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white disabled:opacity-50">
          {sending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />} Send Test Email
        </button>
        <button type="button" onClick={load} className="inline-flex items-center justify-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs font-semibold">
          <RefreshCw className="h-3.5 w-3.5" /> Refresh
        </button>
      </form>

      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 text-sm font-bold flex items-center gap-2">
          <Mail className="h-4 w-4 text-[#2563EB]" /> Email Delivery Logs ({data.logs.length})
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 dark:bg-slate-800/50 border-b border-slate-200 dark:border-slate-800 text-slate-500">
              <tr>
                <th className="px-4 py-2.5">Date</th>
                <th className="px-4 py-2.5">Recipient</th>
                <th className="px-4 py-2.5">Template</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5">Error / Provider ID</th>
                <th className="px-4 py-2.5 text-right">Retry</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {data.logs.length === 0 ? (
                <tr><td colSpan={6} className="px-4 py-8 text-center text-slate-400">No emails logged yet.</td></tr>
              ) : data.logs.map((l) => (
                <tr key={l.id}>
                  <td className="px-4 py-2.5 font-mono whitespace-nowrap">{formatDate(l.created_at)}</td>
                  <td className="px-4 py-2.5 font-mono">{l.recipient_email}</td>
                  <td className="px-4 py-2.5 capitalize">{l.template_type.replace(/_/g, ' ')}</td>
                  <td className="px-4 py-2.5">
                    <span className={`font-semibold uppercase ${l.status === 'sent' ? 'text-emerald-600' : l.status === 'failed' ? 'text-rose-600' : 'text-amber-600'}`}>
                      {l.status}
                    </span>
                  </td>
                  <td className="px-4 py-2.5 max-w-[260px] truncate text-slate-500">{l.error_message || l.provider_message_id || '—'}</td>
                  <td className="px-4 py-2.5 text-right">
                    {(l.status === 'failed' || l.status === 'blocked_test_mode') && (
                      <button type="button" onClick={() => handleRetry(l.id)} className="text-blue-600 font-semibold hover:underline">Retry</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

export function AccountLifecyclePanel({ onNotify }: { onNotify: (msg: string) => void }) {
  const [accounts, setAccounts] = useState<Array<{
    id: string; email: string; full_name: string; role: string; status: string; account_status: string;
    student_code?: string; employee_code?: string; revocation_reason?: string; last_login_at?: string;
  }>>([]);
  const [revokeTarget, setRevokeTarget] = useState<{ id: string; email: string; full_name: string } | null>(null);
  const [reason, setReason] = useState('');

  const load = useCallback(async () => {
    const res = await apiRequest<{ items: typeof accounts }>('/api/admin/accounts');
    setAccounts(res.items || []);
  }, []);

  useEffect(() => { load(); }, [load]);

  const handleRevoke = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!revokeTarget) return;
    try {
      await apiRequest(`/api/admin/accounts/${revokeTarget.id}/revoke`, { method: 'POST', body: JSON.stringify({ reason }) });
      onNotify(`Access revoked for ${revokeTarget.email}. Sessions cleared.`);
      setRevokeTarget(null); setReason('');
      await load();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Revocation failed.');
    }
  };

  const handleAction = async (id: string, action: 'restore' | 'resend-invitation' | 'reset-password') => {
    try {
      const res = await apiRequest<{ ok?: boolean; email_result?: { status: string; error?: string | null } }>(`/api/admin/accounts/${id}/${action}`, { method: 'POST' });
      if (action === 'restore') onNotify('Account restored.');
      else onNotify(res.ok ? `${action.replace('-', ' ')} email sent.` : `Email status: ${res.email_result?.status} — ${res.email_result?.error || ''}`);
      await load();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Action failed.');
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 dark:bg-slate-800/50 border-b border-slate-200 dark:border-slate-800 text-slate-500">
              <tr>
                <th className="px-4 py-3">Name &amp; ID</th>
                <th className="px-4 py-3">Email</th>
                <th className="px-4 py-3">Role</th>
                <th className="px-4 py-3">Account Status</th>
                <th className="px-4 py-3 text-right">Controls</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {accounts.map((a) => (
                <tr key={a.id}>
                  <td className="px-4 py-3">
                    <div className="font-semibold">{a.full_name}</div>
                    {(a.student_code || a.employee_code) && <div className="font-mono text-[11px] text-slate-400">{a.student_code || a.employee_code}</div>}
                  </td>
                  <td className="px-4 py-3 font-mono">{a.email}</td>
                  <td className="px-4 py-3 font-semibold text-blue-600">{roleLabel(a.role as 'superadmin' | 'owner' | 'teacher' | 'student')}</td>
                  <td className="px-4 py-3">
                    <span className={`inline-flex rounded border px-2 py-0.5 text-[11px] font-semibold capitalize ${
                      a.account_status === 'active' ? 'border-emerald-200 bg-emerald-50 text-emerald-700' :
                      a.account_status === 'revoked' ? 'border-rose-200 bg-rose-50 text-rose-700' :
                      'border-amber-200 bg-amber-50 text-amber-700'
                    }`}>{a.account_status.replace('_', ' ')}</span>
                    {a.revocation_reason && <div className="text-[10px] text-rose-500 mt-0.5 max-w-[200px] truncate">{a.revocation_reason}</div>}
                  </td>
                  <td className="px-4 py-3 text-right whitespace-nowrap space-x-2">
                    {a.account_status !== 'revoked' ? (
                      <>
                        <button type="button" onClick={() => handleAction(a.id, 'resend-invitation')} className="text-violet-600 font-semibold hover:underline">Resend Invite</button>
                        <button type="button" onClick={() => handleAction(a.id, 'reset-password')} className="text-blue-600 font-semibold hover:underline">Reset Link</button>
                        <button type="button" onClick={() => setRevokeTarget(a)} className="inline-flex items-center gap-1 text-rose-600 font-semibold hover:underline"><ShieldOff className="h-3 w-3" /> Revoke</button>
                      </>
                    ) : (
                      <button type="button" onClick={() => handleAction(a.id, 'restore')} className="inline-flex items-center gap-1 text-emerald-600 font-semibold hover:underline"><RotateCcw className="h-3 w-3" /> Restore</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {revokeTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
          <form onSubmit={handleRevoke} className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-rose-600">Revoke Account Access</h3>
              <button type="button" onClick={() => setRevokeTarget(null)}><X className="h-4 w-4" /></button>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-300">
              Revoking <strong>{revokeTarget.full_name}</strong> ({revokeTarget.email}) will immediately invalidate all sessions, block login and password reset, while permanently preserving all academic and financial records.
            </p>
            <input required minLength={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason for revocation (required)..." className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs" />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setRevokeTarget(null)} className="rounded-lg border px-3 py-2 text-xs font-semibold">Cancel</button>
              <button type="submit" className="rounded-lg bg-rose-600 px-4 py-2 text-xs font-semibold text-white">Revoke Access</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
