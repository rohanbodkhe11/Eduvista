import React, { useEffect, useState } from 'react';
import { Plus, ExternalLink, X, FileText, Video, FolderOpen, ClipboardList } from 'lucide-react';
import type { AppRole, Assignment, AssignmentSubmission, Course, Institute, StudyMaterial, Subject } from '../../types/erp';
import { apiRequest } from '../../services/api';
import { formatBytes, formatDate } from '../../utils/format';
import { EmptyState } from '../../components/ui/EmptyState';

interface LmsPageProps {
  role: AppRole;
  institutes: Institute[];
  selectedInstituteId: string;
  courses: Course[];
  subjects: Subject[];
  onNotify: (msg: string) => void;
}

export function LmsPage({ role, institutes, selectedInstituteId, courses, subjects, onNotify }: LmsPageProps) {
  const [tab, setTab] = useState<'materials' | 'assignments'>('materials');
  const [materials, setMaterials] = useState<StudyMaterial[]>([]);
  const [assignments, setAssignments] = useState<Assignment[]>([]);
  const [submissions, setSubmissions] = useState<AssignmentSubmission[]>([]);
  const [loading, setLoading] = useState(true);
  const [showUpload, setShowUpload] = useState(false);
  const [showCreateAssignment, setShowCreateAssignment] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [title, setTitle] = useState('');
  const [desc, setDesc] = useState('');
  const [courseId, setCourseId] = useState('');
  const [subjectId, setSubjectId] = useState('');
  const [matType, setMatType] = useState<'pdf' | 'youtube' | 'external_link'>('pdf');
  const [externalUrl, setExternalUrl] = useState('');
  const [shareInsts, setShareInsts] = useState<string[]>([]);

  const [aTitle, setATitle] = useState('');
  const [aDesc, setADesc] = useState('');
  const [aMarks, setAMarks] = useState(20);
  const [aDue, setADue] = useState('');

  const [submittingAsgn, setSubmittingAsgn] = useState<string | null>(null);
  const [asgnResponse, setAsgnResponse] = useState('');

  const isStaff = role === 'superadmin' || role === 'owner' || role === 'teacher';

  const load = async () => {
    setLoading(true);
    try {
      const [mRes, aRes] = await Promise.all([
        apiRequest<{ items: StudyMaterial[] }>(`/api/materials?instituteId=${selectedInstituteId}`),
        apiRequest<{ items: Assignment[]; submissions: AssignmentSubmission[] }>('/api/assignments'),
      ]);
      setMaterials(mRes.items);
      setAssignments(aRes.items);
      setSubmissions(aRes.submissions);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [selectedInstituteId]);

  useEffect(() => {
    if (!courseId && courses[0]) setCourseId(courses[0].id);
    if (!subjectId && subjects[0]) setSubjectId(subjects[0].id);
    if (shareInsts.length === 0 && institutes.length > 0) setShareInsts(institutes.map((i) => i.id));
  }, [courses, subjects, institutes, courseId, subjectId, shareInsts.length]);

  const handleUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiRequest('/api/materials', {
        method: 'POST',
        body: JSON.stringify({
          title,
          description: desc,
          course_id: courseId || courses[0]?.id,
          subject_id: subjectId || subjects[0]?.id,
          material_type: matType,
          external_url: matType === 'pdf' ? undefined : externalUrl,
          institute_ids: shareInsts,
        }),
      });
      setShowUpload(false);
      setTitle('');
      setDesc('');
      setExternalUrl('');
      onNotify('Study material stored once and shared across selected institutes.');
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to publish material.');
    }
  };

  const handleCreateAssignment = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiRequest('/api/assignments', {
        method: 'POST',
        body: JSON.stringify({
          institute_id: selectedInstituteId !== 'all' ? selectedInstituteId : null,
          course_id: courseId || courses[0]?.id || null,
          subject_id: subjectId || subjects[0]?.id,
          title: aTitle,
          description: aDesc,
          max_marks: Number(aMarks || 10),
          due_at: new Date(aDue).toISOString(),
        }),
      });
      setShowCreateAssignment(false);
      setATitle('');
      setADesc('');
      setADue('');
      onNotify('Assignment published.');
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create assignment.');
    }
  };

  const handleSubmitAssignment = async (id: string) => {
    if (!asgnResponse.trim()) return;
    await apiRequest(`/api/assignments/${id}/submit`, {
      method: 'POST',
      body: JSON.stringify({ text_response: asgnResponse }),
    });
    setSubmittingAsgn(null);
    setAsgnResponse('');
    onNotify('Assignment response submitted.');
    load();
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-white">Study Materials & LMS</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Zero duplicate uploads — files live in Supabase Storage with metadata and sharing rules in PostgreSQL.
          </p>
        </div>
        {isStaff && (
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => { setError(null); setShowCreateAssignment(true); }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <Plus className="h-3.5 w-3.5" /> Create Assignment
            </button>
            <button
              type="button"
              onClick={() => { setError(null); setShowUpload(true); }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500"
            >
              <Plus className="h-4 w-4" /> Share Material
            </button>
          </div>
        )}
      </div>

      <div className="inline-flex p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
        <button
          type="button"
          onClick={() => setTab('materials')}
          className={`px-4 py-1.5 text-xs font-semibold rounded-md transition ${tab === 'materials' ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs' : 'text-slate-600 dark:text-slate-300'}`}
        >
          Study Resources ({materials.length})
        </button>
        <button
          type="button"
          onClick={() => setTab('assignments')}
          className={`px-4 py-1.5 text-xs font-semibold rounded-md transition ${tab === 'assignments' ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs' : 'text-slate-600 dark:text-slate-300'}`}
        >
          Assignments ({assignments.length})
        </button>
      </div>

      {loading ? (
        <div className="h-40 animate-pulse rounded-xl bg-slate-200 dark:bg-slate-800" />
      ) : tab === 'materials' ? (
        materials.length === 0 ? (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
            <EmptyState
              icon={FolderOpen}
              title="No study materials uploaded"
              description="Upload PDF notes or share external lecture links once and distribute them across selected institutes."
              actionLabel={isStaff ? 'Upload Material' : undefined}
              onAction={isStaff ? () => setShowUpload(true) : undefined}
            />
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {materials.map((m) => {
              const sub = subjects.find((s) => s.id === m.subject_id)?.name || 'Subject';
              const crs = courses.find((c) => c.id === m.course_id)?.code || 'Course';
              return (
                <div key={m.id} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 flex flex-col justify-between gap-4">
                  <div>
                    <div className="flex items-center justify-between text-xs text-slate-500">
                      <span>{crs} · {sub}</span>
                      <span className="uppercase font-mono">{m.material_type}</span>
                    </div>
                    <h2 className="mt-2 font-display text-base font-semibold text-slate-900 dark:text-white flex items-start gap-2">
                      {m.material_type === 'youtube' || m.material_type === 'video' ? (
                        <Video className="h-4 w-4 text-blue-600 shrink-0 mt-1" />
                      ) : (
                        <FileText className="h-4 w-4 text-blue-600 shrink-0 mt-1" />
                      )}
                      <span>{m.title}</span>
                    </h2>
                    {m.description && <p className="mt-2 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">{m.description}</p>}
                  </div>
                  <div className="border-t border-slate-100 dark:border-slate-800 pt-3 flex items-center justify-between text-xs">
                    <span className="text-slate-500 tabular-nums">
                      {m.storage_path ? formatBytes(m.size_bytes) : 'External link'} · Shared to {m.institute_ids.length} campus{m.institute_ids.length === 1 ? '' : 'es'}
                    </span>
                    {m.external_url ? (
                      <a href={m.external_url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-semibold text-blue-600 hover:underline">
                        Open <ExternalLink className="h-3 w-3" />
                      </a>
                    ) : (
                      <span className="font-mono text-[11px] text-slate-400">Storage ref</span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )
      ) : assignments.length === 0 ? (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <EmptyState
            icon={ClipboardList}
            title="No assignments published yet"
            description="Create homework assignments with due dates and track student submissions in PostgreSQL."
            actionLabel={isStaff ? 'Create Assignment' : undefined}
            onAction={isStaff ? () => setShowCreateAssignment(true) : undefined}
          />
        </div>
      ) : (
        <div className="space-y-4">
          {assignments.map((a) => {
            const sub = submissions.find((s) => s.assignment_id === a.id);
            return (
              <div key={a.id} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                  <div>
                    <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">{a.title}</h2>
                    <div className="text-xs text-slate-500">
                      Due {formatDate(a.due_at)} · {a.max_marks} marks · By {a.created_by}
                    </div>
                  </div>
                  {role === 'student' && (
                    sub ? (
                      <span className="text-xs font-semibold text-emerald-600">Submitted</span>
                    ) : (
                      <button type="button" onClick={() => setSubmittingAsgn(a.id)} className="rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-500 self-start">
                        Submit Work
                      </button>
                    )
                  )}
                </div>
                <p className="text-sm text-slate-600 dark:text-slate-300">{a.description}</p>
                {submittingAsgn === a.id && (
                  <div className="pt-2 space-y-2 border-t border-slate-100 dark:border-slate-800">
                    <textarea
                      rows={3}
                      value={asgnResponse}
                      onChange={(e) => setAsgnResponse(e.target.value)}
                      placeholder="Type your solution or paste submission notes..."
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm"
                    />
                    <div className="flex justify-end gap-2">
                      <button type="button" onClick={() => setSubmittingAsgn(null)} className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs">Cancel</button>
                      <button type="button" onClick={() => handleSubmitAssignment(a.id)} className="rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white">Submit</button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {showUpload && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs overflow-y-auto">
          <form onSubmit={handleUpload} className="w-full max-w-lg rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-6 shadow-2xl space-y-4 my-auto">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-semibold">Upload & Share Resource</h2>
              <button type="button" onClick={() => setShowUpload(false)}><X className="h-5 w-5 text-slate-400" /></button>
            </div>
            {error && <div className="text-xs text-rose-600">{error}</div>}
            <input required value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Material title" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
            <textarea rows={2} value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="Short description" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <select value={courseId} onChange={(e) => setCourseId(e.target.value)} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm">
                {courses.map((c) => <option key={c.id} value={c.id}>{c.code}</option>)}
              </select>
              <select required value={subjectId} onChange={(e) => setSubjectId(e.target.value)} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm">
                {subjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
              <select value={matType} onChange={(e) => setMatType(e.target.value as 'pdf' | 'youtube' | 'external_link')} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm">
                <option value="pdf">PDF Notes (Storage)</option>
                <option value="youtube">YouTube Link</option>
                <option value="external_link">External Link</option>
              </select>
            </div>
            {matType !== 'pdf' && (
              <input required type="url" value={externalUrl} onChange={(e) => setExternalUrl(e.target.value)} placeholder="https://..." className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
            )}
            <div>
              <div className="text-xs font-medium mb-1.5">Share with institutes (uploaded once)</div>
              <div className="flex flex-wrap gap-3">
                {institutes.map((i) => (
                  <label key={i.id} className="flex items-center gap-1.5 text-xs">
                    <input
                      type="checkbox"
                      checked={shareInsts.includes(i.id)}
                      onChange={() => setShareInsts((prev) => prev.includes(i.id) ? prev.filter((x) => x !== i.id) : [...prev, i.id])}
                    />
                    {i.name}
                  </label>
                ))}
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowUpload(false)} className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold">Cancel</button>
              <button type="submit" className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white">Publish Resource</button>
            </div>
          </form>
        </div>
      )}

      {showCreateAssignment && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs overflow-y-auto">
          <form onSubmit={handleCreateAssignment} className="w-full max-w-lg rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-6 shadow-2xl space-y-4 my-auto">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-semibold">Create Assignment</h2>
              <button type="button" onClick={() => setShowCreateAssignment(false)}><X className="h-5 w-5 text-slate-400" /></button>
            </div>
            {error && <div className="text-xs text-rose-600">{error}</div>}
            <input required value={aTitle} onChange={(e) => setATitle(e.target.value)} placeholder="Assignment title" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
            <textarea required rows={3} value={aDesc} onChange={(e) => setADesc(e.target.value)} placeholder="Instructions & questions..." className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <select required value={subjectId} onChange={(e) => setSubjectId(e.target.value)} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm">
                {subjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
              <input required type="number" min={1} value={aMarks} onChange={(e) => setAMarks(Number(e.target.value))} placeholder="Max marks" className="rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm tabular-nums" />
              <input required type="date" value={aDue} onChange={(e) => setADue(e.target.value)} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowCreateAssignment(false)} className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold">Cancel</button>
              <button type="submit" className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white">Publish Assignment</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
