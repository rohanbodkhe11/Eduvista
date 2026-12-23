import React, { useEffect, useState } from 'react';
import { MessageSquare, Check, ClipboardCheck, Printer } from 'lucide-react';
import type { AppRole, AttendanceSession, AttendanceStatus, Batch, Institute, Student } from '../../types/erp';
import { apiRequest } from '../../services/api';
import { queryCache } from '../../services/queryCache';
import { buildWhatsAppLink, formatDate } from '../../utils/format';
import { EmptyState } from '../../components/ui/EmptyState';
import { EduVistaDocumentFooter, EduVistaDocumentHeader } from '../../components/brand/EduVistaBrand';

interface AttendancePageProps {
  role: AppRole;
  institutes: Institute[];
  selectedInstituteId: string;
  batches: Batch[];
  onNotify: (msg: string) => void;
}

export function AttendancePage({ role, institutes, selectedInstituteId, batches, onNotify }: AttendancePageProps) {
  const [sessions, setSessions] = useState<AttendanceSession[]>([]);
  const [batchId, setBatchId] = useState('');
  const [sessionDate, setSessionDate] = useState(new Date().toISOString().slice(0, 10));
  const [students, setStudents] = useState<Student[]>([]);
  const [marks, setMarks] = useState<Record<string, AttendanceStatus>>({});
  const [saving, setSaving] = useState(false);

  const canMark = role === 'superadmin' || role === 'owner' || role === 'teacher';

  useEffect(() => {
    if (!batchId && batches[0]) setBatchId(batches[0].id);
  }, [batches, batchId]);

  const loadSessions = React.useCallback(async (force = false) => {
    const cacheKey = `attendance:sessions:${selectedInstituteId}`;
    const hit = queryCache.get<{ items: AttendanceSession[] }>(cacheKey);
    if (hit) {
      setSessions(hit.data.items);
      if (!force && Date.now() - hit.updatedAt < 25_000) return;
    }
    const res = await apiRequest<{ items: AttendanceSession[] }>(`/api/attendance?instituteId=${selectedInstituteId}`);
    queryCache.set(cacheKey, res);
    setSessions(res.items);
  }, [selectedInstituteId]);

  useEffect(() => {
    const controller = new AbortController();
    const cacheKey = `attendance:sessions:${selectedInstituteId}`;
    const hit = queryCache.get<{ items: AttendanceSession[] }>(cacheKey);
    if (hit) {
      setSessions(hit.data.items);
      if (Date.now() - hit.updatedAt < 25_000) return;
    }
    apiRequest<{ items: AttendanceSession[] }>(`/api/attendance?instituteId=${selectedInstituteId}`, { signal: controller.signal })
      .then((res) => {
        if (controller.signal.aborted) return;
        queryCache.set(cacheKey, res);
        setSessions(res.items);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [selectedInstituteId]);

  useEffect(() => {
    if (!canMark || !batchId) {
      setStudents([]);
      return;
    }
    const controller = new AbortController();
    const applyList = (items: Student[]) => {
      const targetBatch = batches.find((b) => b.id === batchId);
      const list = targetBatch ? items.filter((s) => s.batch_id === targetBatch.id) : items;
      setStudents(list);
      const init: Record<string, AttendanceStatus> = {};
      list.forEach((s) => { init[s.id] = 'present'; });
      setMarks(init);
    };
    const cacheKey = `attendance:students:${selectedInstituteId}`;
    const hit = queryCache.get<{ items: Student[] }>(cacheKey);
    if (hit) {
      applyList(hit.data.items);
      if (Date.now() - hit.updatedAt < 25_000) return;
    }
    apiRequest<{ items: Student[] }>(`/api/students?instituteId=${selectedInstituteId}&limit=50`, { signal: controller.signal })
      .then((res) => {
        if (controller.signal.aborted) return;
        queryCache.set(cacheKey, res);
        applyList(res.items);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [batchId, selectedInstituteId, canMark, batches]);

  const handleSave = async () => {
    const b = batches.find((x) => x.id === batchId);
    if (!b || students.length === 0) return;
    setSaving(true);
    try {
      await apiRequest('/api/attendance', {
        method: 'POST',
        body: JSON.stringify({
          institute_id: b.institute_id,
          course_id: b.course_id,
          batch_id: b.id,
          session_date: sessionDate,
          slot_label: 'Morning',
          records: students.map((s) => ({ student_id: s.id, status: marks[s.id] || 'present' })),
        }),
      });
      onNotify(`Attendance saved for ${students.length} students (${formatDate(sessionDate)}).`);
      queryCache.invalidate('attendance:sessions:');
      void loadSessions(true);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to save attendance.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <EduVistaDocumentHeader
        printOnly
        documentTitle="Attendance Register Report"
        instituteName={selectedInstituteId === 'all' ? 'All Configured Institutes' : institutes.find((i) => i.id === selectedInstituteId)?.name}
        instituteLocation={selectedInstituteId === 'all' ? undefined : institutes.find((i) => i.id === selectedInstituteId)?.location}
      />
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-white">Attendance Management</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Institute-specific attendance tracking with duplicate-session protection and WhatsApp parent alerts.
          </p>
        </div>
        <button
          type="button"
          onClick={() => window.print()}
          disabled={sessions.length === 0}
          className="no-print inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-semibold self-start disabled:opacity-40"
        >
          <Printer className="h-3.5 w-3.5" /> Print Attendance
        </button>
      </div>

      {canMark && (
        <div className="no-print rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
          {batches.length === 0 ? (
            <EmptyState
              compact
              icon={ClipboardCheck}
              title="No batches available yet"
              description="Create a batch under Courses & Batches and admit students before marking attendance."
            />
          ) : (
            <>
              <div className="flex flex-col sm:flex-row gap-3">
                <select value={batchId} onChange={(e) => setBatchId(e.target.value)} className="flex-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm">
                  {batches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name} — {institutes.find((i) => i.id === b.institute_id)?.name}
                    </option>
                  ))}
                </select>
                <input type="date" value={sessionDate} onChange={(e) => setSessionDate(e.target.value)} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
                <button type="button" onClick={handleSave} disabled={saving || students.length === 0} className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-5 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50 whitespace-nowrap">
                  <Check className="h-4 w-4" />
                  {saving ? 'Saving...' : 'Save Attendance'}
                </button>
              </div>

              {students.length === 0 ? (
                <div className="py-6 text-center text-xs text-slate-500">No students are enrolled in the selected batch yet.</div>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {students.map((s) => (
                    <div key={s.id} className="py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                      <div>
                        <div className="text-sm font-medium text-slate-900 dark:text-white">{s.full_name}</div>
                        <div className="font-mono text-xs text-slate-500">{s.admission_number}</div>
                      </div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <div className="inline-flex p-0.5 rounded-lg bg-slate-100 dark:bg-slate-800">
                          {(['present', 'absent', 'late'] as AttendanceStatus[]).map((st) => (
                            <button
                              key={st}
                              type="button"
                              onClick={() => setMarks((m) => ({ ...m, [s.id]: st }))}
                              className={`px-3 py-1 text-xs font-semibold rounded-md capitalize transition ${
                                marks[s.id] === st
                                  ? st === 'present'
                                    ? 'bg-emerald-600 text-white'
                                    : st === 'absent'
                                    ? 'bg-rose-600 text-white'
                                    : 'bg-amber-600 text-white'
                                  : 'text-slate-600 dark:text-slate-300'
                              }`}
                            >
                              {st}
                            </button>
                          ))}
                        </div>
                        {marks[s.id] === 'absent' && s.guardian.phone && (
                          <a
                            href={buildWhatsAppLink(
                              s.guardian.phone,
                              `Dear Parent, ${s.full_name} was marked absent on ${formatDate(sessionDate)}. Please contact the institute office.`
                            )}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 dark:text-emerald-400 hover:underline"
                          >
                            <MessageSquare className="h-3.5 w-3.5" />
                            Notify Parent
                          </a>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      )}

      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <h2 className="font-display text-base font-semibold">Recent Attendance Sessions</h2>
        </div>
        {sessions.length === 0 ? (
          <EmptyState
            compact
            icon={ClipboardCheck}
            title="No attendance recorded yet"
            description="Completed daily sessions will appear here with present, absent, and late counts."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 dark:bg-slate-800/50 text-xs font-medium text-slate-500 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="px-5 py-3">Date</th>
                  <th className="px-5 py-3">Batch</th>
                  <th className="px-5 py-3">Marked By</th>
                  <th className="px-5 py-3 text-right">Present</th>
                  <th className="px-5 py-3 text-right">Absent</th>
                  <th className="px-5 py-3 text-right">Late</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {sessions.map((sess) => {
                  const p = sess.records.filter((r) => r.status === 'present').length;
                  const a = sess.records.filter((r) => r.status === 'absent').length;
                  const l = sess.records.filter((r) => r.status === 'late').length;
                  return (
                    <tr key={sess.id}>
                      <td className="px-5 py-3 font-mono text-xs tabular-nums whitespace-nowrap">{formatDate(sess.session_date)}</td>
                      <td className="px-5 py-3 font-medium whitespace-nowrap">{batches.find((b) => b.id === sess.batch_id)?.name || sess.batch_id}</td>
                      <td className="px-5 py-3 text-xs text-slate-500 whitespace-nowrap">{sess.marked_by}</td>
                      <td className="px-5 py-3 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400">{p}</td>
                      <td className="px-5 py-3 text-right font-mono tabular-nums text-rose-700 dark:text-rose-400">{a}</td>
                      <td className="px-5 py-3 text-right font-mono tabular-nums text-amber-700 dark:text-amber-400">{l}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <EduVistaDocumentFooter printOnly />
    </div>
  );
}
