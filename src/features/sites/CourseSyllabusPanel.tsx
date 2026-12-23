import React, { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Clock,
  Calendar,
  Users,
  UserCheck,
  FileText,
  Download,
  X,
  BookOpen,
  ArrowRight,
  GraduationCap,
} from 'lucide-react';
import { formatINR } from '../../utils/format';

export interface PublicCourseItem {
  id: string;
  code: string;
  name: string;
  exam_target: string | null;
  description: string | null;
  default_fee: number;
  academic_year?: string | null;
  syllabus_note?: string | null;
}

export interface PublicSubjectItem {
  id: string;
  course_id: string | null;
  code: string | null;
  name: string;
  sort_order?: number;
  streams?: string[];
  subject_group?: string | null;
}

export interface PublicChapterItem {
  id: string;
  subject_id: string;
  chapter_number: number;
  name: string;
  class_level?: string | null;
  section_group?: string | null;
  weightage_marks?: number | null;
}

export interface PublicBatchItem {
  id: string;
  course_id: string;
  name: string;
  stream?: string | null;
  academic_year?: string | null;
  schedule_summary: string | null;
  start_date?: string | null;
  capacity: number;
  enrolled_count?: number;
  available_seats?: number | null;
  faculty_name?: string | null;
}

export interface PublicSyllabusPdfItem {
  id: string;
  course_id: string;
  title: string;
  academic_year?: string | null;
  original_filename: string;
  size_bytes: number;
  created_at: string;
}

interface CourseSyllabusPanelProps {
  course: PublicCourseItem;
  subjects: PublicSubjectItem[];
  chapters: PublicChapterItem[];
  batches: PublicBatchItem[];
  syllabusPdfs: PublicSyllabusPdfItem[];
  instituteLocation: string;
  defaultAcademicYear: string;
  onClose: () => void;
  onApply?: (courseName: string) => void;
  /** Render inside a bordered inline expandable panel (Courses page) or standalone modal content (Home page) */
  variant?: 'inline' | 'modal';
}

function getAvailableStreams(course: PublicCourseItem, subjects: PublicSubjectItem[]): string[] {
  const upperCode = course.code.toUpperCase();
  const fromSubs = Array.from(
    new Set(
      subjects.flatMap((s) =>
        Array.isArray(s.streams) ? s.streams.map((x) => x.toUpperCase()) : []
      )
    )
  );
  if (fromSubs.length === 0) return [];
  // Order cleanly: PCM, PCB, PCMB
  const order = upperCode === 'HSC-12' ? ['PCM', 'PCB', 'PCMB'] : ['PCM', 'PCB', 'PCMB'];
  return order.filter((st) => fromSubs.includes(st));
}

function formatFileSize(bytes: number): string {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDate(dateStr?: string | null): string | null {
  if (!dateStr) return null;
  const parsed = new Date(dateStr);
  if (Number.isNaN(parsed.getTime())) return dateStr;
  return parsed.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

export function CourseSyllabusPanel({
  course,
  subjects,
  chapters,
  batches,
  syllabusPdfs,
  instituteLocation,
  defaultAcademicYear,
  onClose,
  onApply,
  variant = 'inline',
}: CourseSyllabusPanelProps) {
  const courseSubjects = useMemo(
    () =>
      subjects
        .filter((s) => s.course_id === course.id)
        .filter((s) => {
          // Hide legacy combined placeholder row ("PHYSICS/ CHEMISTRY/ MATHEMATICS") when individual subjects exist
          const code = String(s.code || '').toUpperCase();
          const hasSeparate = subjects.some(
            (other) =>
              other.course_id === course.id &&
              other.id !== s.id &&
              ['PHYSICS', 'CHEMISTRY', 'MATHEMATICS'].includes(other.name.trim().toUpperCase())
          );
          if (hasSeparate && (code === 'PCM' || s.name.includes('/'))) return false;
          return true;
        })
        .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.name.localeCompare(b.name)),
    [subjects, course.id]
  );

  const availableStreams = useMemo(
    () => getAvailableStreams(course, courseSubjects),
    [course, courseSubjects]
  );

  const [selectedStream, setSelectedStream] = useState<string>(() =>
    availableStreams.includes('PCMB') ? 'PCMB' : availableStreams[0] || ''
  );

  const visibleSubjects = useMemo(() => {
    if (availableStreams.length === 0 || !selectedStream) return courseSubjects;
    return courseSubjects.filter((s) => {
      const sts = Array.isArray(s.streams) ? s.streams.map((x) => x.toUpperCase()) : [];
      return sts.length === 0 || sts.includes(selectedStream);
    });
  }, [courseSubjects, availableStreams, selectedStream]);

  // Open the first subject by default for instant visual discovery
  const [expandedSubjectIds, setExpandedSubjectIds] = useState<Record<string, boolean>>(() => {
    const first = visibleSubjects[0];
    return first ? { [first.id]: true } : {};
  });

  const toggleSubject = (subjectId: string) => {
    setExpandedSubjectIds((prev) => ({ ...prev, [subjectId]: !prev[subjectId] }));
  };

  // Group subjects cleanly when subject_group is set (e.g., JEE/NEET Chemistry -> Physical/Organic/Inorganic, NEET Biology -> Botany/Zoology)
  const groupedSubjects = useMemo(() => {
    const buckets: Array<{ groupLabel: string | null; items: PublicSubjectItem[] }> = [];
    for (const sub of visibleSubjects) {
      const grp = sub.subject_group?.trim() || null;
      const last = buckets[buckets.length - 1];
      if (last && last.groupLabel === grp) {
        last.items.push(sub);
      } else {
        buckets.push({ groupLabel: grp, items: [sub] });
      }
    }
    return buckets;
  }, [visibleSubjects]);

  const courseBatches = useMemo(
    () => batches.filter((b) => b.course_id === course.id),
    [batches, course.id]
  );

  const coursePdfs = useMemo(
    () => syllabusPdfs.filter((p) => p.course_id === course.id),
    [syllabusPdfs, course.id]
  );

  const academicYear = course.academic_year || defaultAcademicYear;
  const totalChaptersCount = useMemo(
    () =>
      visibleSubjects.reduce(
        (sum, sub) => sum + chapters.filter((ch) => ch.subject_id === sub.id).length,
        0
      ),
    [visibleSubjects, chapters]
  );

  return (
    <div
      className={
        variant === 'inline'
          ? 'border-t border-slate-200/80 bg-[#EEF3FA]/85 p-4 sm:p-6 space-y-6 max-w-full overflow-x-hidden'
          : 'space-y-6 max-w-full overflow-x-hidden'
      }
    >
      {/* Panel Header */}
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 pb-4 border-b border-slate-300/50">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs font-semibold text-[#6D5DF6]">
            <span>{course.exam_target || course.code}</span>
            <span aria-hidden="true">·</span>
            <span>Academic Year {academicYear}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono font-bold text-[#101B3D] tabular-nums">
              {Number(course.default_fee) > 0 ? formatINR(Number(course.default_fee)) : 'Fee on enquiry'}
            </span>
          </div>
          <h3 className="mt-1 text-lg sm:text-xl font-extrabold text-[#101B3D] leading-snug break-words">
            {course.name} — Syllabus &amp; Batches
          </h3>
          {course.syllabus_note && (
            <p className="mt-1.5 text-xs sm:text-sm text-[#465572] leading-relaxed max-w-3xl">
              {course.syllabus_note}
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close syllabus panel"
          className="clay-btn clay-btn-light self-end sm:self-start !min-h-[40px] !py-1.5 !px-3.5 text-xs shrink-0"
        >
          <X className="h-4 w-4 shrink-0" />
          <span>Close</span>
        </button>
      </div>

      {/* Stream Selector (HSC-12: PCM / PCB / PCMB, MHT-CET: PCM / PCB) */}
      {availableStreams.length > 0 && (
        <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 sm:gap-4">
          <span className="text-xs font-bold text-[#101B3D] shrink-0">Select Stream:</span>
          <div className="flex flex-wrap gap-2" role="tablist" aria-label="Select stream">
            {availableStreams.map((stream) => {
              const active = selectedStream === stream;
              return (
                <button
                  key={stream}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setSelectedStream(stream)}
                  className={`min-h-[42px] px-4 rounded-xl text-xs font-bold transition ${
                    active
                      ? 'clay-btn-primary text-white'
                      : 'clay-surface-sm text-[#101B3D] hover:bg-white'
                  }`}
                >
                  {course.code.toUpperCase() === 'HSC-12' ? `Science – ${stream}` : stream}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Subjects & Chapter-Wise Syllabus Accordion */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-sm sm:text-base font-bold text-[#101B3D] flex items-center gap-2">
            <BookOpen className="h-4 w-4 text-[#2563EB] shrink-0" />
            <span>
              Subjects Included ({visibleSubjects.length})
              {totalChaptersCount > 0 ? ` · ${totalChaptersCount} chapters` : ''}
            </span>
          </h4>
          {visibleSubjects.length > 1 && (
            <button
              type="button"
              onClick={() => {
                const allOpen = visibleSubjects.every((s) => expandedSubjectIds[s.id]);
                const next: Record<string, boolean> = {};
                visibleSubjects.forEach((s) => {
                  next[s.id] = !allOpen;
                });
                setExpandedSubjectIds(next);
              }}
              className="text-xs font-semibold text-[#2563EB] hover:underline min-h-[36px] px-1"
            >
              {visibleSubjects.every((s) => expandedSubjectIds[s.id])
                ? 'Collapse All'
                : 'Expand All'}
            </button>
          )}
        </div>

        {visibleSubjects.length === 0 ? (
          <div className="clay-inset p-5 text-xs sm:text-sm text-[#465572]">
            Syllabus subjects will be published soon.
          </div>
        ) : (
          <div className="space-y-4">
            {groupedSubjects.map((bucket, bucketIdx) => (
              <div key={`${bucket.groupLabel || 'core'}-${bucketIdx}`} className="space-y-2.5">
                {bucket.groupLabel && (
                  <div className="pt-1 flex items-center gap-2.5">
                    <span
                      aria-hidden="true"
                      className="h-2 w-2 rounded-full bg-[#6D5DF6] shrink-0"
                    />
                    <span className="text-xs font-bold uppercase tracking-[0.1em] text-[#465572]">
                      {bucket.groupLabel}
                    </span>
                  </div>
                )}

                {bucket.items.map((sub) => {
                  const subChapters = chapters
                    .filter((ch) => ch.subject_id === sub.id)
                    .sort((a, b) => a.chapter_number - b.chapter_number);
                  const isExpanded = Boolean(expandedSubjectIds[sub.id]);

                  // Group chapters inside the subject by section_group when present (preserving order)
                  const chapterSections: Array<{ label: string | null; items: PublicChapterItem[] }> = [];
                  for (const ch of subChapters) {
                    const sec = ch.section_group?.trim() || null;
                    const lastSec = chapterSections[chapterSections.length - 1];
                    if (lastSec && lastSec.label === sec) {
                      lastSec.items.push(ch);
                    } else {
                      chapterSections.push({ label: sec, items: [ch] });
                    }
                  }

                  const class11Count = subChapters.filter((c) => c.class_level === 'Class 11').length;
                  const class12Count = subChapters.filter((c) => c.class_level === 'Class 12').length;

                  return (
                    <div key={sub.id} className="clay-surface-sm overflow-hidden">
                      <button
                        type="button"
                        onClick={() => toggleSubject(sub.id)}
                        aria-expanded={isExpanded}
                        className="w-full min-h-[52px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-white/70 transition focus-visible:outline-2 focus-visible:outline-[#2563EB] focus-visible:outline-inset"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="text-sm sm:text-base font-bold text-[#101B3D] break-words">
                            {sub.name}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] sm:text-xs text-[#465572]">
                            <span>
                              {subChapters.length > 0
                                ? `${subChapters.length} ${subChapters.length === 1 ? 'chapter' : 'chapters'}`
                                : 'Syllabus updating'}
                            </span>
                            {class11Count > 0 && class12Count > 0 && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>
                                  Class 11 ({class11Count}) &amp; Class 12 ({class12Count})
                                </span>
                              </>
                            )}
                          </div>
                        </div>
                        <span className="h-8 w-8 rounded-lg bg-[#EDF2FA] text-[#101B3D] flex items-center justify-center shrink-0">
                          {isExpanded ? (
                            <ChevronUp className="h-4 w-4" />
                          ) : (
                            <ChevronDown className="h-4 w-4" />
                          )}
                        </span>
                      </button>

                      {isExpanded && (
                        <div className="border-t border-slate-200/80 bg-white/80 px-4 py-3.5 space-y-4">
                          {subChapters.length === 0 ? (
                            <p className="text-xs text-[#465572]">
                              Chapter list will be updated soon.
                            </p>
                          ) : (
                            chapterSections.map((sec, sIdx) => (
                              <div key={`${sec.label || 'list'}-${sIdx}`} className="space-y-2">
                                {sec.label && (
                                  <div className="text-[11px] sm:text-xs font-bold text-[#2563EB] pb-1 border-b border-slate-200/70">
                                    {sec.label}
                                  </div>
                                )}
                                <ol className="grid grid-cols-1 md:grid-cols-2 gap-x-5 gap-y-2 text-xs sm:text-sm">
                                  {sec.items.map((ch) => (
                                    <li
                                      key={ch.id}
                                      className="flex items-start gap-2.5 py-1.5 border-b border-slate-100 last:border-b-0 min-w-0"
                                    >
                                      <span className="font-mono text-[11px] font-bold text-[#6D5DF6] tabular-nums shrink-0 mt-0.5 min-w-[24px]">
                                        {String(ch.chapter_number).padStart(2, '0')}.
                                      </span>
                                      <div className="min-w-0 flex-1">
                                        <span className="text-[#101B3D] leading-snug break-words">
                                          {ch.name}
                                        </span>
                                        {ch.class_level && !sec.label?.includes(ch.class_level) && (
                                          <span className="ml-2 inline-block text-[11px] font-medium text-[#556583]">
                                            ({ch.class_level})
                                          </span>
                                        )}
                                      </div>
                                    </li>
                                  ))}
                                </ol>
                              </div>
                            ))
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Uploaded Syllabus PDFs (Only shown if configured by admin) */}
      {coursePdfs.length > 0 && (
        <div className="space-y-2.5 pt-2 border-t border-slate-300/50">
          <h4 className="text-sm font-bold text-[#101B3D] flex items-center gap-2">
            <FileText className="h-4 w-4 text-[#D97706] shrink-0" />
            <span>Syllabus Documents (PDF)</span>
          </h4>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {coursePdfs.map((pdf) => (
              <a
                key={pdf.id}
                href={`/api/public/syllabus-pdfs/${encodeURIComponent(pdf.id)}`}
                target="_blank"
                rel="noopener noreferrer"
                className="clay-surface-sm clay-surface-interactive p-3.5 flex items-center justify-between gap-3 min-w-0"
              >
                <div className="min-w-0">
                  <div className="text-xs sm:text-sm font-bold text-[#101B3D] break-words">
                    {pdf.title}
                  </div>
                  <div className="text-[11px] text-[#465572] mt-0.5">
                    {pdf.academic_year ? `${pdf.academic_year} · ` : ''}
                    {formatFileSize(pdf.size_bytes)}
                  </div>
                </div>
                <Download className="h-4 w-4 text-[#2563EB] shrink-0" />
              </a>
            ))}
          </div>
        </div>
      )}

      {/* Separate Batches Section (Strictly real institute data; never fabricates details) */}
      <div className="space-y-3 pt-4 border-t border-slate-300/50">
        <h4 className="text-sm sm:text-base font-bold text-[#101B3D] flex items-center gap-2">
          <GraduationCap className="h-4 w-4 text-[#2563EB] shrink-0" />
          <span>Batches at {instituteLocation}</span>
        </h4>

        {courseBatches.length === 0 ? (
          <div className="clay-inset p-5 text-xs sm:text-sm text-[#465572] text-center sm:text-left">
            Batch details will be announced soon.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            {courseBatches.map((b) => {
              const startFormatted = formatDate(b.start_date);
              const seatsAvailable =
                typeof b.available_seats === 'number'
                  ? b.available_seats
                  : typeof b.capacity === 'number'
                  ? Math.max(0, b.capacity - (b.enrolled_count || 0))
                  : null;
              return (
                <div key={b.id} className="clay-surface-sm p-4 space-y-2.5 min-w-0">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm sm:text-base font-bold text-[#101B3D] break-words">
                        {b.name}
                      </div>
                      <div className="text-[11px] sm:text-xs text-[#6D5DF6] font-semibold mt-0.5">
                        {course.name}
                        {b.stream ? ` · ${b.stream}` : ''}
                      </div>
                    </div>
                    <span className="text-[11px] font-medium text-[#465572] shrink-0">
                      {b.academic_year || academicYear}
                    </span>
                  </div>

                  <dl className="space-y-1.5 text-xs text-[#24324E] pt-2 border-t border-slate-200/70">
                    <div className="flex items-start gap-2">
                      <Clock className="h-3.5 w-3.5 text-[#2563EB] shrink-0 mt-0.5" />
                      <span>
                        <strong className="font-semibold">Timings:</strong>{' '}
                        {b.schedule_summary || 'To be announced'}
                      </span>
                    </div>
                    <div className="flex items-start gap-2">
                      <Calendar className="h-3.5 w-3.5 text-[#2563EB] shrink-0 mt-0.5" />
                      <span>
                        <strong className="font-semibold">Start Date:</strong>{' '}
                        {startFormatted || 'To be announced'}
                      </span>
                    </div>
                    <div className="flex items-start gap-2">
                      <Users className="h-3.5 w-3.5 text-[#2563EB] shrink-0 mt-0.5" />
                      <span className="tabular-nums">
                        <strong className="font-semibold">Available Seats:</strong>{' '}
                        {seatsAvailable !== null
                          ? `${seatsAvailable} of ${b.capacity}`
                          : 'To be announced'}
                      </span>
                    </div>
                    {b.faculty_name && (
                      <div className="flex items-start gap-2">
                        <UserCheck className="h-3.5 w-3.5 text-[#2563EB] shrink-0 mt-0.5" />
                        <span>
                          <strong className="font-semibold">Faculty:</strong> {b.faculty_name}
                        </span>
                      </div>
                    )}
                  </dl>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Footer Actions */}
      <div className="pt-3 flex flex-col-reverse sm:flex-row sm:items-center justify-between gap-2.5 border-t border-slate-300/50">
        <button
          type="button"
          onClick={onClose}
          className="clay-btn clay-btn-light w-full sm:w-auto"
        >
          Close Syllabus
        </button>
        {onApply && (
          <button
            type="button"
            onClick={() => {
              onClose();
              onApply(course.name);
            }}
            className="clay-btn clay-btn-gold w-full sm:w-auto px-6"
          >
            <span>Enquire for {course.name}</span>
            <ArrowRight className="h-4 w-4 shrink-0" />
          </button>
        )}
      </div>
    </div>
  );
}
