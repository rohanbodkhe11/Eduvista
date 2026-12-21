import React, { useEffect, useState } from 'react';
import { Plus, X, Users } from 'lucide-react';
import type { AppRole, Institute, Teacher } from '../../types/erp';
import { apiRequest } from '../../services/api';
import { EmptyState } from '../../components/ui/EmptyState';

interface TeachersPageProps {
  role: AppRole;
  institutes: Institute[];
  selectedInstituteId: string;
  onNotify: (msg: string) => void;
}

export function TeachersPage({ role, institutes, selectedInstituteId, onNotify }: TeachersPageProps) {
  const [teachers, setTeachers] = useState<Teacher[]>([]);
  const [loading, setLoading] = useState(true);
  const [showAdd, setShowAdd] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [qualification, setQualification] = useState('');
  const [subjects, setSubjects] = useState('');
  const [selectedInsts, setSelectedInsts] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const canManage = role === 'superadmin' || role === 'owner';

  const load = async () => {
    setLoading(true);
    try {
      const res = await apiRequest<{ items: Teacher[] }>(`/api/teachers?instituteId=${selectedInstituteId}`);
      setTeachers(res.items);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [selectedInstituteId]);

  useEffect(() => {
    if (showAdd && selectedInsts.length === 0 && institutes.length > 0) {
      setSelectedInsts(institutes.map((i) => i.id));
    }
  }, [showAdd, institutes, selectedInsts.length]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      await apiRequest('/api/teachers', {
        method: 'POST',
        body: JSON.stringify({
          full_name: name,
          email,
          phone,
          qualification,
          subjects: subjects.split(',').map((s) => s.trim()).filter(Boolean),
          institute_ids: selectedInsts,
        }),
      });
      setShowAdd(false);
      setName('');
      setEmail('');
      setPhone('');
      setQualification('');
      setSubjects('');
      onNotify('Teacher added to central shared directory.');
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save teacher.');
    } finally {
      setSaving(false);
    }
  };

  const toggleInst = (id: string) => {
    setSelectedInsts((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-white">Shared Teachers Directory</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Each faculty member is stored once and allocated across one or more institutes.
          </p>
        </div>
        {canManage && (
          <button
            type="button"
            onClick={() => setShowAdd(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 self-start"
          >
            <Plus className="h-4 w-4" />
            Add Teacher
          </button>
        )}
      </div>

      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {[1, 2].map((i) => (
            <div key={i} className="h-32 animate-pulse rounded-xl bg-slate-200 dark:bg-slate-800" />
          ))}
        </div>
      ) : teachers.length === 0 ? (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <EmptyState
            icon={Users}
            title="No teachers registered yet"
            description="Add faculty members once to assign them across any combination of your coaching institutes."
            actionLabel={canManage ? 'Add Teacher' : undefined}
            onAction={canManage ? () => setShowAdd(true) : undefined}
          />
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {teachers.map((t) => (
            <div key={t.id} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="font-mono text-xs text-slate-500">
                    {t.employee_code} · {t.experience_years} yrs exp
                  </div>
                  <h2 className="mt-1 font-display text-lg font-semibold text-slate-900 dark:text-white truncate">{t.full_name}</h2>
                  {t.qualification && <div className="text-xs text-slate-500 dark:text-slate-400">{t.qualification}</div>}
                </div>
                <span className="text-xs font-medium capitalize text-emerald-600 dark:text-emerald-400 shrink-0">{t.employment_status}</span>
              </div>
              <div className="text-xs text-slate-600 dark:text-slate-300 space-y-1 break-words">
                <div>Subjects: {t.subjects.length ? t.subjects.join(', ') : 'Not specified'}</div>
                <div>
                  Allocated institutes:{' '}
                  {t.institute_ids.length
                    ? t.institute_ids.map((id) => institutes.find((i) => i.id === id)?.name || id).join(' · ')
                    : 'Unassigned'}
                </div>
                <div className="font-mono text-slate-500">
                  {t.email}
                  {t.phone ? ` · ${t.phone}` : ''}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {showAdd && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs overflow-y-auto">
          <form
            onSubmit={handleSave}
            className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-6 shadow-2xl space-y-4 my-auto"
          >
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-semibold">Add Shared Faculty</h2>
              <button type="button" onClick={() => setShowAdd(false)}>
                <X className="h-5 w-5 text-slate-400" />
              </button>
            </div>
            {error && <div className="text-xs text-rose-600 dark:text-rose-400">{error}</div>}
            <input required value={name} onChange={(e) => setName(e.target.value)} placeholder="Full name *" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
            <input required type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Email address *" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
            <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="Mobile number" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
            <input value={qualification} onChange={(e) => setQualification(e.target.value)} placeholder="Qualification (e.g. M.Sc. Physics)" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
            <input value={subjects} onChange={(e) => setSubjects(e.target.value)} placeholder="Subjects (comma separated, e.g. Physics, Maths)" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
            <div>
              <div className="text-xs font-medium mb-2">Allocate to institutes</div>
              <div className="space-y-1.5 max-h-40 overflow-y-auto">
                {institutes.map((i) => (
                  <label key={i.id} className="flex items-center gap-2 text-xs">
                    <input type="checkbox" checked={selectedInsts.includes(i.id)} onChange={() => toggleInst(i.id)} />
                    <span>
                      {i.name} — {i.location}
                    </span>
                  </label>
                ))}
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowAdd(false)} className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold">
                Cancel
              </button>
              <button type="submit" disabled={saving} className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white disabled:opacity-60">
                {saving ? 'Saving...' : 'Save Teacher'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
