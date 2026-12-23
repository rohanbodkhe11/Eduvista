import React, { useEffect, useState } from 'react';
import { Plus, X, Users, Download, Mail, ShieldOff, RotateCcw, CheckCircle2, AlertTriangle, Eye, EyeOff, Trash2, KeyRound, Copy, Link2 } from 'lucide-react';
import type { AppRole, Institute, Teacher } from '../../types/erp';
import { apiFetchBlob, apiRequest } from '../../services/api';
import { EmptyState } from '../../components/ui/EmptyState';

interface TeachersPageProps {
  role: AppRole;
  institutes: Institute[];
  selectedInstituteId: string;
  onNotify: (msg: string) => void;
}

function statusBadgeClass(status?: string) {
  if (status === 'active') return 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800';
  if (status === 'revoked') return 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800';
  return 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800';
}

export function TeachersPage({ role, institutes, selectedInstituteId, onNotify }: TeachersPageProps) {
  const [teachers, setTeachers] = useState<Teacher[]>([]);
  const [loading, setLoading] = useState(true);
  const [showAdd, setShowAdd] = useState(false);
  const [lastProvision, setLastProvision] = useState<{
    employee_code: string;
    email_status: string;
    error?: string | null;
    account_status?: string;
    teacher?: Pick<Teacher, 'id' | 'full_name' | 'employee_code' | 'email' | 'account_id' | 'account_status'>;
  } | null>(null);
  const [activateTarget, setActivateTarget] = useState<Pick<Teacher, 'id' | 'full_name' | 'employee_code' | 'email' | 'account_id' | 'account_status'> | null>(null);
  const [activateMode, setActivateMode] = useState<'set_password' | 'generate_link' | 'send_invite'>('set_password');
  const [activateEmail, setActivateEmail] = useState('');
  const [activatePassword, setActivatePassword] = useState('');
  const [activateConfirm, setActivateConfirm] = useState('');
  const [activating, setActivating] = useState(false);
  const [generatedLink, setGeneratedLink] = useState<string | null>(null);
  const [activateFeedback, setActivateFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [showHidden, setShowHidden] = useState(false);
  const [hiddenCount, setHiddenCount] = useState(0);
  const [deleteTarget, setDeleteTarget] = useState<Teacher | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [dob, setDob] = useState('');
  const [address, setAddress] = useState('');
  const [designation, setDesignation] = useState('Faculty');
  const [department, setDepartment] = useState('Science');
  const [qualification, setQualification] = useState('');
  const [joiningDate, setJoiningDate] = useState('');
  const [empType, setEmpType] = useState<'full_time' | 'part_time' | 'visiting' | 'contract'>('full_time');
  const [subjects, setSubjects] = useState('');
  const [selectedInsts, setSelectedInsts] = useState<string[]>([]);
  const [createAccount, setCreateAccount] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const canManage = role === 'superadmin' || role === 'owner';

  const load = async () => {
    setLoading(true);
    try {
      const res = await apiRequest<{ items: Teacher[]; hidden_count?: number }>(
        `/api/teachers?instituteId=${selectedInstituteId}&showHidden=${showHidden ? 'true' : 'false'}`
      );
      setTeachers(res.items);
      setHiddenCount(Number(res.hidden_count || 0));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [selectedInstituteId, showHidden]);

  const handleToggleVisibility = async (t: Teacher, hide: boolean) => {
    try {
      await apiRequest(`/api/teachers/${t.id}/visibility`, {
        method: 'PATCH',
        body: JSON.stringify({ is_hidden: hide }),
      });
      onNotify(hide ? `${t.full_name} hidden from the active directory.` : `${t.full_name} restored to the active directory.`);
      load();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to update visibility.');
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await apiRequest(`/api/teachers/${deleteTarget.id}`, { method: 'DELETE' });
      onNotify(`Permanently deleted ${deleteTarget.full_name}.`);
      setDeleteTarget(null);
      load();
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'Unable to delete staff member.');
    } finally {
      setDeleting(false);
    }
  };

  useEffect(() => {
    if (showAdd && selectedInsts.length === 0 && institutes.length > 0) {
      setSelectedInsts(institutes.map((i) => i.id));
    }
  }, [showAdd, institutes, selectedInsts.length]);

  const handleExport = async (format: 'csv' | 'xlsx' | 'pdf') => {
    try {
      const { blob, filename } = await apiFetchBlob(`/api/exports/staff?format=${format}&instituteId=${selectedInstituteId}`);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename || `eduvista_staff.${format}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      onNotify(`Staff directory exported as ${format.toUpperCase()}.`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Export failed.');
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (selectedInsts.length === 0) {
      setError('Select at least one institute for this staff member.');
      return;
    }
    setSaving(true);
    try {
      const res = await apiRequest<{
        item?: { id: string; full_name?: string; email?: string };
        employee_code: string;
        account_id?: string | null;
        account_status?: string;
        email_result?: { status: string; error?: string | null };
      }>('/api/staff/onboard', {
        method: 'POST',
        body: JSON.stringify({
          idempotency_key: `stf_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
          full_name: name.trim(),
          email: email.trim(),
          phone: phone.trim() || undefined,
          date_of_birth: dob || undefined,
          address: address.trim() || undefined,
          designation: designation.trim() || undefined,
          department: department.trim() || undefined,
          qualification: qualification.trim() || undefined,
          joining_date: joiningDate || undefined,
          employment_type: empType,
          subjects: subjects.split(',').map((s) => s.trim()).filter(Boolean),
          institute_ids: selectedInsts,
          role: 'teacher',
          create_login_account: createAccount,
        }),
      });
      setShowAdd(false);
      const createdEmail = res.item?.email || email.trim();
      const createdName = res.item?.full_name || name.trim();
      const createdStatus = res.account_status || (createAccount ? 'pending_activation' : 'no_account');
      setLastProvision({
        employee_code: res.employee_code,
        email_status: res.email_result?.status || 'skipped',
        error: res.email_result?.error || null,
        account_status: createdStatus,
        teacher: res.item?.id
          ? {
              id: String(res.item.id),
              full_name: createdName,
              employee_code: res.employee_code,
              email: createdEmail,
              account_id: res.account_id || undefined,
              account_status: createdStatus,
            }
          : undefined,
      });
      setName(''); setEmail(''); setPhone(''); setDob(''); setAddress('');
      setQualification(''); setSubjects(''); setJoiningDate('');
      onNotify(`Staff onboarded (${res.employee_code}). Email status: ${res.email_result?.status || 'skipped'}.`);
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to onboard staff member.');
    } finally {
      setSaving(false);
    }
  };

  const openActivateModal = (t: Pick<Teacher, 'id' | 'full_name' | 'employee_code' | 'email' | 'account_id' | 'account_status'>) => {
    setActivateTarget(t);
    setActivateMode('set_password');
    setActivateEmail(t.email || '');
    setActivatePassword('');
    setActivateConfirm('');
    setGeneratedLink(null);
    setActivateFeedback(null);
  };

  const handleProvisionActivate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activateTarget || activating) return;
    if (!activateEmail.trim() || !activateEmail.includes('@')) {
      setActivateFeedback({ ok: false, text: 'Enter a valid staff email address.' });
      return;
    }
    if (activateMode === 'set_password') {
      if (activatePassword.length < 8) {
        setActivateFeedback({ ok: false, text: 'Password must be at least 8 characters long.' });
        return;
      }
      if (activatePassword !== activateConfirm) {
        setActivateFeedback({ ok: false, text: 'Passwords do not match.' });
        return;
      }
    }
    setActivating(true);
    setActivateFeedback(null);
    setGeneratedLink(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        account_id: string;
        email: string;
        account_status: string;
        activation_url?: string;
        email_result?: { status: string; error?: string | null; test_mode?: boolean };
      }>(`/api/admin/teachers/${activateTarget.id}/provision-account`, {
        method: 'POST',
        body: JSON.stringify({
          mode: activateMode,
          email: activateEmail.trim(),
          ...(activateMode === 'set_password' ? { password: activatePassword } : {}),
        }),
      });
      await load();
      if (activateMode === 'set_password') {
        setLastProvision((prev) =>
          prev?.teacher?.id === activateTarget.id
            ? {
                ...prev,
                account_status: 'active',
                teacher: { ...prev.teacher, email: res.email, account_id: res.account_id, account_status: 'active' },
              }
            : prev
        );
        onNotify(`Account provisioned and activated for ${activateTarget.full_name} (${res.email}).`);
        setActivateTarget(null);
      } else if (activateMode === 'generate_link') {
        setLastProvision((prev) =>
          prev?.teacher?.id === activateTarget.id
            ? {
                ...prev,
                account_status: res.account_status,
                teacher: { ...prev.teacher, email: res.email, account_id: res.account_id, account_status: res.account_status },
              }
            : prev
        );
        setGeneratedLink(res.activation_url || null);
        setActivateFeedback({ ok: true, text: 'One-time activation link created (valid for 48 hours). Share it securely with the faculty member.' });
      } else {
        setLastProvision((prev) =>
          prev?.teacher?.id === activateTarget.id
            ? {
                ...prev,
                account_status: res.account_status,
                teacher: { ...prev.teacher, email: res.email, account_id: res.account_id, account_status: res.account_status },
              }
            : prev
        );
        setGeneratedLink(res.activation_url || null);
        if (res.ok) {
          setActivateFeedback({ ok: true, text: `Activation email sent to ${res.email}.` });
        } else {
          setActivateFeedback({
            ok: false,
            text: `Account provisioned, but email status is "${res.email_result?.status || 'failed'}"${res.email_result?.error ? ` — ${res.email_result.error}` : ''}. You can copy the one-time activation link below.`,
          });
        }
      }
    } catch (err) {
      setActivateFeedback({ ok: false, text: err instanceof Error ? err.message : 'Activation failed.' });
    } finally {
      setActivating(false);
    }
  };

  const copyLink = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      onNotify('Activation link copied to clipboard.');
    } catch {
      onNotify('Select and copy the link manually.');
    }
  };

  const handleAccountAction = async (t: Teacher, action: 'resend' | 'revoke' | 'restore') => {
    if (!t.account_id) { onNotify('No login account linked.'); return; }
    try {
      if (action === 'resend') {
        const res = await apiRequest<{ ok: boolean; email_result: { status: string; error?: string | null } }>(
          `/api/admin/accounts/${t.account_id}/resend-invitation`,
          { method: 'POST' }
        );
        onNotify(res.ok ? `Invitation resent to ${t.email}.` : `Email not sent (${res.email_result.status}): ${res.email_result.error || ''}`);
      } else if (action === 'revoke') {
        await apiRequest(`/api/admin/accounts/${t.account_id}/revoke`, {
          method: 'POST',
          body: JSON.stringify({ reason: 'Revoked from Staff Directory' }),
        });
        onNotify(`Staff account revoked for ${t.full_name}.`);
        load();
      } else {
        await apiRequest(`/api/admin/accounts/${t.account_id}/restore`, { method: 'POST' });
        onNotify(`Staff account restored for ${t.full_name}.`);
        load();
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Account action failed.');
    }
  };

  const toggleInst = (id: string) => {
    setSelectedInsts((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-white">Shared Teachers & Staff Directory</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Onboard staff once, auto-provision login invitations, and allocate across institutes.
          </p>
        </div>
        {canManage && (
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={() => setShowHidden((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition ${
                showHidden
                  ? 'border-[#2563EB] bg-blue-50 text-[#2563EB] dark:bg-blue-950/40 dark:text-blue-300'
                  : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              {showHidden ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
              {showHidden ? 'Showing Hidden' : `Show Hidden${hiddenCount > 0 ? ` (${hiddenCount})` : ''}`}
            </button>
            <button type="button" onClick={() => handleExport('csv')} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold">
              <Download className="h-3.5 w-3.5" /> CSV
            </button>
            <button type="button" onClick={() => handleExport('xlsx')} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold">
              <Download className="h-3.5 w-3.5" /> Excel
            </button>
            <button type="button" onClick={() => handleExport('pdf')} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold">
              <Download className="h-3.5 w-3.5" /> PDF
            </button>
            <button type="button" onClick={() => setShowAdd(true)} className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500">
              <Plus className="h-4 w-4" /> Onboard Staff
            </button>
          </div>
        )}
      </div>

      {lastProvision && (
        <div className={`rounded-xl border p-4 text-xs flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 ${lastProvision.account_status === 'active' || lastProvision.email_status === 'sent' ? 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200' : 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200'}`}>
          <div className="flex items-start gap-2">
            {lastProvision.account_status === 'active' || lastProvision.email_status === 'sent' ? <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5 text-emerald-600" /> : <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-600" />}
            <div>
              <strong>Staff Created — {lastProvision.employee_code}</strong> · Account:{' '}
              <strong className="capitalize">{(lastProvision.account_status || 'pending_activation').replace('_', ' ')}</strong> · Welcome Email:{' '}
              <strong className="uppercase">{lastProvision.email_status}</strong>
              {lastProvision.error ? ` — ${lastProvision.error}` : ''}
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {canManage && lastProvision.teacher && lastProvision.account_status !== 'active' && lastProvision.account_status !== 'revoked' && (
              <button
                type="button"
                onClick={() => openActivateModal(lastProvision.teacher!)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
              >
                <KeyRound className="h-3.5 w-3.5" /> Activate Account Now
              </button>
            )}
            <button type="button" onClick={() => setLastProvision(null)}><X className="h-4 w-4" /></button>
          </div>
        </div>
      )}

      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {[1, 2].map((i) => <div key={i} className="h-32 animate-pulse rounded-xl bg-slate-200 dark:bg-slate-800" />)}
        </div>
      ) : teachers.length === 0 ? (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <EmptyState
            icon={Users}
            title="No teachers registered yet"
            description="Onboard faculty members once to provision their accounts and assign them across any institute."
            actionLabel={canManage ? 'Onboard Staff' : undefined}
            onAction={canManage ? () => setShowAdd(true) : undefined}
          />
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {teachers.map((t) => (
            <div key={t.id} className={`rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3 ${t.is_hidden ? 'opacity-65 bg-slate-50/70 dark:bg-slate-800/30' : ''}`}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="font-mono text-xs text-slate-500">
                    {t.employee_code}{t.designation ? ` · ${t.designation}` : ''}{t.department ? ` · ${t.department}` : ''}
                  </div>
                  <h2 className="mt-1 font-display text-lg font-semibold text-slate-900 dark:text-white flex items-center gap-2 flex-wrap">
                    <span className="truncate">{t.full_name}</span>
                    {t.is_hidden && (
                      <span className="inline-flex rounded bg-slate-200 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-slate-700 dark:bg-slate-700 dark:text-slate-200">
                        Hidden
                      </span>
                    )}
                  </h2>
                  {t.qualification && <div className="text-xs text-slate-500 dark:text-slate-400">{t.qualification}</div>}
                </div>
                {canManage && t.account_status !== 'active' && t.account_status !== 'revoked' ? (
                  <button
                    type="button"
                    onClick={() => openActivateModal(t)}
                    title="Click to provision and activate this faculty account"
                    className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] font-semibold capitalize shrink-0 cursor-pointer transition hover:ring-2 hover:ring-[#2563EB]/30 hover:border-[#2563EB] ${statusBadgeClass(t.account_status)}`}
                  >
                    <KeyRound className="h-3 w-3 shrink-0" />
                    <span>{(t.account_status || 'pending_activation').replace('_', ' ')}</span>
                    <span className="ml-0.5 rounded bg-amber-600/15 px-1 py-0 text-[10px] font-bold uppercase tracking-wide text-amber-800 dark:bg-amber-400/20 dark:text-amber-200">
                      Activate
                    </span>
                  </button>
                ) : (
                  <span className={`inline-flex rounded-md border px-2 py-0.5 text-[11px] font-semibold capitalize shrink-0 ${statusBadgeClass(t.account_status)}`}>
                    {(t.account_status || 'pending_activation').replace('_', ' ')}
                  </span>
                )}
              </div>
              <div className="text-xs text-slate-600 dark:text-slate-300 space-y-1 break-words">
                <div>Subjects: {t.subjects.length ? t.subjects.join(', ') : 'Not specified'}</div>
                <div>
                  Institutes:{' '}
                  {t.institute_ids.length
                    ? t.institute_ids.map((id) => institutes.find((i) => i.id === id)?.name || id).join(' · ')
                    : 'Unassigned'}
                </div>
                <div className="font-mono text-slate-500">{t.email}{t.phone ? ` · ${t.phone}` : ''}</div>
              </div>
              {canManage && (
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800 text-xs">
                  <div className="flex flex-wrap items-center gap-3">
                    {t.account_status !== 'active' && t.account_status !== 'revoked' && (
                      <button type="button" onClick={() => openActivateModal(t)} className="inline-flex items-center gap-1 font-semibold text-[#2563EB] dark:text-blue-400 hover:underline">
                        <KeyRound className="h-3.5 w-3.5" /> Activate
                      </button>
                    )}
                    {t.account_id && (
                      t.account_status !== 'revoked' ? (
                        <>
                          <button type="button" onClick={() => handleAccountAction(t, 'resend')} className="inline-flex items-center gap-1 font-semibold text-violet-600 hover:underline">
                            <Mail className="h-3.5 w-3.5" /> Resend Invite
                          </button>
                          <button type="button" onClick={() => handleAccountAction(t, 'revoke')} className="inline-flex items-center gap-1 font-semibold text-rose-600 hover:underline">
                            <ShieldOff className="h-3.5 w-3.5" /> Revoke
                          </button>
                        </>
                      ) : (
                        <button type="button" onClick={() => handleAccountAction(t, 'restore')} className="inline-flex items-center gap-1 font-semibold text-emerald-600 hover:underline">
                          <RotateCcw className="h-3.5 w-3.5" /> Restore Access
                        </button>
                      )
                    )}
                  </div>
                  <div className="flex items-center gap-3">
                    {t.is_hidden ? (
                      <button type="button" onClick={() => handleToggleVisibility(t, false)} className="inline-flex items-center gap-1 font-semibold text-blue-600 dark:text-blue-400 hover:underline">
                        <Eye className="h-3.5 w-3.5" /> Unhide
                      </button>
                    ) : (
                      <button type="button" onClick={() => handleToggleVisibility(t, true)} className="inline-flex items-center gap-1 font-semibold text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 hover:underline">
                        <EyeOff className="h-3.5 w-3.5" /> Hide
                      </button>
                    )}
                    <button type="button" onClick={() => { setDeleteTarget(t); setDeleteError(null); }} className="inline-flex items-center gap-1 font-semibold text-rose-600 hover:underline">
                      <Trash2 className="h-3.5 w-3.5" /> Delete
                    </button>
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {showAdd && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs overflow-y-auto">
          <form onSubmit={handleSave} className="w-full max-w-xl rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-6 shadow-2xl space-y-4 my-auto max-h-[92vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-bold">Onboard Staff / Teacher</h2>
              <button type="button" onClick={() => setShowAdd(false)}><X className="h-5 w-5 text-slate-400" /></button>
            </div>
            {error && <div className="text-xs text-rose-600 dark:text-rose-400">{error}</div>}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <input required value={name} onChange={(e) => setName(e.target.value)} placeholder="Full name *" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs" />
              <input required type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Email address *" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs" />
              <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="Mobile number" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs" />
              <input value={qualification} onChange={(e) => setQualification(e.target.value)} placeholder="Qualification (e.g. M.Sc. Physics)" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs" />
              <input value={designation} onChange={(e) => setDesignation(e.target.value)} placeholder="Designation" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs" />
              <input value={department} onChange={(e) => setDepartment(e.target.value)} placeholder="Department" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs" />
              <label className="text-[11px] space-y-1"><span>Date of Birth</span><input type="date" value={dob} onChange={(e) => setDob(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-1.5 text-xs" /></label>
              <label className="text-[11px] space-y-1"><span>Joining Date</span><input type="date" value={joiningDate} onChange={(e) => setJoiningDate(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-1.5 text-xs" /></label>
              <select value={empType} onChange={(e) => setEmpType(e.target.value as 'full_time' | 'part_time' | 'visiting' | 'contract')} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs">
                <option value="full_time">Full Time</option>
                <option value="part_time">Part Time</option>
                <option value="visiting">Visiting Faculty</option>
                <option value="contract">Contract</option>
              </select>
              <input value={subjects} onChange={(e) => setSubjects(e.target.value)} placeholder="Subjects (comma separated)" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs" />
            </div>
            <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Address" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs" />
            <div>
              <div className="text-xs font-medium mb-2">Allocate to institutes *</div>
              <div className="space-y-1.5 max-h-36 overflow-y-auto">
                {institutes.map((i) => (
                  <label key={i.id} className="flex items-center gap-2 text-xs">
                    <input type="checkbox" checked={selectedInsts.includes(i.id)} onChange={() => toggleInst(i.id)} />
                    <span>{i.name} — {i.location}</span>
                  </label>
                ))}
              </div>
            </div>
            <label className="flex items-center gap-2 text-xs cursor-pointer">
              <input type="checkbox" checked={createAccount} onChange={(e) => setCreateAccount(e.target.checked)} />
              <span>Provision staff login account &amp; send Welcome Email with password setup link</span>
            </label>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowAdd(false)} className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold">Cancel</button>
              <button type="submit" disabled={saving} className="rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white disabled:opacity-60">
                {saving ? 'Onboarding...' : 'Onboard & Send Invite'}
              </button>
            </div>
          </form>
        </div>
      )}
      {/* Delete Staff Confirmation Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-6 shadow-2xl space-y-4">
            <div className="flex items-start justify-between gap-3">
              <h3 className="font-display text-base font-bold text-rose-600 flex items-center gap-2">
                <Trash2 className="h-4 w-4" />
                Delete or Hide Staff Member
              </h3>
              <button type="button" onClick={() => setDeleteTarget(null)} className="text-slate-400 hover:text-slate-600">
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              Are you sure you want to permanently delete <strong>{deleteTarget.full_name}</strong> ({deleteTarget.employee_code})? This removes their profile, institute assignments, and linked login account. Staff with recorded payroll payments cannot be permanently deleted — choose <strong>Hide Instead</strong> to keep payment history safe.
            </p>
            {deleteError && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
                {deleteError}
              </div>
            )}
            <div className="flex flex-wrap justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <button type="button" onClick={() => setDeleteTarget(null)} className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs font-semibold">
                Cancel
              </button>
              <button
                type="button"
                onClick={async () => {
                  const target = deleteTarget;
                  setDeleteTarget(null);
                  await handleToggleVisibility(target, true);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-600 bg-slate-100 dark:bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-200 dark:hover:bg-slate-700"
              >
                <EyeOff className="h-3.5 w-3.5" /> Hide Instead
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={handleConfirmDelete}
                className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" /> {deleting ? 'Deleting...' : 'Delete Permanently'}
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Provision & Activate Faculty Account Modal */}
      {activateTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs overflow-y-auto">
          <form
            onSubmit={handleProvisionActivate}
            className="w-full max-w-lg rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-6 shadow-2xl space-y-4 my-auto"
          >
            <div className="flex items-start justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3">
              <div>
                <h2 className="font-display text-lg font-bold text-[#101B3D] dark:text-white flex items-center gap-2">
                  <KeyRound className="h-4 w-4 text-[#2563EB]" />
                  Provision &amp; Activate Faculty Account
                </h2>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                  {activateTarget.full_name} · <span className="font-mono">{activateTarget.employee_code}</span>
                  {activateTarget.account_id ? ' · Account linked (pending)' : ' · No login account yet'}
                </p>
              </div>
              <button type="button" onClick={() => setActivateTarget(null)} className="text-slate-400 hover:text-slate-600">
                <X className="h-5 w-5" />
              </button>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">Faculty Login Email *</label>
              <input
                type="email"
                required
                value={activateEmail}
                onChange={(e) => setActivateEmail(e.target.value)}
                placeholder="faculty@example.com"
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm outline-none focus:border-[#2563EB]"
              />
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">Activation Method</label>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <button
                  type="button"
                  onClick={() => { setActivateMode('set_password'); setActivateFeedback(null); }}
                  className={`rounded-lg border px-3 py-2 text-left text-xs transition ${
                    activateMode === 'set_password'
                      ? 'border-[#2563EB] bg-blue-50 text-[#101B3D] dark:bg-blue-950/40 dark:text-blue-200'
                      : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                  }`}
                >
                  <div className="font-semibold flex items-center gap-1"><KeyRound className="h-3 w-3" /> Set Password</div>
                  <div className="text-[10px] text-slate-500 mt-0.5">Activate immediately</div>
                </button>
                <button
                  type="button"
                  onClick={() => { setActivateMode('generate_link'); setActivateFeedback(null); }}
                  className={`rounded-lg border px-3 py-2 text-left text-xs transition ${
                    activateMode === 'generate_link'
                      ? 'border-[#2563EB] bg-blue-50 text-[#101B3D] dark:bg-blue-950/40 dark:text-blue-200'
                      : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                  }`}
                >
                  <div className="font-semibold flex items-center gap-1"><Link2 className="h-3 w-3" /> Copy Link</div>
                  <div className="text-[10px] text-slate-500 mt-0.5">48h one-time URL</div>
                </button>
                <button
                  type="button"
                  onClick={() => { setActivateMode('send_invite'); setActivateFeedback(null); }}
                  className={`rounded-lg border px-3 py-2 text-left text-xs transition ${
                    activateMode === 'send_invite'
                      ? 'border-[#2563EB] bg-blue-50 text-[#101B3D] dark:bg-blue-950/40 dark:text-blue-200'
                      : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                  }`}
                >
                  <div className="font-semibold flex items-center gap-1"><Mail className="h-3 w-3" /> Email Invite</div>
                  <div className="text-[10px] text-slate-500 mt-0.5">Send via Resend</div>
                </button>
              </div>
            </div>

            {activateMode === 'set_password' && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-lg bg-slate-50 dark:bg-slate-800/40 p-3 border border-slate-200/70 dark:border-slate-800">
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">New Password *</label>
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={activatePassword}
                    onChange={(e) => setActivatePassword(e.target.value)}
                    placeholder="Min. 8 characters"
                    autoComplete="new-password"
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm outline-none focus:border-[#2563EB]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">Confirm Password *</label>
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={activateConfirm}
                    onChange={(e) => setActivateConfirm(e.target.value)}
                    placeholder="Repeat password"
                    autoComplete="new-password"
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm outline-none focus:border-[#2563EB]"
                  />
                </div>
                <p className="sm:col-span-2 text-[11px] text-slate-500 dark:text-slate-400">
                  The password is stored securely as a salted scrypt hash and never logged or emailed. Share credentials with the faculty member privately.
                </p>
              </div>
            )}

            {activateFeedback && (
              <div
                className={`rounded-lg border p-3 text-xs ${
                  activateFeedback.ok
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200'
                    : 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200'
                }`}
              >
                {activateFeedback.text}
              </div>
            )}

            {generatedLink && (
              <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 p-3 space-y-2">
                <div className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">One-Time Activation Link (expires in 48 hours)</div>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    readOnly
                    value={generatedLink}
                    className="flex-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-mono text-[11px]"
                  />
                  <button
                    type="button"
                    onClick={() => copyLink(generatedLink)}
                    className="inline-flex items-center gap-1 rounded-lg bg-[#101B3D] px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
                  >
                    <Copy className="h-3.5 w-3.5" /> Copy
                  </button>
                </div>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
              <button type="button" onClick={() => setActivateTarget(null)} className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold">
                Close
              </button>
              <button
                type="submit"
                disabled={activating}
                className="rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {activating
                  ? 'Processing...'
                  : activateMode === 'set_password'
                  ? 'Provision & Activate Now'
                  : activateMode === 'generate_link'
                  ? 'Generate Activation Link'
                  : 'Provision & Send Invite'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
