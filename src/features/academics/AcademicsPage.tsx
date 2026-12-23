import React, { useEffect, useState } from 'react';
import {
  Plus,
  X,
  BookOpen,
  Layers,
  Trash2,
  Pencil,
  Sparkles,
  AlertCircle,
  ArrowUp,
  ArrowDown,
  FileText,
  Upload,
  Download,
} from 'lucide-react';
import type { AppRole, Batch, Chapter, Course, Institute, Subject, SyllabusPdf } from '../../types/erp';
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
  syllabusPdfs?: SyllabusPdf[];
  onRefresh: () => void;
  onNotify: (msg: string) => void;
}

const STREAM_OPTIONS = ['PCM', 'PCB', 'PCMB'] as const;

export function AcademicsPage({
  role,
  institutes,
  courses,
  subjects,
  chapters,
  batches,
  syllabusPdfs = [],
  onRefresh,
  onNotify,
}: AcademicsPageProps) {
  const [selectedCourse, setSelectedCourse] = useState('');
  const [showBatchModal, setShowBatchModal] = useState(false);
  const [editingBatch, setEditingBatch] = useState<Batch | null>(null);
  const [showSubjectModal, setShowSubjectModal] = useState(false);
  const [editingSubject, setEditingSubject] = useState<Subject | null>(null);
  const [showCourseModal, setShowCourseModal] = useState(false);
  const [showChapterModal, setShowChapterModal] = useState(false);
  const [editingChapter, setEditingChapter] = useState<Chapter | null>(null);
  const [showPdfModal, setShowPdfModal] = useState(false);
  const [editingCourse, setEditingCourse] = useState<Course | null>(null);
  const [deletingCourse, setDeletingCourse] = useState<Course | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [reorderingId, setReorderingId] = useState<string | null>(null);

  const [batchName, setBatchName] = useState('');
  const [batchInst, setBatchInst] = useState('');
  const [batchCourse, setBatchCourse] = useState('');
  const [batchStream, setBatchStream] = useState('');
  const [batchStartDate, setBatchStartDate] = useState('');
  const [schedule, setSchedule] = useState('');
  const [capacity, setCapacity] = useState(60);
  const [batchFaculty, setBatchFaculty] = useState('');

  const [subCode, setSubCode] = useState('');
  const [subName, setSubName] = useState('');
  const [subCourse, setSubCourse] = useState('');
  const [subGroup, setSubGroup] = useState('');
  const [subStreams, setSubStreams] = useState<string[]>([]);

  const [chSubjectId, setChSubjectId] = useState('');
  const [chName, setChName] = useState('');
  const [chClassLevel, setChClassLevel] = useState('');
  const [chSectionGroup, setChSectionGroup] = useState('');
  const [chWeightage, setChWeightage] = useState('');

  const [crsCode, setCrsCode] = useState('');
  const [crsName, setCrsName] = useState('');
  const [crsTarget, setCrsTarget] = useState('');
  const [crsDesc, setCrsDesc] = useState('');
  const [crsFee, setCrsFee] = useState(0);
  const [crsAcademicYear, setCrsAcademicYear] = useState('');
  const [crsSyllabusNote, setCrsSyllabusNote] = useState('');

  const [pdfTitle, setPdfTitle] = useState('');
  const [pdfYear, setPdfYear] = useState('2026-27');
  const [pdfFile, setPdfFile] = useState<File | null>(null);
  const [uploadingPdf, setUploadingPdf] = useState(false);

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
  const courseSubjects = subjects
    .filter((s) => !effectiveCourse || s.course_id === effectiveCourse || !s.course_id)
    .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.name.localeCompare(b.name));
  const activeBatches = batches.filter((b) => !effectiveCourse || b.course_id === effectiveCourse);
  const coursePdfs = syllabusPdfs.filter((p) => !effectiveCourse || p.course_id === effectiveCourse);

  const toggleSubStream = (stream: string) => {
    setSubStreams((prev) => (prev.includes(stream) ? prev.filter((x) => x !== stream) : [...prev, stream]));
  };

  const openCreateCourse = () => {
    setError(null);
    setEditingCourse(null);
    setCrsCode('');
    setCrsName('');
    setCrsTarget('');
    setCrsDesc('');
    setCrsFee(0);
    setCrsAcademicYear('2026-27');
    setCrsSyllabusNote('');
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
    setCrsAcademicYear(c.academic_year || '2026-27');
    setCrsSyllabusNote(c.syllabus_note || '');
    setShowCourseModal(true);
  };

  const openAddSubject = () => {
    setError(null);
    setEditingSubject(null);
    setSubCourse(effectiveCourse);
    setSubCode('');
    setSubName('');
    setSubGroup('');
    setSubStreams([]);
    setShowSubjectModal(true);
  };

  const openEditSubject = (s: Subject) => {
    setError(null);
    setEditingSubject(s);
    setSubCourse(s.course_id || effectiveCourse);
    setSubCode(s.code);
    setSubName(s.name);
    setSubGroup(s.subject_group || '');
    setSubStreams(Array.isArray(s.streams) ? s.streams : []);
    setShowSubjectModal(true);
  };

  const openAddChapter = (subjectId: string) => {
    setError(null);
    setEditingChapter(null);
    setChSubjectId(subjectId);
    setChName('');
    setChClassLevel('');
    setChSectionGroup('');
    setChWeightage('');
    setShowChapterModal(true);
  };

  const openEditChapter = (ch: Chapter) => {
    setError(null);
    setEditingChapter(ch);
    setChSubjectId(ch.subject_id);
    setChName(ch.name);
    setChClassLevel(ch.class_level || '');
    setChSectionGroup(ch.section_group || '');
    setChWeightage(ch.weightage_marks != null ? String(ch.weightage_marks) : '');
    setShowChapterModal(true);
  };

  const openAddBatch = () => {
    setError(null);
    setEditingBatch(null);
    setBatchInst(institutes[0]?.id || '');
    setBatchCourse(effectiveCourse);
    setBatchName('');
    setBatchStream('');
    setBatchStartDate('');
    setSchedule('');
    setCapacity(60);
    setBatchFaculty('');
    setShowBatchModal(true);
  };

  const openEditBatch = (b: Batch) => {
    setError(null);
    setEditingBatch(b);
    setBatchInst(b.institute_id);
    setBatchCourse(b.course_id);
    setBatchName(b.name);
    setBatchStream(b.stream || '');
    setBatchStartDate(b.start_date ? String(b.start_date).slice(0, 10) : '');
    setSchedule(b.schedule_summary || '');
    setCapacity(Number(b.capacity || 60));
    setBatchFaculty(b.faculty_name || '');
    setShowBatchModal(true);
  };

  const handleSyncOfficialSyllabi = async () => {
    setSyncing(true);
    setError(null);
    try {
      const res = await apiRequest<{ feeUpdated: boolean; subjectsUpserted: number; chaptersInserted: number }>(
        '/api/academics/syllabus/seed',
        { method: 'POST' }
      );
      onNotify(
        res.chaptersInserted > 0
          ? `Synced ${res.subjectsUpserted} subjects and added ${res.chaptersInserted} official syllabus chapters.`
          : 'Official syllabus chapters are already synced.'
      );
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to sync official syllabi.');
    } finally {
      setSyncing(false);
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
            academic_year: crsAcademicYear || null,
            syllabus_note: crsSyllabusNote || null,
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

  const handleSaveBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      if (editingBatch) {
        await apiRequest(`/api/academics/batches/${editingBatch.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            name: batchName,
            stream: batchStream || null,
            schedule_summary: schedule || null,
            start_date: batchStartDate || null,
            capacity: Number(capacity || 60),
            faculty_name: batchFaculty || null,
          }),
        });
        onNotify('Batch updated.');
      } else {
        await apiRequest('/api/academics/batches', {
          method: 'POST',
          body: JSON.stringify({
            institute_id: batchInst || institutes[0]?.id,
            course_id: batchCourse || courses[0]?.id,
            name: batchName,
            stream: batchStream || null,
            schedule_summary: schedule || null,
            start_date: batchStartDate || null,
            capacity: Number(capacity || 60),
            faculty_name: batchFaculty || null,
          }),
        });
        onNotify('New batch created.');
      }
      setShowBatchModal(false);
      setEditingBatch(null);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save batch.');
    }
  };

  const handleDeleteBatch = async (id: string, name: string) => {
    setError(null);
    try {
      await apiRequest(`/api/academics/batches/${id}`, { method: 'DELETE' });
      onNotify(`Deleted batch "${name}".`);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete batch.');
    }
  };

  const handleSaveSubject = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      if (editingSubject) {
        await apiRequest(`/api/academics/subjects/${editingSubject.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            code: subCode,
            name: subName,
            subject_group: subGroup || null,
            streams: subStreams,
          }),
        });
        onNotify('Subject updated.');
      } else {
        await apiRequest('/api/academics/subjects', {
          method: 'POST',
          body: JSON.stringify({
            course_id: subCourse || courses[0]?.id || null,
            code: subCode,
            name: subName,
            subject_group: subGroup || null,
            streams: subStreams,
          }),
        });
        onNotify('Subject added to syllabus.');
      }
      setShowSubjectModal(false);
      setEditingSubject(null);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save subject.');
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

  const handleSaveChapter = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      if (editingChapter) {
        await apiRequest(`/api/academics/chapters/${editingChapter.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            name: chName,
            class_level: chClassLevel || null,
            section_group: chSectionGroup || null,
            weightage_marks: chWeightage ? Number(chWeightage) : null,
          }),
        });
        onNotify('Chapter updated.');
      } else {
        await apiRequest('/api/academics/chapters', {
          method: 'POST',
          body: JSON.stringify({
            subject_id: chSubjectId,
            name: chName,
            class_level: chClassLevel || null,
            section_group: chSectionGroup || null,
            weightage_marks: chWeightage ? Number(chWeightage) : undefined,
          }),
        });
        onNotify('Chapter added to subject syllabus.');
      }
      setShowChapterModal(false);
      setEditingChapter(null);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save chapter.');
    }
  };

  const handleDeleteChapter = async (id: string, name: string) => {
    setError(null);
    try {
      await apiRequest(`/api/academics/chapters/${id}`, { method: 'DELETE' });
      onNotify(`Removed chapter "${name}".`);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete chapter.');
    }
  };

  const handleMoveChapter = async (subjectId: string, subjectChapters: Chapter[], index: number, direction: -1 | 1) => {
    const targetIdx = index + direction;
    if (targetIdx < 0 || targetIdx >= subjectChapters.length) return;
    const reordered = [...subjectChapters];
    const [moved] = reordered.splice(index, 1);
    reordered.splice(targetIdx, 0, moved);
    setReorderingId(moved.id);
    setError(null);
    try {
      await apiRequest('/api/academics/chapters/reorder', {
        method: 'POST',
        body: JSON.stringify({
          subject_id: subjectId,
          chapter_ids: reordered.map((c) => c.id),
        }),
      });
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reorder chapters.');
    } finally {
      setReorderingId(null);
    }
  };

  const handleUploadSyllabusPdf = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pdfFile || !effectiveCourse) {
      setError('Please choose a PDF file.');
      return;
    }
    setUploadingPdf(true);
    setError(null);
    try {
      const formData = new FormData();
      formData.append('course_id', effectiveCourse);
      formData.append('title', pdfTitle || pdfFile.name.replace(/\.pdf$/i, ''));
      if (pdfYear) formData.append('academic_year', pdfYear);
      formData.append('file', pdfFile);

      await apiRequest('/api/academics/syllabus-pdfs', {
        method: 'POST',
        body: formData,
      });
      onNotify('Syllabus PDF uploaded and published to campus websites.');
      setShowPdfModal(false);
      setPdfTitle('');
      setPdfFile(null);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to upload syllabus PDF.');
    } finally {
      setUploadingPdf(false);
    }
  };

  const handleDeletePdf = async (id: string, title: string) => {
    setError(null);
    try {
      await apiRequest(`/api/academics/syllabus-pdfs/${id}`, { method: 'DELETE' });
      onNotify(`Removed syllabus PDF "${title}".`);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete PDF.');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-white">Courses, Syllabus &amp; Batches</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Manage courses, fees, stream-wise subjects, official chapter ordering, syllabus PDFs, and campus batches.
          </p>
        </div>
        {canManage && (
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={syncing}
              onClick={handleSyncOfficialSyllabi}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 dark:border-amber-600/60 bg-amber-50 dark:bg-amber-900/20 px-3.5 py-2 text-xs font-semibold text-amber-800 dark:text-amber-200 hover:bg-amber-100 disabled:opacity-60"
            >
              <Sparkles className="h-3.5 w-3.5" />
              {syncing ? 'Syncing...' : 'Sync Official Syllabi'}
            </button>
            <button
              type="button"
              onClick={openCreateCourse}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <Plus className="h-3.5 w-3.5" /> Add Course
            </button>
            <button
              type="button"
              onClick={openAddSubject}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <Plus className="h-3.5 w-3.5" /> Add Subject
            </button>
            <button
              type="button"
              onClick={() => { setError(null); setPdfTitle(''); setPdfFile(null); setShowPdfModal(true); }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <Upload className="h-3.5 w-3.5" /> Upload Syllabus PDF
            </button>
            <button
              type="button"
              onClick={openAddBatch}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500"
            >
              <Plus className="h-4 w-4" /> Add Batch
            </button>
          </div>
        )}
      </div>

      {error && !showCourseModal && !deletingCourse && !showSubjectModal && !showBatchModal && !showChapterModal && !showPdfModal && (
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
            description="Create a course to configure subjects, chapters, syllabus PDFs, and batches."
            actionLabel={canManage ? 'Add Course' : undefined}
            onAction={canManage ? openCreateCourse : undefined}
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

          {activeCourseObj && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 flex flex-col sm:flex-row sm:items-start justify-between gap-4">
              <div className="min-w-0">
                <div className="text-xs font-medium text-slate-500">
                  <span className="font-mono">{activeCourseObj.code}</span>
                  <span aria-hidden="true"> · </span>
                  <span>{activeCourseObj.exam_target || 'Entrance Track'}</span>
                  <span aria-hidden="true"> · </span>
                  <span>AY {activeCourseObj.academic_year || '2026-27'}</span>
                  <span aria-hidden="true"> · </span>
                  <span className="tabular-nums font-semibold text-slate-700 dark:text-slate-200">
                    Fee: {formatINR(Number(activeCourseObj.default_fee || 0))}
                  </span>
                </div>
                <h2 className="mt-1 font-display text-lg font-bold text-slate-900 dark:text-white">{activeCourseObj.name}</h2>
                {activeCourseObj.description && (
                  <p className="mt-1 text-xs sm:text-sm text-slate-600 dark:text-slate-300 max-w-3xl leading-relaxed">
                    {activeCourseObj.description}
                  </p>
                )}
                {activeCourseObj.syllabus_note && (
                  <p className="mt-1.5 text-xs text-blue-700 dark:text-blue-300 max-w-3xl leading-relaxed">
                    {activeCourseObj.syllabus_note}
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
                    <Pencil className="h-3.5 w-3.5" /> Edit Course &amp; Fee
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

      {/* Syllabus PDFs for Active Course */}
      {coursePdfs.length > 0 && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
          <h2 className="font-display text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <FileText className="h-4 w-4 text-amber-600" />
            Uploaded Syllabus PDFs
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {coursePdfs.map((pdf) => (
              <div
                key={pdf.id}
                className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-2.5 text-xs"
              >
                <div className="min-w-0">
                  <div className="font-semibold text-slate-900 dark:text-white truncate">{pdf.title}</div>
                  <div className="text-[11px] text-slate-500">
                    {pdf.academic_year ? `AY ${pdf.academic_year} · ` : ''}
                    {(pdf.size_bytes / 1024).toFixed(1)} KB
                  </div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <a
                    href={`/api/public/syllabus-pdfs/${encodeURIComponent(pdf.id)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="rounded p-1.5 text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-500/10"
                    title="Open PDF"
                  >
                    <Download className="h-3.5 w-3.5" />
                  </a>
                  {canManage && (
                    <button
                      type="button"
                      onClick={() => handleDeletePdf(pdf.id, pdf.title)}
                      className="rounded p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/10"
                      title="Delete PDF"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Subjects & Chapters */}
      {courseSubjects.length === 0 ? (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <EmptyState
            compact
            icon={BookOpen}
            title="No subjects linked to this course yet"
            description="Add subjects or click 'Sync Official Syllabi' above."
            actionLabel={canManage ? 'Add Subject' : undefined}
            onAction={canManage ? openAddSubject : undefined}
          />
        </div>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          {courseSubjects.map((sub) => {
            const chs = chapters
              .filter((ch) => ch.subject_id === sub.id)
              .sort((a, b) => a.chapter_number - b.chapter_number);
            return (
              <div key={sub.id} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">{sub.name}</h2>
                      {sub.subject_group && (
                        <span className="text-[11px] font-medium text-blue-600 dark:text-blue-400">
                          {sub.subject_group}
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-slate-500">
                      <span className="font-mono">{sub.code}</span>
                      {sub.streams && sub.streams.length > 0 && (
                        <span>· Streams: {sub.streams.join(', ')}</span>
                      )}
                      <span>· {chs.length} chapters</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {canAddChapters && (
                      <button
                        type="button"
                        onClick={() => openAddChapter(sub.id)}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-[11px] font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
                      >
                        <Plus className="h-3 w-3" /> Chapter
                      </button>
                    )}
                    {canManage && (
                      <>
                        <button
                          type="button"
                          onClick={() => openEditSubject(sub)}
                          title="Edit subject"
                          className="rounded-md p-1.5 text-slate-400 hover:text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-500/10"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteSubject(sub.id, sub.name)}
                          title="Delete subject"
                          className="rounded-md p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/10"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </>
                    )}
                  </div>
                </div>
                {chs.length === 0 ? (
                  <p className="mt-3 text-xs text-slate-500">No chapters added yet for this subject.</p>
                ) : (
                  <ul className="mt-3 divide-y divide-slate-100 dark:divide-slate-800 text-xs max-h-96 overflow-y-auto pr-1">
                    {chs.map((ch, idx) => (
                      <li key={ch.id} className="py-2 flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <span className="text-slate-700 dark:text-slate-200 break-words">
                            <span className="font-mono text-slate-400 mr-1.5 tabular-nums">{String(ch.chapter_number).padStart(2, '0')}.</span>
                            {ch.name}
                          </span>
                          {(ch.class_level || ch.section_group) && (
                            <div className="text-[10px] text-slate-400 mt-0.5 ml-6">
                              {[ch.class_level, ch.section_group].filter(Boolean).join(' · ')}
                            </div>
                          )}
                        </div>
                        {canAddChapters && (
                          <div className="flex items-center gap-0.5 shrink-0">
                            <button
                              type="button"
                              disabled={idx === 0 || reorderingId !== null}
                              onClick={() => handleMoveChapter(sub.id, chs, idx, -1)}
                              title="Move up"
                              className="rounded p-1 text-slate-400 hover:text-slate-700 disabled:opacity-30"
                            >
                              <ArrowUp className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              disabled={idx === chs.length - 1 || reorderingId !== null}
                              onClick={() => handleMoveChapter(sub.id, chs, idx, 1)}
                              title="Move down"
                              className="rounded p-1 text-slate-400 hover:text-slate-700 disabled:opacity-30"
                            >
                              <ArrowDown className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() => openEditChapter(ch)}
                              title="Edit chapter"
                              className="rounded p-1 text-slate-400 hover:text-blue-600"
                            >
                              <Pencil className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteChapter(ch.id, ch.name)}
                              title="Delete chapter"
                              className="rounded p-1 text-slate-400 hover:text-rose-600"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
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
            Course fee: {formatINR(Number(activeCourseObj?.default_fee || 0))}
          </span>
        </div>
        {activeBatches.length === 0 ? (
          <EmptyState
            compact
            icon={Layers}
            title="No batches created for this course"
            description="Create campus batches with start dates, timings, seats, and faculty details."
            actionLabel={canManage ? 'Add Batch' : undefined}
            onAction={canManage ? openAddBatch : undefined}
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 dark:bg-slate-800/50 text-xs font-medium text-slate-500 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="px-5 py-3">Batch Name</th>
                  <th className="px-5 py-3">Institute</th>
                  <th className="px-5 py-3">Stream</th>
                  <th className="px-5 py-3">Schedule</th>
                  <th className="px-5 py-3">Start Date</th>
                  <th className="px-5 py-3">Faculty</th>
                  <th className="px-5 py-3 text-right">Seats</th>
                  {canManage && <th className="px-5 py-3 text-right">Actions</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {activeBatches.map((b) => (
                  <tr key={b.id}>
                    <td className="px-5 py-3 font-medium text-slate-900 dark:text-white whitespace-nowrap">{b.name}</td>
                    <td className="px-5 py-3 text-xs text-slate-600 dark:text-slate-300 whitespace-nowrap">
                      {institutes.find((i) => i.id === b.institute_id)?.name || b.institute_id}
                    </td>
                    <td className="px-5 py-3 text-xs text-slate-500 whitespace-nowrap">{b.stream || '—'}</td>
                    <td className="px-5 py-3 text-xs text-slate-500 whitespace-nowrap">{b.schedule_summary || 'TBA'}</td>
                    <td className="px-5 py-3 text-xs text-slate-500 whitespace-nowrap">
                      {b.start_date ? String(b.start_date).slice(0, 10) : 'TBA'}
                    </td>
                    <td className="px-5 py-3 text-xs text-slate-500 whitespace-nowrap">{b.faculty_name || '—'}</td>
                    <td className="px-5 py-3 text-right font-mono tabular-nums text-xs whitespace-nowrap">
                      {Math.max(0, b.capacity - (b.enrolled_count || 0))}/{b.capacity}
                    </td>
                    {canManage && (
                      <td className="px-5 py-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => openEditBatch(b)}
                            className="rounded p-1.5 text-slate-400 hover:text-blue-600"
                            title="Edit batch"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteBatch(b.id, b.name)}
                            className="rounded p-1.5 text-slate-400 hover:text-rose-600"
                            title="Delete batch"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Add / Edit Course Modal */}
      {showCourseModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs overflow-y-auto">
          <form onSubmit={handleSaveCourse} className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-6 shadow-2xl space-y-3.5 my-auto">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-semibold">{editingCourse ? 'Edit Course' : 'Add Course'}</h2>
              <button type="button" onClick={() => setShowCourseModal(false)}><X className="h-5 w-5 text-slate-400" /></button>
            </div>
            {error && <div className="text-xs text-rose-600">{error}</div>}
            <input required value={crsCode} onChange={(e) => setCrsCode(e.target.value)} placeholder="Course code (e.g. HSC-12)" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
            <input required value={crsName} onChange={(e) => setCrsName(e.target.value)} placeholder="Course name" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
            <input value={crsTarget} onChange={(e) => setCrsTarget(e.target.value)} placeholder="Target exam" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
            <div className="grid grid-cols-2 gap-3">
              <input type="number" min={0} value={crsFee} onChange={(e) => setCrsFee(Number(e.target.value))} placeholder="Course fee (INR)" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm tabular-nums" />
              <input value={crsAcademicYear} onChange={(e) => setCrsAcademicYear(e.target.value)} placeholder="Academic year (2026-27)" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
            </div>
            <textarea rows={2} value={crsDesc} onChange={(e) => setCrsDesc(e.target.value)} placeholder="Short course description" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
            <textarea rows={2} value={crsSyllabusNote} onChange={(e) => setCrsSyllabusNote(e.target.value)} placeholder="Official syllabus note (optional)" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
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
              Permanently delete <strong>{deletingCourse.name}</strong>? Courses with linked batches or admissions cannot be removed until those records are cleared.
            </p>
            {error && <div className="text-xs text-rose-600">{error}</div>}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => { setDeletingCourse(null); setError(null); }} className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold">Cancel</button>
              <button type="button" onClick={handleConfirmDeleteCourse} className="rounded-lg bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-500">
                Delete Course
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add / Edit Subject Modal */}
      {showSubjectModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
          <form onSubmit={handleSaveSubject} className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-6 shadow-2xl space-y-3.5">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-semibold">{editingSubject ? 'Edit Subject' : 'Add Subject'}</h2>
              <button type="button" onClick={() => setShowSubjectModal(false)}><X className="h-5 w-5 text-slate-400" /></button>
            </div>
            {error && <div className="text-xs text-rose-600">{error}</div>}
            {!editingSubject && (
              <select value={subCourse} onChange={(e) => setSubCourse(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm">
                {courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            )}
            <input required value={subCode} onChange={(e) => setSubCode(e.target.value)} placeholder="Subject code (e.g. PHY-12)" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
            <input required value={subName} onChange={(e) => setSubName(e.target.value)} placeholder="Subject name (e.g. Physics)" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
            <input value={subGroup} onChange={(e) => setSubGroup(e.target.value)} placeholder="Subject group (optional, e.g. Chemistry or Biology)" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
            <div>
              <div className="text-xs font-medium text-slate-600 dark:text-slate-300 mb-1.5">Applicable Streams (leave unchecked for all)</div>
              <div className="flex flex-wrap gap-2">
                {STREAM_OPTIONS.map((st) => (
                  <label key={st} className="inline-flex items-center gap-1.5 text-xs font-semibold cursor-pointer px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700">
                    <input
                      type="checkbox"
                      checked={subStreams.includes(st)}
                      onChange={() => toggleSubStream(st)}
                    />
                    <span>{st}</span>
                  </label>
                ))}
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowSubjectModal(false)} className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold">Cancel</button>
              <button type="submit" className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white">Save Subject</button>
            </div>
          </form>
        </div>
      )}

      {/* Add / Edit Chapter Modal */}
      {showChapterModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
          <form onSubmit={handleSaveChapter} className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-6 shadow-2xl space-y-3.5">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-semibold">{editingChapter ? 'Edit Chapter' : 'Add Chapter'}</h2>
              <button type="button" onClick={() => setShowChapterModal(false)}><X className="h-5 w-5 text-slate-400" /></button>
            </div>
            {error && <div className="text-xs text-rose-600">{error}</div>}
            <input required value={chName} onChange={(e) => setChName(e.target.value)} placeholder="Chapter name" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
            <div className="grid grid-cols-2 gap-3">
              <select value={chClassLevel} onChange={(e) => setChClassLevel(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm">
                <option value="">Class level (optional)</option>
                <option value="Class 11">Class 11</option>
                <option value="Class 12">Class 12</option>
              </select>
              <input type="number" min={0} value={chWeightage} onChange={(e) => setChWeightage(e.target.value)} placeholder="Marks (optional)" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm tabular-nums" />
            </div>
            <input value={chSectionGroup} onChange={(e) => setChSectionGroup(e.target.value)} placeholder="Section group (optional, e.g. Part 1, Prose, Class 11)" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowChapterModal(false)} className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold">Cancel</button>
              <button type="submit" className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white">Save Chapter</button>
            </div>
          </form>
        </div>
      )}

      {/* Upload Syllabus PDF Modal */}
      {showPdfModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
          <form onSubmit={handleUploadSyllabusPdf} className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-6 shadow-2xl space-y-3.5">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-semibold">Upload Syllabus PDF</h2>
              <button type="button" onClick={() => setShowPdfModal(false)}><X className="h-5 w-5 text-slate-400" /></button>
            </div>
            {error && <div className="text-xs text-rose-600">{error}</div>}
            <p className="text-xs text-slate-500">
              Course: <strong>{activeCourseObj?.name || 'Selected course'}</strong> (Max 15 MB PDF)
            </p>
            <input value={pdfTitle} onChange={(e) => setPdfTitle(e.target.value)} placeholder="Document title (e.g. Official Syllabus 2026-27)" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
            <input value={pdfYear} onChange={(e) => setPdfYear(e.target.value)} placeholder="Academic year (e.g. 2026-27)" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
            <input
              type="file"
              required
              accept="application/pdf,.pdf"
              onChange={(e) => setPdfFile(e.target.files?.[0] || null)}
              className="w-full text-xs text-slate-600 file:mr-3 file:rounded-lg file:border-0 file:bg-blue-50 file:px-3 file:py-2 file:text-xs file:font-semibold file:text-blue-700"
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowPdfModal(false)} className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold">Cancel</button>
              <button type="submit" disabled={uploadingPdf} className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white disabled:opacity-60">
                {uploadingPdf ? 'Uploading...' : 'Upload PDF'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Add / Edit Batch Modal */}
      {showBatchModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
          <form onSubmit={handleSaveBatch} className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-6 shadow-2xl space-y-3.5">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-semibold">{editingBatch ? 'Edit Batch' : 'Create Institute Batch'}</h2>
              <button type="button" onClick={() => setShowBatchModal(false)}><X className="h-5 w-5 text-slate-400" /></button>
            </div>
            {error && <div className="text-xs text-rose-600">{error}</div>}
            {!editingBatch && (
              <>
                <select value={batchInst} onChange={(e) => setBatchInst(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm">
                  {institutes.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
                </select>
                <select value={batchCourse} onChange={(e) => setBatchCourse(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm">
                  {courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </>
            )}
            <input required value={batchName} onChange={(e) => setBatchName(e.target.value)} placeholder="Batch name (e.g. Morning Batch A)" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
            <div className="grid grid-cols-2 gap-3">
              <select value={batchStream} onChange={(e) => setBatchStream(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm">
                <option value="">Stream (optional)</option>
                {STREAM_OPTIONS.map((st) => <option key={st} value={st}>{st}</option>)}
              </select>
              <input type="number" min={1} value={capacity} onChange={(e) => setCapacity(Number(e.target.value))} placeholder="Seat capacity" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm tabular-nums" />
            </div>
            <input value={schedule} onChange={(e) => setSchedule(e.target.value)} placeholder="Class timings (leave blank if TBA)" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
            <div className="grid grid-cols-2 gap-3">
              <input type="date" value={batchStartDate} onChange={(e) => setBatchStartDate(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
              <input value={batchFaculty} onChange={(e) => setBatchFaculty(e.target.value)} placeholder="Faculty (optional)" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowBatchModal(false)} className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold">Cancel</button>
              <button type="submit" className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white">
                {editingBatch ? 'Save Changes' : 'Create Batch'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
