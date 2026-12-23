import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  BookOpen,
  ChevronRight,
  ClipboardList,
  Download,
  ExternalLink,
  Eye,
  FileQuestion,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Grid3X3,
  HelpCircle,
  Image as ImageIcon,
  Layers,
  Link2,
  List,
  Loader2,
  Pencil,
  PlayCircle,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  Video,
  X,
} from 'lucide-react';
import {
  DEFAULT_MATERIAL_CATEGORIES,
  type AppRole,
  type Assignment,
  type AssignmentSubmission,
  type Batch,
  type Chapter,
  type Course,
  type Institute,
  type StudyMaterial,
  type StudyMaterialFolder,
  type StudyMaterialLibraryResponse,
  type Subject,
} from '../../types/erp';
import { apiFetchBlob, apiRequest } from '../../services/api';
import { queryCache, useCachedQuery, useDebouncedValue } from '../../services/queryCache';
import { formatBytes, formatDate } from '../../utils/format';
import { EmptyState } from '../../components/ui/EmptyState';

interface LmsPageProps {
  role: AppRole;
  institutes: Institute[];
  selectedInstituteId: string;
  courses: Course[];
  subjects: Subject[];
  chapters?: Chapter[];
  batches?: Batch[];
  onNotify: (msg: string) => void;
}

type UploadKind = 'pdf' | 'image' | 'youtube' | 'external_link';
type ViewMode = 'grid' | 'list';
type BrowseLevel = 'root' | 'exam' | 'subject' | 'chapter' | 'files';

const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
const ALLOWED_IMAGE_EXTS = ['.png', '.jpg', '.jpeg', '.webp', '.gif'];
const ALLOWED_IMAGE_MIMES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

const CATEGORY_META: Record<
  string,
  {
    icon: React.ComponentType<{ className?: string }>;
    tileBg: string;
    iconColor: string;
    badgeBg: string;
    subtitle: string;
  }
> = {
  Notes: {
    icon: FileText,
    tileBg: 'bg-blue-50 dark:bg-blue-500/15 border-blue-200/80 dark:border-blue-500/30',
    iconColor: 'text-blue-600 dark:text-blue-300',
    badgeBg: 'bg-blue-100 text-blue-700 dark:bg-blue-500/20 dark:text-blue-200',
    subtitle: 'PDFs, summaries & board notes',
  },
  MCQs: {
    icon: HelpCircle,
    tileBg: 'bg-violet-50 dark:bg-violet-500/15 border-violet-200/80 dark:border-violet-500/30',
    iconColor: 'text-violet-600 dark:text-violet-300',
    badgeBg: 'bg-violet-100 text-violet-700 dark:bg-violet-500/20 dark:text-violet-200',
    subtitle: 'Practice sheets & objective sets',
  },
  'Question Papers': {
    icon: FileQuestion,
    tileBg: 'bg-amber-50 dark:bg-amber-500/15 border-amber-200/80 dark:border-amber-500/30',
    iconColor: 'text-amber-600 dark:text-amber-300',
    badgeBg: 'bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-200',
    subtitle: 'Previous year & mock papers',
  },
  Videos: {
    icon: PlayCircle,
    tileBg: 'bg-rose-50 dark:bg-rose-500/15 border-rose-200/80 dark:border-rose-500/30',
    iconColor: 'text-rose-600 dark:text-rose-300',
    badgeBg: 'bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-200',
    subtitle: 'Recorded lectures & video links',
  },
  'Other Materials': {
    icon: Folder,
    tileBg: 'bg-emerald-50 dark:bg-emerald-500/15 border-emerald-200/80 dark:border-emerald-500/30',
    iconColor: 'text-emerald-600 dark:text-emerald-300',
    badgeBg: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-200',
    subtitle: 'Formula sheets, diagrams & links',
  },
};

function isSafeHttpUrl(url?: string | null): boolean {
  if (!url) return false;
  return /^https?:\/\//i.test(url.trim());
}

function extractYouTubeId(url?: string | null): string | null {
  if (!url || !isSafeHttpUrl(url)) return null;
  const trimmed = url.trim();
  const patterns = [
    /(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/|youtube\.com\/shorts\/)([A-Za-z0-9_-]{11})/,
  ];
  for (const re of patterns) {
    const m = trimmed.match(re);
    if (m && m[1]) return m[1];
  }
  return null;
}

export function LmsPage({
  role,
  institutes,
  selectedInstituteId,
  courses,
  subjects,
  chapters = [],
  batches = [],
  onNotify,
}: LmsPageProps) {
  const isStaff = role === 'superadmin' || role === 'owner' || role === 'teacher';

  const [tab, setTab] = useState<'materials' | 'assignments'>('materials');
  const [viewMode, setViewMode] = useState<ViewMode>('grid');
  const [searchInput, setSearchInput] = useState('');
  const debouncedSearch = useDebouncedValue(searchInput, 260);

  // Navigation hierarchy: Study Material → Exam Type → Subject → Chapter → Category → Files
  const [selectedExam, setSelectedExam] = useState<string | null>(null);
  const [selectedSubjectId, setSelectedSubjectId] = useState<string | null>(null);
  const [selectedChapterId, setSelectedChapterId] = useState<string | null>(null);
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null);
  const [selectedCustomFolderId, setSelectedCustomFolderId] = useState<string | null>(null);
  const [batchFilter, setBatchFilter] = useState<string>('all');

  // Upload / Create Link modal state
  const [showUpload, setShowUpload] = useState(false);
  const [matType, setMatType] = useState<UploadKind>('pdf');
  const [title, setTitle] = useState('');
  const [desc, setDesc] = useState('');
  const [formExamType, setFormExamType] = useState('');
  const [formCourseId, setFormCourseId] = useState('');
  const [formSubjectId, setFormSubjectId] = useState('');
  const [formChapterId, setFormChapterId] = useState('');
  const [formCategory, setFormCategory] = useState<string>('Notes');
  const [formCustomFolderId, setFormCustomFolderId] = useState('');
  const [formClassStandard, setFormClassStandard] = useState('');
  const [formBatchIds, setFormBatchIds] = useState<string[]>([]);
  const [externalUrl, setExternalUrl] = useState('');
  const [allowDownload, setAllowDownload] = useState(true);
  const [shareInsts, setShareInsts] = useState<string[]>([]);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [localPreviewUrl, setLocalPreviewUrl] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Create custom folder modal
  const [showFolderModal, setShowFolderModal] = useState(false);
  const [folderName, setFolderName] = useState('');
  const [folderCategory, setFolderCategory] = useState<string>('Other Materials');
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [confirmDeleteFolderId, setConfirmDeleteFolderId] = useState<string | null>(null);

  // Edit / Move modal
  const [editingMaterial, setEditingMaterial] = useState<StudyMaterial | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editCategory, setEditCategory] = useState<string>('Notes');
  const [editExamType, setEditExamType] = useState('');
  const [editCourseId, setEditCourseId] = useState('');
  const [editSubjectId, setEditSubjectId] = useState('');
  const [editChapterId, setEditChapterId] = useState('');
  const [editCustomFolderId, setEditCustomFolderId] = useState('');
  const [editClassStandard, setEditClassStandard] = useState('');
  const [editBatchIds, setEditBatchIds] = useState<string[]>([]);
  const [editInstIds, setEditInstIds] = useState<string[]>([]);
  const [editUrl, setEditUrl] = useState('');
  const [editAllowDownload, setEditAllowDownload] = useState(true);
  const [editPublished, setEditPublished] = useState(true);
  const [savingEdit, setSavingEdit] = useState(false);

  // Preview & Delete state
  const [previewMaterial, setPreviewMaterial] = useState<StudyMaterial | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewMime, setPreviewMime] = useState<string>('');
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // Assignments state
  const [showCreateAssignment, setShowCreateAssignment] = useState(false);
  const [aTitle, setATitle] = useState('');
  const [aDesc, setADesc] = useState('');
  const [aMarks, setAMarks] = useState(20);
  const [aDue, setADue] = useState('');
  const [aSubjectId, setASubjectId] = useState('');
  const [submittingAsgn, setSubmittingAsgn] = useState<string | null>(null);
  const [asgnResponse, setAsgnResponse] = useState('');

  // Build library API query URL
  const libraryParams = useMemo(() => {
    const p = new URLSearchParams();
    p.set('instituteId', selectedInstituteId);
    if (selectedExam) p.set('examType', selectedExam);
    if (selectedSubjectId) p.set('subjectId', selectedSubjectId);
    if (selectedChapterId) p.set('chapterId', selectedChapterId);
    if (selectedCategory) p.set('category', selectedCategory);
    if (selectedCustomFolderId) p.set('customFolderId', selectedCustomFolderId);
    if (batchFilter !== 'all') p.set('batchId', batchFilter);
    if (debouncedSearch.trim()) p.set('search', debouncedSearch.trim());
    return p.toString();
  }, [selectedInstituteId, selectedExam, selectedSubjectId, selectedChapterId, selectedCategory, selectedCustomFolderId, batchFilter, debouncedSearch]);

  const libraryQuery = useCachedQuery<StudyMaterialLibraryResponse>(
    `materials:library:${libraryParams}`,
    (signal) => apiRequest<StudyMaterialLibraryResponse>(`/api/materials/library?${libraryParams}`, { signal }),
    { staleTimeMs: 25_000, enabled: tab === 'materials' }
  );

  const assignmentsQuery = useCachedQuery<{ items: Assignment[]; submissions: AssignmentSubmission[] }>(
    `assignments:${selectedInstituteId}`,
    (signal) => apiRequest<{ items: Assignment[]; submissions: AssignmentSubmission[] }>('/api/assignments', { signal }),
    { staleTimeMs: 25_000, enabled: tab === 'assignments' }
  );

  const materials = libraryQuery.data?.items || [];
  const folders = libraryQuery.data?.folders || [];
  const counts = libraryQuery.data?.counts;
  const assignments = assignmentsQuery.data?.items || [];
  const submissions = assignmentsQuery.data?.submissions || [];

  const invalidateMaterials = useCallback(() => {
    queryCache.invalidate('materials:library:');
    void libraryQuery.refetch();
  }, [libraryQuery]);

  // Derived real Exam Type options from courses + DB counts (zero hardcoded subjects/chapters)
  const examOptions = useMemo(() => {
    const set = new Set<string>();
    for (const c of courses) {
      const label = (c.exam_target || c.code || '').trim();
      if (label) set.add(label);
    }
    if (counts?.by_exam) {
      for (const k of Object.keys(counts.by_exam)) {
        if (k && k.trim()) set.add(k.trim());
      }
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [courses, counts]);

  // Courses matching selected exam
  const examCourses = useMemo(() => {
    if (!selectedExam) return courses;
    return courses.filter(
      (c) => (c.exam_target || c.code || '').trim().toLowerCase() === selectedExam.trim().toLowerCase()
    );
  }, [courses, selectedExam]);

  // Subjects scoped to selected exam (from real DB courses)
  const scopedSubjects = useMemo(() => {
    if (!selectedExam) return subjects;
    const courseIds = new Set(examCourses.map((c) => c.id));
    const direct = subjects.filter((s) => courseIds.has(s.course_id));
    return direct.length > 0 ? direct : subjects;
  }, [subjects, selectedExam, examCourses]);

  // Chapters scoped to selected subject (from real DB chapters)
  const scopedChapters = useMemo(() => {
    if (!selectedSubjectId) return [];
    return chapters
      .filter((ch) => ch.subject_id === selectedSubjectId)
      .sort((a, b) => (a.chapter_number || 0) - (b.chapter_number || 0));
  }, [chapters, selectedSubjectId]);

  const formChapters = useMemo(() => {
    if (!formSubjectId) return [];
    return chapters
      .filter((ch) => ch.subject_id === formSubjectId)
      .sort((a, b) => (a.chapter_number || 0) - (b.chapter_number || 0));
  }, [chapters, formSubjectId]);

  const editChapters = useMemo(() => {
    if (!editSubjectId) return [];
    return chapters
      .filter((ch) => ch.subject_id === editSubjectId)
      .sort((a, b) => (a.chapter_number || 0) - (b.chapter_number || 0));
  }, [chapters, editSubjectId]);

  const scopedBatches = useMemo(() => {
    if (selectedInstituteId === 'all') return batches;
    return batches.filter((b) => b.institute_id === selectedInstituteId);
  }, [batches, selectedInstituteId]);

  const visibleCustomFolders = useMemo(() => {
    return folders.filter((f) => {
      if (selectedCustomFolderId) return f.parent_folder_id === selectedCustomFolderId;
      if (f.parent_folder_id) return false;
      if (selectedExam && f.exam_type && f.exam_type.toLowerCase() !== selectedExam.toLowerCase()) return false;
      if (selectedSubjectId && f.subject_id && f.subject_id !== selectedSubjectId) return false;
      if (selectedChapterId && f.chapter_id && f.chapter_id !== selectedChapterId) return false;
      if (selectedCategory && f.category.toLowerCase() !== selectedCategory.toLowerCase()) return false;
      return true;
    });
  }, [folders, selectedExam, selectedSubjectId, selectedChapterId, selectedCategory, selectedCustomFolderId]);

  const selectedSubject = useMemo(() => subjects.find((s) => s.id === selectedSubjectId) || null, [subjects, selectedSubjectId]);
  const selectedChapter = useMemo(() => chapters.find((c) => c.id === selectedChapterId) || null, [chapters, selectedChapterId]);
  const selectedCustomFolder = useMemo(() => folders.find((f) => f.id === selectedCustomFolderId) || null, [folders, selectedCustomFolderId]);

  const isFilteringDirectly = Boolean(debouncedSearch.trim() || batchFilter !== 'all' || selectedCategory || selectedCustomFolderId);

  // Determine current folder navigation level
  const browseLevel: BrowseLevel = useMemo(() => {
    if (isFilteringDirectly) return 'files';
    if (selectedChapterId) return 'files';
    if (selectedSubjectId) return 'chapter';
    if (selectedExam) return 'subject';
    return 'root';
  }, [isFilteringDirectly, selectedChapterId, selectedSubjectId, selectedExam]);

  // Seed default form selections
  useEffect(() => {
    if (!aSubjectId && subjects[0]) setASubjectId(subjects[0].id);
  }, [aSubjectId, subjects]);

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

  const openUploadModal = (kind: UploadKind = 'pdf') => {
    setFormError(null);
    setMatType(kind);
    const defaultCategory =
      selectedCategory || (kind === 'youtube' ? 'Videos' : kind === 'external_link' ? 'Other Materials' : 'Notes');
    setFormCategory(defaultCategory);
    setFormExamType(selectedExam || '');
    const defaultCourse = examCourses[0]?.id || courses[0]?.id || '';
    setFormCourseId(defaultCourse);
    setFormSubjectId(selectedSubjectId || scopedSubjects[0]?.id || subjects[0]?.id || '');
    setFormChapterId(selectedChapterId || '');
    setFormCustomFolderId(selectedCustomFolderId || '');
    setFormClassStandard('');
    setFormBatchIds(batchFilter !== 'all' ? [batchFilter] : []);
    setShareInsts(
      selectedInstituteId !== 'all'
        ? [selectedInstituteId]
        : institutes.map((i) => i.id)
    );
    setShowUpload(true);
  };

  const openEditModal = (m: StudyMaterial) => {
    setFormError(null);
    setEditingMaterial(m);
    setEditTitle(m.title);
    setEditDesc(m.description || '');
    setEditCategory(m.folder_category || 'Other Materials');
    setEditExamType(m.exam_type || '');
    setEditCourseId(m.course_id || '');
    setEditSubjectId(m.subject_id || '');
    setEditChapterId(m.chapter_id || '');
    setEditCustomFolderId(m.custom_folder_id || '');
    setEditClassStandard(m.class_standard || '');
    setEditBatchIds(Array.isArray(m.batch_ids) ? m.batch_ids : []);
    setEditInstIds(Array.isArray(m.institute_ids) ? m.institute_ids : []);
    setEditUrl(m.external_url || '');
    setEditAllowDownload(m.allow_download !== false);
    setEditPublished(m.is_published !== false);
  };

  const handleBack = () => {
    if (selectedCustomFolderId) {
      const cur = folders.find((f) => f.id === selectedCustomFolderId);
      setSelectedCustomFolderId(cur?.parent_folder_id || null);
      return;
    }
    if (selectedCategory) {
      setSelectedCategory(null);
      return;
    }
    if (selectedChapterId) {
      setSelectedChapterId(null);
      return;
    }
    if (selectedSubjectId) {
      setSelectedSubjectId(null);
      return;
    }
    if (selectedExam) {
      setSelectedExam(null);
    }
  };

  const resetNavigation = () => {
    setSelectedExam(null);
    setSelectedSubjectId(null);
    setSelectedChapterId(null);
    setSelectedCategory(null);
    setSelectedCustomFolderId(null);
    setBatchFilter('all');
    setSearchInput('');
  };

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
    setFormError(null);
    setIsDragging(false);
  };

  const handleFileChosen = (file: File | null) => {
    setFormError(null);
    if (!file) return;
    const lower = file.name.toLowerCase();
    const isPdf = file.type === 'application/pdf' || lower.endsWith('.pdf');
    const isImg = ALLOWED_IMAGE_MIMES.includes(file.type) || ALLOWED_IMAGE_EXTS.some((ext) => lower.endsWith(ext));
    if (!isPdf && !isImg) {
      setFormError('Unsupported file format. Please choose a PDF, PNG, JPG, WEBP, or GIF file.');
      return;
    }
    if (file.size === 0) {
      setFormError('Selected file is empty.');
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      setFormError('File exceeds the 15 MB limit. Please compress the file and try again.');
      return;
    }
    if (localPreviewUrl) {
      URL.revokeObjectURL(localPreviewUrl);
      setLocalPreviewUrl(null);
    }
    setSelectedFile(file);
    setMatType(isPdf ? 'pdf' : 'image');
    if (isImg) setLocalPreviewUrl(URL.createObjectURL(file));
    if (!title.trim()) {
      setTitle(file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim());
    }
  };

  const handleUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const targetSubject = formSubjectId || subjects[0]?.id;
    if (!targetSubject) {
      setFormError('Create a subject in Courses & Batches before uploading study materials.');
      return;
    }
    if (shareInsts.length === 0) {
      setFormError('Select at least one institute to share this material with.');
      return;
    }
    setUploading(true);
    try {
      if (matType === 'pdf' || matType === 'image') {
        if (!selectedFile) {
          setFormError('Please select a PDF or image file to upload.');
          setUploading(false);
          return;
        }
        const fd = new FormData();
        fd.append('file', selectedFile);
        fd.append('title', title.trim());
        if (desc.trim()) fd.append('description', desc.trim());
        if (formCourseId) fd.append('course_id', formCourseId);
        fd.append('subject_id', targetSubject);
        if (formChapterId) fd.append('chapter_id', formChapterId);
        fd.append('folder_category', formCategory);
        if (formExamType.trim()) fd.append('exam_type', formExamType.trim());
        if (formClassStandard.trim()) fd.append('class_standard', formClassStandard.trim());
        if (formCustomFolderId) fd.append('custom_folder_id', formCustomFolderId);
        fd.append('batch_ids', JSON.stringify(formBatchIds));
        fd.append('allow_download', String(allowDownload));
        fd.append('institute_ids', JSON.stringify(shareInsts));
        const res = await apiRequest<{ deduplicated?: boolean }>('/api/materials/upload', {
          method: 'POST',
          body: fd,
        });
        resetUploadModal();
        onNotify(
          res.deduplicated
            ? 'Material linked to existing stored file (zero duplicate storage) and filed into folder.'
            : 'Study material uploaded and saved to folder.'
        );
      } else {
        if (!isSafeHttpUrl(externalUrl)) {
          setFormError('Please enter a valid https:// or http:// link.');
          setUploading(false);
          return;
        }
        await apiRequest('/api/materials', {
          method: 'POST',
          body: JSON.stringify({
            title: title.trim(),
            description: desc.trim(),
            course_id: formCourseId || null,
            subject_id: targetSubject,
            chapter_id: formChapterId || null,
            material_type: matType,
            external_url: externalUrl.trim(),
            folder_category: formCategory,
            exam_type: formExamType.trim() || null,
            class_standard: formClassStandard.trim() || null,
            custom_folder_id: formCustomFolderId || null,
            batch_ids: formBatchIds,
            institute_ids: shareInsts,
          }),
        });
        resetUploadModal();
        onNotify('Study link added to folder.');
      }
      invalidateMaterials();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to save material.');
    } finally {
      setUploading(false);
    }
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingMaterial) return;
    setFormError(null);
    if (editInstIds.length === 0) {
      setFormError('Select at least one institute.');
      return;
    }
    if (editUrl && !isSafeHttpUrl(editUrl)) {
      setFormError('External link must start with https:// or http://.');
      return;
    }
    setSavingEdit(true);
    try {
      await apiRequest(`/api/materials/${editingMaterial.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          title: editTitle.trim(),
          description: editDesc.trim() || null,
          folder_category: editCategory,
          exam_type: editExamType.trim() || null,
          course_id: editCourseId || null,
          subject_id: editSubjectId || undefined,
          chapter_id: editChapterId || null,
          custom_folder_id: editCustomFolderId || null,
          class_standard: editClassStandard.trim() || null,
          batch_ids: editBatchIds,
          institute_ids: editInstIds,
          allow_download: editAllowDownload,
          is_published: editPublished,
          external_url: editingMaterial.has_file ? undefined : editUrl.trim() || null,
        }),
      });
      setEditingMaterial(null);
      onNotify('Study material updated.');
      invalidateMaterials();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to update material.');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleCreateFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!folderName.trim()) return;
    setFormError(null);
    setCreatingFolder(true);
    try {
      await apiRequest('/api/materials/folders', {
        method: 'POST',
        body: JSON.stringify({
          name: folderName.trim(),
          parent_folder_id: selectedCustomFolderId || null,
          exam_type: selectedExam || null,
          subject_id: selectedSubjectId || null,
          chapter_id: selectedChapterId || null,
          category: selectedCategory || folderCategory,
          institute_ids: selectedInstituteId !== 'all' ? [selectedInstituteId] : institutes.map((i) => i.id),
          batch_ids: batchFilter !== 'all' ? [batchFilter] : [],
        }),
      });
      setFolderName('');
      setShowFolderModal(false);
      onNotify('Folder created.');
      invalidateMaterials();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to create folder.');
    } finally {
      setCreatingFolder(false);
    }
  };

  const handleDeleteFolder = async (id: string) => {
    try {
      await apiRequest(`/api/materials/folders/${id}`, { method: 'DELETE' });
      setConfirmDeleteFolderId(null);
      if (selectedCustomFolderId === id) setSelectedCustomFolderId(null);
      onNotify('Folder removed (materials inside were preserved).');
      invalidateMaterials();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to remove folder.');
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

    if (!m.has_file && !m.file_id && !m.storage_path) {
      setPreviewLoading(false);
      return;
    }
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
      invalidateMaterials();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to delete material.');
    } finally {
      setDeletingId(null);
    }
  };

  const handleCreateAssignment = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    try {
      await apiRequest('/api/assignments', {
        method: 'POST',
        body: JSON.stringify({
          institute_id: selectedInstituteId !== 'all' ? selectedInstituteId : null,
          course_id: courses[0]?.id || null,
          subject_id: aSubjectId || subjects[0]?.id,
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
      queryCache.invalidate('assignments:');
      void assignmentsQuery.refetch();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to create assignment.');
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
    queryCache.invalidate('assignments:');
    void assignmentsQuery.refetch();
  };

  const getCategoryCount = (cat: string) =>
    counts?.scoped_category?.[cat] ?? counts?.by_category?.[cat] ?? 0;

  const isFileUploadMode = matType === 'pdf' || matType === 'image';
  const hasActiveNav = Boolean(selectedExam || selectedSubjectId || selectedChapterId || selectedCategory || selectedCustomFolderId);

  const renderMaterialCard = (m: StudyMaterial) => {
    const sub = m.subject_name || subjects.find((s) => s.id === m.subject_id)?.name || 'Subject';
    const ch = m.chapter_name || (m.chapter_id ? chapters.find((c) => c.id === m.chapter_id)?.name : null);
    const hasUploadedFile = Boolean(m.has_file || m.file_id || m.storage_path);
    const isImage = m.material_type === 'image';
    const isVideo = m.material_type === 'youtube' || m.material_type === 'video';
    const ytId = extractYouTubeId(m.external_url);
    const canDownload = hasUploadedFile && (isStaff || m.allow_download !== false);
    const cat = m.folder_category || 'Other Materials';
    const meta = CATEGORY_META[cat] || CATEGORY_META['Other Materials'];

    if (viewMode === 'list') {
      return (
        <div
          key={m.id}
          className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 sm:px-4 hover:border-blue-300 dark:hover:border-blue-700/60 transition"
        >
          <div className="flex items-start gap-3 min-w-0 flex-1">
            <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border ${meta.tileBg}`}>
              {isVideo ? (
                <Video className="h-4 w-4 text-rose-600 dark:text-rose-300" />
              ) : isImage ? (
                <ImageIcon className="h-4 w-4 text-violet-600 dark:text-violet-300" />
              ) : m.material_type === 'external_link' ? (
                <Link2 className="h-4 w-4 text-blue-600 dark:text-blue-300" />
              ) : (
                <FileText className={`h-4 w-4 ${meta.iconColor}`} />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white break-words">{m.title}</h3>
                {!m.is_published && (
                  <span className="rounded px-1.5 py-0.5 text-[10px] font-semibold bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-200">
                    Hidden
                  </span>
                )}
              </div>
              <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                <span>{m.exam_type || 'General'}</span>
                <span>·</span>
                <span>{sub}</span>
                {ch && (
                  <>
                    <span>·</span>
                    <span className="truncate max-w-[180px]">{ch}</span>
                  </>
                )}
                <span>·</span>
                <span className={`rounded px-1.5 py-0.5 font-medium ${meta.badgeBg}`}>{cat}</span>
                <span>·</span>
                <span className="tabular-nums">{hasUploadedFile ? formatBytes(m.size_bytes) : 'Link'}</span>
                <span>·</span>
                <span>{formatDate(m.created_at)}</span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            {hasUploadedFile ? (
              <>
                <button
                  type="button"
                  onClick={() => handleOpenPreview(m)}
                  className="inline-flex h-9 items-center gap-1 rounded-lg bg-blue-50 dark:bg-blue-950/60 px-3 text-xs font-semibold text-blue-700 dark:text-blue-300 hover:bg-blue-100"
                >
                  <Eye className="h-3.5 w-3.5" /> View
                </button>
                {canDownload && (
                  <button
                    type="button"
                    disabled={downloadingId === m.id}
                    onClick={() => handleDownload(m)}
                    className="inline-flex h-9 items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
                  >
                    {downloadingId === m.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                    <span className="hidden sm:inline">Download</span>
                  </button>
                )}
              </>
            ) : ytId ? (
              <button
                type="button"
                onClick={() => handleOpenPreview(m)}
                className="inline-flex h-9 items-center gap-1 rounded-lg bg-rose-50 dark:bg-rose-950/50 px-3 text-xs font-semibold text-rose-700 dark:text-rose-300 hover:bg-rose-100"
              >
                <PlayCircle className="h-3.5 w-3.5" /> Watch
              </button>
            ) : isSafeHttpUrl(m.external_url) ? (
              <a
                href={m.external_url!}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-9 items-center gap-1 rounded-lg bg-blue-50 dark:bg-blue-950/60 px-3 text-xs font-semibold text-blue-700 dark:text-blue-300 hover:bg-blue-100"
              >
                Open <ExternalLink className="h-3 w-3" />
              </a>
            ) : null}

            {isStaff && (
              <>
                <button
                  type="button"
                  onClick={() => openEditModal(m)}
                  title="Edit or move"
                  className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-blue-600 hover:bg-blue-50 dark:hover:bg-slate-800"
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
                {confirmDeleteId === m.id ? (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={deletingId === m.id}
                      onClick={() => handleDeleteMaterial(m.id)}
                      className="h-9 rounded-lg bg-rose-600 px-2.5 text-[11px] font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
                    >
                      {deletingId === m.id ? '...' : 'Delete'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(null)}
                      className="h-9 rounded-lg border border-slate-200 dark:border-slate-700 px-2 text-[11px]"
                    >
                      No
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteId(m.id)}
                    title="Delete material"
                    className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      );
    }

    return (
      <div
        key={m.id}
        className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-col justify-between gap-3.5 hover:border-blue-300 dark:hover:border-blue-700/60 transition min-w-0"
      >
        <div className="min-w-0">
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className={`rounded px-2 py-0.5 font-semibold truncate ${meta.badgeBg}`}>{cat}</span>
            <span className="uppercase font-mono text-slate-400 shrink-0">
              {m.material_type === 'external_link' ? 'LINK' : m.material_type}
            </span>
          </div>
          <h3 className="mt-2.5 font-display text-sm sm:text-base font-semibold text-slate-900 dark:text-white flex items-start gap-2 min-w-0">
            {isVideo ? (
              <Video className="h-4 w-4 text-rose-600 shrink-0 mt-0.5" />
            ) : isImage ? (
              <ImageIcon className="h-4 w-4 text-violet-600 shrink-0 mt-0.5" />
            ) : m.material_type === 'external_link' ? (
              <Link2 className="h-4 w-4 text-blue-600 shrink-0 mt-0.5" />
            ) : (
              <FileText className="h-4 w-4 text-blue-600 shrink-0 mt-0.5" />
            )}
            <span className="break-words min-w-0">{m.title}</span>
          </h3>
          <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400 truncate">
            {m.exam_type || 'General'} · {sub}
            {ch ? ` · ${ch}` : ''}
          </div>
          {!m.is_published && (
            <div className="mt-1.5 inline-block rounded px-1.5 py-0.5 text-[10px] font-semibold bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-200">
              Hidden from students
            </div>
          )}
          {m.description && (
            <p className="mt-2 text-xs text-slate-600 dark:text-slate-300 leading-relaxed line-clamp-2">{m.description}</p>
          )}
          {m.original_filename && (
            <p className="mt-1.5 text-[11px] font-mono text-slate-400 truncate" title={m.original_filename}>
              {m.original_filename}
            </p>
          )}
        </div>

        <div className="border-t border-slate-100 dark:border-slate-800 pt-3 space-y-2.5">
          <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 tabular-nums">
            <span className="truncate">
              {hasUploadedFile ? formatBytes(m.size_bytes) : 'External link'} · {m.institute_ids.length} campus{m.institute_ids.length === 1 ? '' : 'es'}
            </span>
            <span className="shrink-0">{formatDate(m.created_at)}</span>
          </div>

          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex flex-wrap items-center gap-1.5">
              {hasUploadedFile ? (
                <>
                  <button
                    type="button"
                    onClick={() => handleOpenPreview(m)}
                    className="inline-flex h-9 items-center gap-1 rounded-lg bg-blue-50 dark:bg-blue-950/60 px-2.5 text-xs font-semibold text-blue-700 dark:text-blue-300 hover:bg-blue-100"
                  >
                    <Eye className="h-3.5 w-3.5" /> View
                  </button>
                  {canDownload && (
                    <button
                      type="button"
                      disabled={downloadingId === m.id}
                      onClick={() => handleDownload(m)}
                      className="inline-flex h-9 items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
                    >
                      {downloadingId === m.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                      Download
                    </button>
                  )}
                </>
              ) : ytId ? (
                <button
                  type="button"
                  onClick={() => handleOpenPreview(m)}
                  className="inline-flex h-9 items-center gap-1 rounded-lg bg-rose-50 dark:bg-rose-950/60 px-2.5 text-xs font-semibold text-rose-700 dark:text-rose-300 hover:bg-rose-100"
                >
                  <PlayCircle className="h-3.5 w-3.5" /> Watch Video
                </button>
              ) : isSafeHttpUrl(m.external_url) ? (
                <a
                  href={m.external_url!}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex h-9 items-center gap-1 rounded-lg bg-blue-50 dark:bg-blue-950/60 px-2.5 text-xs font-semibold text-blue-700 dark:text-blue-300 hover:bg-blue-100"
                >
                  Open Link <ExternalLink className="h-3 w-3" />
                </a>
              ) : (
                <span className="font-mono text-[11px] text-slate-400">No file attached</span>
              )}
            </div>

            {isStaff && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => openEditModal(m)}
                  title="Edit or move to another folder"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:text-blue-600 hover:bg-blue-50 dark:hover:bg-slate-800"
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
                {confirmDeleteId === m.id ? (
                  <div className="flex items-center gap-1">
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
                    className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  };

  const renderCustomFolderCards = () => {
    if (visibleCustomFolders.length === 0) return null;
    return (
      <div className="space-y-2.5">
        <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Custom Folders</div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
          {visibleCustomFolders.map((f) => (
            <div
              key={f.id}
              className="group flex items-center justify-between gap-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 hover:border-blue-400 dark:hover:border-blue-600 transition min-w-0"
            >
              <button
                type="button"
                onClick={() => setSelectedCustomFolderId(f.id)}
                className="flex items-center gap-3 min-w-0 flex-1 text-left"
              >
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                  <FolderOpen className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-slate-900 dark:text-white truncate">{f.name}</div>
                  <div className="text-[11px] text-slate-500 tabular-nums">
                    {f.category} · {f.file_count || 0} file{(f.file_count || 0) === 1 ? '' : 's'}
                  </div>
                </div>
              </button>
              {isStaff && (
                confirmDeleteFolderId === f.id ? (
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleDeleteFolder(f.id)}
                      className="rounded bg-rose-600 px-2 py-1 text-[10px] font-semibold text-white"
                    >
                      Del
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteFolderId(null)}
                      className="rounded border border-slate-200 dark:border-slate-700 px-1.5 py-1 text-[10px]"
                    >
                      No
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteFolderId(f.id)}
                    title="Delete folder"
                    className="rounded-lg p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 shrink-0"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )
              )}
            </div>
          ))}
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-5 min-w-0">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="min-w-0">
          <h1 className="font-display text-xl sm:text-2xl font-bold text-slate-900 dark:text-white">Study Materials & LMS</h1>
          <p className="mt-1 text-xs sm:text-sm text-slate-500 dark:text-slate-400">
            Structured digital library organized by Exam Type, Subject, Chapter, and 5 material categories.
          </p>
        </div>
        {isStaff && (
          <div className="grid grid-cols-2 sm:flex sm:flex-wrap gap-2">
            {tab === 'materials' && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setFormError(null);
                    setFolderCategory(selectedCategory || 'Other Materials');
                    setShowFolderModal(true);
                  }}
                  className="inline-flex h-10 sm:h-9 items-center justify-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  <FolderPlus className="h-3.5 w-3.5 shrink-0" /> New Folder
                </button>
                <button
                  type="button"
                  onClick={() => openUploadModal('youtube')}
                  className="inline-flex h-10 sm:h-9 items-center justify-center gap-1.5 rounded-lg border border-rose-200 dark:border-rose-500/30 bg-rose-50 dark:bg-rose-500/10 text-rose-700 dark:text-rose-200 px-3 text-xs font-semibold hover:bg-rose-100"
                >
                  <Video className="h-3.5 w-3.5 shrink-0" /> Add Video
                </button>
                <button
                  type="button"
                  onClick={() => openUploadModal('pdf')}
                  className="col-span-2 sm:col-span-1 inline-flex h-10 sm:h-9 items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-4 text-xs font-semibold text-white hover:bg-blue-500"
                >
                  <Upload className="h-3.5 w-3.5 shrink-0" /> Upload PDF / Image
                </button>
              </>
            )}
            {tab === 'assignments' && (
              <button
                type="button"
                onClick={() => {
                  setFormError(null);
                  setShowCreateAssignment(true);
                }}
                className="col-span-2 inline-flex h-10 sm:h-9 items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-4 text-xs font-semibold text-white hover:bg-blue-500"
              >
                <Plus className="h-3.5 w-3.5" /> Create Assignment
              </button>
            )}
          </div>
        )}
      </div>

      {/* Tabs + View Switcher */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
        <div className="inline-flex p-1 bg-slate-100 dark:bg-slate-800 rounded-lg self-start">
          <button
            type="button"
            onClick={() => setTab('materials')}
            className={`px-3.5 py-2 sm:py-1.5 text-xs font-semibold rounded-md transition ${
              tab === 'materials' ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs' : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            Folder Library ({counts?.total ?? 0})
          </button>
          <button
            type="button"
            onClick={() => setTab('assignments')}
            className={`px-3.5 py-2 sm:py-1.5 text-xs font-semibold rounded-md transition ${
              tab === 'assignments' ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs' : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            Assignments ({assignments.length})
          </button>
        </div>

        {tab === 'materials' && (
          <div className="flex items-center gap-2 self-start sm:self-auto">
            <button
              type="button"
              onClick={invalidateMaterials}
              title="Refresh library"
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-500 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${libraryQuery.fetching ? 'animate-spin' : ''}`} />
            </button>
            <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-0.5">
              <button
                type="button"
                onClick={() => setViewMode('grid')}
                aria-label="Grid view"
                className={`inline-flex h-8 w-8 items-center justify-center rounded-md transition ${
                  viewMode === 'grid' ? 'bg-blue-600 text-white' : 'text-slate-500 hover:text-slate-800 dark:hover:text-white'
                }`}
              >
                <Grid3X3 className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setViewMode('list')}
                aria-label="List view"
                className={`inline-flex h-8 w-8 items-center justify-center rounded-md transition ${
                  viewMode === 'list' ? 'bg-blue-600 text-white' : 'text-slate-500 hover:text-slate-800 dark:hover:text-white'
                }`}
              >
                <List className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>

      {tab === 'materials' ? (
        <div className="space-y-4">
          {/* Search & Quick Filters */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-2.5">
            <div className="relative lg:col-span-4">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
              <input
                type="search"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search title, chapter, subject, file..."
                className="w-full h-10 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 pl-9 pr-3 text-xs sm:text-sm outline-none focus:border-blue-500"
              />
            </div>
            <select
              value={selectedExam || 'all'}
              onChange={(e) => {
                const v = e.target.value === 'all' ? null : e.target.value;
                setSelectedExam(v);
                setSelectedSubjectId(null);
                setSelectedChapterId(null);
                setSelectedCustomFolderId(null);
              }}
              aria-label="Filter by exam type"
              className="lg:col-span-2 h-10 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs sm:text-sm outline-none focus:border-blue-500"
            >
              <option value="all">All Exams</option>
              {examOptions.map((ex) => (
                <option key={ex} value={ex}>{ex}</option>
              ))}
            </select>
            <select
              value={selectedSubjectId || 'all'}
              onChange={(e) => {
                const v = e.target.value === 'all' ? null : e.target.value;
                setSelectedSubjectId(v);
                setSelectedChapterId(null);
                setSelectedCustomFolderId(null);
              }}
              aria-label="Filter by subject"
              className="lg:col-span-2 h-10 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs sm:text-sm outline-none focus:border-blue-500"
            >
              <option value="all">All Subjects</option>
              {scopedSubjects.map((s) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </select>
            <select
              value={selectedChapterId || 'all'}
              disabled={!selectedSubjectId || scopedChapters.length === 0}
              onChange={(e) => {
                setSelectedChapterId(e.target.value === 'all' ? null : e.target.value);
                setSelectedCustomFolderId(null);
              }}
              aria-label="Filter by chapter"
              className="lg:col-span-2 h-10 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs sm:text-sm outline-none focus:border-blue-500 disabled:opacity-50"
            >
              <option value="all">All Chapters</option>
              {scopedChapters.map((ch) => (
                <option key={ch.id} value={ch.id}>
                  {ch.chapter_number ? `${ch.chapter_number}. ` : ''}{ch.name}
                </option>
              ))}
            </select>
            <select
              value={batchFilter}
              onChange={(e) => setBatchFilter(e.target.value)}
              aria-label="Filter by batch"
              className="lg:col-span-2 h-10 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs sm:text-sm outline-none focus:border-blue-500"
            >
              <option value="all">All Batches</option>
              {scopedBatches.map((b) => (
                <option key={b.id} value={b.id}>{b.name}</option>
              ))}
            </select>
          </div>

          {/* Breadcrumb + Back button */}
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            {hasActiveNav && (
              <button
                type="button"
                onClick={handleBack}
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 mr-1"
              >
                <ArrowLeft className="h-3.5 w-3.5" /> Back
              </button>
            )}
            <button
              type="button"
              onClick={resetNavigation}
              className={`rounded-md px-2 py-1 font-semibold transition ${
                !hasActiveNav ? 'text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-500/10' : 'text-slate-500 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              Study Material
            </button>
            {selectedExam && (
              <>
                <ChevronRight className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                <button
                  type="button"
                  onClick={() => { setSelectedSubjectId(null); setSelectedChapterId(null); setSelectedCustomFolderId(null); }}
                  className={`rounded-md px-2 py-1 font-semibold truncate max-w-[160px] ${
                    !selectedSubjectId && !selectedCategory ? 'text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-500/10' : 'text-slate-500 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {selectedExam}
                </button>
              </>
            )}
            {selectedSubject && (
              <>
                <ChevronRight className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                <button
                  type="button"
                  onClick={() => { setSelectedChapterId(null); setSelectedCustomFolderId(null); }}
                  className={`rounded-md px-2 py-1 font-semibold truncate max-w-[160px] ${
                    !selectedChapterId && !selectedCategory ? 'text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-500/10' : 'text-slate-500 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {selectedSubject.name}
                </button>
              </>
            )}
            {selectedChapter && (
              <>
                <ChevronRight className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                <button
                  type="button"
                  onClick={() => { setSelectedCategory(null); setSelectedCustomFolderId(null); }}
                  className={`rounded-md px-2 py-1 font-semibold truncate max-w-[180px] ${
                    !selectedCategory ? 'text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-500/10' : 'text-slate-500 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {selectedChapter.name}
                </button>
              </>
            )}
            {selectedCategory && (
              <>
                <ChevronRight className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                <span className="rounded-md px-2 py-1 font-semibold text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-500/10">
                  {selectedCategory}
                </span>
              </>
            )}
            {selectedCustomFolder && (
              <>
                <ChevronRight className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                <span className="rounded-md px-2 py-1 font-semibold text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-500/10 truncate max-w-[160px]">
                  {selectedCustomFolder.name}
                </span>
              </>
            )}
          </div>

          {libraryQuery.error && (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-xs text-rose-700 dark:text-rose-200">
              <span className="flex items-center gap-2"><AlertCircle className="h-4 w-4 shrink-0" /> {libraryQuery.error}</span>
              <button
                type="button"
                onClick={invalidateMaterials}
                className="inline-flex items-center gap-1 rounded-lg border border-rose-300 dark:border-rose-700 bg-white dark:bg-rose-900/40 px-3 py-1.5 font-semibold self-start sm:self-auto"
              >
                <RefreshCw className="h-3.5 w-3.5" /> Retry
              </button>
            </div>
          )}

          {/* Exactly 5 Default Category Folders (always accurate scoped DB counts) */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                Categories {selectedExam || selectedSubject ? '(Filtered)' : ''}
              </span>
              {selectedCategory && (
                <button
                  type="button"
                  onClick={() => setSelectedCategory(null)}
                  className="text-[11px] font-semibold text-blue-600 dark:text-blue-400 hover:underline"
                >
                  Show all categories
                </button>
              )}
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5 sm:gap-3">
              {DEFAULT_MATERIAL_CATEGORIES.map((cat) => {
                const meta = CATEGORY_META[cat];
                const Icon = meta.icon;
                const active = selectedCategory === cat;
                const count = getCategoryCount(cat);
                return (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => {
                      setSelectedCategory(active ? null : cat);
                      setSelectedCustomFolderId(null);
                    }}
                    className={`flex flex-col items-start gap-2 rounded-xl border p-3.5 text-left transition min-w-0 ${
                      active
                        ? 'border-blue-600 bg-blue-600 text-white shadow-md shadow-blue-500/20'
                        : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-blue-300 dark:hover:border-blue-700'
                    }`}
                  >
                    <div className="flex w-full items-center justify-between gap-2">
                      <span
                        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border ${
                          active ? 'bg-white/20 border-white/25 text-white' : `${meta.tileBg} ${meta.iconColor}`
                        }`}
                      >
                        <Icon className="h-4 w-4" />
                      </span>
                      <span
                        className={`font-mono text-xs font-bold tabular-nums rounded-md px-2 py-0.5 ${
                          active ? 'bg-white/20 text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200'
                        }`}
                      >
                        {count}
                      </span>
                    </div>
                    <div className="min-w-0 w-full">
                      <div className={`text-xs sm:text-sm font-semibold truncate ${active ? 'text-white' : 'text-slate-900 dark:text-white'}`}>
                        {cat}
                      </div>
                      <div className={`text-[11px] truncate hidden sm:block ${active ? 'text-blue-100' : 'text-slate-500 dark:text-slate-400'}`}>
                        {meta.subtitle}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {libraryQuery.loading ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 animate-pulse">
              <div className="h-28 rounded-xl bg-slate-200 dark:bg-slate-800" />
              <div className="h-28 rounded-xl bg-slate-200 dark:bg-slate-800" />
              <div className="h-28 rounded-xl bg-slate-200 dark:bg-slate-800" />
            </div>
          ) : (
            <>
              {/* Hierarchy Folder Explorer */}
              {browseLevel === 'root' && examOptions.length > 0 && (
                <div className="space-y-2.5">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Browse by Exam Type</div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
                    {examOptions.map((exam) => {
                      const cnt = counts?.by_exam?.[exam] || 0;
                      return (
                        <button
                          key={exam}
                          type="button"
                          onClick={() => {
                            setSelectedExam(exam);
                            setSelectedSubjectId(null);
                            setSelectedChapterId(null);
                          }}
                          className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 text-left hover:border-blue-400 dark:hover:border-blue-600 transition min-w-0"
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-indigo-50 dark:bg-indigo-500/15 text-indigo-600 dark:text-indigo-300">
                              <Layers className="h-5 w-5" />
                            </div>
                            <div className="min-w-0">
                              <div className="text-sm font-semibold text-slate-900 dark:text-white truncate">{exam}</div>
                              <div className="text-[11px] text-slate-500 tabular-nums">{cnt} file{cnt === 1 ? '' : 's'}</div>
                            </div>
                          </div>
                          <ChevronRight className="h-4 w-4 text-slate-400 shrink-0" />
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {browseLevel === 'subject' && (
                <div className="space-y-2.5">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Subjects in {selectedExam}</div>
                  {scopedSubjects.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 p-6 text-center text-xs text-slate-500">
                      No subjects are configured for this exam yet. Add subjects in Courses & Batches.
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
                      {scopedSubjects.map((sub) => {
                        const cnt = counts?.by_subject?.[sub.id] || 0;
                        return (
                          <button
                            key={sub.id}
                            type="button"
                            onClick={() => {
                              setSelectedSubjectId(sub.id);
                              setSelectedChapterId(null);
                            }}
                            className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 text-left hover:border-blue-400 dark:hover:border-blue-600 transition min-w-0"
                          >
                            <div className="flex items-center gap-3 min-w-0">
                              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-teal-50 dark:bg-teal-500/15 text-teal-600 dark:text-teal-300">
                                <BookOpen className="h-5 w-5" />
                              </div>
                              <div className="min-w-0">
                                <div className="text-sm font-semibold text-slate-900 dark:text-white truncate">{sub.name}</div>
                                <div className="text-[11px] text-slate-500 tabular-nums">{cnt} file{cnt === 1 ? '' : 's'}</div>
                              </div>
                            </div>
                            <ChevronRight className="h-4 w-4 text-slate-400 shrink-0" />
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {browseLevel === 'chapter' && scopedChapters.length > 0 && (
                <div className="space-y-2.5">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                    Chapters in {selectedSubject?.name}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
                    {scopedChapters.map((ch) => {
                      const cnt = counts?.by_chapter?.[ch.id] || 0;
                      return (
                        <button
                          key={ch.id}
                          type="button"
                          onClick={() => setSelectedChapterId(ch.id)}
                          className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 text-left hover:border-blue-400 dark:hover:border-blue-600 transition min-w-0"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-100 dark:bg-slate-800 font-mono text-xs font-semibold text-slate-700 dark:text-slate-200">
                              {ch.chapter_number || '#'}
                            </span>
                            <div className="min-w-0">
                              <div className="text-xs sm:text-sm font-semibold text-slate-900 dark:text-white truncate">{ch.name}</div>
                              <div className="text-[11px] text-slate-500 tabular-nums">{cnt} file{cnt === 1 ? '' : 's'}</div>
                            </div>
                          </div>
                          <ChevronRight className="h-4 w-4 text-slate-400 shrink-0" />
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Custom Folders */}
              {renderCustomFolderCards()}

              {/* Files List */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                    {selectedCustomFolder
                      ? `Files in ${selectedCustomFolder.name}`
                      : selectedCategory
                        ? `${selectedCategory}`
                        : browseLevel === 'root'
                          ? 'Recent Materials'
                          : 'Materials in this Folder'}{' '}
                    ({materials.length})
                  </div>
                </div>

                {materials.length === 0 ? (
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                    <EmptyState
                      icon={FolderOpen}
                      title={hasActiveNav || debouncedSearch ? 'This folder is empty' : 'No study materials uploaded yet'}
                      description={
                        hasActiveNav || debouncedSearch
                          ? 'No resources match the selected folder or search filter yet.'
                          : 'Upload PDFs, images, or video links and organize them into Notes, MCQs, Question Papers, Videos, or Other Materials.'
                      }
                      actionLabel={isStaff ? 'Upload PDF / Image' : undefined}
                      onAction={isStaff ? () => openUploadModal('pdf') : undefined}
                    />
                  </div>
                ) : viewMode === 'list' ? (
                  <div className="space-y-2.5">{materials.map(renderMaterialCard)}</div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">{materials.map(renderMaterialCard)}</div>
                )}
              </div>
            </>
          )}
        </div>
      ) : assignmentsQuery.loading ? (
        <div className="h-40 animate-pulse rounded-xl bg-slate-200 dark:bg-slate-800" />
      ) : assignments.length === 0 ? (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <EmptyState
            icon={ClipboardList}
            title="No assignments published yet"
            description="Create homework assignments with due dates and track student submissions."
            actionLabel={isStaff ? 'Create Assignment' : undefined}
            onAction={isStaff ? () => setShowCreateAssignment(true) : undefined}
          />
        </div>
      ) : (
        <div className="space-y-3.5">
          {assignments.map((a) => {
            const sub = submissions.find((s) => s.assignment_id === a.id);
            return (
              <div key={a.id} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                  <div className="min-w-0">
                    <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white break-words">{a.title}</h2>
                    <div className="text-xs text-slate-500">
                      Due {formatDate(a.due_at)} · {a.max_marks} marks · By {a.created_by}
                    </div>
                  </div>
                  {role === 'student' &&
                    (sub ? (
                      <span className="text-xs font-semibold text-emerald-600">Submitted</span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setSubmittingAsgn(a.id)}
                        className="rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-500 self-start"
                      >
                        Submit Work
                      </button>
                    ))}
                </div>
                <p className="text-sm text-slate-600 dark:text-slate-300 break-words">{a.description}</p>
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

      {/* Upload / Add Video / Web Link Modal */}
      {showUpload && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/60 p-0 sm:p-4 backdrop-blur-xs">
          <form
            onSubmit={handleUpload}
            className="w-full max-w-xl max-h-[92dvh] overflow-y-auto rounded-t-2xl sm:rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-5 sm:p-6 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">Add Study Material</h2>
              <button type="button" onClick={resetUploadModal} className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800">
                <X className="h-5 w-5 text-slate-400" />
              </button>
            </div>
            {formError && (
              <div className="rounded-lg bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
                {formError}
              </div>
            )}

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {([
                { id: 'pdf', label: 'PDF', icon: FileText, cat: 'Notes' },
                { id: 'image', label: 'Image', icon: ImageIcon, cat: 'Notes' },
                { id: 'youtube', label: 'YouTube', icon: Video, cat: 'Videos' },
                { id: 'external_link', label: 'Web Link', icon: Link2, cat: 'Other Materials' },
              ] as const).map((opt) => {
                const Icon = opt.icon;
                const active = matType === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => {
                      setFormError(null);
                      setMatType(opt.id);
                      if (opt.id === 'youtube') setFormCategory('Videos');
                      if (opt.id === 'youtube' || opt.id === 'external_link') clearSelectedFile();
                    }}
                    className={`flex h-10 items-center justify-center gap-1.5 rounded-lg border px-2 text-xs font-semibold transition ${
                      active
                        ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300'
                        : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5 shrink-0" />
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
                      : 'border-slate-300 dark:border-slate-700 hover:border-blue-500'
                  }`}
                >
                  {selectedFile ? (
                    <div className="flex flex-col items-center gap-2">
                      {localPreviewUrl ? (
                        <img src={localPreviewUrl} alt="Selected preview" className="max-h-32 rounded-lg border border-slate-200 dark:border-slate-700 object-contain" />
                      ) : (
                        <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-blue-100 dark:bg-blue-950 text-blue-600">
                          <FileText className="h-5 w-5" />
                        </div>
                      )}
                      <div className="text-xs font-semibold text-slate-900 dark:text-white break-all">{selectedFile.name}</div>
                      <div className="text-[11px] text-slate-500">{formatBytes(selectedFile.size)} · Tap to replace</div>
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); clearSelectedFile(); }}
                        className="text-[11px] font-semibold text-rose-600 hover:underline"
                      >
                        Remove file
                      </button>
                    </div>
                  ) : (
                    <div className="flex flex-col items-center gap-1">
                      <Upload className="h-5 w-5 text-blue-600" />
                      <p className="text-xs font-semibold text-slate-800 dark:text-slate-100">Tap or drag a PDF or image file</p>
                      <p className="text-[11px] text-slate-500">Supported: PDF, PNG, JPG, WEBP, GIF · Max 15 MB</p>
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
                className="w-full h-10 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-sm"
              />
            )}

            <input
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Material title"
              className="w-full h-10 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-sm"
            />
            <textarea
              rows={2}
              value={desc}
              onChange={(e) => setDesc(e.target.value)}
              placeholder="Short description or topic summary"
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm"
            />

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Category Folder *</label>
                <select value={formCategory} onChange={(e) => setFormCategory(e.target.value)} className="w-full h-10 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm">
                  {DEFAULT_MATERIAL_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Exam Type</label>
                <input
                  list="lms-exam-types"
                  value={formExamType}
                  onChange={(e) => setFormExamType(e.target.value)}
                  placeholder="e.g. From courses"
                  className="w-full h-10 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm"
                />
                <datalist id="lms-exam-types">
                  {examOptions.map((ex) => <option key={ex} value={ex} />)}
                </datalist>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Course</label>
                <select value={formCourseId} onChange={(e) => setFormCourseId(e.target.value)} className="w-full h-10 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm">
                  <option value="">All / General</option>
                  {courses.map((c) => <option key={c.id} value={c.id}>{c.name || c.code}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Subject *</label>
                <select required value={formSubjectId} onChange={(e) => { setFormSubjectId(e.target.value); setFormChapterId(''); }} className="w-full h-10 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm">
                  <option value="">Select subject</option>
                  {subjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Chapter (optional)</label>
                <select value={formChapterId} onChange={(e) => setFormChapterId(e.target.value)} className="w-full h-10 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm">
                  <option value="">All / General</option>
                  {formChapters.map((ch) => <option key={ch.id} value={ch.id}>{ch.chapter_number ? `${ch.chapter_number}. ` : ''}{ch.name}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Custom Folder (optional)</label>
                <select value={formCustomFolderId} onChange={(e) => setFormCustomFolderId(e.target.value)} className="w-full h-10 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm">
                  <option value="">None (top level)</option>
                  {folders.map((f) => <option key={f.id} value={f.id}>{f.name} ({f.category})</option>)}
                </select>
              </div>
            </div>

            {scopedBatches.length > 0 && (
              <div>
                <div className="text-[11px] font-medium text-slate-500 mb-1">Restrict to specific batches (leave unchecked for all batches)</div>
                <div className="flex flex-wrap gap-2 max-h-24 overflow-y-auto">
                  {scopedBatches.map((b) => (
                    <label key={b.id} className="flex items-center gap-1.5 text-xs text-slate-700 dark:text-slate-300 rounded-md border border-slate-200 dark:border-slate-700 px-2 py-1">
                      <input
                        type="checkbox"
                        checked={formBatchIds.includes(b.id)}
                        onChange={() => setFormBatchIds((prev) => (prev.includes(b.id) ? prev.filter((x) => x !== b.id) : [...prev, b.id]))}
                      />
                      {b.name}
                    </label>
                  ))}
                </div>
              </div>
            )}

            {isFileUploadMode && (
              <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
                <input type="checkbox" checked={allowDownload} onChange={(e) => setAllowDownload(e.target.checked)} />
                Allow students to download this file
              </label>
            )}

            <div>
              <div className="text-[11px] font-medium mb-1.5 text-slate-600 dark:text-slate-300">Share with institutes (stored once)</div>
              <div className="flex flex-wrap gap-2.5">
                {institutes.map((i) => (
                  <label key={i.id} className="flex items-center gap-1.5 text-xs text-slate-700 dark:text-slate-300">
                    <input
                      type="checkbox"
                      checked={shareInsts.includes(i.id)}
                      onChange={() => setShareInsts((prev) => (prev.includes(i.id) ? prev.filter((x) => x !== i.id) : [...prev, i.id]))}
                    />
                    {i.name}
                  </label>
                ))}
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button type="button" disabled={uploading} onClick={resetUploadModal} className="h-10 rounded-lg border border-slate-200 dark:border-slate-700 px-4 text-xs font-semibold">Cancel</button>
              <button type="submit" disabled={uploading} className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-blue-600 px-4 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-60">
                {uploading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {uploading ? 'Saving...' : isFileUploadMode ? 'Upload & File' : 'Save Resource'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Edit / Move Material Modal */}
      {editingMaterial && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/60 p-0 sm:p-4 backdrop-blur-xs">
          <form
            onSubmit={handleSaveEdit}
            className="w-full max-w-xl max-h-[92dvh] overflow-y-auto rounded-t-2xl sm:rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-5 sm:p-6 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">Edit / Move Material</h2>
              <button type="button" onClick={() => setEditingMaterial(null)} className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800">
                <X className="h-5 w-5 text-slate-400" />
              </button>
            </div>
            {formError && (
              <div className="rounded-lg bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
                {formError}
              </div>
            )}

            <input required value={editTitle} onChange={(e) => setEditTitle(e.target.value)} placeholder="Title" className="w-full h-10 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-sm" />
            <textarea rows={2} value={editDesc} onChange={(e) => setEditDesc(e.target.value)} placeholder="Description" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
            {!editingMaterial.has_file && (
              <input type="url" value={editUrl} onChange={(e) => setEditUrl(e.target.value)} placeholder="https://..." className="w-full h-10 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-sm" />
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Category Folder</label>
                <select value={editCategory} onChange={(e) => setEditCategory(e.target.value)} className="w-full h-10 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm">
                  {DEFAULT_MATERIAL_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Exam Type</label>
                <input list="lms-exam-types-edit" value={editExamType} onChange={(e) => setEditExamType(e.target.value)} className="w-full h-10 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm" />
                <datalist id="lms-exam-types-edit">{examOptions.map((ex) => <option key={ex} value={ex} />)}</datalist>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Subject</label>
                <select value={editSubjectId} onChange={(e) => { setEditSubjectId(e.target.value); setEditChapterId(''); }} className="w-full h-10 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm">
                  {subjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Chapter</label>
                <select value={editChapterId} onChange={(e) => setEditChapterId(e.target.value)} className="w-full h-10 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm">
                  <option value="">All / General</option>
                  {editChapters.map((ch) => <option key={ch.id} value={ch.id}>{ch.chapter_number ? `${ch.chapter_number}. ` : ''}{ch.name}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Custom Folder</label>
                <select value={editCustomFolderId} onChange={(e) => setEditCustomFolderId(e.target.value)} className="w-full h-10 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm">
                  <option value="">None (top level)</option>
                  {folders.map((f) => <option key={f.id} value={f.id}>{f.name} ({f.category})</option>)}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Class / Standard</label>
                <input value={editClassStandard} onChange={(e) => setEditClassStandard(e.target.value)} placeholder="Optional" className="w-full h-10 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm" />
              </div>
            </div>

            {scopedBatches.length > 0 && (
              <div>
                <div className="text-[11px] font-medium text-slate-500 mb-1">Batches (empty = all batches)</div>
                <div className="flex flex-wrap gap-2 max-h-24 overflow-y-auto">
                  {scopedBatches.map((b) => (
                    <label key={b.id} className="flex items-center gap-1.5 text-xs rounded-md border border-slate-200 dark:border-slate-700 px-2 py-1">
                      <input
                        type="checkbox"
                        checked={editBatchIds.includes(b.id)}
                        onChange={() => setEditBatchIds((prev) => (prev.includes(b.id) ? prev.filter((x) => x !== b.id) : [...prev, b.id]))}
                      />
                      {b.name}
                    </label>
                  ))}
                </div>
              </div>
            )}

            <div className="flex flex-wrap gap-4">
              <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
                <input type="checkbox" checked={editPublished} onChange={(e) => setEditPublished(e.target.checked)} />
                Visible to students
              </label>
              {editingMaterial.has_file && (
                <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
                  <input type="checkbox" checked={editAllowDownload} onChange={(e) => setEditAllowDownload(e.target.checked)} />
                  Allow downloads
                </label>
              )}
            </div>

            <div>
              <div className="text-[11px] font-medium mb-1 text-slate-500">Institutes</div>
              <div className="flex flex-wrap gap-2.5">
                {institutes.map((i) => (
                  <label key={i.id} className="flex items-center gap-1.5 text-xs">
                    <input
                      type="checkbox"
                      checked={editInstIds.includes(i.id)}
                      onChange={() => setEditInstIds((prev) => (prev.includes(i.id) ? prev.filter((x) => x !== i.id) : [...prev, i.id]))}
                    />
                    {i.name}
                  </label>
                ))}
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={() => setEditingMaterial(null)} className="h-10 rounded-lg border border-slate-200 dark:border-slate-700 px-4 text-xs font-semibold">Cancel</button>
              <button type="submit" disabled={savingEdit} className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-blue-600 px-4 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-60">
                {savingEdit && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Save Changes
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Create Custom Folder Modal */}
      {showFolderModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
          <form onSubmit={handleCreateFolder} className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-5 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">Create Custom Folder</h2>
              <button type="button" onClick={() => setShowFolderModal(false)}><X className="h-5 w-5 text-slate-400" /></button>
            </div>
            {formError && <div className="text-xs text-rose-600">{formError}</div>}
            <input required value={folderName} onChange={(e) => setFolderName(e.target.value)} placeholder="Folder name (e.g. Revision Sheets)" className="w-full h-10 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-sm" />
            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">Parent Category</label>
              <select value={folderCategory} onChange={(e) => setFolderCategory(e.target.value)} className="w-full h-10 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm">
                {DEFAULT_MATERIAL_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </div>
            <p className="text-[11px] text-slate-500">
              Created inside current view: {[selectedExam, selectedSubject?.name, selectedChapter?.name, selectedCustomFolder?.name].filter(Boolean).join(' / ') || 'Top level'}.
            </p>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowFolderModal(false)} className="h-9 rounded-lg border border-slate-200 dark:border-slate-700 px-4 text-xs font-semibold">Cancel</button>
              <button type="submit" disabled={creatingFolder} className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-blue-600 px-4 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-60">
                {creatingFolder && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Create Folder
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Preview Modal (PDF / Image / Responsive 16:9 YouTube) */}
      {previewMaterial && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-2 sm:p-4 backdrop-blur-xs">
          <div className="w-full max-w-4xl max-h-[92dvh] flex flex-col rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 px-4 py-3">
              <div className="min-w-0">
                <h2 className="font-display text-sm sm:text-base font-semibold text-slate-900 dark:text-white truncate">{previewMaterial.title}</h2>
                <p className="text-[11px] text-slate-500 truncate">
                  {previewMaterial.folder_category || 'Material'} · {previewMaterial.has_file ? formatBytes(previewMaterial.size_bytes) : 'Video / Link'}
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {previewMaterial.has_file && (isStaff || previewMaterial.allow_download !== false) && (
                  <button
                    type="button"
                    disabled={downloadingId === previewMaterial.id}
                    onClick={() => handleDownload(previewMaterial)}
                    className="inline-flex h-9 items-center gap-1 rounded-lg bg-blue-600 px-3 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
                  >
                    <Download className="h-3.5 w-3.5" /> <span className="hidden sm:inline">Download</span>
                  </button>
                )}
                {!previewMaterial.has_file && isSafeHttpUrl(previewMaterial.external_url) && (
                  <a
                    href={previewMaterial.external_url!}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex h-9 items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold"
                  >
                    Open <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                )}
                <button type="button" onClick={closePreview} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800">
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-auto bg-slate-100 dark:bg-slate-950 flex items-center justify-center p-3 sm:p-4 min-h-[260px]">
              {!previewMaterial.has_file && extractYouTubeId(previewMaterial.external_url) ? (
                <div className="w-full max-w-3xl aspect-video rounded-lg overflow-hidden bg-black shadow-lg">
                  <iframe
                    src={`https://www.youtube-nocookie.com/embed/${extractYouTubeId(previewMaterial.external_url)}?rel=0`}
                    title={previewMaterial.title}
                    allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                    allowFullScreen
                    className="w-full h-full border-0"
                  />
                </div>
              ) : previewLoading ? (
                <div className="flex items-center gap-2 text-sm text-slate-500">
                  <Loader2 className="h-5 w-5 animate-spin" /> Loading preview...
                </div>
              ) : previewError ? (
                <div className="text-sm text-rose-600 dark:text-rose-400">{previewError}</div>
              ) : previewUrl ? (
                previewMime.startsWith('image/') || previewMaterial.material_type === 'image' ? (
                  <img src={previewUrl} alt={previewMaterial.title} className="max-h-[72dvh] w-auto rounded-lg shadow-md object-contain" />
                ) : (
                  <iframe
                    src={previewUrl}
                    title={previewMaterial.title}
                    className="w-full h-[72dvh] rounded-lg border border-slate-200 dark:border-slate-800 bg-white"
                  />
                )
              ) : null}
            </div>
          </div>
        </div>
      )}

      {/* Create Assignment Modal */}
      {showCreateAssignment && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/60 p-0 sm:p-4 backdrop-blur-xs">
          <form onSubmit={handleCreateAssignment} className="w-full max-w-lg rounded-t-2xl sm:rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-5 sm:p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-semibold">Create Assignment</h2>
              <button type="button" onClick={() => setShowCreateAssignment(false)}><X className="h-5 w-5 text-slate-400" /></button>
            </div>
            {formError && <div className="text-xs text-rose-600">{formError}</div>}
            <input required value={aTitle} onChange={(e) => setATitle(e.target.value)} placeholder="Assignment title" className="w-full h-10 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-sm" />
            <textarea required rows={3} value={aDesc} onChange={(e) => setADesc(e.target.value)} placeholder="Instructions & questions..." className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <select required value={aSubjectId} onChange={(e) => setASubjectId(e.target.value)} className="h-10 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm">
                {subjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
              <input required type="number" min={1} value={aMarks} onChange={(e) => setAMarks(Number(e.target.value))} placeholder="Max marks" className="h-10 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-sm tabular-nums" />
              <input required type="date" value={aDue} onChange={(e) => setADue(e.target.value)} className="h-10 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-sm" />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowCreateAssignment(false)} className="h-10 rounded-lg border border-slate-200 dark:border-slate-700 px-4 text-xs font-semibold">Cancel</button>
              <button type="submit" className="h-10 rounded-lg bg-blue-600 px-4 text-xs font-semibold text-white">Publish Assignment</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
