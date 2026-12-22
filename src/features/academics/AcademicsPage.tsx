import React, { useEffect, useState } from 'react';
import { Plus, X, BookOpen, Layers, Trash2, Pencil, Sparkles, AlertCircle } from 'lucide-react';
import type { AppRole, Batch, Chapter, Course, Institute, Subject } from '../../types/erp';
import { apiRequest } from '../../services/api';
import { formatINR } from '../../utils/format';
import { EmptyState } from '../../components/ui/EmptyState';

interface AcademicsPageProps {
  role: AppRole;
  institutes: Institute[];
  courses: Course[];
  subjects: Subject[];
  chapters: Chapter[];
  batches: Batch[];
  onRefresh: () => void;
  onNotify: (msg: string) => void;
}

const STANDARD_CODES = ['MHT-CET-HSC', 'NEET', 'JEE', 'MHT-CET-HSC-NEET', 'MHT-CET-HSC-JEE'];

export function AcademicsPage({
  role,
  institutes,
  courses,
  subjects,
  chapters,
  batches,
  onRefresh,
  onNotify,
}: AcademicsPageProps) {
  const [selectedCourse, setSelectedCourse] = useState('');
  const [showBatchModal, setShowBatchModal] = useState(false);
  const [showSubjectModal, setShowSubjectModal] = useState(false);
  const [showCourseModal, setShowCourseModal] = useState(false);
  const [showChapterModal, setShowChapterModal] = useState(false);
  const [editingCourse, setEditingCourse] = useState<Course | null>(null);
  const [deletingCourse, setDeletingCourse] = useState<Course | null>(null);
  const [seeding, setSeeding] = useState(false);

  const [batchName, setBatchName] = useState('');
  const [batchInst, setBatchInst] = useState('');
  const [batchCourse, setBatchCourse] = useState('');
  const [schedule, setSchedule] = useState('Mon–Sat · 07:30 AM');
  const [capacity, setCapacity] = useState(60);

  const [subCode, setSubCode] = useState('');
  const [subName, setSubName] = useState('');
  const [subCourse, setSubCourse] = useState('');

  const [chSubjectId, setChSubjectId] = useState('');
  const [chName, setChName] = useState('');
  const [chWeightage, setChWeightage] = useState('');

  const [crsCode, setCrsCode] = useState('');
  const [crsName, setCrsName] = useState('');
  const [crsTarget, setCrsTarget] = useState('');
  const [crsDesc, setCrsDesc] = useState('');
  const [crsFee, setCrsFee] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const canManage = role === 'superadmin' || role === 'owner';
  const canAddChapters = canManage || role === 'teacher';

  useEffect(() => {
    if (!selectedCourse && courses[0]) setSelectedCourse(courses[0].id);
    if (selectedCourse && courses.length > 0 && !courses.some((c) => c.id === selectedCourse)) {
      setSelectedCourse(courses[0].id);
    }
    if (!batchInst && institutes[0]) setBatchInst(institutes[0].id);
    if (!batchCourse && courses[0]) setBatchCourse(courses[0].id);
    if (!subCourse && courses[0]) setSubCourse(courses[0].id);
  }, [courses, institutes, selectedCourse, batchInst, batchCourse, subCourse]);

  const effectiveCourse = selectedCourse || courses[0]?.id || '';
  const activeCourseObj = courses.find((c) => c.id === effectiveCourse) || null;
  const courseSubjects = subjects.filter((s) => !effectiveCourse || s.course_id === effectiveCourse || !s.course_id);
  const activeBatches = batches.filter((b) => !effectiveCourse || b.course_id === effectiveCourse);

  const existingCodes = new Set(courses.map((c) => c.code.toUpperCase()));
  const missingStandardCount = STANDARD_CODES.filter((code) => !existingCodes.has(code)).length;

  const openCreateCourse = () => {
    setError(null);
    setEditingCourse(null);
    setCrsCode('');
    setCrsName('');
    setCrsTarget('');
    setCrsDesc('');
    setCrsFee(0);
    setShowCourseModal(true);
  };

  const openEditCourse = (c: Course) => {
    setError(null);
    setEditingCourse(c);
    setCrsCode(c.code);
    setCrsName(c.name);
    setCrsTarget(c.exam_target || '');
    setCrsDesc(c.description || '');
    setCrsFee(Number(c.default_fee || 0));
    setShowCourseModal(true);
  };

  const handleSeedStandardCourses = async () => {
    setSeeding(true);
    setError(null);
    try {
      const res = await apiRequest<{ created: number; subjectsCreated: number }>('/api/academics/courses/seed-defaults', {
        method: 'POST',
      });
      onNotify(
        res.created > 0
          ? `Added ${res.created} standard course(s) and ${res.subjectsCreated} subject(s).`
          : 'All 5 standard courses are already available.'
      );
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load standard courses.');
    } finally {
      setSeeding(false);
    }
  };

  const handleSaveCourse = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      if (editingCourse) {
        await apiRequest(`/api/academics/courses/${editingCourse.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            code: crsCode,
            name: crsName,
            exam_target: crsTarget || crsCode,
            description: crsDesc || null,
            default_fee: Number(crsFee || 0),
          }),
        });
        onNotify('Course updated.');
      } else {
        await apiRequest('/api/academics/courses', {
          method: 'POST',
          body: JSON.stringify({
            code: crsCode,
            name: crsName,
            exam_target: crsTarget || crsCode,
            description: crsDesc || null,
            default_fee: Number(crsFee || 0),
          }),
        });
        onNotify('Course created and published to campus websites.');
      }
      setShowCourseModal(false);
      setEditingCourse(null);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save course.');
    }
  };

  const handleConfirmDeleteCourse = async () => {
    if (!deletingCourse) return;
    setError(null);
    try {
      await apiRequest(`/api/academics/courses/${deletingCourse.id}`, { method: 'DELETE' });
      onNotify(`Deleted course "${deletingCourse.name}".`);
      setDeletingCourse(null);
      if (selectedCourse === deletingCourse.id) setSelectedCourse('');
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete course.');
    }
  };

  const handleAddBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiRequest('/api/academics/batches', {
        method: 'POST',
        body: JSON.stringify({
          institute_id: batchInst || institutes[0]?.id,
          course_id: batchCourse || courses[0]?.id,
          name: batchName,
          schedule_summary: schedule,
          capacity: Number(capacity || 60),
        }),
      });
      setShowBatchModal(false);
      setBatchName('');
      onNotify('New batch created.');
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create batch.');
    }
  };

  const handleAddSubject = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiRequest('/api/academics/subjects', {
        method: 'POST',
        body: JSON.stringify({
          course_id: subCourse || courses[0]?.id || null,
          code: subCode,
          name: subName,
        }),
      });
      setShowSubjectModal(false);
      setSubCode('');
      setSubName('');
      onNotify('Subject added to shared syllabus.');
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create subject.');
    }
  };

  const handleDeleteSubject = async (id: string, name: string) => {
    try {
      await apiRequest(`/api/academics/subjects/${id}`, { method: 'DELETE' });
      onNotify(`Removed subject "${name}".`);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete subject.');
    }
  };

  const handleAddChapter = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiRequest('/api/academics/chapters', {
        method: 'POST',
        body: JSON.stringify({
          subject_id: chSubjectId,
          name: chName,
          weightage_marks: chWeightage ? Number(chWeightage) : undefined,
        }),
      });
      setShowChapterModal(false);
      setChName('');
      setChWeightage('');
      onNotify('Chapter added to subject syllabus.');
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to add chapter.');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-white">Courses & Batches</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Create, edit, or delete courses shared across all EduVista institutes and public campus websites.
          </p>
        </div>
        {canManage && (
          <div className="flex flex-wrap gap-2">
            {missingStandardCount > 0 && (
              <button
                type="button"
                disabled={seeding}
                onClick={handleSeedStandardCourses}
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 dark:border-amber-600/60 bg-amber-50 dark:bg-amber-900/20 px-3.5 py-2 text-xs font-semibold text-amber-800 dark:text-amber-200 hover:bg-amber-100 disabled:opacity-60"
              >
                <Sparkles className="h-3.5 w-3.5" />
                {seeding ? 'Adding...' : `Add ${missingStandardCount} Standard Course${missingStandardCount > 1 ? 's' : ''}`}
              </button>
            )}
            <button
              type="button"
              onClick={openCreateCourse}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <Plus className="h-3.5 w-3.5" /> Add Course
            </button>
            <button
              type="button"
              onClick={() => { setError(null); setSubCourse(effectiveCourse); setShowSubjectModal(true); }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <Plus className="h-3.5 w-3.5" /> Add Subject
            </button>
            <button
              type="button"
              onClick={() => { setError(null); setBatchCourse(effectiveCourse); setShowBatchModal(true); }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500"
            >
              <Plus className="h-4 w-4" /> Add Batch
            </button>
          </div>
        )}
      </div>

      {error && !showCourseModal && !deletingCourse && !showSubjectModal && !showBatchModal && !showChapterModal && (
        <div className="flex items-start gap-2 rounded-lg border border-rose-200 dark:border-rose-500/30 bg-rose-50 dark:bg-rose-500/10 p-3 text-xs text-rose-700 dark:text-rose-200">
          <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {/* Course Selector Tabs */}
      {courses.length === 0 ? (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <EmptyState
            icon={BookOpen}
            title="No courses created yet"
            description="Click 'Add 5 Standard Courses' above to create MHT-CET (PCMB) + HSC, NEET, JEE, MHT-CET + HSC + NEET, and MHT-CET + HSC + JEE — or create a custom course."
            actionLabel={canManage ? 'Add Standard Courses' : undefined}
            onAction={canManage ? handleSeedStandardCourses : undefined}
          />
        </div>
      ) : (
        <>
          <div className="flex items-center gap-1.5 p-1 bg-slate-100 dark:bg-slate-800/70 rounded-lg overflow-x-auto">
            {courses.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => setSelectedCourse(c.id)}
                className={`px-3.5 py-2 text-xs font-semibold rounded-md transition whitespace-nowrap shrink-0 ${
                  effectiveCourse === c.id
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {c.name}
              </button>
            ))}
          </div>

          {/* Active Course Summary & Owner Edit/Delete Actions */}
          {activeCourseObj && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 flex flex-col sm:flex-row sm:items-start justify-between gap-4">
              <div className="min-w-0">
                <div className="text-xs font-medium text-slate-500">
                  <span className="font-mono">{activeCourseObj.code}</span>
                  <span aria-hidden="true"> · </span>
                  <span>{activeCourseObj.exam_target || 'Entrance Track'}</span>
                  <span aria-hidden="true"> · </span>
                  <span className="tabular-nums font-semibold text-slate-700 dark:text-slate-200">
                    Standard fee: {formatINR(activeCourseObj.default_fee || 0)}
                  </span>
                </div>
                <h2 className="mt-1 font-display text-lg font-bold text-slate-900 dark:text-white">{activeCourseObj.name}</h2>
                {activeCourseObj.description && (
                  <p className="mt-1.5 text-xs sm:text-sm text-slate-600 dark:text-slate-300 max-w-3xl leading-relaxed">
                    {activeCourseObj.description}
                  </p>
                )}
              </div>
              {canManage && (
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => openEditCourse(activeCourseObj)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
                  >
                    <Pencil className="h-3.5 w-3.5" /> Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => { setError(null); setDeletingCourse(activeCourseObj); }}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 dark:border-rose-500/40 px-3 py-1.5 text-xs font-semibold text-rose-600 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-500/10"
                  >
                    <Trash2 className="h-3.5 w-3.5" /> Delete
                  </button>
                </div>
              )}
            </div>
          )}
        </>
      )}

      {/* Subjects & Chapters */}
      {courseSubjects.length === 0 ? (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <EmptyState
            compact
            icon={BookOpen}
            title="No subjects linked to this course yet"
            description="Add subjects to organize LMS study materials, chapters, and AI quiz generation."
            actionLabel={canManage ? 'Add Subject' : undefined}
            onAction={canManage ? () => { setSubCourse(effectiveCourse); setShowSubjectModal(true); } : undefined}
          />
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {courseSubjects.map((sub) => {
            const chs = chapters.filter((ch) => ch.subject_id === sub.id);
            return (
              <div key={sub.id} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">{sub.name}</h2>
                    <span className="font-mono text-[11px] text-slate-400">{sub.code}</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {canAddChapters && (
                      <button
                        type="button"
                        onClick={() => { setError(null); setChSubjectId(sub.id); setShowChapterModal(true); }}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-[11px] font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
                      >
                        <Plus className="h-3 w-3" /> Chapter
                      </button>
                    )}
                    {canManage && (
                      <button
                        type="button"
                        onClick={() => handleDeleteSubject(sub.id, sub.name)}
                        title="Delete subject"
                        className="rounded-md p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/10"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
                {chs.length === 0 ? (
                  <p className="mt-3 text-xs text-slate-500">No chapters added yet for this subject.</p>
                ) : (
                  <ul className="mt-3 divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                    {chs.map((ch) => (
                      <li key={ch.id} className="py-2 flex items-center justify-between gap-2">
                        <span className="text-slate-700 dark:text-slate-200">
                          {ch.chapter_number}. {ch.name}
                        </span>
                        {ch.weightage_marks && (
                          <span className="font-mono text-slate-500 tabular-nums shrink-0">{ch.weightage_marks} marks</span>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Active Batches */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">Institute Batches</h2>
          <span className="text-xs text-slate-500 tabular-nums">
            Standard fee: {formatINR(activeCourseObj?.default_fee || 0)}
          </span>
        </div>
        {activeBatches.length === 0 ? (
          <EmptyState
            compact
            icon={Layers}
            title="No batches created for this course"
            description="Create campus batches before registering student admissions and marking attendance."
            actionLabel={canManage ? 'Add Batch' : undefined}
            onAction={canManage ? () => { setBatchCourse(effectiveCourse); setShowBatchModal(true); } : undefined}
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 dark:bg-slate-800/50 text-xs font-medium text-slate-500 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="px-5 py-3">Batch Name</th>
                  <th className="px-5 py-3">Institute</th>
                  <th className="px-5 py-3">Schedule</th>
                  <th className="px-5 py-3 text-right">Capacity</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {activeBatches.map((b) => (
                  <tr key={b.id}>
                    <td className="px-5 py-3 font-medium text-slate-900 dark:text-white whitespace-nowrap">{b.name}</td>
                    <td className="px-5 py-3 text-xs text-slate-600 dark:text-slate-300 whitespace-nowrap">
                      {institutes.find((i) => i.id === b.institute_id)?.name || b.institute_id}
                    </td>
                    <td className="px-5 py-3 text-xs text-slate-500 whitespace-nowrap">{b.schedule_summary}</td>
                    <td className="px-5 py-3 text-right font-mono tabular-nums text-xs whitespace-nowrap">{b.capacity} seats</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Add / Edit Course Modal */}
      {showCourseModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
          <form onSubmit={handleSaveCourse} className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-semibold">{editingCourse ? 'Edit Course' : 'Add Course'}</h2>
              <button type="button" onClick={() => setShowCourseModal(false)}><X className="h-5 w-5 text-slate-400" /></button>
            </div>
            {error && <div className="text-xs text-rose-600">{error}</div>}
            <input required value={crsCode} onChange={(e) => setCrsCode(e.target.value)} placeholder="Course code (e.g. MHT-CET-HSC)" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
            <input required value={crsName} onChange={(e) => setCrsName(e.target.value)} placeholder="Course name (e.g. MHT-CET (PCMB) + HSC)" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
            <input value={crsTarget} onChange={(e) => setCrsTarget(e.target.value)} placeholder="Target exam (e.g. MHT-CET & HSC Board)" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
            <textarea rows={2} value={crsDesc} onChange={(e) => setCrsDesc(e.target.value)} placeholder="Short course description shown on campus websites" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
            <input type="number" min={0} value={crsFee} onChange={(e) => setCrsFee(Number(e.target.value))} placeholder="Default course fee (INR)" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm tabular-nums" />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowCourseModal(false)} className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold">Cancel</button>
              <button type="submit" className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white">
                {editingCourse ? 'Save Changes' : 'Create Course'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Confirm Delete Course Modal */}
      {deletingCourse && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
          <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-6 shadow-2xl space-y-4">
            <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">Delete Course?</h2>
            <p className="text-sm text-slate-600 dark:text-slate-300">
              Are you sure you want to permanently delete <strong>{deletingCourse.name}</strong>? Courses linked to existing batches or admissions cannot be removed until those records are cleared.
            </p>
            {error && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 dark:bg-rose-500/10 p-2.5 text-xs text-rose-700 dark:text-rose-200">
                {error}
              </div>
            )}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => { setDeletingCourse(null); setError(null); }} className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold">Cancel</button>
              <button type="button" onClick={handleConfirmDeleteCourse} className="rounded-lg bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-500">
                Delete Course
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add Subject Modal */}
      {showSubjectModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
          <form onSubmit={handleAddSubject} className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-semibold">Add Subject</h2>
              <button type="button" onClick={() => setShowSubjectModal(false)}><X className="h-5 w-5 text-slate-400" /></button>
            </div>
            {error && <div className="text-xs text-rose-600">{error}</div>}
            <select value={subCourse} onChange={(e) => setSubCourse(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm">
              {courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            <input required value={subCode} onChange={(e) => setSubCode(e.target.value)} placeholder="Subject code (e.g. PHY)" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
            <input required value={subName} onChange={(e) => setSubName(e.target.value)} placeholder="Subject name (e.g. Physics)" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowSubjectModal(false)} className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold">Cancel</button>
              <button type="submit" className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white">Save Subject</button>
            </div>
          </form>
        </div>
      )}

      {/* Add Chapter Modal */}
      {showChapterModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
          <form onSubmit={handleAddChapter} className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-semibold">Add Chapter</h2>
              <button type="button" onClick={() => setShowChapterModal(false)}><X className="h-5 w-5 text-slate-400" /></button>
            </div>
            {error && <div className="text-xs text-rose-600">{error}</div>}
            <input required value={chName} onChange={(e) => setChName(e.target.value)} placeholder="Chapter name (e.g. Electrostatics)" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
            <input type="number" min={0} value={chWeightage} onChange={(e) => setChWeightage(e.target.value)} placeholder="Weightage marks (optional)" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm tabular-nums" />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowChapterModal(false)} className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold">Cancel</button>
              <button type="submit" className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white">Save Chapter</button>
            </div>
          </form>
        </div>
      )}

      {/* Add Batch Modal */}
      {showBatchModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
          <form onSubmit={handleAddBatch} className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-semibold">Create Institute Batch</h2>
              <button type="button" onClick={() => setShowBatchModal(false)}><X className="h-5 w-5 text-slate-400" /></button>
            </div>
            {error && <div className="text-xs text-rose-600">{error}</div>}
            <select value={batchInst} onChange={(e) => setBatchInst(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm">
              {institutes.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
            </select>
            <select value={batchCourse} onChange={(e) => setBatchCourse(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm">
              {courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            <input required value={batchName} onChange={(e) => setBatchName(e.target.value)} placeholder="Batch name (e.g. Morning Batch A)" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
            <input value={schedule} onChange={(e) => setSchedule(e.target.value)} placeholder="Schedule" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
            <input type="number" min={1} value={capacity} onChange={(e) => setCapacity(Number(e.target.value))} placeholder="Seat capacity" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm tabular-nums" />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowBatchModal(false)} className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold">Cancel</button>
              <button type="submit" className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white">Create Batch</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
