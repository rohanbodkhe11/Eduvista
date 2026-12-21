import React, { useEffect, useState } from 'react';
import { Plus, Download, MessageSquare, X, Search, GraduationCap, Printer } from 'lucide-react';
import type { AppRole, Batch, Course, Institute, Student } from '../../types/erp';
import { apiRequest } from '../../services/api';
import { buildWhatsAppLink, downloadCsv, formatDate } from '../../utils/format';
import { EmptyState } from '../../components/ui/EmptyState';
import { EduVistaDocumentFooter, EduVistaDocumentHeader } from '../../components/brand/EduVistaBrand';

interface StudentsPageProps {
  role: AppRole;
  institutes: Institute[];
  selectedInstituteId: string;
  courses: Course[];
  batches: Batch[];
  onNotify: (msg: string) => void;
  globalSearch: string;
}

export function StudentsPage({ role, institutes, selectedInstituteId, courses, batches, onNotify, globalSearch }: StudentsPageProps) {
  const [students, setStudents] = useState<Student[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [courseFilter, setCourseFilter] = useState('all');
  const [loading, setLoading] = useState(true);
  const [showAdd, setShowAdd] = useState(false);
  const [profile, setProfile] = useState<Student | null>(null);

  // Admission form
  const [formInst, setFormInst] = useState('');
  const [formCourse, setFormCourse] = useState('');
  const [formBatch, setFormBatch] = useState('');
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [guardianName, setGuardianName] = useState('');
  const [guardianPhone, setGuardianPhone] = useState('');
  const [totalFee, setTotalFee] = useState(0);
  const [discount, setDiscount] = useState(0);
  const [saving, setSaving] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const q = encodeURIComponent(search || globalSearch);
      const res = await apiRequest<{ items: Student[]; total: number }>(
        `/api/students?instituteId=${selectedInstituteId}&courseId=${courseFilter}&search=${q}&page=${page}&limit=10`
      );
      setStudents(res.items);
      setTotal(res.total);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [selectedInstituteId, courseFilter, search, globalSearch, page]);

  useEffect(() => {
    if (!formInst && institutes[0]) setFormInst(institutes[0].id);
    if (!formCourse && courses[0]) {
      setFormCourse(courses[0].id);
      setTotalFee(Number(courses[0].default_fee || 0));
    }
  }, [institutes, courses, formInst, formCourse]);

  useEffect(() => {
    const first = batches.find((b) => b.institute_id === formInst && b.course_id === formCourse) || batches.find((b) => b.institute_id === formInst) || batches[0];
    if (first) setFormBatch(first.id);
  }, [formInst, formCourse, batches]);

  const handleAdmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiRequest('/api/students', {
        method: 'POST',
        body: JSON.stringify({
          institute_id: formInst || institutes[0]?.id,
          course_id: formCourse || courses[0]?.id,
          batch_id: formBatch || batches[0]?.id,
          full_name: fullName,
          phone,
          guardian_name: guardianName,
          guardian_relationship: 'Father',
          guardian_phone: guardianPhone || phone,
          total_fee: Number(totalFee),
          discount_amount: Number(discount),
          scholarship_amount: 0,
        }),
      });
      setShowAdd(false);
      setFullName(''); setPhone(''); setGuardianName(''); setGuardianPhone('');
      onNotify('Student admitted and fee account provisioned.');
      load();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Admission failed.');
    } finally {
      setSaving(false);
    }
  };

  const instName = (id: string) => institutes.find((i) => i.id === id)?.name || id;
  const courseCode = (id: string) => courses.find((c) => c.id === id)?.code || id;
  const batchName = (id: string) => batches.find((b) => b.id === id)?.name || id;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-white">Admissions & Students</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Paginated institute-isolated student registry · {total} matching record{total === 1 ? '' : 's'}
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() =>
              downloadCsv(
                'eduvista_students_export.csv',
                students.map((s) => ({
                  AdmissionNo: s.admission_number,
                  Name: s.full_name,
                  Institute: instName(s.institute_id),
                  Course: courseCode(s.course_id),
                  Batch: batchName(s.batch_id),
                  Guardian: s.guardian.full_name,
                  Phone: s.phone,
                  Status: s.status,
                }))
              )
            }
            disabled={students.length === 0}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40"
          >
            <Download className="h-3.5 w-3.5" />
            Export CSV
          </button>
          {(role === 'superadmin' || role === 'owner') && (
            <button
              type="button"
              onClick={() => setShowAdd(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500"
            >
              <Plus className="h-4 w-4" />
              New Admission
            </button>
          )}
        </div>
      </div>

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
      </div>

      {/* Table / Mobile Cards */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 dark:bg-slate-800/50 text-xs font-medium text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="px-4 py-3">Admission No</th>
                <th className="px-4 py-3">Student</th>
                <th className="px-4 py-3">Institute</th>
                <th className="px-4 py-3">Course / Batch</th>
                <th className="px-4 py-3">Guardian</th>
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
                      description="Register your first admission to automatically provision their enrollment and fee ledger account."
                      actionLabel={role === 'superadmin' || role === 'owner' ? 'Add Student' : undefined}
                      onAction={role === 'superadmin' || role === 'owner' ? () => setShowAdd(true) : undefined}
                    />
                  </td>
                </tr>
              ) : (
                students.map((s) => (
                  <tr key={s.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="px-4 py-3 font-mono text-xs text-slate-600 dark:text-slate-300 tabular-nums">{s.admission_number}</td>
                    <td className="px-4 py-3 font-medium text-slate-900 dark:text-white">{s.full_name}</td>
                    <td className="px-4 py-3 text-xs text-slate-600 dark:text-slate-300">{instName(s.institute_id)}</td>
                    <td className="px-4 py-3 text-xs text-slate-600 dark:text-slate-300">
                      {courseCode(s.course_id)} · {batchName(s.batch_id)}
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600 dark:text-slate-300">
                      {s.guardian.full_name} · <span className="font-mono">{s.guardian.phone}</span>
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap space-x-2">
                      <button
                        type="button"
                        onClick={() => setProfile(s)}
                        className="text-xs font-semibold text-blue-600 dark:text-blue-400 hover:underline"
                      >
                        Profile
                      </button>
                      <a
                        href={buildWhatsAppLink(s.guardian.phone, `Hello ${s.guardian.full_name}, regarding ${s.full_name} (${s.admission_number}) at ${instName(s.institute_id)}.`)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 dark:text-emerald-400 hover:underline"
                      >
                        <MessageSquare className="h-3.5 w-3.5" />
                        WhatsApp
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

      {/* Admission Modal */}
      {showAdd && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs overflow-y-auto">
          <form onSubmit={handleAdmit} className="w-full max-w-xl rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-6 shadow-2xl space-y-4 my-auto">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">New Student Admission</h2>
              <button type="button" onClick={() => setShowAdd(false)}><X className="h-5 w-5 text-slate-400" /></button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium mb-1">Institute *</label>
                <select value={formInst} onChange={(e) => setFormInst(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm">
                  {institutes.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Course *</label>
                <select value={formCourse} onChange={(e) => { setFormCourse(e.target.value); const c = courses.find((x) => x.id === e.target.value); if (c) setTotalFee(c.default_fee); }} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm">
                  {courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Batch *</label>
                <select value={formBatch} onChange={(e) => setFormBatch(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm">
                  {batches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Student full name *</label>
                <input required value={fullName} onChange={(e) => setFullName(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Student phone *</label>
                <input required value={phone} onChange={(e) => setPhone(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Guardian name *</label>
                <input required value={guardianName} onChange={(e) => setGuardianName(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Guardian mobile *</label>
                <input required value={guardianPhone} onChange={(e) => setGuardianPhone(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-medium mb-1">Course Fee (₹)</label>
                  <input type="number" value={totalFee} onChange={(e) => setTotalFee(Number(e.target.value))} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm tabular-nums" />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">Discount (₹)</label>
                  <input type="number" value={discount} onChange={(e) => setDiscount(Number(e.target.value))} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm tabular-nums" />
                </div>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setShowAdd(false)} className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold">Cancel</button>
              <button type="submit" disabled={saving} className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500">
                {saving ? 'Admitting...' : 'Confirm Admission'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Profile / Admission Confirmation Drawer */}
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
                <div className="font-mono text-xs text-slate-500">{profile.admission_number}</div>
                <h2 className="font-display text-xl font-bold text-[#101B3D] dark:text-white">{profile.full_name}</h2>
                <p className="text-xs text-slate-500">{instName(profile.institute_id)}</p>
              </div>
              <button type="button" onClick={() => setProfile(null)} className="no-print"><X className="h-5 w-5 text-slate-400" /></button>
            </div>
            <div className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
              <div className="py-2 flex justify-between"><span className="text-slate-500">Course</span><span className="font-medium">{courseCode(profile.course_id)}</span></div>
              <div className="py-2 flex justify-between"><span className="text-slate-500">Batch</span><span className="font-medium">{batchName(profile.batch_id)}</span></div>
              <div className="py-2 flex justify-between"><span className="text-slate-500">Guardian</span><span className="font-medium">{profile.guardian.full_name}</span></div>
              <div className="py-2 flex justify-between"><span className="text-slate-500">Guardian Phone</span><span className="font-mono">{profile.guardian.phone}</span></div>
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
    </div>
  );
}
