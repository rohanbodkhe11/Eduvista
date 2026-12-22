import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Plus,
  ExternalLink,
  X,
  FileText,
  Video,
  FolderOpen,
  ClipboardList,
  Image as ImageIcon,
  Upload,
  Eye,
  Download,
  Trash2,
  Loader2,
  Link2,
} from 'lucide-react';
import type { AppRole, Assignment, AssignmentSubmission, Course, Institute, StudyMaterial, Subject } from '../../types/erp';
import { apiFetchBlob, apiRequest } from '../../services/api';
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

type UploadKind = 'pdf' | 'image' | 'youtube' | 'external_link';
type MaterialFilter = 'all' | 'pdf' | 'image' | 'links';

const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
const ALLOWED_IMAGE_EXTS = ['.png', '.jpg', '.jpeg', '.webp', '.gif'];
const ALLOWED_IMAGE_MIMES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

function isSafeHttpUrl(url?: string | null): boolean {
  if (!url) return false;
  return /^https?:\/\//i.test(url.trim());
}

export function LmsPage({ role, institutes, selectedInstituteId, courses, subjects, onNotify }: LmsPageProps) {
  const [tab, setTab] = useState<'materials' | 'assignments'>('materials');
  const [materialFilter, setMaterialFilter] = useState<MaterialFilter>('all');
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
  const [matType, setMatType] = useState<UploadKind>('pdf');
  const [externalUrl, setExternalUrl] = useState('');
  const [allowDownload, setAllowDownload] = useState(true);
  const [shareInsts, setShareInsts] = useState<string[]>([]);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [localPreviewUrl, setLocalPreviewUrl] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [previewMaterial, setPreviewMaterial] = useState<StudyMaterial | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewMime, setPreviewMime] = useState<string>('');
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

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

  useEffect(() => {
    return () => {
      if (localPreviewUrl) URL.revokeObjectURL(localPreviewUrl);
    };
  }, [localPreviewUrl]);

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  const clearSelectedFile = () => {
    if (localPreviewUrl) {
      URL.revokeObjectURL(localPreviewUrl);
      setLocalPreviewUrl(null);
    }
    setSelectedFile(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const resetUploadModal = () => {
    clearSelectedFile();
    setShowUpload(false);
    setTitle('');
    setDesc('');
    setExternalUrl('');
    setAllowDownload(true);
    setError(null);
    setIsDragging(false);
  };

  const handleFileChosen = (file: File | null) => {
    setError(null);
    if (!file) return;

    const lower = file.name.toLowerCase();
    const isPdf = file.type === 'application/pdf' || lower.endsWith('.pdf');
    const isImg = ALLOWED_IMAGE_MIMES.includes(file.type) || ALLOWED_IMAGE_EXTS.some((ext) => lower.endsWith(ext));

    if (!isPdf && !isImg) {
      setError('Unsupported file type. Please choose a PDF, PNG, JPG, WEBP, or GIF file.');
      return;
    }
    if (file.size === 0) {
      setError('Selected file is empty.');
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      setError('File exceeds the 15 MB limit. Please compress the file and try again.');
      return;
    }

    if (localPreviewUrl) {
      URL.revokeObjectURL(localPreviewUrl);
      setLocalPreviewUrl(null);
    }
    setSelectedFile(file);
    setMatType(isPdf ? 'pdf' : 'image');
    if (isImg) {
      setLocalPreviewUrl(URL.createObjectURL(file));
    }
    if (!title.trim()) {
      setTitle(file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim());
    }
  };

  const handleUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const targetSubject = subjectId || subjects[0]?.id;
    if (!targetSubject) {
      setError('Create a subject in Academics before uploading study materials.');
      return;
    }
    if (shareInsts.length === 0) {
      setError('Select at least one institute to share this material with.');
      return;
    }

    setUploading(true);
    try {
      if (matType === 'pdf' || matType === 'image') {
        if (!selectedFile) {
          setError('Please select a PDF or image file to upload.');
          setUploading(false);
          return;
        }
        const formData = new FormData();
        formData.append('file', selectedFile);
        formData.append('title', title.trim());
        if (desc.trim()) formData.append('description', desc.trim());
        if (courseId || courses[0]?.id) formData.append('course_id', courseId || courses[0].id);
        formData.append('subject_id', targetSubject);
        formData.append('allow_download', String(allowDownload));
        formData.append('institute_ids', JSON.stringify(shareInsts));

        const res = await apiRequest<{ deduplicated?: boolean; storage_mode?: string }>('/api/materials/upload', {
          method: 'POST',
          body: formData,
        });
        resetUploadModal();
        onNotify(
          res.deduplicated
            ? 'Material linked to existing stored file (zero duplicate storage) and shared.'
            : 'Study material uploaded and shared across selected institutes.'
        );
      } else {
        if (!isSafeHttpUrl(externalUrl)) {
          setError('Please enter a valid https:// or http:// link.');
          setUploading(false);
          return;
        }
        await apiRequest('/api/materials', {
          method: 'POST',
          body: JSON.stringify({
            title: title.trim(),
            description: desc.trim(),
            course_id: courseId || courses[0]?.id,
            subject_id: targetSubject,
            material_type: matType,
            external_url: externalUrl.trim(),
            institute_ids: shareInsts,
          }),
        });
        resetUploadModal();
        onNotify('External study resource shared across selected institutes.');
      }
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to publish material.');
    } finally {
      setUploading(false);
    }
  };

  const closePreview = () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl(null);
    setPreviewMime('');
    setPreviewError(null);
    setPreviewMaterial(null);
  };

  const handleOpenPreview = async (m: StudyMaterial) => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl(null);
    setPreviewError(null);
    setPreviewMime('');
    setPreviewMaterial(m);
    setPreviewLoading(true);
    try {
      const { blob, contentType } = await apiFetchBlob(`/api/materials/${m.id}/file`);
      setPreviewMime(contentType || m.mime_type || (m.material_type === 'image' ? 'image/png' : 'application/pdf'));
      setPreviewUrl(URL.createObjectURL(blob));
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : 'Unable to load preview.');
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleDownload = async (m: StudyMaterial) => {
    setDownloadingId(m.id);
    try {
      const { blob, filename } = await apiFetchBlob(`/api/materials/${m.id}/file?download=1`);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename || m.original_filename || `${m.title}.${m.material_type === 'image' ? 'png' : 'pdf'}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to download file.');
    } finally {
      setDownloadingId(null);
    }
  };

  const handleDeleteMaterial = async (id: string) => {
    setDeletingId(id);
    try {
      await apiRequest(`/api/materials/${id}`, { method: 'DELETE' });
      setConfirmDeleteId(null);
      if (previewMaterial?.id === id) closePreview();
      onNotify('Study material removed.');
      load();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to delete material.');
    } finally {
      setDeletingId(null);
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

  const filteredMaterials = useMemo(() => {
    if (materialFilter === 'pdf') return materials.filter((m) => m.material_type === 'pdf' || m.material_type === 'document' || m.material_type === 'practice_sheet');
    if (materialFilter === 'image') return materials.filter((m) => m.material_type === 'image');
    if (materialFilter === 'links') return materials.filter((m) => m.material_type === 'youtube' || m.material_type === 'video' || m.material_type === 'external_link');
    return materials;
  }, [materials, materialFilter]);

  const counts = useMemo(
    () => ({
      all: materials.length,
      pdf: materials.filter((m) => m.material_type === 'pdf' || m.material_type === 'document' || m.material_type === 'practice_sheet').length,
      image: materials.filter((m) => m.material_type === 'image').length,
      links: materials.filter((m) => m.material_type === 'youtube' || m.material_type === 'video' || m.material_type === 'external_link').length,
    }),
    [materials]
  );

  const isFileUploadMode = matType === 'pdf' || matType === 'image';

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-white">Study Materials & LMS</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Upload PDF notes, board photos, diagrams, and lecture links once and share them securely across institutes.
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
              onClick={() => { setError(null); setMatType('pdf'); setShowUpload(true); }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500"
            >
              <Upload className="h-3.5 w-3.5" /> Upload PDF / Image
            </button>
          </div>
        )}
      </div>

      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="inline-flex p-1 bg-slate-100 dark:bg-slate-800 rounded-lg self-start">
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

        {tab === 'materials' && materials.length > 0 && (
          <div className="inline-flex flex-wrap gap-1.5">
            {([
              { id: 'all', label: `All (${counts.all})` },
              { id: 'pdf', label: `PDFs (${counts.pdf})` },
              { id: 'image', label: `Images (${counts.image})` },
              { id: 'links', label: `Links (${counts.links})` },
            ] as const).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setMaterialFilter(f.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition ${
                  materialFilter === f.id
                    ? 'border-blue-600 bg-blue-600 text-white'
                    : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {loading ? (
        <div className="h-40 animate-pulse rounded-xl bg-slate-200 dark:bg-slate-800" />
      ) : tab === 'materials' ? (
        filteredMaterials.length === 0 ? (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
            <EmptyState
              icon={FolderOpen}
              title={materials.length === 0 ? 'No study materials uploaded' : 'No matching study materials'}
              description={
                materials.length === 0
                  ? 'Upload PDF notes, handwritten images/diagrams, or lecture links once and share them across selected institutes.'
                  : 'Try switching the filter above to view all uploaded resources.'
              }
              actionLabel={materials.length === 0 && isStaff ? 'Upload PDF / Image' : undefined}
              onAction={materials.length === 0 && isStaff ? () => { setError(null); setMatType('pdf'); setShowUpload(true); } : undefined}
            />
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {filteredMaterials.map((m) => {
              const sub = subjects.find((s) => s.id === m.subject_id)?.name || 'Subject';
              const crs = courses.find((c) => c.id === m.course_id)?.code || 'Course';
              const hasUploadedFile = Boolean(m.has_file || m.file_id || m.storage_path);
              const isImage = m.material_type === 'image';
              const isVideo = m.material_type === 'youtube' || m.material_type === 'video';
              const canDownload = hasUploadedFile && (isStaff || m.allow_download !== false);
              return (
                <div key={m.id} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 flex flex-col justify-between gap-4">
                  <div>
                    <div className="flex items-center justify-between text-xs text-slate-500">
                      <span className="truncate pr-2">{crs} · {sub}</span>
                      <span className="uppercase font-mono shrink-0">{m.material_type === 'external_link' ? 'LINK' : m.material_type}</span>
                    </div>
                    <h2 className="mt-2 font-display text-base font-semibold text-slate-900 dark:text-white flex items-start gap-2">
                      {isVideo ? (
                        <Video className="h-4 w-4 text-rose-600 shrink-0 mt-1" />
                      ) : isImage ? (
                        <ImageIcon className="h-4 w-4 text-violet-600 shrink-0 mt-1" />
                      ) : m.material_type === 'external_link' ? (
                        <Link2 className="h-4 w-4 text-blue-600 shrink-0 mt-1" />
                      ) : (
                        <FileText className="h-4 w-4 text-blue-600 shrink-0 mt-1" />
                      )}
                      <span className="break-words">{m.title}</span>
                    </h2>
                    {m.description && <p className="mt-2 text-xs text-slate-600 dark:text-slate-300 leading-relaxed line-clamp-3">{m.description}</p>}
                    {m.original_filename && (
                      <p className="mt-2 text-[11px] font-mono text-slate-400 truncate" title={m.original_filename}>
                        {m.original_filename}
                      </p>
                    )}
                  </div>

                  <div className="border-t border-slate-100 dark:border-slate-800 pt-3 space-y-2.5">
                    <div className="flex items-center justify-between text-[11px] text-slate-500 tabular-nums">
                      <span>
                        {hasUploadedFile ? formatBytes(m.size_bytes) : 'External link'} · {m.institute_ids.length} campus{m.institute_ids.length === 1 ? '' : 'es'}
                      </span>
                      <span>{formatDate(m.created_at)}</span>
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        {hasUploadedFile ? (
                          <>
                            <button
                              type="button"
                              onClick={() => handleOpenPreview(m)}
                              className="inline-flex items-center gap-1 rounded-md bg-blue-50 dark:bg-blue-950/60 px-2.5 py-1.5 text-xs font-semibold text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/60"
                            >
                              <Eye className="h-3.5 w-3.5" /> View
                            </button>
                            {canDownload && (
                              <button
                                type="button"
                                disabled={downloadingId === m.id}
                                onClick={() => handleDownload(m)}
                                className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
                              >
                                {downloadingId === m.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                                Download
                              </button>
                            )}
                          </>
                        ) : isSafeHttpUrl(m.external_url) ? (
                          <a
                            href={m.external_url!}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 rounded-md bg-blue-50 dark:bg-blue-950/60 px-2.5 py-1.5 text-xs font-semibold text-blue-700 dark:text-blue-300 hover:bg-blue-100"
                          >
                            Open Link <ExternalLink className="h-3 w-3" />
                          </a>
                        ) : (
                          <span className="font-mono text-[11px] text-slate-400">No file attached</span>
                        )}
                      </div>

                      {isStaff && (
                        confirmDeleteId === m.id ? (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={deletingId === m.id}
                              onClick={() => handleDeleteMaterial(m.id)}
                              className="rounded bg-rose-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
                            >
                              {deletingId === m.id ? '...' : 'Confirm'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="rounded border border-slate-200 dark:border-slate-700 px-2 py-1 text-[11px] text-slate-600 dark:text-slate-300"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(m.id)}
                            title="Delete material"
                            className="rounded-md p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )
                      )}
                    </div>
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
              <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">Upload & Share Resource</h2>
              <button type="button" onClick={resetUploadModal}><X className="h-5 w-5 text-slate-400" /></button>
            </div>
            {error && <div className="rounded-lg bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">{error}</div>}

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {([
                { id: 'pdf', label: 'PDF', icon: FileText },
                { id: 'image', label: 'Image', icon: ImageIcon },
                { id: 'youtube', label: 'YouTube', icon: Video },
                { id: 'external_link', label: 'Web Link', icon: Link2 },
              ] as const).map((opt) => {
                const Icon = opt.icon;
                const active = matType === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => {
                      setError(null);
                      setMatType(opt.id);
                      if (opt.id === 'youtube' || opt.id === 'external_link') {
                        clearSelectedFile();
                      }
                    }}
                    className={`flex items-center justify-center gap-1.5 rounded-lg border px-2.5 py-2 text-xs font-semibold transition ${
                      active
                        ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300'
                        : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    {opt.label}
                  </button>
                );
              })}
            </div>

            {isFileUploadMode ? (
              <div className="space-y-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".pdf,.png,.jpg,.jpeg,.webp,.gif,application/pdf,image/png,image/jpeg,image/webp,image/gif"
                  className="hidden"
                  onChange={(e) => handleFileChosen(e.target.files?.[0] || null)}
                />
                <div
                  onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
                  onDragLeave={() => setIsDragging(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setIsDragging(false);
                    handleFileChosen(e.dataTransfer.files?.[0] || null);
                  }}
                  onClick={() => fileInputRef.current?.click()}
                  className={`cursor-pointer rounded-xl border-2 border-dashed p-5 text-center transition ${
                    isDragging
                      ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/40'
                      : 'border-slate-300 dark:border-slate-700 hover:border-blue-500 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                  }`}
                >
                  {selectedFile ? (
                    <div className="flex flex-col items-center gap-2">
                      {localPreviewUrl ? (
                        <img src={localPreviewUrl} alt="Selected preview" className="max-h-36 rounded-lg border border-slate-200 dark:border-slate-700 object-contain" />
                      ) : (
                        <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-blue-100 dark:bg-blue-950 text-blue-600">
                          <FileText className="h-6 w-6" />
                        </div>
                      )}
                      <div className="text-xs font-semibold text-slate-900 dark:text-white break-all">{selectedFile.name}</div>
                      <div className="text-[11px] text-slate-500 tabular-nums">
                        {formatBytes(selectedFile.size)} · Click to replace
                      </div>
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); clearSelectedFile(); }}
                        className="text-[11px] font-semibold text-rose-600 hover:underline"
                      >
                        Remove file
                      </button>
                    </div>
                  ) : (
                    <div className="flex flex-col items-center gap-1.5">
                      <div className="flex h-10 w-10 items-center justify-center rounded-full bg-blue-50 dark:bg-blue-950 text-blue-600">
                        <Upload className="h-5 w-5" />
                      </div>
                      <p className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                        Click or drag & drop a PDF or image file
                      </p>
                      <p className="text-[11px] text-slate-500">
                        Supports PDF, PNG, JPG, WEBP, GIF · Max 15 MB
                      </p>
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <input
                required
                type="url"
                value={externalUrl}
                onChange={(e) => setExternalUrl(e.target.value)}
                placeholder={matType === 'youtube' ? 'https://www.youtube.com/watch?v=...' : 'https://...'}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm"
              />
            )}

            <input
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Material title"
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm"
            />
            <textarea
              rows={2}
              value={desc}
              onChange={(e) => setDesc(e.target.value)}
              placeholder="Short description or chapter notes"
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm"
            />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <select value={courseId} onChange={(e) => setCourseId(e.target.value)} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm">
                {courses.map((c) => <option key={c.id} value={c.id}>{c.code}</option>)}
              </select>
              <select required value={subjectId} onChange={(e) => setSubjectId(e.target.value)} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm">
                {subjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </div>

            {isFileUploadMode && (
              <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={allowDownload}
                  onChange={(e) => setAllowDownload(e.target.checked)}
                />
                Allow students to download this file
              </label>
            )}

            <div>
              <div className="text-xs font-medium mb-1.5 text-slate-700 dark:text-slate-200">Share with institutes (uploaded once)</div>
              <div className="flex flex-wrap gap-3">
                {institutes.map((i) => (
                  <label key={i.id} className="flex items-center gap-1.5 text-xs text-slate-700 dark:text-slate-300">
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
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" disabled={uploading} onClick={resetUploadModal} className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold">Cancel</button>
              <button type="submit" disabled={uploading} className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-60">
                {uploading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {uploading ? 'Uploading...' : isFileUploadMode ? 'Upload & Share' : 'Publish Resource'}
              </button>
            </div>
          </form>
        </div>
      )}

      {previewMaterial && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-xs">
          <div className="w-full max-w-4xl max-h-[90vh] flex flex-col rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 px-5 py-3.5">
              <div className="min-w-0">
                <h2 className="font-display text-sm sm:text-base font-semibold text-slate-900 dark:text-white truncate">{previewMaterial.title}</h2>
                <p className="text-[11px] text-slate-500 truncate">
                  {previewMaterial.original_filename || previewMaterial.material_type.toUpperCase()} · {formatBytes(previewMaterial.size_bytes)}
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {(isStaff || previewMaterial.allow_download !== false) && (
                  <button
                    type="button"
                    disabled={downloadingId === previewMaterial.id}
                    onClick={() => handleDownload(previewMaterial)}
                    className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
                  >
                    <Download className="h-3.5 w-3.5" /> Download
                  </button>
                )}
                <button type="button" onClick={closePreview} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800">
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-auto bg-slate-100 dark:bg-slate-950 flex items-center justify-center p-4 min-h-[320px]">
              {previewLoading ? (
                <div className="flex items-center gap-2 text-sm text-slate-500">
                  <Loader2 className="h-5 w-5 animate-spin" /> Loading preview...
                </div>
              ) : previewError ? (
                <div className="text-sm text-rose-600 dark:text-rose-400">{previewError}</div>
              ) : previewUrl ? (
                previewMime.startsWith('image/') || previewMaterial.material_type === 'image' ? (
                  <img src={previewUrl} alt={previewMaterial.title} className="max-h-[72vh] w-auto rounded-lg shadow-md object-contain" />
                ) : (
                  <iframe
                    src={previewUrl}
                    title={previewMaterial.title}
                    className="w-full h-[72vh] rounded-lg border border-slate-200 dark:border-slate-800 bg-white"
                  />
                )
              ) : null}
            </div>
          </div>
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
              <select required value={subjectId} onChange={(e) => setSubjectId(e.target.value)} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm">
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
