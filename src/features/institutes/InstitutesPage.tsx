import React, { useState } from 'react';
import { Plus, X } from 'lucide-react';
import type { Institute } from '../../types/erp';
import { apiRequest } from '../../services/api';

interface InstitutesPageProps {
  institutes: Institute[];
  onRefresh: () => void;
  onNotify: (msg: string) => void;
}

export function InstitutesPage({ institutes, onRefresh, onNotify }: InstitutesPageProps) {
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [location, setLocation] = useState('');
  const [address, setAddress] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      await apiRequest('/api/institutes', {
        method: 'POST',
        body: JSON.stringify({ code, name, location, address, contact_phone: phone, email }),
      });
      setOpen(false);
      setCode(''); setName(''); setLocation(''); setAddress(''); setPhone(''); setEmail('');
      onNotify('New institute added to database.');
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create institute.');
    } finally {
      setSaving(false);
    }
  };

  const toggleActive = async (inst: Institute) => {
    await apiRequest(`/api/institutes/${inst.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ is_active: !inst.is_active }),
    });
    onNotify(`${inst.name} marked ${!inst.is_active ? 'active' : 'inactive'}.`);
    onRefresh();
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-white">Institute Management</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Institutes are stored dynamically in PostgreSQL. Add new campuses anytime without code changes.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 transition self-start"
        >
          <Plus className="h-4 w-4" />
          Add Institute
        </button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
        {institutes.map((inst) => (
          <div
            key={inst.id}
            className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 flex flex-col justify-between gap-4"
          >
            <div>
              <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                <span className="font-mono font-medium">{inst.code}</span>
                <span className={inst.is_active ? 'text-emerald-600 dark:text-emerald-400 font-medium' : 'text-amber-600 dark:text-amber-400 font-medium'}>
                  {inst.is_active ? 'Active' : 'Inactive'}
                </span>
              </div>
              <h2 className="mt-2 font-display text-lg font-semibold text-slate-900 dark:text-white">{inst.name}</h2>
              <p className="text-sm text-slate-600 dark:text-slate-300">{inst.location}</p>
              {inst.address && <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">{inst.address}</p>}
              <div className="mt-3 space-y-1 text-xs text-slate-500 dark:text-slate-400 font-mono">
                {inst.contact_phone && <div>{inst.contact_phone}</div>}
                {inst.email && <div className="font-sans">{inst.email}</div>}
                <div>Admission prefix: {inst.admission_prefix} · Receipt prefix: {inst.receipt_prefix}</div>
              </div>
            </div>
            <div className="flex items-center justify-between border-t border-slate-100 dark:border-slate-800 pt-3">
              <span className="text-xs text-slate-500">AY {inst.academic_year}</span>
              <button
                type="button"
                onClick={() => toggleActive(inst)}
                className="text-xs font-semibold text-slate-700 dark:text-slate-200 hover:text-blue-600 dark:hover:text-blue-400"
              >
                {inst.is_active ? 'Deactivate' : 'Activate'}
              </button>
            </div>
          </div>
        ))}
      </div>

      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
          <form onSubmit={handleCreate} className="w-full max-w-lg rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">Add New Institute</h2>
              <button type="button" onClick={() => setOpen(false)} className="text-slate-400 hover:text-slate-700 dark:hover:text-white">
                <X className="h-5 w-5" />
              </button>
            </div>
            {error && <div className="text-xs text-rose-600 dark:text-rose-400">{error}</div>}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">Institute code *</label>
                <input required value={code} onChange={(e) => setCode(e.target.value)} placeholder="e.g. VDA-PN" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm outline-none focus:border-blue-500" />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">Location *</label>
                <input required value={location} onChange={(e) => setLocation(e.target.value)} placeholder="Town / Branch" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm outline-none focus:border-blue-500" />
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">Full institute name *</label>
              <input required value={name} onChange={(e) => setName(e.target.value)} placeholder="Institute name" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm outline-none focus:border-blue-500" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">Address</label>
              <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Street address" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm outline-none focus:border-blue-500" />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">Phone</label>
                <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+91 98..." className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm outline-none focus:border-blue-500" />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">Email</label>
                <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="branch@domain.edu" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm outline-none focus:border-blue-500" />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setOpen(false)} className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold">Cancel</button>
              <button type="submit" disabled={saving} className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-60">
                {saving ? 'Saving...' : 'Save Institute'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
