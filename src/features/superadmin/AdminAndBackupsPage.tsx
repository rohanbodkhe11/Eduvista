import React, { useEffect, useState } from 'react';
import { Download, Plus, X, HardDrive, ShieldCheck } from 'lucide-react';
import type { AuditLog, AuthUser, BackupJob, Institute, PlatformSettings } from '../../types/erp';
import { apiRequest } from '../../services/api';
import { downloadJson, formatBytes, formatDate, roleLabel } from '../../utils/format';

interface AdminOverviewData {
  users: AuthUser[];
  auditLogs: AuditLog[];
  backupJobs: BackupJob[];
  settings: PlatformSettings;
  aiStats: { requests: number; errors: number; configured: boolean };
  storage: {
    total_files: number;
    used_bytes: number;
    quota_bytes: number;
    bandwidth_30d_bytes: number;
    bandwidth_quota_bytes: number;
  };
}

export function AdminAndBackupsPage({
  mode,
  institutes,
  onNotify,
}: {
  mode: 'admin' | 'backups';
  institutes: Institute[];
  onNotify: (msg: string) => void;
}) {
  const [data, setData] = useState<AdminOverviewData | null>(null);
  const [exporting, setExporting] = useState(false);
  const [showAddUser, setShowAddUser] = useState(false);
  const [uName, setUName] = useState('');
  const [uEmail, setUEmail] = useState('');
  const [uPass, setUPass] = useState('');
  const [uRole, setURole] = useState<'owner' | 'teacher' | 'student' | 'superadmin'>('owner');

  const load = async () => {
    const res = await apiRequest<AdminOverviewData>('/api/admin/overview');
    setData(res);
  };

  useEffect(() => { load(); }, []);

  const handleBackup = async () => {
    setExporting(true);
    try {
      const res = await apiRequest<{ job: BackupJob; payload: unknown }>('/api/admin/backups/export', { method: 'POST' });
      downloadJson(`eduvista_snapshot_${new Date().toISOString().slice(0, 10)}.json`, res.payload);
      onNotify('Encrypted-ready JSON snapshot exported and logged.');
      load();
    } finally {
      setExporting(false);
    }
  };

  const handleAddUser = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/api/admin/users', {
        method: 'POST',
        body: JSON.stringify({
          full_name: uName,
          email: uEmail,
          password: uPass,
          role: uRole,
          institute_ids: institutes.map((i) => i.id),
        }),
      });
      setShowAddUser(false);
      setUName(''); setUEmail(''); setUPass('');
      onNotify('User provisioned with hashed password.');
      load();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not provision user.');
    }
  };

  if (!data) return <div className="text-sm text-slate-500">Loading platform administration...</div>;

  const storagePct = Math.min(100, Math.round((data.storage.used_bytes / (data.storage.quota_bytes || 1)) * 1000) / 10);
  const bwPct = Math.min(100, Math.round((data.storage.bandwidth_30d_bytes / (data.storage.bandwidth_quota_bytes || 1)) * 1000) / 10);

  if (mode === 'backups') {
    return (
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-white">Backups, Storage & Bandwidth</h1>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
              Scheduled pg_dump automation (GitHub Actions) plus on-demand snapshots. Free-tier safe and Supabase Pro ready.
            </p>
          </div>
          <button type="button" onClick={handleBackup} disabled={exporting} className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 self-start">
            <Download className="h-3.5 w-3.5" />
            {exporting ? 'Exporting...' : 'Download Snapshot Now'}
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-slate-500 flex items-center gap-1.5"><HardDrive className="h-4 w-4" /> Storage Quota Usage</span>
              <span className="font-mono text-xs tabular-nums">{storagePct}%</span>
            </div>
            <div className="font-display text-2xl font-bold tabular-nums">{formatBytes(data.storage.used_bytes)} <span className="text-sm font-normal text-slate-400">/ {formatBytes(data.storage.quota_bytes)}</span></div>
            <div className="h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
              <div className="h-full bg-blue-600 rounded-full" style={{ width: `${Math.max(2, storagePct)}%` }} />
            </div>
            <p className="text-xs text-slate-500">{data.storage.total_files} files stored in Supabase Storage buckets (zero PostgreSQL blobs).</p>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-slate-500">30-Day Bandwidth Usage</span>
              <span className="font-mono text-xs tabular-nums">{bwPct}%</span>
            </div>
            <div className="font-display text-2xl font-bold tabular-nums">{formatBytes(data.storage.bandwidth_30d_bytes)} <span className="text-sm font-normal text-slate-400">/ {formatBytes(data.storage.bandwidth_quota_bytes)}</span></div>
            <div className="h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
              <div className="h-full bg-indigo-600 rounded-full" style={{ width: `${Math.max(2, bwPct)}%` }} />
            </div>
            <p className="text-xs text-slate-500">AI Quiz Calls: {data.aiStats.requests} · Provider: {data.settings.ai_model}</p>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800">
            <h2 className="font-display text-base font-semibold">Backup & Export History</h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 dark:bg-slate-800/50 text-xs font-medium text-slate-500 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="px-5 py-3">Date</th>
                  <th className="px-5 py-3">Type</th>
                  <th className="px-5 py-3">Path</th>
                  <th className="px-5 py-3 text-right">Size</th>
                  <th className="px-5 py-3 text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {data.backupJobs.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-5 py-8 text-center text-xs text-slate-500">
                      No backup snapshots exported yet. Click Download Snapshot Now to create one.
                    </td>
                  </tr>
                ) : (
                  data.backupJobs.map((j) => (
                    <tr key={j.id}>
                      <td className="px-5 py-3 text-xs font-mono tabular-nums whitespace-nowrap">{formatDate(j.created_at)}</td>
                      <td className="px-5 py-3 text-xs capitalize whitespace-nowrap">{j.backup_type.replace('_', ' ')}</td>
                      <td className="px-5 py-3 font-mono text-xs text-slate-500 truncate max-w-[240px]">{j.storage_path}</td>
                      <td className="px-5 py-3 text-right font-mono text-xs tabular-nums">{formatBytes(j.size_bytes)}</td>
                      <td className="px-5 py-3 text-right text-xs font-semibold text-emerald-600 capitalize">{j.status}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-white">Users, Roles & Audit Logs</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Superadmin access control with immutable audit trail for sensitive operations.
          </p>
        </div>
        <button type="button" onClick={() => setShowAddUser(true)} className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white self-start">
          <Plus className="h-4 w-4" /> Provision User
        </button>
      </div>

      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-blue-600" />
          <h2 className="font-display text-base font-semibold">Registered Accounts ({data.users.length})</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 dark:bg-slate-800/50 text-xs font-medium text-slate-500 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="px-5 py-3">Name</th>
                <th className="px-5 py-3">Email</th>
                <th className="px-5 py-3">Role</th>
                <th className="px-5 py-3">Status</th>
                <th className="px-5 py-3 text-right">Institutes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {data.users.map((u) => (
                <tr key={u.id}>
                  <td className="px-5 py-3 font-medium">{u.full_name}</td>
                  <td className="px-5 py-3 font-mono text-xs text-slate-500">{u.email}</td>
                  <td className="px-5 py-3 text-xs font-semibold text-blue-600 dark:text-blue-400">{roleLabel(u.role)}</td>
                  <td className="px-5 py-3 text-xs capitalize text-emerald-600">{u.status}</td>
                  <td className="px-5 py-3 text-right font-mono tabular-nums text-xs">{u.institute_ids.length}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <h2 className="font-display text-base font-semibold">Security Audit Trail</h2>
        </div>
        <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
          {data.auditLogs.slice(0, 20).map((log) => (
            <div key={log.id} className="px-5 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1">
              <div>
                <span className="font-mono font-semibold text-slate-900 dark:text-white">{log.action}</span>
                <span className="mx-2 text-slate-400">·</span>
                <span className="text-slate-600 dark:text-slate-300">{log.actor_name} ({log.actor_role})</span>
              </div>
              <span className="font-mono text-slate-400">{new Date(log.created_at).toLocaleString('en-IN')}</span>
            </div>
          ))}
        </div>
      </div>

      {showAddUser && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
          <form onSubmit={handleAddUser} className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-semibold">Provision User Account</h2>
              <button type="button" onClick={() => setShowAddUser(false)}><X className="h-5 w-5 text-slate-400" /></button>
            </div>
            <input required value={uName} onChange={(e) => setUName(e.target.value)} placeholder="Full name" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
            <input required type="email" value={uEmail} onChange={(e) => setUEmail(e.target.value)} placeholder="Email address" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
            <input required type="password" minLength={8} value={uPass} onChange={(e) => setUPass(e.target.value)} placeholder="Temporary password (min 8 chars)" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
            <select value={uRole} onChange={(e) => setURole(e.target.value as 'owner' | 'teacher' | 'student' | 'superadmin')} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm">
              <option value="owner">Class Owner</option>
              <option value="teacher">Teacher</option>
              <option value="student">Student</option>
              <option value="superadmin">Superadmin</option>
            </select>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowAddUser(false)} className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold">Cancel</button>
              <button type="submit" className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white">Create User</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
