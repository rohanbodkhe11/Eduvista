import React, { useEffect, useState } from 'react';
import { Plus, Download, MessageSquare, X, Search, GraduationCap, Printer, Mail, ShieldOff, RotateCcw, CheckCircle2, AlertTriangle, KeyRound, Copy, Link2, Eye, EyeOff, Trash2 } from 'lucide-react';
import type { AppRole, Batch, Course, Institute, Student } from '../../types/erp';
import { apiFetchBlob, apiRequest } from '../../services/api';
import { queryCache, useDebouncedValue } from '../../services/queryCache';
import { buildWhatsAppLink, formatDate } from '../../utils/format';
import { EmptyState } from '../../components/ui/EmptyState';
import { EduVistaDocumentFooter, EduVistaDocumentHeader } from '../../components/brand/EduVistaBrand';

const EXAM_OPTIONS = ['MHT-CET', 'NEET', 'JEE Main', 'JEE Advanced', 'Maharashtra HSC Board', 'Other'];

interface StudentsPageProps {
  role: AppRole;
  institutes: Institute[];
  selectedInstituteId: string;
  courses: Course[];
  batches: Batch[];
  onNotify: (msg: string) => void;
  onDataChanged?: () => void | Promise<void>;
  globalSearch: string;
}

function statusBadgeClass(status?: string) {
  if (status === 'active') return 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800';
  if (status === 'revoked') return 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800';
  return 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800';
}

export function StudentsPage({ role, institutes, selectedInstituteId, courses, batches, onNotify, onDataChanged, globalSearch }: StudentsPageProps) {
  const [students, setStudents] = useState<Student[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [courseFilter, setCourseFilter] = useState('all');
  const [loading, setLoading] = useState(true);
  const [showAdd, setShowAdd] = useState(false);
  const [profile, setProfile] = useState<Student | null>(null);
  const [lastProvision, setLastProvision] = useState<{
    student_code: string;
    admission_number: string;
    email_status: string;
    email_error?: string | null;
    test_mode?: boolean;
    account_status?: string;
    student?: Pick<Student, 'id' | 'full_name' | 'admission_number' | 'student_code' | 'email' | 'account_id' | 'account_status'>;
  } | null>(null);
  const [activateTarget, setActivateTarget] = useState<Pick<Student, 'id' | 'full_name' | 'admission_number' | 'student_code' | 'email' | 'account_id' | 'account_status'> | null>(null);
  const [activateMode, setActivateMode] = useState<'set_password' | 'generate_link' | 'send_invite'>('set_password');
  const [activateEmail, setActivateEmail] = useState('');
  const [activatePassword, setActivatePassword] = useState('');
  const [activateConfirm, setActivateConfirm] = useState('');
  const [activating, setActivating] = useState(false);
  const [generatedLink, setGeneratedLink] = useState<string | null>(null);
  const [activateFeedback, setActivateFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [showHidden, setShowHidden] = useState(false);
  const [hiddenCount, setHiddenCount] = useState(0);
  const [deleteTarget, setDeleteTarget] = useState<Student | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // Full admission form
  const [formInst, setFormInst] = useState('');
  const [formCourse, setFormCourse] = useState('');
  const [formBatch, setFormBatch] = useState('');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [dob, setDob] = useState('');
  const [gender, setGender] = useState<'male' | 'female' | 'other'>('male');
  const [address, setAddress] = useState('');
  const [classStandard, setClassStandard] = useState('Class 12 Science');
  const [rollNumber, setRollNumber] = useState('');
  const [selectedExams, setSelectedExams] = useState<string[]>(['MHT-CET']);
  const [customExam, setCustomExam] = useState('');
  const [subjectsText, setSubjectsText] = useState('');
  const [previousSchool, setPreviousSchool] = useState('');
  const [remarks, setRemarks] = useState('');
  const [guardianName, setGuardianName] = useState('');
  const [guardianPhone, setGuardianPhone] = useState('');
  const [totalFee, setTotalFee] = useState(0);
  const [admissionFee, setAdmissionFee] = useState(0);
  const [tuitionFee, setTuitionFee] = useState(0);
  const [materialFee, setMaterialFee] = useState(0);
  const [examFee, setExamFee] = useState(0);
  const [discount, setDiscount] = useState(0);
  const [scholarship, setScholarship] = useState(0);
  const [createAccount, setCreateAccount] = useState(true);
  const [saving, setSaving] = useState(false);

  const canManage = role === 'superadmin' || role === 'owner';

  const [loadError, setLoadError] = useState<string | null>(null);
  const rawSearch = search || globalSearch;
  const debouncedSearch = useDebouncedValue(rawSearch, 280);
  const abortRef = React.useRef<AbortController | null>(null);

  const load = React.useCallback(async (force = false) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    const q = encodeURIComponent(debouncedSearch);
    const cacheKey = `students:${selectedInstituteId}:${courseFilter}:${q}:${page}:${showHidden ? '1' : '0'}`;
    const hit = queryCache.get<{ items: Student[]; total: number; hidden_count?: number }>(cacheKey);
    if (hit) {
      setStudents(hit.data.items);
      setTotal(hit.data.total);
      setHiddenCount(Number(hit.data.hidden_count || 0));
      if (!force && Date.now() - hit.updatedAt < 25_000) {
        setLoading(false);
        setLoadError(null);
        return;
      }
    } else {
      setLoading(true);
    }

    setLoadError(null);
    try {
      const res = await apiRequest<{ items: Student[]; total: number; hidden_count?: number }>(
        `/api/students?instituteId=${selectedInstituteId}&courseId=${courseFilter}&search=${q}&page=${page}&limit=10&showHidden=${showHidden ? 'true' : 'false'}`,
        { signal: controller.signal }
      );
      if (controller.signal.aborted) return;
      queryCache.set(cacheKey, res);
      setStudents(res.items);
      setTotal(res.total);
      setHiddenCount(Number(res.hidden_count || 0));
    } catch (err) {
      if (controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) return;
      setLoadError(err instanceof Error ? err.message : 'Unable to load students.');
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [selectedInstituteId, courseFilter, debouncedSearch, page, showHidden]);

  useEffect(() => {
    void load(false);
    return () => abortRef.current?.abort();
  }, [load]);

  const syncDashboards = () => {
    queryCache.invalidate('students:');
    queryCache.invalidate('fees:');
    queryCache.invalidate('workspace:');
    void load(true);
    if (onDataChanged) void onDataChanged();
  };

  const handleToggleVisibility = async (student: Student, hide: boolean) => {
    try {
      await apiRequest(`/api/students/${student.id}/visibility`, {
        method: 'PATCH',
        body: JSON.stringify({ is_hidden: hide }),
      });
      onNotify(hide ? `${student.full_name} hidden from the active list. Fees removed from dashboard totals.` : `${student.full_name} restored to the active list. Fees added back to dashboard totals.`);
      syncDashboards();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to update visibility.');
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await apiRequest(`/api/students/${deleteTarget.id}?permanent=true`, { method: 'DELETE' });
      onNotify(`Permanently deleted ${deleteTarget.full_name}. Dashboard totals updated.`);
      setDeleteTarget(null);
      syncDashboards();
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'Unable to delete student.');
    } finally {
      setDeleting(false);
    }
  };

  useEffect(() => {
    if (!formInst && institutes[0]) setFormInst(institutes[0].id);
    if (!formCourse && courses[0]) {
      setFormCourse(courses[0].id);
      const def = Number(courses[0].default_fee || 0);
      setTotalFee(def);
      setTuitionFee(def);
    }
  }, [institutes, courses, formInst, formCourse]);

  useEffect(() => {
    const first = batches.find((b) => b.institute_id === formInst && b.course_id === formCourse) || batches.find((b) => b.institute_id === formInst) || batches[0];
    if (first) setFormBatch(first.id);
  }, [formInst, formCourse, batches]);

  const toggleExam = (ex: string) => {
    setSelectedExams((prev) => (prev.includes(ex) ? prev.filter((x) => x !== ex) : [...prev, ex]));
  };

  const handleExport = async (format: 'csv' | 'xlsx' | 'pdf') => {
    try {
      const { blob, filename } = await apiFetchBlob(`/api/exports/students?format=${format}&instituteId=${selectedInstituteId}`);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename || `eduvista_students.${format}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      onNotify(`Students exported as ${format.toUpperCase()}.`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Export failed.');
    }
  };

  const handleAdmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setLastProvision(null);
    try {
      const customList = customExam
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean);
      const compSum = Number(admissionFee) + Number(tuitionFee) + Number(materialFee) + Number(examFee);
      const res = await apiRequest<{
        item?: { id: string; full_name?: string; email?: string };
        account_id?: string | null;
        account_status?: string;
        student_code: string;
        admission_number: string;
        email_result?: { status: string; error?: string | null; test_mode?: boolean };
      }>('/api/admissions/enroll', {
        method: 'POST',
        body: JSON.stringify({
          idempotency_key: `adm_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
          institute_id: formInst || institutes[0]?.id,
          course_id: formCourse || courses[0]?.id,
          batch_id: formBatch || batches[0]?.id,
          full_name: fullName.trim(),
          email: email.trim(),
          phone: phone.trim(),
          date_of_birth: dob || undefined,
          gender,
          address: address.trim() || undefined,
          class_standard: classStandard.trim() || undefined,
          roll_number: rollNumber.trim() || undefined,
          exam_preferences: selectedExams.filter((x) => x !== 'Other'),
          custom_exam_preferences: customList,
          subject_preferences: subjectsText.split(',').map((s) => s.trim()).filter(Boolean),
          previous_school: previousSchool.trim() || undefined,
          admission_remarks: remarks.trim() || undefined,
          guardian_name: guardianName.trim(),
          guardian_relationship: 'Father',
          guardian_phone: (guardianPhone || phone).trim(),
          admission_fee: Number(admissionFee),
          tuition_fee: Number(tuitionFee),
          study_material_fee: Number(materialFee),
          exam_fee: Number(examFee),
          total_fee: compSum > 0 ? compSum : Number(totalFee),
          discount_amount: Number(discount),
          scholarship_amount: Number(scholarship),
          create_login_account: createAccount,
        }),
      });
      setShowAdd(false);
      const createdStatus = res.account_status || (createAccount ? 'pending_activation' : 'no_account');
      setLastProvision({
        student_code: res.student_code,
        admission_number: res.admission_number,
        email_status: res.email_result?.status || 'skipped',
        email_error: res.email_result?.error || null,
        test_mode: res.email_result?.test_mode,
        account_status: createdStatus,
        student: res.item?.id
          ? {
              id: String(res.item.id),
              full_name: res.item.full_name || fullName.trim(),
              admission_number: res.admission_number,
              student_code: res.student_code,
              email: res.item.email || email.trim(),
              account_id: res.account_id || undefined,
              account_status: createdStatus,
            }
          : undefined,
      });
      setFullName(''); setEmail(''); setPhone(''); setDob(''); setAddress('');
      setRollNumber(''); setCustomExam(''); setSubjectsText(''); setPreviousSchool('');
      setRemarks(''); setGuardianName(''); setGuardianPhone('');
      onNotify(`Admission saved (${res.admission_number}). Email status: ${res.email_result?.status || 'skipped'}.`);
      syncDashboards();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Admission failed.');
    } finally {
      setSaving(false);
    }
  };

  const handleAccountAction = async (student: Student, action: 'resend' | 'revoke' | 'restore') => {
    if (!student.account_id) {
      onNotify('No login account is linked to this student yet.');
      return;
    }
    try {
      if (action === 'resend') {
        const res = await apiRequest<{ ok: boolean; email_result: { status: string; error?: string | null } }>(
          `/api/admin/accounts/${student.account_id}/resend-invitation`,
          { method: 'POST' }
        );
        onNotify(res.ok ? `Invitation resent to ${student.email}.` : `Email not sent (${res.email_result.status}): ${res.email_result.error || 'Check Resend settings.'}`);
      } else if (action === 'revoke') {
        await apiRequest(`/api/admin/accounts/${student.account_id}/revoke`, {
          method: 'POST',
          body: JSON.stringify({ reason: 'Revoked from Student Admissions Registry' }),
        });
        onNotify(`Account revoked for ${student.full_name}. All active sessions cleared.`);
        syncDashboards();
      } else {
        await apiRequest(`/api/admin/accounts/${student.account_id}/restore`, { method: 'POST' });
        onNotify(`Account restored for ${student.full_name}.`);
        syncDashboards();
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Account action failed.');
    }
  };

  const openActivateModal = (student: Pick<Student, 'id' | 'full_name' | 'admission_number' | 'student_code' | 'email' | 'account_id' | 'account_status'>) => {
    setActivateTarget(student);
    setActivateMode('set_password');
    setActivateEmail(student.email || '');
    setActivatePassword('');
    setActivateConfirm('');
    setGeneratedLink(null);
    setActivateFeedback(null);
  };

  const handleProvisionActivate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activateTarget || activating) return;
    if (!activateEmail.trim() || !activateEmail.includes('@')) {
      setActivateFeedback({ ok: false, text: 'Enter a valid student email address.' });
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
      }>(`/api/admin/students/${activateTarget.id}/provision-account`, {
        method: 'POST',
        body: JSON.stringify({
          mode: activateMode,
          email: activateEmail.trim(),
          ...(activateMode === 'set_password' ? { password: activatePassword } : {}),
        }),
      });
      queryCache.invalidate('students:');
      queryCache.invalidate('fees:');
      queryCache.invalidate('workspace:');
      await load(true);
      if (onDataChanged) void onDataChanged();
      if (activateMode === 'set_password') {
        setLastProvision((prev) =>
          prev?.student?.id === activateTarget.id
            ? {
                ...prev,
                account_status: 'active',
                student: { ...prev.student, email: res.email, account_id: res.account_id, account_status: 'active' },
              }
            : prev
        );
        onNotify(`Account provisioned and activated for ${activateTarget.full_name} (${res.email}).`);
        setActivateTarget(null);
      } else if (activateMode === 'generate_link') {
        setLastProvision((prev) =>
          prev?.student?.id === activateTarget.id
            ? {
                ...prev,
                account_status: res.account_status,
                student: { ...prev.student, email: res.email, account_id: res.account_id, account_status: res.account_status },
              }
            : prev
        );
        setGeneratedLink(res.activation_url || null);
        setActivateFeedback({ ok: true, text: 'One-time activation link created (valid for 48 hours). Share it securely with the student.' });
      } else {
        setLastProvision((prev) =>
          prev?.student?.id === activateTarget.id
            ? {
                ...prev,
                account_status: res.account_status,
                student: { ...prev.student, email: res.email, account_id: res.account_id, account_status: res.account_status },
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

  const instName = (id: string) => institutes.find((i) => i.id === id)?.name || id;
  const courseCode = (id: string) => courses.find((c) => c.id === id)?.code || id;
  const batchName = (id: string) => batches.find((b) => b.id === id)?.name || id;
  const computedFee = Math.max(0, (Number(admissionFee) + Number(tuitionFee) + Number(materialFee) + Number(examFee) || Number(totalFee)) - Number(discount) - Number(scholarship));

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-white">Admissions & Students</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Institute-isolated registry with automatic account provisioning · {total} record{total === 1 ? '' : 's'}
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {canManage && (
            <>
              <button type="button" onClick={() => handleExport('csv')} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800">
                <Download className="h-3.5 w-3.5" /> CSV
              </button>
              <button type="button" onClick={() => handleExport('xlsx')} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800">
                <Download className="h-3.5 w-3.5" /> Excel
              </button>
              <button type="button" onClick={() => handleExport('pdf')} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800">
                <Download className="h-3.5 w-3.5" /> PDF
              </button>
              <button type="button" onClick={() => setShowAdd(true)} className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500">
                <Plus className="h-4 w-4" /> New Admission
              </button>
            </>
          )}
        </div>
      </div>

      {lastProvision && (
        <div className={`rounded-xl border p-4 text-xs flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 ${lastProvision.account_status === 'active' || lastProvision.email_status === 'sent' ? 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200' : 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200'}`}>
          <div className="flex items-start gap-2.5">
            {lastProvision.account_status === 'active' || lastProvision.email_status === 'sent' ? <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5 text-emerald-600" /> : <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-600" />}
            <div>
              <div className="font-bold">
                Admission Confirmed — {lastProvision.admission_number} · Student ID: {lastProvision.student_code}
              </div>
              <div className="mt-1">
                Account status: <span className="font-semibold capitalize">{(lastProvision.account_status || 'pending_activation').replace('_', ' ')}</span> · Welcome Email:{' '}
                <span className="font-semibold uppercase">{lastProvision.email_status}</span>
                {lastProvision.test_mode ? ' (Resend Test Mode)' : ''}
                {lastProvision.email_error ? ` — ${lastProvision.email_error}` : ''}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {canManage && lastProvision.student && lastProvision.account_status !== 'active' && lastProvision.account_status !== 'revoked' && (
              <button
                type="button"
                onClick={() => openActivateModal(lastProvision.student!)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
              >
                <KeyRound className="h-3.5 w-3.5" /> Activate Account Now
              </button>
            )}
            <button type="button" onClick={() => setLastProvision(null)}><X className="h-4 w-4" /></button>
          </div>
        </div>
      )}

      {/* Filters */}
      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
          <input
            type="search"
            value={search}
            onChange={(e) => { setSearch(e.target.value); setPage(1); }}
            placeholder="Search by name, admission number, or phone..."
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 pl-9 pr-3 py-2 text-sm outline-none focus:border-blue-500"
          />
        </div>
        <select
          value={courseFilter}
          onChange={(e) => { setCourseFilter(e.target.value); setPage(1); }}
          className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm outline-none focus:border-blue-500"
        >
          <option value="all">All Courses</option>
          {courses.map((c) => (
            <option key={c.id} value={c.id}>{c.name}</option>
          ))}
        </select>
        {canManage && (
          <button
            type="button"
            onClick={() => { setShowHidden((v) => !v); setPage(1); }}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold whitespace-nowrap transition ${
              showHidden
                ? 'border-[#2563EB] bg-blue-50 text-[#2563EB] dark:bg-blue-950/40 dark:text-blue-300'
                : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
            }`}
          >
            {showHidden ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
            {showHidden ? 'Showing Hidden' : `Show Hidden${hiddenCount > 0 ? ` (${hiddenCount})` : ''}`}
          </button>
        )}
      </div>

      {loadError && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-xs text-rose-700 dark:text-rose-200">
          <span>{loadError}</span>
          <button
            type="button"
            onClick={() => void load(true)}
            className="inline-flex items-center justify-center gap-1 rounded-lg border border-rose-300 dark:border-rose-700 bg-white dark:bg-rose-900/40 px-3 py-1.5 font-semibold self-start sm:self-auto"
          >
            <RotateCcw className="h-3.5 w-3.5" /> Retry
          </button>
        </div>
      )}

      {/* Table */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 dark:bg-slate-800/50 text-xs font-medium text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="px-4 py-3">Admission / ID</th>
                <th className="px-4 py-3">Student</th>
                <th className="px-4 py-3">Institute & Course</th>
                <th className="px-4 py-3">Exams</th>
                <th className="px-4 py-3">Account</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {loading ? (
                <tr><td colSpan={6} className="px-4 py-8 text-center text-slate-400">Loading student records...</td></tr>
              ) : students.length === 0 ? (
                <tr>
                  <td colSpan={6}>
                    <EmptyState
                      icon={GraduationCap}
                      title="No students registered yet"
                      description="Register your first admission to automatically provision their portal account, fee ledger, and welcome email."
                      actionLabel={canManage ? 'New Admission' : undefined}
                      onAction={canManage ? () => setShowAdd(true) : undefined}
                    />
                  </td>
                </tr>
              ) : (
                students.map((s) => (
                  <tr key={s.id} className={`hover:bg-slate-50 dark:hover:bg-slate-800/40 ${s.is_hidden ? 'opacity-65 bg-slate-50/70 dark:bg-slate-800/20' : ''}`}>
                    <td className="px-4 py-3 font-mono text-xs text-slate-600 dark:text-slate-300 tabular-nums whitespace-nowrap">
                      <div>{s.admission_number}</div>
                      {s.student_code && <div className="text-[11px] text-slate-400">{s.student_code}</div>}
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-medium text-slate-900 dark:text-white flex items-center gap-1.5 flex-wrap">
                        <span>{s.full_name}</span>
                        {s.is_hidden && (
                          <span className="inline-flex items-center gap-1 rounded bg-slate-200 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-slate-700 dark:bg-slate-700 dark:text-slate-200">
                            Hidden
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500">{s.email || s.phone}</div>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600 dark:text-slate-300">
                      <div>{instName(s.institute_id)}</div>
                      <div className="text-[11px] text-slate-400">{courseCode(s.course_id)} · {batchName(s.batch_id)}</div>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600 dark:text-slate-300 max-w-[180px] truncate">
                      {s.target_exam || '—'}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      {canManage && s.account_status !== 'active' && s.account_status !== 'revoked' ? (
                        <span
                          role="button"
                          tabIndex={0}
                          onClick={() => openActivateModal(s)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              openActivateModal(s);
                            }
                          }}
                          title="Click to provision and activate this student account"
                          className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] font-semibold capitalize cursor-pointer transition hover:ring-2 hover:ring-[#2563EB]/30 hover:border-[#2563EB] ${statusBadgeClass(s.account_status)}`}
                        >
                          <KeyRound className="h-3 w-3 shrink-0" />
                          <span>{(s.account_status || 'pending_activation').replace('_', ' ')}</span>
                          <span className="ml-0.5 rounded bg-amber-600/15 px-1 py-0 text-[10px] font-bold uppercase tracking-wide text-amber-800 dark:bg-amber-400/20 dark:text-amber-200">
                            Activate
                          </span>
                        </span>
                      ) : (
                        <span className={`inline-flex rounded-md border px-2 py-0.5 text-[11px] font-semibold capitalize ${statusBadgeClass(s.account_status)}`}>
                          {(s.account_status || 'pending_activation').replace('_', ' ')}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap space-x-2">
                      <button type="button" onClick={() => setProfile(s)} className="text-xs font-semibold text-blue-600 dark:text-blue-400 hover:underline">Profile</button>
                      {canManage && s.account_status !== 'active' && s.account_status !== 'revoked' && (
                        <button type="button" onClick={() => openActivateModal(s)} title="Provision and activate student account" className="inline-flex items-center gap-1 text-xs font-semibold text-[#2563EB] dark:text-blue-400 hover:underline">
                          <KeyRound className="h-3.5 w-3.5" /> Activate
                        </button>
                      )}
                      {canManage && s.account_id && s.account_status !== 'revoked' && (
                        <button type="button" onClick={() => handleAccountAction(s, 'resend')} title="Resend activation email" className="inline-flex items-center gap-1 text-xs font-medium text-violet-600 dark:text-violet-400 hover:underline">
                          <Mail className="h-3.5 w-3.5" /> Invite
                        </button>
                      )}
                      {canManage && s.account_id && s.account_status !== 'revoked' && (
                        <button type="button" onClick={() => handleAccountAction(s, 'revoke')} title="Revoke access" className="inline-flex items-center gap-1 text-xs font-medium text-rose-600 hover:underline">
                          <ShieldOff className="h-3.5 w-3.5" />
                        </button>
                      )}
                      {canManage && s.account_id && s.account_status === 'revoked' && (
                        <button type="button" onClick={() => handleAccountAction(s, 'restore')} title="Restore access" className="inline-flex items-center gap-1 text-xs font-medium text-emerald-600 hover:underline">
                          <RotateCcw className="h-3.5 w-3.5" /> Restore
                        </button>
                      )}
                      {canManage && (
                        s.is_hidden ? (
                          <button type="button" onClick={() => handleToggleVisibility(s, false)} title="Unhide student" className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline">
                            <Eye className="h-3.5 w-3.5" /> Unhide
                          </button>
                        ) : (
                          <button type="button" onClick={() => handleToggleVisibility(s, true)} title="Hide student from active list" className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 hover:underline">
                            <EyeOff className="h-3.5 w-3.5" /> Hide
                          </button>
                        )
                      )}
                      {canManage && (
                        <button type="button" onClick={() => { setDeleteTarget(s); setDeleteError(null); }} title="Delete student" className="inline-flex items-center gap-1 text-xs font-medium text-rose-600 hover:underline">
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                      <a
                        href={buildWhatsAppLink(s.guardian.phone, `Hello ${s.guardian.full_name}, regarding ${s.full_name} (${s.admission_number}) at ${instName(s.institute_id)}.`)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 dark:text-emerald-400 hover:underline"
                      >
                        <MessageSquare className="h-3.5 w-3.5" />
                      </a>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        <div className="flex items-center justify-between border-t border-slate-200 dark:border-slate-800 px-4 py-3 text-xs text-slate-500">
          <span className="tabular-nums">Page {page} · {total} total</span>
          <div className="flex gap-2">
            <button type="button" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} className="rounded border border-slate-200 dark:border-slate-700 px-2.5 py-1 disabled:opacity-40">Previous</button>
            <button type="button" disabled={page * 10 >= total} onClick={() => setPage((p) => p + 1)} className="rounded border border-slate-200 dark:border-slate-700 px-2.5 py-1 disabled:opacity-40">Next</button>
          </div>
        </div>
      </div>

      {/* Full Admission Modal */}
      {showAdd && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs overflow-y-auto">
          <form onSubmit={handleAdmit} className="w-full max-w-3xl rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-6 shadow-2xl space-y-5 my-auto max-h-[92vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
              <div>
                <h2 className="font-display text-lg font-bold text-[#101B3D] dark:text-white">New Student Admission & Account Provisioning</h2>
                <p className="text-xs text-slate-500">Auto-generates Admission No, Student ID, Fee Ledger, and Welcome Email with one-time activation link.</p>
              </div>
              <button type="button" onClick={() => setShowAdd(false)}><X className="h-5 w-5 text-slate-400" /></button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-medium mb-1">Institute *</label>
                <select value={formInst} onChange={(e) => setFormInst(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs">
                  {institutes.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Course *</label>
                <select value={formCourse} onChange={(e) => { setFormCourse(e.target.value); const c = courses.find((x) => x.id === e.target.value); if (c) { setTotalFee(c.default_fee); setTuitionFee(c.default_fee); } }} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs">
                  {courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Batch *</label>
                <select value={formBatch} onChange={(e) => setFormBatch(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs">
                  {batches.filter((b) => !formInst || b.institute_id === formInst).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-medium mb-1">Student Full Name *</label>
                <input required value={fullName} onChange={(e) => setFullName(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs" />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Student Email {createAccount ? '*' : ''}</label>
                <input required={createAccount} type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="student@example.com" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs" />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Student Mobile *</label>
                <input required value={phone} onChange={(e) => setPhone(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs" />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Date of Birth</label>
                <input type="date" value={dob} onChange={(e) => setDob(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs" />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Gender</label>
                <select value={gender} onChange={(e) => setGender(e.target.value as 'male' | 'female' | 'other')} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs">
                  <option value="male">Male</option>
                  <option value="female">Female</option>
                  <option value="other">Other</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Class / Standard</label>
                <input value={classStandard} onChange={(e) => setClassStandard(e.target.value)} placeholder="Class 12 Science" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs" />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Guardian Name *</label>
                <input required value={guardianName} onChange={(e) => setGuardianName(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs" />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Guardian Mobile *</label>
                <input required value={guardianPhone} onChange={(e) => setGuardianPhone(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs" />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Previous School / College</label>
                <input value={previousSchool} onChange={(e) => setPreviousSchool(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs" />
              </div>
            </div>

            {/* Competitive Exam Multi-select */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3.5 space-y-2">
              <div className="text-xs font-semibold text-slate-700 dark:text-slate-200">Competitive Exam Preferences (Multi-select)</div>
              <div className="flex flex-wrap gap-2">
                {EXAM_OPTIONS.map((ex) => {
                  const active = selectedExams.includes(ex);
                  return (
                    <button
                      key={ex}
                      type="button"
                      onClick={() => toggleExam(ex)}
                      className={`rounded-md border px-2.5 py-1 text-xs font-medium transition ${active ? 'bg-[#2563EB] text-white border-[#2563EB]' : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'}`}
                    >
                      {ex}
                    </button>
                  );
                })}
              </div>
              {selectedExams.includes('Other') && (
                <input value={customExam} onChange={(e) => setCustomExam(e.target.value)} placeholder="Enter custom exam names (comma separated)" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-1.5 text-xs" />
              )}
              <input value={subjectsText} onChange={(e) => setSubjectsText(e.target.value)} placeholder="Subject preferences (comma separated, e.g. Physics, Chemistry, Maths)" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-1.5 text-xs" />
            </div>

            {/* Fee Component Breakdown */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3.5 space-y-2">
              <div className="flex items-center justify-between text-xs font-semibold">
                <span>Fee Breakdown (INR)</span>
                <span className="font-mono text-[#2563EB]">Net Payable: ₹{computedFee.toLocaleString('en-IN')}</span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-6 gap-2">
                <label className="text-[11px] space-y-1"><span>Admission</span><input type="number" min={0} value={admissionFee} onChange={(e) => setAdmissionFee(Number(e.target.value))} className="w-full rounded border border-slate-200 dark:border-slate-700 bg-transparent px-2 py-1.5 text-xs tabular-nums" /></label>
                <label className="text-[11px] space-y-1"><span>Tuition</span><input type="number" min={0} value={tuitionFee} onChange={(e) => setTuitionFee(Number(e.target.value))} className="w-full rounded border border-slate-200 dark:border-slate-700 bg-transparent px-2 py-1.5 text-xs tabular-nums" /></label>
                <label className="text-[11px] space-y-1"><span>Materials</span><input type="number" min={0} value={materialFee} onChange={(e) => setMaterialFee(Number(e.target.value))} className="w-full rounded border border-slate-200 dark:border-slate-700 bg-transparent px-2 py-1.5 text-xs tabular-nums" /></label>
                <label className="text-[11px] space-y-1"><span>Exam Fee</span><input type="number" min={0} value={examFee} onChange={(e) => setExamFee(Number(e.target.value))} className="w-full rounded border border-slate-200 dark:border-slate-700 bg-transparent px-2 py-1.5 text-xs tabular-nums" /></label>
                <label className="text-[11px] space-y-1"><span>Discount</span><input type="number" min={0} value={discount} onChange={(e) => setDiscount(Number(e.target.value))} className="w-full rounded border border-slate-200 dark:border-slate-700 bg-transparent px-2 py-1.5 text-xs tabular-nums" /></label>
                <label className="text-[11px] space-y-1"><span>Scholarship</span><input type="number" min={0} value={scholarship} onChange={(e) => setScholarship(Number(e.target.value))} className="w-full rounded border border-slate-200 dark:border-slate-700 bg-transparent px-2 py-1.5 text-xs tabular-nums" /></label>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Residential address" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs" />
              <input value={remarks} onChange={(e) => setRemarks(e.target.value)} placeholder="Admission remarks (optional)" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs" />
            </div>

            <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
              <input type="checkbox" checked={createAccount} onChange={(e) => setCreateAccount(e.target.checked)} />
              <span>Automatically create Student Portal account &amp; send Welcome Email with one-time activation link</span>
            </label>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
              <button type="button" onClick={() => setShowAdd(false)} className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold">Cancel</button>
              <button type="submit" disabled={saving} className="rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-60">
                {saving ? 'Processing Admission...' : 'Confirm Admission & Provision'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Profile Drawer */}
      {profile && (
        <div className="print-only-modal fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
          <div className="print-card w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] p-6 shadow-2xl space-y-4">
            <EduVistaDocumentHeader
              printOnly
              documentTitle="Admission Confirmation"
              instituteName={instName(profile.institute_id)}
              instituteLocation={institutes.find((i) => i.id === profile.institute_id)?.location}
              issueDate={formatDate(profile.admission_date)}
              referenceNo={profile.admission_number}
            />
            <div className="flex items-start justify-between">
              <div>
                <div className="font-mono text-xs text-slate-500">{profile.admission_number} {profile.student_code ? `· ${profile.student_code}` : ''}</div>
                <h2 className="font-display text-xl font-bold text-[#101B3D] dark:text-white">{profile.full_name}</h2>
                <p className="text-xs text-slate-500">{instName(profile.institute_id)}</p>
              </div>
              <button type="button" onClick={() => setProfile(null)} className="no-print"><X className="h-5 w-5 text-slate-400" /></button>
            </div>
            <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
              <div className="py-2 flex justify-between"><span className="text-slate-500">Course</span><span className="font-medium">{courseCode(profile.course_id)}</span></div>
              <div className="py-2 flex justify-between"><span className="text-slate-500">Batch</span><span className="font-medium">{batchName(profile.batch_id)}</span></div>
              <div className="py-2 flex justify-between"><span className="text-slate-500">Exams</span><span className="font-medium text-right">{profile.target_exam || '—'}</span></div>
              <div className="py-2 flex justify-between"><span className="text-slate-500">Account Status</span><span className="font-semibold capitalize">{(profile.account_status || 'pending_activation').replace('_', ' ')}</span></div>
              <div className="py-2 flex justify-between"><span className="text-slate-500">Email</span><span className="font-mono">{profile.email || '—'}</span></div>
              <div className="py-2 flex justify-between"><span className="text-slate-500">Guardian</span><span className="font-medium">{profile.guardian.full_name} · {profile.guardian.phone}</span></div>
              <div className="py-2 flex justify-between"><span className="text-slate-500">Admission Date</span><span>{formatDate(profile.admission_date)}</span></div>
            </div>
            <EduVistaDocumentFooter printOnly />
            <div className="no-print flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => window.print()} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800">
                <Printer className="h-3.5 w-3.5" /> Print Confirmation
              </button>
              <button type="button" onClick={() => setProfile(null)} className="rounded-lg bg-[#101B3D] dark:bg-white text-white dark:text-[#101B3D] px-4 py-2 text-xs font-semibold">Close</button>
            </div>
          </div>
        </div>
      )}
      {/* Provision & Activate Student Account Modal */}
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
                  Provision &amp; Activate Account
                </h2>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                  {activateTarget.full_name} · <span className="font-mono">{activateTarget.admission_number}</span>
                  {activateTarget.account_id ? ' · Account linked (pending)' : ' · No login account yet'}
                </p>
              </div>
              <button type="button" onClick={() => setActivateTarget(null)} className="text-slate-400 hover:text-slate-600">
                <X className="h-5 w-5" />
              </button>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">Student Login Email *</label>
              <input
                type="email"
                required
                value={activateEmail}
                onChange={(e) => setActivateEmail(e.target.value)}
                placeholder="student@example.com"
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
                  The password is stored securely as a salted scrypt hash and never logged or emailed. Share credentials with the student privately.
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
      {/* Delete Student Confirmation Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-6 shadow-2xl space-y-4">
            <div className="flex items-start justify-between gap-3">
              <h3 className="font-display text-base font-bold text-rose-600 flex items-center gap-2">
                <Trash2 className="h-4 w-4" />
                Delete or Hide Student
              </h3>
              <button type="button" onClick={() => setDeleteTarget(null)} className="text-slate-400 hover:text-slate-600">
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              Are you sure you want to permanently delete <strong>{deleteTarget.full_name}</strong> ({deleteTarget.admission_number})? This removes their student profile and linked login account. Students with fee payments or receipts cannot be permanently deleted — choose <strong>Hide Instead</strong> to keep financial records safe.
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
    </div>
  );
}
