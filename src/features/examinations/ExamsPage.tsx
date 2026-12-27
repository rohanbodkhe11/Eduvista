import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  FileCheck2,
  Flag,
  LayoutGrid,
  Loader2,
  Maximize2,
  Minimize2,
  Play,
  Plus,
  Printer,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldAlert,
  ShieldCheck,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import {
  DEFAULT_STRICT_EXAM_SECURITY,
  type AppRole,
  type Course,
  type ExamSecuritySettings,
  type QuestionItem,
  type Quiz,
  type QuizResult,
  type Subject,
} from '../../types/erp';
import { apiRequest } from '../../services/api';
import { formatDuration } from '../../utils/format';
import { EmptyState } from '../../components/ui/EmptyState';
import { EduVistaDocumentFooter, EduVistaDocumentHeader } from '../../components/brand/EduVistaBrand';
import { SecureAssetImage, prefetchSecureAssets } from '../exams-tests/SecureAssetImage';
import { ExamSecuritySettingsSection } from '../exams-tests/ExamSecuritySettingsSection';
import { StrictExamInstructions, type PrecheckExamData } from '../exams-tests/StrictExamInstructions';
import {
  detectExamDeviceEnvironment,
  disableNativeExamSecurity,
  enableNativeExamSecurity,
  isDocumentFullscreen,
  subscribeNativeSecurityEvents,
} from '../../utils/examDeviceSecurity';

interface SafeAsset {
  id: string;
  url: string;
  caption?: string | null;
}

interface ExamQuestionSafe {
  id: string;
  stem: string;
  question_type: string;
  difficulty?: string;
  marks: number;
  assets?: SafeAsset[];
  options: Array<{ id: string; label: string; text: string; assets?: SafeAsset[] }>;
}

interface ActiveAttempt {
  attempt_id: string;
  reconnected?: boolean;
  quiz: {
    id: string;
    title: string;
    instructions: string;
    exam_category?: string;
    mode?: string;
    is_timed?: boolean;
    duration_minutes: number;
    max_marks: number;
    negative_marking?: boolean;
    negative_marks_per_wrong?: number;
    unanswered_marks?: number;
  };
  server_deadline_at: string;
  security?: ExamSecuritySettings;
  violation_count?: number;
  student_identifier?: { name: string; code: string };
  questions: ExamQuestionSafe[];
  saved_answers?: Record<string, string[]>;
  saved_text_answers?: Record<string, string>;
  saved_marked?: Record<string, boolean>;
}

interface PendingAnswerItem {
  question_id: string;
  selected_option_ids: string[];
  text_answer: string | null;
  is_marked_for_review: boolean;
}

interface ReviewItem {
  question_id: string;
  stem: string;
  chapter_name?: string;
  question_type?: string;
  status?: string;
  is_correct: boolean;
  marks_awarded?: number;
  max_marks?: number;
  selected?: string;
  correct_answer?: string;
  selected_option_ids?: string[];
  correct_option_ids?: string[];
  assets?: SafeAsset[];
  options?: Array<{ id: string; label: string; text: string; assets?: SafeAsset[] }>;
  explanation?: string;
  detailed_solution?: string;
  formula_used?: string;
  concept_tested?: string;
  diagram_explanation?: string;
}

interface WarningNotice {
  title: string;
  message: string;
  count: number;
  max: number;
  isFinal: boolean;
}

interface EventApiResponse {
  recorded?: boolean;
  coalesced?: boolean;
  is_violation?: boolean;
  unreliable_mobile_signal?: boolean;
  violation_count?: number;
  warning_count?: number;
  max_warnings?: number;
  warning_number?: number | null;
  should_auto_submit?: boolean;
  auto_submit_policy?: boolean;
  allow_mobile_auto_submit?: boolean;
}

const DRAFT_PREFIX = 'eduvista_exam_draft_';

function readDraft(attemptId: string): Record<string, PendingAnswerItem> {
  try {
    const raw = localStorage.getItem(`${DRAFT_PREFIX}${attemptId}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeDraft(attemptId: string, map: Record<string, PendingAnswerItem>): void {
  try {
    localStorage.setItem(`${DRAFT_PREFIX}${attemptId}`, JSON.stringify(map));
  } catch {
    // ignore quota errors
  }
}

function clearDraft(attemptId: string): void {
  try {
    localStorage.removeItem(`${DRAFT_PREFIX}${attemptId}`);
  } catch {
    // ignore
  }
}

export function ExamsPage({ role, onNotify }: { role: AppRole; onNotify: (msg: string) => void }) {
  const [quizzes, setQuizzes] = useState<Quiz[]>([]);
  const [loading, setLoading] = useState(true);

  // Pre-exam instructions flow
  const [precheck, setPrecheck] = useState<{
    exam: PrecheckExamData;
    canStart: boolean;
    blockedReason: string | null;
  } | null>(null);
  const [precheckLoadingId, setPrecheckLoadingId] = useState<string | null>(null);
  const [startingExam, setStartingExam] = useState(false);
  const [precheckError, setPrecheckError] = useState<string | null>(null);

  // Active exam state
  const [attempt, setAttempt] = useState<ActiveAttempt | null>(null);
  const [currentIdx, setCurrentIdx] = useState(0);
  const [answers, setAnswers] = useState<Record<string, string[]>>({});
  const [textAnswers, setTextAnswers] = useState<Record<string, string>>({});
  const [marked, setMarked] = useState<Record<string, boolean>>({});
  const [visited, setVisited] = useState<Record<string, boolean>>({});
  const [remainingSec, setRemainingSec] = useState(0);
  const [savingLabel, setSavingLabel] = useState<'idle' | 'saving' | 'saved' | 'queued'>('idle');
  const [isOnline, setIsOnline] = useState<boolean>(typeof navigator !== 'undefined' ? navigator.onLine : true);
  const [pendingCount, setPendingCount] = useState(0);
  const [showMobilePalette, setShowMobilePalette] = useState(false);
  const [confirmSubmit, setConfirmSubmit] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // Strict exam mode runtime state
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [fullscreenNotice, setFullscreenNotice] = useState<string | null>(null);
  const [violationCount, setViolationCount] = useState(0);
  const [warningModal, setWarningModal] = useState<WarningNotice | null>(null);
  const [securityToast, setSecurityToast] = useState<string | null>(null);
  const [watermarkNonce, setWatermarkNonce] = useState(0);
  const [watermarkTick, setWatermarkTick] = useState(() => Date.now());
  const [privacyShieldReason, setPrivacyShieldReason] = useState<string | null>(null);

  const attemptRef = useRef<ActiveAttempt | null>(null);
  const answersRef = useRef<Record<string, string[]>>({});
  const textAnswersRef = useRef<Record<string, string>>({});
  const markedRef = useRef<Record<string, boolean>>({});
  const pendingRef = useRef<Record<string, PendingAnswerItem>>({});
  const autoSubmittedRef = useRef(false);
  const submittingRef = useRef(false);
  const watermarkRef = useRef<HTMLDivElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const shieldTimerRef = useRef<number | null>(null);
  const lastBlurCheckRef = useRef<number>(0);
  const lastOrientationChangeRef = useRef<number>(0);
  const lastMultiTouchRef = useRef<number>(0);
  const deviceEnvRef = useRef(detectExamDeviceEnvironment());
  const deviceEnv = deviceEnvRef.current;

  const triggerPrivacyShield = useCallback((reason: string, autoClearMs?: number) => {
    setPrivacyShieldReason(reason);
    if (shieldTimerRef.current) {
      window.clearTimeout(shieldTimerRef.current);
      shieldTimerRef.current = null;
    }
    if (autoClearMs && autoClearMs > 0) {
      shieldTimerRef.current = window.setTimeout(() => {
        setPrivacyShieldReason((cur) => (cur === reason ? null : cur));
      }, autoClearMs);
    }
  }, []);

  attemptRef.current = attempt;
  answersRef.current = answers;
  textAnswersRef.current = textAnswers;
  markedRef.current = marked;

  const [submittedResult, setSubmittedResult] = useState<{
    result: QuizResult;
    scoring_policy?: { negative_marking: boolean; negative_marks_per_wrong: number; unanswered_marks: number };
    results_released?: boolean;
    release_after?: string | null;
    auto_submitted?: boolean;
    submission_reason?: string;
    violation_count?: number;
    review: ReviewItem[];
  } | null>(null);

  // Staff quick-create modal
  const [showCreate, setShowCreate] = useState(false);
  const [approvedQuestions, setApprovedQuestions] = useState<QuestionItem[]>([]);
  const [courses, setCourses] = useState<Course[]>([]);
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [loadingAcademics, setLoadingAcademics] = useState(false);
  const [academicsError, setAcademicsError] = useState<string | null>(null);
  const [selectedCourseId, setSelectedCourseId] = useState('');
  const [selectedSubjectId, setSelectedSubjectId] = useState('');
  const [creatingExam, setCreatingExam] = useState(false);
  const createLockRef = useRef(false);
  const [title, setTitle] = useState('');
  const [instructions, setInstructions] = useState('');
  const [duration, setDuration] = useState(30);
  const [selectedQIds, setSelectedQIds] = useState<string[]>([]);
  const [createError, setCreateError] = useState<string | null>(null);
  const [createSecurity, setCreateSecurity] = useState<ExamSecuritySettings>(DEFAULT_STRICT_EXAM_SECURITY);
  const [createReleaseMode, setCreateReleaseMode] = useState<'immediately' | 'after_end_time' | 'manual'>('after_end_time');

  const isStaff = role === 'superadmin' || role === 'owner' || role === 'teacher';

  const showQuickToast = useCallback((msg: string) => {
    setSecurityToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setSecurityToast(null), 3500);
  }, []);

  const loadQuizzes = useCallback(async () => {
    setLoading(true);
    try {
      const r = await apiRequest<{ items: Quiz[] }>('/api/quizzes');
      setQuizzes(r.items);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadQuizzes();
  }, [loadQuizzes]);

  const exitFullscreenSafe = useCallback(() => {
    try {
      const doc = document as Document & { webkitExitFullscreen?: () => Promise<void> | void };
      if (document.fullscreenElement && document.exitFullscreen) {
        document.exitFullscreen().catch(() => {});
      } else if (typeof doc.webkitExitFullscreen === 'function' && isDocumentFullscreen()) {
        doc.webkitExitFullscreen();
      }
    } catch {
      // ignore
    }
  }, []);

  const requestFullscreenSafe = useCallback(async (): Promise<boolean> => {
    try {
      const env = deviceEnvRef.current;
      if (!env.supports_fullscreen) {
        setFullscreenNotice(null);
        return false;
      }
      const el = document.documentElement as HTMLElement & {
        webkitRequestFullscreen?: () => Promise<void> | void;
      };
      if (isDocumentFullscreen()) {
        setIsFullscreen(true);
        setFullscreenNotice(null);
        return true;
      }
      if (typeof el.requestFullscreen === 'function') {
        await el.requestFullscreen();
        setIsFullscreen(true);
        setFullscreenNotice(null);
        return true;
      }
      if (typeof el.webkitRequestFullscreen === 'function') {
        await el.webkitRequestFullscreen();
        setIsFullscreen(true);
        setFullscreenNotice(null);
        return true;
      }
      setFullscreenNotice(null);
      return false;
    } catch {
      setFullscreenNotice('Fullscreen permission was denied. Please tap "Enter Fullscreen" to continue in distraction-free mode.');
      return false;
    }
  }, []);

  const loadModalAcademics = async () => {
    setLoadingAcademics(true);
    setAcademicsError(null);
    try {
      const res = await apiRequest<{ courses?: Course[]; subjects?: Subject[] }>('/api/academics');
      setCourses(Array.isArray(res.courses) ? res.courses.filter((c) => c.is_active !== false) : []);
      setSubjects(Array.isArray(res.subjects) ? res.subjects.filter((s) => s.is_active !== false) : []);
    } catch (err) {
      setAcademicsError(err instanceof Error ? err.message : 'Unable to load subjects from the database.');
    } finally {
      setLoadingAcademics(false);
    }
  };

  const openCreateModal = async () => {
    setCreateError(null);
    setSelectedCourseId('');
    setSelectedSubjectId('');
    setCreateSecurity(DEFAULT_STRICT_EXAM_SECURITY);
    setCreateReleaseMode('after_end_time');
    setShowCreate(true);
    loadModalAcademics();
    try {
      const r = await apiRequest<{ items: QuestionItem[] }>('/api/questions?status=approved');
      setApprovedQuestions(r.items);
      setSelectedQIds(r.items.map((q) => q.id));
    } catch {
      setApprovedQuestions([]);
    }
  };

  const filteredModalSubjects = selectedCourseId
    ? subjects.filter((s) => s.course_id === selectedCourseId)
    : subjects;

  const selectedModalSubject = subjects.find((s) => s.id === selectedSubjectId) || null;

  const handleCreateExam = async (e: React.FormEvent) => {
    e.preventDefault();
    if (createLockRef.current || creatingExam) return;
    setCreateError(null);
    if (!selectedSubjectId || !selectedModalSubject) {
      setCreateError('Please select a subject before creating the examination.');
      return;
    }
    if (selectedQIds.length === 0) {
      setCreateError('Select at least one approved question from the Question Bank.');
      return;
    }
    createLockRef.current = true;
    setCreatingExam(true);
    try {
      await apiRequest('/api/quizzes', {
        method: 'POST',
        body: JSON.stringify({
          title,
          instructions: instructions || undefined,
          course_id: selectedCourseId || selectedModalSubject.course_id || undefined,
          subject_id: selectedModalSubject.id,
          duration_minutes: Number(duration || 30),
          status: 'published',
          question_ids: selectedQIds,
          results_release_mode: createReleaseMode,
          security: createSecurity,
        }),
      });
      setShowCreate(false);
      setTitle('');
      setInstructions('');
      setSelectedCourseId('');
      setSelectedSubjectId('');
      setSelectedQIds([]);
      onNotify('Examination published to PostgreSQL.');
      loadQuizzes();
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'Unable to create examination.');
    } finally {
      createLockRef.current = false;
      setCreatingExam(false);
    }
  };

  const toggleQuizStatus = async (q: Quiz) => {
    const next = q.status === 'published' ? 'closed' : 'published';
    await apiRequest(`/api/quizzes/${q.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: next }),
    });
    onNotify(`Examination marked ${next}.`);
    loadQuizzes();
  };

  const flushPendingAnswers = useCallback(async (attemptId: string) => {
    const entries = Object.values(pendingRef.current);
    if (entries.length === 0) return;
    setSavingLabel('saving');
    for (const item of entries) {
      try {
        await apiRequest(`/api/exams/attempts/${attemptId}/answer`, {
          method: 'POST',
          body: JSON.stringify(item),
        });
        delete pendingRef.current[item.question_id];
      } catch {
        setSavingLabel('queued');
        setPendingCount(Object.keys(pendingRef.current).length);
        writeDraft(attemptId, pendingRef.current);
        return;
      }
    }
    writeDraft(attemptId, pendingRef.current);
    setPendingCount(0);
    setSavingLabel('saved');
  }, []);

  const submitExam = useCallback(
    async (reason: 'manual' | 'timer_expired' | 'rule_violation_limit' = 'manual') => {
      const active = attemptRef.current;
      if (!active || submittingRef.current) return;
      submittingRef.current = true;
      setSubmitting(true);
      setConfirmSubmit(false);
      setWarningModal(null);

      // Include every local pending/unsaved answer inside the transactional submit call
      const pendingPayload = Object.values(pendingRef.current);
      // Also capture any in-focus text answers that may not have blurred yet
      for (const [qId, txt] of Object.entries(textAnswersRef.current)) {
        if (!pendingRef.current[qId]) {
          pendingPayload.push({
            question_id: qId,
            selected_option_ids: answersRef.current[qId] || [],
            text_answer: txt || null,
            is_marked_for_review: Boolean(markedRef.current[qId]),
          });
        }
      }

      try {
        const res = await apiRequest<{
          result: QuizResult;
          scoring_policy?: { negative_marking: boolean; negative_marks_per_wrong: number; unanswered_marks: number };
          results_released?: boolean;
          release_after?: string | null;
          auto_submitted?: boolean;
          submission_reason?: string;
          violation_count?: number;
          review: ReviewItem[];
        }>(`/api/exams/attempts/${active.attempt_id}/submit`, {
          method: 'POST',
          body: JSON.stringify({
            submission_reason: reason,
            pending_answers: pendingPayload,
          }),
        });
        clearDraft(active.attempt_id);
        pendingRef.current = {};
        setPendingCount(0);
        disableNativeExamSecurity();
        exitFullscreenSafe();
        setAttempt(null);
        setSubmittedResult(res);
        if (reason === 'rule_violation_limit') {
          onNotify('Examination was automatically submitted after reaching the warning limit. All saved answers were preserved.');
        } else if (reason === 'timer_expired') {
          onNotify('Time expired. Your examination was submitted automatically.');
        } else {
          onNotify(`Exam submitted and evaluated: ${res.result.marks_obtained}/${res.result.max_marks}`);
        }
        loadQuizzes();
      } catch (err) {
        onNotify(err instanceof Error ? err.message : 'Submission failed. Please check your connection and try again.');
      } finally {
        submittingRef.current = false;
        setSubmitting(false);
      }
    },
    [exitFullscreenSafe, loadQuizzes, onNotify]
  );

  const reportSecurityEvent = useCallback(
    async (eventType: string, metadata?: Record<string, unknown>) => {
      const active = attemptRef.current;
      if (!active || submittingRef.current) return;
      const policy = active.security;
      if (!policy?.strict_mode && !policy?.enable_activity_monitoring) return;

      const env = deviceEnvRef.current;
      try {
        const res = await apiRequest<EventApiResponse>(`/api/exams/attempts/${active.attempt_id}/events`, {
          method: 'POST',
          body: JSON.stringify({
            event_type: eventType,
            device_type: env.device_type,
            browser: env.browser,
            os_name: env.os_name,
            protection_level: env.protection_level,
            metadata: {
              ...metadata,
              viewport_w: window.innerWidth,
              viewport_h: window.innerHeight,
              screen_w: window.screen?.width || 0,
              screen_h: window.screen?.height || 0,
              fullscreen: isDocumentFullscreen(),
              fullscreen_supported: env.supports_fullscreen,
              visibility: document.visibilityState,
              online: navigator.onLine,
            },
          }),
        });

        if (typeof res.violation_count === 'number') {
          setViolationCount(res.violation_count);
        }

        if (res.is_violation && typeof res.warning_number === 'number') {
          const max = res.max_warnings || policy?.max_tab_warnings || 3;
          const n = res.warning_number;
          const eventMsg =
            eventType === 'screenshot_detected'
              ? 'A screenshot attempt was detected by your device. Screenshots are strictly prohibited during this examination.'
              : eventType === 'screen_recording_detected'
                ? 'Screen recording was detected on your device. Please stop recording immediately.'
                : eventType === 'multi_window_entered'
                  ? 'Split-screen or multi-window mode was detected. Please return the examination to full window.'
                  : eventType === 'app_backgrounded'
                    ? 'You moved the examination app to the background. Please stay inside the exam until submission.'
                    : n === 1
                      ? 'You left the examination window or switched tabs/apps. Please stay on this page until you submit.'
                      : 'Another examination rule violation has been recorded. Continued violations may lead to automatic submission.';

          if (n >= max) {
            if (res.should_auto_submit && policy?.auto_submit_on_max_warnings) {
              setWarningModal({
                title: `Final Warning (${n}/${max})`,
                message: 'You have reached the maximum allowed rule violation warnings. Your answers are being saved and your examination will be submitted automatically.',
                count: n,
                max,
                isFinal: true,
              });
              window.setTimeout(() => {
                submitExam('rule_violation_limit');
              }, 1600);
            } else {
              setWarningModal({
                title: `Final Warning (${n}/${max})`,
                message:
                  env.protection_level === 'mobile_browser_limited'
                    ? 'You have reached the warning limit. Because mobile browser signals can vary, your exam was not auto-submitted — all events are recorded for faculty review.'
                    : 'You have reached the maximum allowed rule violation warnings. This event has been recorded for faculty review.',
                count: n,
                max,
                isFinal: true,
              });
            }
          } else {
            setWarningModal({
              title: `Warning ${n}/${max}`,
              message: eventMsg,
              count: n,
              max,
              isFinal: false,
            });
          }
        }
      } catch {
        // Never break the student exam if logging request drops temporarily
      }
    },
    [submitExam]
  );

  // Open pre-exam instructions first (NEVER immediately start!)
  const openPrecheck = async (quizId: string) => {
    setPrecheckError(null);
    setPrecheckLoadingId(quizId);
    try {
      const res = await apiRequest<{
        exam: PrecheckExamData;
        can_start: boolean;
        blocked_reason: string | null;
      }>(`/api/exams/${quizId}/precheck`);
      setPrecheck({
        exam: res.exam,
        canStart: Boolean(res.can_start),
        blockedReason: res.blocked_reason || null,
      });
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to load examination instructions.');
    } finally {
      setPrecheckLoadingId(null);
    }
  };

  // Start or resume after student accepts rules
  const confirmStartExam = async () => {
    if (!precheck || startingExam) return;
    setStartingExam(true);
    setPrecheckError(null);

    const env = deviceEnvRef.current;
    const requiresFs = Boolean(precheck.exam.security?.require_fullscreen) && env.supports_fullscreen;
    let fsEntered = true;
    if (requiresFs) {
      fsEntered = await requestFullscreenSafe();
    }

    try {
      const res = await apiRequest<ActiveAttempt>(`/api/exams/${precheck.exam.id}/start`, {
        method: 'POST',
        body: JSON.stringify({ rules_accepted: true }),
      });

      // Merge any unsaved localStorage draft from a prior connection drop
      const draft = readDraft(res.attempt_id);
      const mergedAnswers: Record<string, string[]> = { ...(res.saved_answers || {}) };
      const mergedText: Record<string, string> = { ...(res.saved_text_answers || {}) };
      const mergedMarked: Record<string, boolean> = { ...(res.saved_marked || {}) };
      for (const item of Object.values(draft)) {
        mergedAnswers[item.question_id] = item.selected_option_ids || [];
        if (item.text_answer !== null) mergedText[item.question_id] = item.text_answer;
        mergedMarked[item.question_id] = Boolean(item.is_marked_for_review);
      }
      pendingRef.current = draft;
      setPendingCount(Object.keys(draft).length);

      setSubmittedResult(null);
      setPrecheck(null);
      setAttempt(res);
      setViolationCount(Number(res.violation_count || 0));
      setWarningModal(null);
      setCurrentIdx(0);
      setAnswers(mergedAnswers);
      setTextAnswers(mergedText);
      setMarked(mergedMarked);
      setVisited(res.questions[0] ? { [res.questions[0].id]: true } : {});
      setIsFullscreen(isDocumentFullscreen());
      autoSubmittedRef.current = false;
      submittingRef.current = false;

      if (requiresFs && !fsEntered) {
        setFullscreenNotice('Fullscreen was denied by your browser. Tap "Enter Fullscreen" to resume fullscreen mode.');
        reportSecurityEvent('fullscreen_denied', { source: 'start' });
      } else if (fsEntered && requiresFs) {
        setFullscreenNotice(null);
        setTimeout(() => {
          reportSecurityEvent('fullscreen_entered', { source: 'start' });
        }, 300);
      } else {
        setFullscreenNotice(null);
      }

      if (res.reconnected) {
        onNotify('Reconnected to your in-progress attempt with saved answers restored.');
      }
      if (Object.keys(draft).length > 0) {
        flushPendingAnswers(res.attempt_id);
      }
    } catch (err) {
      setPrecheckError(err instanceof Error ? err.message : 'Unable to start examination.');
      exitFullscreenSafe();
    } finally {
      setStartingExam(false);
    }
  };

  // Server-authoritative timer tick (never resets on refresh or reconnect)
  useEffect(() => {
    if (!attempt || attempt.quiz.is_timed === false) return;
    const deadlineMs = new Date(attempt.server_deadline_at).getTime();
    const tick = () => {
      const left = Math.max(0, Math.floor((deadlineMs - Date.now()) / 1000));
      setRemainingSec(left);
      if (left === 0 && !autoSubmittedRef.current) {
        autoSubmittedRef.current = true;
        submitExam('timer_expired');
      }
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [attempt, submitExam]);

  // Lock body scroll & attach online/offline retry loop during active exam
  useEffect(() => {
    if (!attempt) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const handleOnline = () => {
      setIsOnline(true);
      flushPendingAnswers(attempt.attempt_id);
    };
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    const retryTimer = window.setInterval(() => {
      if (navigator.onLine && Object.keys(pendingRef.current).length > 0) {
        flushPendingAnswers(attempt.attempt_id);
      }
    }, 10000);

    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.clearInterval(retryTimer);
    };
  }, [attempt, flushPendingAnswers]);

  // Cross-device anti-cheating & native bridge listeners during active exam
  useEffect(() => {
    if (!attempt) return;
    const env = deviceEnvRef.current;
    const policy = attempt.security || {
      strict_mode: false,
      require_fullscreen: false,
      max_tab_warnings: 3,
      auto_submit_on_max_warnings: true,
      allow_mobile_auto_submit: false,
      disable_copy_paste: false,
      disable_context_menu: false,
      enable_watermark: false,
      enable_activity_monitoring: false,
    };

    // Enable CSS print shield during active strict exam
    if (policy.strict_mode || policy.disable_copy_paste) {
      document.body.classList.add('exam-strict-active');
    }

    // Activate native Android FLAG_SECURE / iOS WKWebView monitoring when available
    let nativeActivated = false;
    if (policy.strict_mode) {
      nativeActivated = enableNativeExamSecurity();
      if (nativeActivated) {
        reportSecurityEvent('native_security_enabled', { source: 'native_bridge', native_bridge: true });
      } else if (env.is_mobile || env.is_webview) {
        reportSecurityEvent('native_security_unavailable', { source: 'browser_fallback', native_bridge: false });
      }
    }

    const unsubscribeNative = subscribeNativeSecurityEvents((payload) => {
      if (payload.event_type === 'screenshot_detected') {
        showQuickToast('Screenshot blocked/detected by device security.');
      } else if (payload.event_type === 'screen_recording_detected') {
        showQuickToast('Screen recording detected. Stop recording immediately.');
      } else if (payload.event_type === 'multi_window_entered') {
        showQuickToast('Split-screen / multi-window mode is prohibited during strict exams.');
      }
      reportSecurityEvent(payload.event_type, {
        source: payload.source || 'native_bridge',
        reason: payload.reason,
        is_recording: payload.is_recording,
        native_bridge: true,
      });
    });

    // Guard Android hardware back button & mobile swipe-back gesture
    if (policy.strict_mode && typeof window.history.pushState === 'function') {
      try {
        window.history.pushState({ eduvistaExamGuard: true, attemptId: attempt.attempt_id }, '');
      } catch {
        // ignore
      }
    }

    const onPopState = () => {
      if (!attemptRef.current || submittingRef.current || !policy.strict_mode) return;
      try {
        window.history.pushState({ eduvistaExamGuard: true, attemptId: attempt.attempt_id }, '');
      } catch {
        // ignore
      }
      showQuickToast('Back navigation is blocked during an active examination. Use Submit Exam when finished.');
      reportSecurityEvent('back_navigation_attempt', { source: 'popstate' });
    };

    const onVisibility = () => {
      const doc = document as Document & { webkitHidden?: boolean };
      const isHidden = Boolean(document.hidden || doc.webkitHidden);
      if (isHidden) {
        if (policy.strict_mode) {
          triggerPrivacyShield('Examination content is hidden while you are away from this tab or app.');
        }
        reportSecurityEvent('tab_hidden', { source: 'visibilitychange' });
      } else {
        setPrivacyShieldReason(null);
        reportSecurityEvent('tab_returned', { source: 'visibilitychange' });
      }
    };

    const isEditableTarget = (target: EventTarget | null): boolean => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName.toLowerCase();
      return tag === 'input' || tag === 'textarea' || target.isContentEditable;
    };

    const onBlur = () => {
      const now = Date.now();
      if (now - lastBlurCheckRef.current < 800) return;
      // Avoid false-positives on mobile soft-keyboard opening or device rotation
      if (env.is_mobile && now - lastOrientationChangeRef.current < 1600) return;
      if (env.is_mobile && isEditableTarget(document.activeElement)) return;
      lastBlurCheckRef.current = now;
      if (policy.strict_mode) {
        triggerPrivacyShield('Examination paused while window/screen is unfocused.');
      }
      window.setTimeout(() => {
        if (!document.hasFocus() && attemptRef.current && !submittingRef.current) {
          reportSecurityEvent('window_blur', { source: 'blur' });
        }
      }, 300);
    };

    const onFocus = () => {
      setPrivacyShieldReason(null);
    };

    // Detect 3-finger screenshot gestures common on Android (OnePlus, Xiaomi, Oppo, Realme, Vivo)
    const onTouchStart = (e: TouchEvent) => {
      if (!policy.strict_mode) return;
      if (e.touches && e.touches.length >= 3) {
        const now = Date.now();
        if (now - lastMultiTouchRef.current < 2000) return;
        lastMultiTouchRef.current = now;
        triggerPrivacyShield('Multi-finger screenshot gesture detected. Content hidden for security.', 2800);
        showQuickToast('Screenshots are prohibited during this examination.');
        reportSecurityEvent('display_capture_signal', { source: 'multi_touch_gesture' });
      }
    };

    const onOrientationChange = () => {
      lastOrientationChangeRef.current = Date.now();
      reportSecurityEvent('orientation_change', {
        source: 'orientationchange',
        orientation: window.innerWidth > window.innerHeight ? 'landscape' : 'portrait',
      });
    };

    const onFullscreenChange = () => {
      const activeFs = isDocumentFullscreen();
      setIsFullscreen(activeFs);
      if (activeFs) {
        setFullscreenNotice(null);
        reportSecurityEvent('fullscreen_entered', { source: 'fullscreenchange' });
      } else if (env.supports_fullscreen && (policy.require_fullscreen || policy.strict_mode)) {
        setFullscreenNotice('You exited fullscreen mode. Tap "Enter Fullscreen" to return to fullscreen.');
        reportSecurityEvent('fullscreen_exited', { source: 'fullscreenchange' });
      }
    };

    const onPageHide = () => {
      if (policy.strict_mode) {
        triggerPrivacyShield('Examination content hidden while leaving the page.');
      }
      reportSecurityEvent('page_hide', { source: 'pagehide' });
    };

    const onBeforePrint = () => {
      triggerPrivacyShield('Printing is disabled during this examination.', 2500);
      showQuickToast('Printing is disabled during this examination.');
      reportSecurityEvent('before_print_attempt', { source: 'beforeprint' });
    };

    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };

    const onCopy = (e: ClipboardEvent) => {
      if (!policy.disable_copy_paste) return;
      e.preventDefault();
      showQuickToast('Copying examination content is disabled.');
      reportSecurityEvent('copy_attempt', { source: 'copy' });
    };

    const onCut = (e: ClipboardEvent) => {
      if (!policy.disable_copy_paste) return;
      if (isEditableTarget(e.target)) return;
      e.preventDefault();
      showQuickToast('Cutting examination content is disabled.');
      reportSecurityEvent('cut_attempt', { source: 'cut' });
    };

    const onPaste = (e: ClipboardEvent) => {
      if (!policy.disable_copy_paste) return;
      e.preventDefault();
      showQuickToast('Pasting is disabled during this examination.');
      reportSecurityEvent('paste_attempt', { source: 'paste' });
    };

    const onContextMenu = (e: MouseEvent) => {
      if (!policy.disable_context_menu) return;
      e.preventDefault();
      showQuickToast('Context menu is disabled during this examination.');
      reportSecurityEvent('context_menu_attempt', { source: 'contextmenu' });
    };

    const onDragStart = (e: DragEvent) => {
      if (!policy.disable_context_menu && !policy.disable_copy_paste) return;
      e.preventDefault();
    };

    const onSelectStart = (e: Event) => {
      if (!policy.disable_copy_paste) return;
      if (isEditableTarget(e.target)) return;
      e.preventDefault();
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      const ctrl = e.ctrlKey || e.metaKey;

      if (ctrl && (key === 'p' || key === 's')) {
        e.preventDefault();
        if (key === 'p') triggerPrivacyShield('Printing is disabled during this examination.', 2500);
        showQuickToast(key === 'p' ? 'Printing is disabled during the examination.' : 'Saving the exam page is disabled.');
        reportSecurityEvent(key === 'p' ? 'print_attempt' : 'save_attempt', { key: `ctrl+${key}` });
        return;
      }

      if (policy.disable_copy_paste && ctrl && (key === 'c' || key === 'v' || key === 'x')) {
        if (!isEditableTarget(e.target) || key !== 'x') {
          e.preventDefault();
          showQuickToast('Clipboard shortcuts are disabled during this examination.');
          reportSecurityEvent(
            key === 'c' ? 'copy_attempt' : key === 'v' ? 'paste_attempt' : 'cut_attempt',
            { key: `ctrl+${key}` }
          );
          return;
        }
      }

      if (e.key === 'F12' || (ctrl && e.shiftKey && (key === 'i' || key === 'j' || key === 'c')) || (ctrl && key === 'u')) {
        if (policy.strict_mode) {
          e.preventDefault();
          showQuickToast('Developer shortcuts are disabled during strict examination mode.');
          reportSecurityEvent('devtools_signal', { key: e.key });
        }
      }

      // Desktop screenshot shortcuts: PrintScreen, Win+Shift+S, macOS Cmd+Shift+3/4/5
      const isMacShot = e.metaKey && e.shiftKey && (key === '3' || key === '4' || key === '5');
      const isWinSnip = (e.metaKey || e.ctrlKey) && e.shiftKey && key === 's';
      if ((e.key === 'PrintScreen' || isMacShot || isWinSnip) && policy.strict_mode) {
        triggerPrivacyShield('Screenshot shortcut detected. Examination content hidden.', 2800);
        showQuickToast('Screenshots are prohibited by examination rules.');
        reportSecurityEvent('display_capture_signal', { key: e.key === 'PrintScreen' ? 'PrintScreen' : `shortcut_${key}` });
      }
    };

    document.addEventListener('visibilitychange', onVisibility);
    document.addEventListener('webkitvisibilitychange', onVisibility);
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    window.addEventListener('touchstart', onTouchStart, { passive: true });
    window.addEventListener('orientationchange', onOrientationChange);
    document.addEventListener('fullscreenchange', onFullscreenChange);
    document.addEventListener('webkitfullscreenchange', onFullscreenChange);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('beforeprint', onBeforePrint);
    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener('popstate', onPopState);
    document.addEventListener('copy', onCopy);
    document.addEventListener('cut', onCut);
    document.addEventListener('paste', onPaste);
    document.addEventListener('contextmenu', onContextMenu);
    document.addEventListener('dragstart', onDragStart);
    document.addEventListener('selectstart', onSelectStart);
    window.addEventListener('keydown', onKeyDown, true);

    return () => {
      document.body.classList.remove('exam-strict-active');
      if (shieldTimerRef.current) {
        window.clearTimeout(shieldTimerRef.current);
        shieldTimerRef.current = null;
      }
      setPrivacyShieldReason(null);
      if (nativeActivated) disableNativeExamSecurity();
      unsubscribeNative();
      document.removeEventListener('visibilitychange', onVisibility);
      document.removeEventListener('webkitvisibilitychange', onVisibility);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('touchstart', onTouchStart);
      window.removeEventListener('orientationchange', onOrientationChange);
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      document.removeEventListener('webkitfullscreenchange', onFullscreenChange);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('beforeprint', onBeforePrint);
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('popstate', onPopState);
      document.removeEventListener('copy', onCopy);
      document.removeEventListener('cut', onCut);
      document.removeEventListener('paste', onPaste);
      document.removeEventListener('contextmenu', onContextMenu);
      document.removeEventListener('dragstart', onDragStart);
      document.removeEventListener('selectstart', onSelectStart);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [attempt, reportSecurityEvent, showQuickToast, triggerPrivacyShield]);

  // Watermark tamper deterrent via MutationObserver
  useEffect(() => {
    if (!attempt?.security?.enable_watermark) return;
    const node = watermarkRef.current;
    if (!node || !node.parentElement) return;
    const observer = new MutationObserver(() => {
      if (!document.body.contains(node) || node.style.display === 'none' || node.style.opacity === '0') {
        setWatermarkNonce((n) => n + 1);
      }
    });
    observer.observe(node.parentElement, { childList: true, attributes: true, subtree: true });
    return () => observer.disconnect();
  }, [attempt, watermarkNonce]);

  const persistAnswer = async (
    qId: string,
    selectedOptionIds: string[],
    textAns: string,
    isMarked: boolean
  ) => {
    if (!attempt) return;
    const payload: PendingAnswerItem = {
      question_id: qId,
      selected_option_ids: selectedOptionIds,
      text_answer: textAns || null,
      is_marked_for_review: isMarked,
    };
    pendingRef.current[qId] = payload;
    writeDraft(attempt.attempt_id, pendingRef.current);
    setPendingCount(Object.keys(pendingRef.current).length);

    if (!navigator.onLine) {
      setIsOnline(false);
      setSavingLabel('queued');
      return;
    }

    setSavingLabel('saving');
    try {
      await apiRequest(`/api/exams/attempts/${attempt.attempt_id}/answer`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      delete pendingRef.current[qId];
      writeDraft(attempt.attempt_id, pendingRef.current);
      setPendingCount(Object.keys(pendingRef.current).length);
      setSavingLabel('saved');
    } catch {
      setSavingLabel('queued');
    }
  };

  const selectOption = async (q: ExamQuestionSafe, optionId: string) => {
    if (!attempt) return;
    const prev = answers[q.id] || [];
    const next =
      q.question_type === 'multi_mcq'
        ? prev.includes(optionId)
          ? prev.filter((id) => id !== optionId)
          : [...prev, optionId]
        : [optionId];
    setAnswers((p) => ({ ...p, [q.id]: next }));
    await persistAnswer(q.id, next, textAnswers[q.id] || '', Boolean(marked[q.id]));
  };

  const updateTextAnswer = (qId: string, val: string) => {
    setTextAnswers((p) => ({ ...p, [qId]: val }));
    if (attempt) {
      pendingRef.current[qId] = {
        question_id: qId,
        selected_option_ids: answers[qId] || [],
        text_answer: val || null,
        is_marked_for_review: Boolean(marked[qId]),
      };
      writeDraft(attempt.attempt_id, pendingRef.current);
    }
  };

  const toggleReview = async (qId: string) => {
    if (!attempt) return;
    const nextMarked = !marked[qId];
    setMarked((prev) => ({ ...prev, [qId]: nextMarked }));
    await persistAnswer(qId, answers[qId] || [], textAnswers[qId] || '', nextMarked);
  };

  const clearResponse = async (qId: string) => {
    if (!attempt) return;
    setAnswers((prev) => ({ ...prev, [qId]: [] }));
    setTextAnswers((prev) => ({ ...prev, [qId]: '' }));
    await persistAnswer(qId, [], '', Boolean(marked[qId]));
  };

  // Refresh forensic watermark timestamp every 30s during active exam
  useEffect(() => {
    if (!attempt?.security?.enable_watermark) return;
    const t = window.setInterval(() => setWatermarkTick(Date.now()), 30000);
    return () => window.clearInterval(t);
  }, [attempt?.security?.enable_watermark]);

  const watermarkText = useMemo(() => {
    if (!attempt) return '';
    const who = attempt.student_identifier
      ? `${attempt.student_identifier.name} • ${attempt.student_identifier.code}`
      : 'Candidate';
    const stamp = new Date(watermarkTick).toLocaleTimeString('en-IN', {
      hour: '2-digit',
      minute: '2-digit',
    });
    return `${who} • ${attempt.quiz.title} • ${stamp}`;
  }, [attempt, watermarkTick]);

  // Prefetch diagrams for the current question and upcoming questions in the background
  useEffect(() => {
    if (!attempt) return;
    const urls: string[] = [];
    const start = Math.max(0, currentIdx - 1);
    const end = Math.min(attempt.questions.length, currentIdx + 6);
    for (let i = start; i < end; i++) {
      const item = attempt.questions[i];
      if (!item) continue;
      for (const a of item.assets || []) {
        if (a?.url) urls.push(a.url);
      }
      for (const o of item.options || []) {
        for (const oa of o.assets || []) {
          if (oa?.url) urls.push(oa.url);
        }
      }
    }
    if (urls.length > 0) prefetchSecureAssets(urls, 3);
  }, [attempt, currentIdx]);

  // -------------------------------------------------------------------------
  // ACTIVE EXAM FULL-SCREEN DISTRACTION-FREE OVERLAY
  // -------------------------------------------------------------------------
  if (attempt) {
    const q = attempt.questions[currentIdx];
    const policy = attempt.security;
    const maxWarnings = policy?.max_tab_warnings || 3;
    const isTextType = q.question_type === 'fill_blank' || q.question_type === 'numerical';
    const answeredCount = attempt.questions.filter(
      (item) => (answers[item.id] || []).length > 0 || Boolean((textAnswers[item.id] || '').trim())
    ).length;
    const markedCount = attempt.questions.filter((item) => Boolean(marked[item.id])).length;
    const unansweredCount = Math.max(0, attempt.questions.length - answeredCount);

    const renderPaletteGrid = (closeDrawer = false) => (
      <div className="space-y-4">
        <div className="grid grid-cols-5 sm:grid-cols-6 lg:grid-cols-5 gap-2">
          {attempt.questions.map((item, idx) => {
            const isAns = (answers[item.id] || []).length > 0 || Boolean((textAnswers[item.id] || '').trim());
            const isMark = Boolean(marked[item.id]);
            const isVis = Boolean(visited[item.id]);
            let cls = 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300';
            if (isAns && isMark) cls = 'bg-[#7C3AED] text-white';
            else if (isMark) cls = 'bg-amber-500 text-white';
            else if (isAns) cls = 'bg-emerald-600 text-white';
            else if (isVis) cls = 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-200';
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setCurrentIdx(idx);
                  setVisited((v) => ({ ...v, [item.id]: true }));
                  if (closeDrawer) setShowMobilePalette(false);
                }}
                className={`h-10 rounded-lg font-mono text-xs font-bold ${cls} ${
                  idx === currentIdx ? 'ring-2 ring-[#2563EB] ring-offset-1' : ''
                }`}
              >
                {idx + 1}
              </button>
            );
          })}
        </div>
        <div className="grid grid-cols-3 gap-2 text-center text-[11px] border-t border-slate-100 dark:border-slate-800 pt-3">
          <div className="rounded-lg bg-emerald-50 dark:bg-emerald-950/30 p-2">
            <div className="font-bold text-emerald-700 dark:text-emerald-300">{answeredCount}</div>
            <div className="text-slate-500">Answered</div>
          </div>
          <div className="rounded-lg bg-amber-50 dark:bg-amber-950/30 p-2">
            <div className="font-bold text-amber-700 dark:text-amber-300">{markedCount}</div>
            <div className="text-slate-500">Review</div>
          </div>
          <div className="rounded-lg bg-slate-100 dark:bg-slate-800 p-2">
            <div className="font-bold text-slate-700 dark:text-slate-200">{unansweredCount}</div>
            <div className="text-slate-500">Left</div>
          </div>
        </div>
        <div className="text-[11px] text-slate-500 space-y-0.5">
          <div>Green: Answered · Amber: Marked</div>
          <div>Purple: Answered &amp; Marked · Rose: Unanswered</div>
        </div>
      </div>
    );

    return (
      <div
        className={`fixed inset-0 z-50 h-[100dvh] w-full bg-slate-100 dark:bg-[#070D1F] overflow-y-auto ${
          policy?.disable_copy_paste || policy?.strict_mode ? 'strict-exam-content select-none' : ''
        }`}
      >
        {/* Instant Browser Privacy Shield Curtain (focus loss, notification shade, 3-finger swipe, screenshot shortcuts) */}
        {privacyShieldReason && (
          <div
            role="alertdialog"
            aria-modal="true"
            className="fixed inset-0 z-[80] flex items-center justify-center bg-[#0B1228] p-6 text-center text-white"
          >
            <div className="max-w-md space-y-4">
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-amber-500/20 text-amber-300">
                <ShieldAlert className="h-7 w-7" />
              </div>
              <h2 className="font-display text-lg font-bold">Screen Protected</h2>
              <p className="text-sm text-slate-300 leading-relaxed">{privacyShieldReason}</p>
              <button
                type="button"
                onClick={() => setPrivacyShieldReason(null)}
                className="inline-flex items-center justify-center rounded-lg bg-[#2563EB] px-5 py-2.5 text-sm font-semibold text-white hover:bg-blue-500"
              >
                Return to Examination
              </button>
            </div>
          </div>
        )}

        {/* Forensic Timestamped Student Watermark Overlay (visible in any captured screenshot/photo) */}
        {policy?.enable_watermark && (
          <div
            key={watermarkNonce}
            ref={watermarkRef}
            aria-hidden="true"
            className="pointer-events-none fixed inset-0 z-10 overflow-hidden opacity-[0.11] select-none"
          >
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-10 gap-y-20 -rotate-12 scale-125 p-6">
              {Array.from({ length: 24 }).map((_, i) => (
                <div
                  key={i}
                  className="text-[11px] sm:text-xs font-bold tracking-wide text-slate-900 dark:text-white whitespace-nowrap truncate"
                >
                  {watermarkText}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Top Exam Status Bar (Sticky) */}
        <header className="sticky top-0 z-30 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-[#0E1733]/95 backdrop-blur px-3 sm:px-6 py-3">
          <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-2.5">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                <span className="font-semibold text-[#7C3AED] truncate">
                  {attempt.quiz.exam_category || 'EduVista Exam'}
                </span>
                {policy?.strict_mode && (
                  <span
                    className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-semibold ${
                      deviceEnv.protection_level === 'native_secure'
                        ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-300'
                        : deviceEnv.protection_level === 'mobile_browser_limited' || deviceEnv.protection_level === 'webview_limited'
                          ? 'bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300'
                          : 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-300'
                    }`}
                  >
                    <ShieldCheck className="h-3 w-3" />
                    {deviceEnv.protection_level === 'native_secure'
                      ? 'Native Secure'
                      : deviceEnv.protection_level === 'mobile_browser_limited' || deviceEnv.protection_level === 'webview_limited'
                        ? 'Limited Mobile Mode'
                        : 'Strict Mode'}
                  </span>
                )}
                {policy?.strict_mode && (
                  <span
                    className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-semibold ${
                      violationCount > 0
                        ? 'bg-rose-100 text-rose-700 dark:bg-rose-950/50 dark:text-rose-300'
                        : 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-300'
                    }`}
                  >
                    Warnings: {violationCount}/{maxWarnings}
                  </span>
                )}
                {deviceEnv.supports_fullscreen && (
                  <span
                    className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium ${
                      isFullscreen
                        ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-300'
                        : 'bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300'
                    }`}
                  >
                    {isFullscreen ? <Maximize2 className="h-3 w-3" /> : <Minimize2 className="h-3 w-3" />}
                    {isFullscreen ? 'Fullscreen' : 'Windowed'}
                  </span>
                )}
              </div>
              <h1 className="font-display text-sm sm:text-base font-bold text-[#101B3D] dark:text-white truncate mt-0.5">
                {attempt.quiz.title}
              </h1>
            </div>

            <div className="flex items-center gap-2 sm:gap-3 shrink-0">
              {deviceEnv.supports_fullscreen && !isFullscreen && (policy?.require_fullscreen || policy?.strict_mode) && (
                <button
                  type="button"
                  onClick={requestFullscreenSafe}
                  className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-[11px] font-semibold text-amber-800 hover:bg-amber-100"
                >
                  <Maximize2 className="h-3 w-3" />
                  <span className="hidden sm:inline">Enter Fullscreen</span>
                </button>
              )}

              {attempt.quiz.is_timed !== false ? (
                <span
                  className={`inline-flex items-center gap-1.5 font-mono text-base sm:text-lg font-bold tabular-nums px-2.5 py-1 rounded-lg ${
                    remainingSec < 120
                      ? 'bg-rose-50 text-rose-600 dark:bg-rose-950/40'
                      : 'bg-blue-50 text-[#2563EB] dark:bg-blue-950/40 dark:text-blue-400'
                  }`}
                >
                  <Clock className="h-4 w-4 shrink-0" />
                  {formatDuration(remainingSec)}
                </span>
              ) : (
                <span className="text-xs font-semibold text-emerald-600">Untimed</span>
              )}

              <button
                type="button"
                onClick={() => setShowMobilePalette(true)}
                className="lg:hidden inline-flex items-center justify-center w-9 h-9 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800"
                aria-label="Open question palette"
              >
                <LayoutGrid className="h-4 w-4" />
              </button>

              <button
                type="button"
                onClick={() => setConfirmSubmit(true)}
                disabled={submitting}
                className="rounded-lg bg-emerald-600 px-3 sm:px-4 py-2 text-xs font-bold text-white hover:bg-emerald-500 disabled:opacity-60"
              >
                Submit Exam
              </button>
            </div>
          </div>

          {/* Connection & Save Bar */}
          <div className="max-w-7xl mx-auto mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
            <div className="flex items-center gap-2">
              {isOnline ? (
                <span className="inline-flex items-center gap-1 text-emerald-600">
                  <Wifi className="h-3 w-3" /> Connected
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-rose-600 font-semibold">
                  <WifiOff className="h-3 w-3" /> Offline — answers queued safely on device
                </span>
              )}
              <span>·</span>
              <span className="inline-flex items-center gap-1">
                <Save className="h-3 w-3 text-emerald-500" />
                {savingLabel === 'saving'
                  ? 'Saving...'
                  : savingLabel === 'queued' || pendingCount > 0
                    ? `${pendingCount} answer(s) queued to sync`
                    : 'Auto-saved to server'}
              </span>
            </div>
            <div>
              {answeredCount}/{attempt.questions.length} answered · {unansweredCount} remaining
            </div>
          </div>
        </header>

        {/* Main Content */}
        <main className="relative z-20 max-w-7xl mx-auto p-3 sm:p-5 lg:p-6 space-y-4">
          {fullscreenNotice && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-2.5 text-xs text-amber-900 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700" />
                <span>{fullscreenNotice}</span>
              </div>
              <button
                type="button"
                onClick={requestFullscreenSafe}
                className="rounded-lg bg-amber-700 px-3 py-1 text-[11px] font-bold text-white hover:bg-amber-800"
              >
                Enter Fullscreen
              </button>
            </div>
          )}

          {securityToast && (
            <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 rounded-xl bg-slate-900 text-white px-4 py-2.5 text-xs font-semibold shadow-xl flex items-center gap-2 max-w-[92vw]">
              <ShieldAlert className="h-4 w-4 text-amber-400 shrink-0" />
              <span>{securityToast}</span>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-4 gap-5">
            <div className="lg:col-span-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-4 sm:p-6 space-y-5 shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 border-b border-slate-100 dark:border-slate-800 pb-3">
                <span className="font-semibold text-slate-700 dark:text-slate-200">
                  Question {currentIdx + 1} of {attempt.questions.length}
                </span>
                <span className="font-mono">
                  +{q.marks} mark{q.marks === 1 ? '' : 's'}
                  {attempt.quiz.negative_marking ? ` · -${attempt.quiz.negative_marks_per_wrong} wrong` : ''}
                  {q.question_type === 'multi_mcq' ? ' · Select all that apply' : ''}
                </span>
              </div>

              <p className="text-sm sm:text-base font-medium text-[#101B3D] dark:text-white leading-relaxed whitespace-pre-wrap">
                {q.stem}
              </p>

              {q.assets && q.assets.length > 0 && (
                <div className="flex flex-wrap gap-3">
                  {q.assets.map((a) => (
                    <SecureAssetImage key={a.id} url={a.url} alt={a.caption || 'Question diagram'} caption={a.caption} />
                  ))}
                </div>
              )}

              {isTextType ? (
                <div className="space-y-2">
                  <label className="block text-xs font-semibold text-slate-500">
                    {q.question_type === 'numerical' ? 'Enter numerical value' : 'Fill in the blank'}
                  </label>
                  <input
                    value={textAnswers[q.id] || ''}
                    onChange={(e) => updateTextAnswer(q.id, e.target.value)}
                    onBlur={() => persistAnswer(q.id, [], textAnswers[q.id] || '', Boolean(marked[q.id]))}
                    placeholder="Type your answer here..."
                    className="w-full max-w-md rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-4 py-3 text-sm font-medium outline-none focus:border-[#2563EB] select-text"
                  />
                </div>
              ) : (
                <div className="space-y-2.5">
                  {q.options.map((o) => {
                    const chosen = (answers[q.id] || []).includes(o.id);
                    return (
                      <button
                        key={o.id}
                        type="button"
                        onClick={() => selectOption(q, o.id)}
                        className={`flex w-full flex-col items-start gap-2 rounded-xl border px-4 py-3.5 text-left text-sm transition min-h-[48px] ${
                          chosen
                            ? 'border-[#2563EB] bg-blue-50 text-blue-900 dark:bg-blue-500/15 dark:text-blue-200 font-medium'
                            : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                        }`}
                      >
                        <div className="flex items-start gap-3">
                          <span className="font-mono text-xs font-bold mt-0.5">{o.label}.</span>
                          <span>{o.text}</span>
                        </div>
                        {o.assets && o.assets.length > 0 && (
                          <div className="flex flex-wrap gap-2 pl-6" onClick={(e) => e.stopPropagation()}>
                            {o.assets.map((oa) => (
                              <SecureAssetImage
                                key={oa.id}
                                url={oa.url}
                                alt={`Option ${o.label} diagram`}
                                thumbClassName="max-h-28 w-auto object-contain rounded border border-slate-200 bg-white"
                              />
                            ))}
                          </div>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 dark:border-slate-800 pt-4">
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => toggleReview(q.id)}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium min-h-[40px] ${
                      marked[q.id] ? 'border-amber-400 bg-amber-50 text-amber-800' : 'border-slate-200 dark:border-slate-700'
                    }`}
                  >
                    <Flag className="h-3.5 w-3.5" /> {marked[q.id] ? 'Unmark Review' : 'Mark for Review'}
                  </button>
                  <button
                    type="button"
                    onClick={() => clearResponse(q.id)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs font-medium min-h-[40px]"
                  >
                    <RotateCcw className="h-3.5 w-3.5" /> Clear Response
                  </button>
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={currentIdx === 0}
                    onClick={() => {
                      const i = currentIdx - 1;
                      setCurrentIdx(i);
                      setVisited((v) => ({ ...v, [attempt.questions[i].id]: true }));
                    }}
                    className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold disabled:opacity-40 min-h-[40px]"
                  >
                    Previous
                  </button>
                  <button
                    type="button"
                    disabled={currentIdx >= attempt.questions.length - 1}
                    onClick={() => {
                      const i = currentIdx + 1;
                      setCurrentIdx(i);
                      setVisited((v) => ({ ...v, [attempt.questions[i].id]: true }));
                    }}
                    className="rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white disabled:opacity-40 min-h-[40px]"
                  >
                    Next
                  </button>
                </div>
              </div>
            </div>

            {/* Desktop Question Palette */}
            <aside className="hidden lg:block rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-5 h-fit sticky top-28 space-y-4 shadow-sm">
              <h2 className="font-display text-sm font-bold">Question Palette</h2>
              {renderPaletteGrid(false)}
            </aside>
          </div>
        </main>

        {/* Mobile Question Palette Drawer */}
        {showMobilePalette && (
          <div className="fixed inset-0 z-50 lg:hidden bg-slate-950/60 flex items-end justify-center">
            <div className="w-full max-h-[80dvh] overflow-y-auto rounded-t-2xl bg-white dark:bg-[#0E1733] p-5 space-y-4 shadow-2xl">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-base font-bold">Question Palette</h2>
                <button
                  type="button"
                  onClick={() => setShowMobilePalette(false)}
                  className="w-8 h-8 rounded-lg bg-slate-100 dark:bg-slate-800 flex items-center justify-center"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              {renderPaletteGrid(true)}
            </div>
          </div>
        )}

        {/* Escalating Rule Violation Warning Modal */}
        {warningModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-xs">
            <div className="w-full max-w-md rounded-2xl border-2 border-red-300 bg-white dark:bg-[#0E1733] p-6 shadow-2xl space-y-4">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-red-100 text-red-700 flex items-center justify-center shrink-0">
                  <ShieldAlert className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="font-display text-lg font-bold text-red-700">{warningModal.title}</h3>
                  <p className="text-sm text-slate-700 dark:text-slate-300 mt-1">{warningModal.message}</p>
                </div>
              </div>
              {!warningModal.isFinal ? (
                <div className="flex justify-end gap-2">
                  {!isFullscreen && policy?.require_fullscreen && (
                    <button
                      type="button"
                      onClick={() => {
                        setWarningModal(null);
                        requestFullscreenSafe();
                      }}
                      className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-bold text-white"
                    >
                      Return to Fullscreen
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setWarningModal(null)}
                    className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-bold text-white"
                  >
                    I Understand
                  </button>
                </div>
              ) : (
                <div className="text-xs font-medium text-slate-600 dark:text-slate-400">
                  {submitting ? 'Saving answers and submitting examination...' : 'All recorded responses have been preserved.'}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Submission Confirmation Dialog */}
        {confirmSubmit && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
            <div className="w-full max-w-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] p-6 shadow-2xl space-y-4">
              <h3 className="font-display text-lg font-bold">Submit examination now?</h3>
              <p className="text-xs text-slate-600 dark:text-slate-300">
                You answered <strong>{answeredCount}</strong> of <strong>{attempt.questions.length}</strong> questions.
                {unansweredCount > 0 && <> {unansweredCount} question(s) are unanswered.</>}
                {markedCount > 0 && <> {markedCount} question(s) are marked for review.</>}
              </p>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmSubmit(false)}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold"
                >
                  Continue Exam
                </button>
                <button
                  type="button"
                  onClick={() => submitExam('manual')}
                  disabled={submitting}
                  className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-bold text-white disabled:opacity-60"
                >
                  {submitting ? 'Submitting...' : 'Confirm Submit'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // -------------------------------------------------------------------------
  // RESULT VIEW
  // -------------------------------------------------------------------------
  if (submittedResult) {
    const r = submittedResult.result;
    return (
      <div className="space-y-6">
        <div className="print-card rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-6 space-y-5">
          <EduVistaDocumentHeader
            printOnly
            documentTitle="Official Examination Result Sheet"
            referenceNo={r.attempt_id?.slice(0, 8).toUpperCase()}
          />

          {submittedResult.submission_reason === 'rule_violation_limit' && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs sm:text-sm text-rose-800 flex items-start gap-2.5">
              <ShieldAlert className="h-4 w-4 mt-0.5 shrink-0" />
              <span>
                This examination was automatically submitted because the maximum rule violation warning limit was reached ({submittedResult.violation_count || 0} warning(s) recorded). All answered questions were saved before evaluation.
              </span>
            </div>
          )}

          {submittedResult.submission_reason === 'timer_expired' && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs sm:text-sm text-amber-800 flex items-start gap-2.5">
              <Clock className="h-4 w-4 mt-0.5 shrink-0" />
              <span>Time expired. Your saved responses were automatically submitted and evaluated.</span>
            </div>
          )}

          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div>
              <div className="flex items-center gap-2 text-emerald-600 text-sm font-semibold">
                <CheckCircle2 className="h-4 w-4" /> Server-Evaluated Result
              </div>
              <h1 className="mt-1 font-display text-3xl font-bold text-[#101B3D] dark:text-white tabular-nums">
                {r.marks_obtained} / {r.max_marks} ({r.percentage}%)
              </h1>
              <p className="mt-1 text-xs text-slate-500 tabular-nums">
                {r.correct_count} correct · {r.incorrect_count} incorrect · {r.unanswered_count} unanswered · Time:{' '}
                {formatDuration(r.time_taken_seconds)}
              </p>
            </div>
            <div className="no-print flex items-center gap-2 self-start flex-wrap">
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-semibold"
              >
                <Printer className="h-3.5 w-3.5" /> Print Result
              </button>
              <button
                type="button"
                onClick={() => setSubmittedResult(null)}
                className="rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white"
              >
                Back to Examinations
              </button>
            </div>
          </div>

          {submittedResult.results_released === false ? (
            <div className="border-t border-slate-200 dark:border-slate-800 pt-4 text-xs text-slate-600 dark:text-slate-300">
              Correct answers and explanations remain locked on the server until released
              {submittedResult.release_after ? ` (${new Date(submittedResult.release_after).toLocaleString()})` : ''}.
            </div>
          ) : (
            submittedResult.review.length > 0 && (
              <div className="space-y-4 border-t border-slate-200 dark:border-slate-800 pt-4">
                <div className="text-xs font-semibold text-[#101B3D] dark:text-white">
                  Detailed Answer & Explanation Review ({submittedResult.review.length} Questions)
                </div>
                {submittedResult.review.map((item, idx) => {
                  const selectedSet = new Set(item.selected_option_ids || []);
                  const correctSet = new Set(item.correct_option_ids || []);
                  return (
                    <div
                      key={item.question_id}
                      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/30 p-4 text-xs space-y-3"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="space-y-1 flex-1 min-w-[200px]">
                          {item.chapter_name && (
                            <div className="text-[11px] font-medium text-[#2563EB] dark:text-blue-400">
                              {item.chapter_name}
                            </div>
                          )}
                          <p className="font-semibold text-[#101B3D] dark:text-white leading-relaxed">
                            Q{idx + 1}. {item.stem}
                          </p>
                        </div>
                        <span
                          className={`rounded-md px-2.5 py-1 text-[11px] font-semibold shrink-0 ${
                            item.is_correct
                              ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300'
                              : item.status === 'unanswered'
                              ? 'bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                              : 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300'
                          }`}
                        >
                          {item.is_correct ? 'Correct' : item.status === 'unanswered' ? 'Unanswered' : 'Incorrect'}
                          {typeof item.marks_awarded === 'number'
                            ? ` (${item.marks_awarded >= 0 ? '+' : ''}${item.marks_awarded}${item.max_marks ? ` / ${item.max_marks}` : ''})`
                            : ''}
                        </span>
                      </div>

                      {item.assets && item.assets.length > 0 && (
                        <div className="flex flex-wrap gap-3">
                          {item.assets.map((a) => (
                            <SecureAssetImage key={a.id} url={a.url} alt={a.caption || 'Question diagram'} caption={a.caption} />
                          ))}
                        </div>
                      )}

                      {item.options && item.options.length > 0 && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          {item.options.map((opt) => {
                            const isSelected = selectedSet.has(opt.id);
                            const isCorrectOpt = correctSet.has(opt.id);
                            let cls =
                              'border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] text-slate-700 dark:text-slate-200';
                            if (isCorrectOpt) {
                              cls =
                                'border-emerald-400 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200 font-medium';
                            } else if (isSelected && !isCorrectOpt) {
                              cls =
                                'border-rose-400 bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200';
                            }
                            return (
                              <div key={opt.id} className={`rounded-lg border px-3 py-2 space-y-1.5 ${cls}`}>
                                <div className="flex items-start justify-between gap-2">
                                  <span>
                                    <span className="font-bold mr-1.5">{opt.label}.</span>
                                    {opt.text}
                                  </span>
                                  {isCorrectOpt && (
                                    <span className="shrink-0 text-[10px] font-bold uppercase text-emerald-700 dark:text-emerald-300">
                                      Correct
                                    </span>
                                  )}
                                  {isSelected && !isCorrectOpt && (
                                    <span className="shrink-0 text-[10px] font-bold uppercase text-rose-700 dark:text-rose-300">
                                      Your Choice
                                    </span>
                                  )}
                                </div>
                                {opt.assets && opt.assets.length > 0 && (
                                  <div className="flex flex-wrap gap-2 pt-1">
                                    {opt.assets.map((oa) => (
                                      <SecureAssetImage
                                        key={oa.id}
                                        url={oa.url}
                                        alt={oa.caption || `Option ${opt.label} diagram`}
                                        caption={oa.caption}
                                      />
                                    ))}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}

                      <div className="flex flex-wrap gap-x-5 gap-y-1 text-[11px] pt-1">
                        <span className="text-slate-600 dark:text-slate-300">
                          <span className="font-semibold">Your Answer:</span> {item.selected || 'Not answered'}
                        </span>
                        {item.correct_answer && (
                          <span className="text-emerald-700 dark:text-emerald-400 font-semibold">
                            Correct Answer: {item.correct_answer}
                          </span>
                        )}
                      </div>

                      {(item.explanation || item.detailed_solution) && (
                        <div className="rounded-lg border border-blue-200 dark:border-blue-900/50 bg-blue-50/70 dark:bg-blue-950/30 p-3 text-slate-700 dark:text-slate-200 leading-relaxed space-y-1.5">
                          <div className="text-[11px] font-bold text-[#2563EB] dark:text-blue-400">
                            Explanation / Complete Solution
                          </div>
                          {item.explanation && <p className="whitespace-pre-wrap">{item.explanation}</p>}
                          {item.formula_used && (
                            <p className="text-[11px] text-blue-800 dark:text-blue-200">
                              <strong>Formula:</strong> {item.formula_used}
                            </p>
                          )}
                          {item.detailed_solution && item.detailed_solution !== item.explanation && (
                            <p className="pt-1 border-t border-blue-200/70 dark:border-blue-800/50 whitespace-pre-wrap">
                              <strong>Step-by-Step Solution:</strong> {item.detailed_solution}
                            </p>
                          )}
                          {item.concept_tested && (
                            <p className="text-[11px] text-slate-500">
                              <strong>Concept Tested:</strong> {item.concept_tested}
                            </p>
                          )}
                          {item.diagram_explanation && (
                            <p className="text-[11px] text-slate-600 dark:text-slate-300">
                              <strong>Diagram Explanation:</strong> {item.diagram_explanation}
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )
          )}
          <EduVistaDocumentFooter printOnly />
        </div>
      </div>
    );
  }

  // -------------------------------------------------------------------------
  // EXAMS LIST VIEW
  // -------------------------------------------------------------------------
  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold text-[#101B3D] dark:text-white">Online Examinations</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Answer keys stay locked on the server. Supports Strict Exam Mode, fullscreen testing, and reconnect recovery.
          </p>
        </div>
        {isStaff && (
          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 self-start"
          >
            <Plus className="h-4 w-4" /> Create Examination
          </button>
        )}
      </div>

      {loading ? (
        <div className="h-40 animate-pulse rounded-xl bg-slate-200 dark:bg-slate-800" />
      ) : quizzes.length === 0 ? (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733]">
          <EmptyState
            icon={FileCheck2}
            title="No examinations published"
            description="Create and publish an exam under Exams & Tests or here to make it available to students."
            actionLabel={isStaff ? 'Create Examination' : undefined}
            onAction={isStaff ? openCreateModal : undefined}
          />
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {quizzes.map((q) => {
            const maxAtt = q.max_attempts || 1;
            const used = q.attempts_used || 0;
            const exhausted = role === 'student' && !q.has_in_progress && used >= maxAtt;
            const isStrict = Boolean(q.strict_mode || q.security?.strict_mode);
            return (
              <div
                key={q.id}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-5 flex flex-col justify-between gap-4"
              >
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-[#7C3AED]">
                      {q.exam_category || 'General Practice'}
                      {q.subject_name ? ` · ${q.subject_name}` : ''}
                      {` · ${q.mode === 'practice' ? 'Practice' : 'Assessment'}`}
                    </span>
                    <div className="flex items-center gap-2">
                      {isStrict && (
                        <span className="inline-flex items-center gap-1 rounded bg-indigo-50 dark:bg-indigo-950/40 px-2 py-0.5 text-[11px] font-semibold text-indigo-700 dark:text-indigo-300">
                          <ShieldCheck className="h-3 w-3" /> Strict Mode
                        </span>
                      )}
                      <span
                        className={`font-semibold capitalize ${
                          q.status === 'published' ? 'text-emerald-600' : 'text-amber-600'
                        }`}
                      >
                        {q.status}
                      </span>
                    </div>
                  </div>
                  <h2 className="mt-2 font-display text-lg font-bold text-[#101B3D] dark:text-white">{q.title}</h2>
                  <p className="mt-1.5 text-xs text-slate-600 dark:text-slate-300">{q.instructions}</p>
                  <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs font-mono text-slate-500 tabular-nums">
                    <span>{q.total_questions} Qs</span>
                    <span>{q.is_timed === false ? 'Untimed' : `${q.duration_minutes} min`}</span>
                    <span>{q.max_marks} marks</span>
                    <span>{q.negative_marking ? `Negative -${q.negative_marks_per_wrong}` : 'No negative'}</span>
                    {role === 'student' && <span>Attempts {used}/{maxAtt}</span>}
                  </div>
                </div>
                <div className="border-t border-slate-100 dark:border-slate-800 pt-3 flex items-center justify-end gap-2">
                  {role === 'student' && q.status === 'published' && (
                    <button
                      type="button"
                      disabled={exhausted || precheckLoadingId === q.id}
                      onClick={() => openPrecheck(q.id)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-bold text-white hover:bg-blue-500 disabled:opacity-40 min-h-[40px]"
                    >
                      {precheckLoadingId === q.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Play className="h-3.5 w-3.5" />
                      )}
                      {q.has_in_progress ? 'Resume Exam' : exhausted ? 'Max Attempts Used' : 'Start Exam'}
                    </button>
                  )}
                  {isStaff && (
                    <button
                      type="button"
                      onClick={() => toggleQuizStatus(q)}
                      className="rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-1.5 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
                    >
                      {q.status === 'published' ? 'Close Exam' : 'Publish Exam'}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Mandatory Full-Screen Pre-Exam Instructions */}
      {precheck && (
        <StrictExamInstructions
          exam={precheck.exam}
          canStart={precheck.canStart}
          blockedReason={precheck.blockedReason}
          starting={startingExam}
          error={precheckError}
          onCancel={() => {
            setPrecheck(null);
            setPrecheckError(null);
          }}
          onConfirmStart={confirmStartExam}
        />
      )}

      {/* Staff Quick-Create Examination Modal */}
      {showCreate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs overflow-y-auto">
          <form
            onSubmit={handleCreateExam}
            className="w-full max-w-xl max-h-[92dvh] overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] p-6 shadow-2xl space-y-4 my-auto"
          >
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-bold">Create Examination</h2>
              <button type="button" onClick={() => setShowCreate(false)}>
                <X className="h-5 w-5 text-slate-400" />
              </button>
            </div>
            {createError && <div className="text-xs text-rose-600">{createError}</div>}
            <input
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Examination title"
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm"
            />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium mb-1">Course Filter (optional)</label>
                <select
                  value={selectedCourseId}
                  onChange={(e) => {
                    const nextCourse = e.target.value;
                    setSelectedCourseId(nextCourse);
                    if (
                      nextCourse &&
                      selectedSubjectId &&
                      !subjects.some((s) => s.id === selectedSubjectId && s.course_id === nextCourse)
                    ) {
                      setSelectedSubjectId('');
                    }
                  }}
                  disabled={loadingAcademics}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] px-3 py-2 text-sm disabled:opacity-60"
                >
                  <option value="">All Courses</option>
                  {courses.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">
                  Subject <span className="text-rose-500">*</span>
                </label>
                {loadingAcademics ? (
                  <div className="flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs text-slate-500">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading subjects...
                  </div>
                ) : academicsError ? (
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-rose-300 bg-rose-50 dark:bg-rose-950/30 px-2.5 py-1.5 text-[11px] text-rose-700 dark:text-rose-300">
                    <span className="truncate">{academicsError}</span>
                    <button
                      type="button"
                      onClick={loadModalAcademics}
                      className="inline-flex items-center gap-1 font-semibold shrink-0"
                    >
                      <RefreshCw className="h-3 w-3" /> Retry
                    </button>
                  </div>
                ) : filteredModalSubjects.length === 0 ? (
                  <div className="rounded-lg border border-amber-300 bg-amber-50 dark:bg-amber-950/30 px-2.5 py-2 text-[11px] text-amber-800 dark:text-amber-200">
                    No active subjects available. Add a subject in Courses &amp; Batches first.
                  </div>
                ) : (
                  <select
                    required
                    value={selectedSubjectId}
                    onChange={(e) => {
                      setSelectedSubjectId(e.target.value);
                      if (createError?.toLowerCase().includes('subject')) setCreateError(null);
                    }}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] px-3 py-2 text-sm"
                  >
                    <option value="">-- Select a Subject --</option>
                    {filteredModalSubjects.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            </div>
            <textarea
              rows={2}
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
              placeholder="Instructions (optional)"
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm"
            />
            <div>
              <label className="block text-xs font-medium mb-1">Duration (minutes)</label>
              <input
                type="number"
                min={5}
                max={300}
                value={duration}
                onChange={(e) => setDuration(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm tabular-nums"
              />
            </div>

            <ExamSecuritySettingsSection
              value={createSecurity}
              onChange={setCreateSecurity}
              resultsReleaseMode={createReleaseMode}
              onResultsReleaseChange={setCreateReleaseMode}
              defaultOpen={false}
              compact
            />

            <div>
              <div className="text-xs font-medium mb-2">Approved questions ({selectedQIds.length} selected)</div>
              {approvedQuestions.length === 0 ? (
                <p className="text-xs text-slate-500 rounded-lg border border-slate-200 dark:border-slate-800 p-3">
                  No approved questions in the Question Bank yet. Generate and approve questions first under Exams &amp; Tests.
                </p>
              ) : (
                <div className="max-h-40 overflow-y-auto space-y-2 rounded-lg border border-slate-200 dark:border-slate-800 p-3">
                  {approvedQuestions.map((q) => (
                    <label key={q.id} className="flex items-start gap-2 text-xs cursor-pointer">
                      <input
                        type="checkbox"
                        checked={selectedQIds.includes(q.id)}
                        onChange={() =>
                          setSelectedQIds((prev) =>
                            prev.includes(q.id) ? prev.filter((x) => x !== q.id) : [...prev, q.id]
                          )
                        }
                        className="mt-0.5"
                      />
                      <span className="line-clamp-2">{q.stem}</span>
                    </label>
                  ))}
                </div>
              )}
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={approvedQuestions.length === 0 || !selectedModalSubject || creatingExam}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white disabled:opacity-40"
              >
                {creatingExam && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Publish Examination
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
