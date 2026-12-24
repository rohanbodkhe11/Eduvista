import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Award,
  BookOpenCheck,
  CheckCircle2,
  Clock,
  Eraser,
  Eye,
  Flag,
  History,
  LayoutGrid,
  Loader2,
  Play,
  RotateCcw,
  Send,
  Target,
  Timer,
  X,
  XCircle,
} from 'lucide-react';
import { apiRequest } from '../../services/api';
import { EmptyState } from '../../components/ui/EmptyState';
import { formatDuration } from '../../utils/format';
import { SecureAssetImage } from '../exams-tests/SecureAssetImage';

interface PracticePolicy {
  is_timed: boolean;
  duration_minutes: number | null;
  negative_marking_enabled: boolean;
  negative_marks_per_wrong: number;
  show_pass_fail: boolean;
  passing_percentage: number | null;
}

interface FilterDifficultyCounts {
  mixed: number;
  easy: number;
  medium: number;
  hard: number;
}

interface PracticeSelection {
  exam_id: string;
  exam_name: string;
  subject_id: string;
  subject_name: string;
  chapter_id: string;
  chapter_name: string;
  practice_mode: 'all' | 'unanswered';
  difficulty: 'mixed' | 'easy' | 'medium' | 'hard';
  question_count: number;
}

interface CatalogChapter {
  exam_id: string;
  exam_name: string;
  subject_id: string;
  subject_name: string;
  chapter_id: string;
  chapter_name: string;
  chapter_number: number | null;
  available_count: number;
  easy_count: number;
  medium_count: number;
  hard_count: number;
  attempted_count: number;
  unanswered_count: number;
  filter_counts?: {
    all: FilterDifficultyCounts;
    unanswered: FilterDifficultyCounts;
  };
  best_score_pct: number | null;
  policy: PracticePolicy;
}

interface CatalogSubject {
  exam_id?: string;
  exam_name?: string;
  subject_id: string;
  subject_name: string;
  total_questions: number;
  chapters: CatalogChapter[];
}

interface CatalogExam {
  exam_id: string;
  exam_name: string;
  total_questions: number;
  subjects: CatalogSubject[];
}

interface QuestionAsset {
  id: string;
  url: string;
  caption: string | null;
  asset_type?: string;
}

interface PracticeOption {
  id: string;
  label: string;
  text: string;
  assets?: QuestionAsset[];
}

interface PracticeQuestion {
  id: string;
  stem: string;
  question_type: string;
  difficulty: 'easy' | 'medium' | 'hard';
  marks: number;
  has_diagram: boolean;
  assets: QuestionAsset[];
  options: PracticeOption[];
}

interface AnswerEntry {
  selected_option_ids: string[];
  text_answer: string | null;
  is_marked_for_review: boolean;
}

interface ActiveAttempt {
  attempt_id: string;
  exam_name: string;
  subject_name: string;
  chapter_name: string;
  difficulty: string;
  practice_mode: string;
  total_questions: number;
  total_marks: number;
  is_timed: boolean;
  duration_minutes: number | null;
  negative_marking_enabled: boolean;
  negative_marks_per_wrong: number;
  show_pass_fail: boolean;
  started_at: string;
  server_deadline_at: string | null;
  questions: PracticeQuestion[];
}

interface PracticeResultSummary {
  attempt_id: string;
  exam_name: string;
  subject_name: string;
  chapter_name: string;
  difficulty: string;
  total_questions: number;
  answered_count: number;
  correct_count: number;
  incorrect_count: number;
  unanswered_count: number;
  marks_obtained: number;
  total_marks: number;
  percentage: number;
  accuracy: number;
  time_taken_seconds: number;
  is_timed: boolean;
  negative_marking_enabled: boolean;
  negative_marks_per_wrong: number;
  show_pass_fail: boolean;
  passing_percentage: number | null;
  passed: boolean | null;
  submitted_at: string;
}

interface ReviewItem {
  question_id: string;
  stem: string;
  question_type: string;
  difficulty: 'easy' | 'medium' | 'hard';
  marks: number;
  marks_awarded: number;
  status: 'correct' | 'incorrect' | 'unanswered';
  selected_option_ids: string[];
  correct_option_ids: string[];
  selected_text: string;
  correct_text: string;
  explanation: string;
  assets: QuestionAsset[];
  options: PracticeOption[];
}

interface HistoryRow {
  id: string;
  exam_name: string;
  subject_name: string;
  chapter_name: string;
  difficulty: string;
  practice_mode: string;
  total_questions: number;
  answered_count: number;
  correct_count: number;
  incorrect_count: number;
  unanswered_count: number;
  marks_obtained: number;
  total_marks: number;
  percentage: number;
  accuracy: number;
  time_taken_seconds: number;
  is_timed: boolean;
  show_pass_fail: boolean;
  passed: boolean | null;
  best_score_pct: number;
  submitted_at: string;
}

interface ChapterwisePracticePageProps {
  onNotify: (msg: string) => void;
}

const ACTIVE_ATTEMPT_KEY = 'eduvista_practice_active_id';
const PRACTICE_UI_STATE_KEY = 'eduvista_practice_ui_state_v1';
const draftStorageKey = (attemptId: string) => `eduvista_practice_draft_${attemptId}`;

interface PersistedPracticeUiState {
  selectedExam?: string;
  selectedSubject?: string;
  selection?: PracticeSelection | null;
}

function readPersistedPracticeUiState(): PersistedPracticeUiState {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.sessionStorage.getItem(PRACTICE_UI_STATE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as PersistedPracticeUiState;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writePersistedPracticeUiState(patch: Partial<PersistedPracticeUiState>) {
  if (typeof window === 'undefined') return;
  try {
    const current = readPersistedPracticeUiState();
    const next: PersistedPracticeUiState = { ...current, ...patch };
    window.sessionStorage.setItem(PRACTICE_UI_STATE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
}

function isAnswered(entry?: AnswerEntry): boolean {
  if (!entry) return false;
  return entry.selected_option_ids.length > 0 || Boolean((entry.text_answer || '').trim());
}

export function ChapterwisePracticePage({ onNotify }: ChapterwisePracticePageProps) {
  const [tab, setTab] = useState<'catalog' | 'history'>('catalog');
  const [view, setView] = useState<'browse' | 'quiz' | 'result'>('browse');

  // Catalog state
  const [exams, setExams] = useState<CatalogExam[]>([]);
  const [selectedExam, setSelectedExam] = useState<string>(() => readPersistedPracticeUiState().selectedExam || '');
  const [selectedSubject, setSelectedSubject] = useState<string>(() => readPersistedPracticeUiState().selectedSubject || 'all');
  const [unpublishedCount, setUnpublishedCount] = useState<number>(0);
  const [loadingCatalog, setLoadingCatalog] = useState(true);
  const [catalogError, setCatalogError] = useState<string | null>(null);

  // History state
  const [history, setHistory] = useState<HistoryRow[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);

  // Config modal single source of truth
  const [configChapter, setConfigChapter] = useState<CatalogChapter | null>(null);
  const [selection, setSelection] = useState<PracticeSelection | null>(null);
  const [starting, setStarting] = useState(false);
  const [configError, setConfigError] = useState<string | null>(null);

  // Active quiz state
  const [active, setActive] = useState<ActiveAttempt | null>(null);
  const [answers, setAnswers] = useState<Record<string, AnswerEntry>>({});
  const [qIndex, setQIndex] = useState(0);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'offline'>('idle');
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [confirmSubmitOpen, setConfirmSubmitOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [remainingSec, setRemainingSec] = useState<number | null>(null);
  const autoSubmittedRef = useRef(false);

  // Result / review state
  const [result, setResult] = useState<PracticeResultSummary | null>(null);
  const [reviewItems, setReviewItems] = useState<ReviewItem[]>([]);
  const [reviewFilter, setReviewFilter] = useState<'all' | 'correct' | 'incorrect' | 'unanswered'>('all');
  const [loadingReview, setLoadingReview] = useState(false);

  const loadCatalog = useCallback(async () => {
    setLoadingCatalog(true);
    setCatalogError(null);
    try {
      const res = await apiRequest<{ exams: CatalogExam[]; unpublished_available_count?: number }>('/api/practice/catalog');
      const normalizedExams: CatalogExam[] = (res.exams || []).map((ex) => ({
        ...ex,
        exam_id: ex.exam_id || '',
        subjects: (ex.subjects || []).map((sub) => ({
          ...sub,
          exam_id: sub.exam_id || ex.exam_id || '',
          exam_name: sub.exam_name || ex.exam_name,
          subject_id: sub.subject_id || '',
          chapters: (sub.chapters || []).map((ch) => ({
            ...ch,
            exam_id: ch.exam_id || ex.exam_id || '',
            exam_name: ch.exam_name || ex.exam_name,
            subject_id: ch.subject_id || sub.subject_id || '',
            subject_name: ch.subject_name || sub.subject_name,
            chapter_id: ch.chapter_id || '',
          })),
        })),
      }));
      setExams(normalizedExams);
      setUnpublishedCount(Number(res.unpublished_available_count || 0));
      setSelectedExam((cur) => {
        if (cur && normalizedExams.some((e) => e.exam_name === cur)) return cur;
        return normalizedExams[0]?.exam_name || '';
      });

      // Re-hydrate saved chapter selection against live DB catalog on refresh (if no active quiz)
      const persisted = readPersistedPracticeUiState();
      const hasActiveAttempt = (() => {
        try {
          return Boolean(sessionStorage.getItem(ACTIVE_ATTEMPT_KEY));
        } catch {
          return false;
        }
      })();
      if (!hasActiveAttempt && persisted.selection) {
        const savedSel = persisted.selection;
        let restoredChapter: CatalogChapter | null = null;
        for (const ex of normalizedExams) {
          for (const sub of ex.subjects) {
            for (const ch of sub.chapters) {
              const idMatch = savedSel.chapter_id && ch.chapter_id === savedSel.chapter_id;
              const nameMatch =
                savedSel.chapter_name &&
                ch.chapter_name.toLowerCase() === savedSel.chapter_name.toLowerCase() &&
                (!savedSel.subject_name || ch.subject_name.toLowerCase() === savedSel.subject_name.toLowerCase()) &&
                (!savedSel.exam_name || ch.exam_name.toLowerCase() === savedSel.exam_name.toLowerCase());
              if (idMatch || nameMatch) {
                restoredChapter = ch;
                break;
              }
            }
            if (restoredChapter) break;
          }
          if (restoredChapter) break;
        }
        if (restoredChapter) {
          const mode: 'all' | 'unanswered' = savedSel.practice_mode === 'unanswered' ? 'unanswered' : 'all';
          const diff: 'mixed' | 'easy' | 'medium' | 'hard' =
            savedSel.difficulty === 'easy' || savedSel.difficulty === 'medium' || savedSel.difficulty === 'hard'
              ? savedSel.difficulty
              : 'mixed';
          const avail =
            restoredChapter.filter_counts?.[mode]?.[diff] ??
            (mode === 'unanswered' ? restoredChapter.unanswered_count : restoredChapter.available_count);
          const count =
            avail <= 0
              ? 0
              : Number.isInteger(savedSel.question_count) && savedSel.question_count >= 1 && savedSel.question_count <= avail
              ? savedSel.question_count
              : Math.min(10, avail);
          setConfigChapter(restoredChapter);
          setSelection({
            exam_id: restoredChapter.exam_id,
            exam_name: restoredChapter.exam_name,
            subject_id: restoredChapter.subject_id,
            subject_name: restoredChapter.subject_name,
            chapter_id: restoredChapter.chapter_id,
            chapter_name: restoredChapter.chapter_name,
            practice_mode: mode,
            difficulty: diff,
            question_count: count,
          });
        } else {
          writePersistedPracticeUiState({ selection: null });
        }
      }
    } catch (err) {
      setCatalogError(err instanceof Error ? err.message : 'Unable to load available practice chapters.');
    } finally {
      setLoadingCatalog(false);
    }
  }, []);

  const loadHistory = useCallback(async () => {
    setLoadingHistory(true);
    try {
      const res = await apiRequest<{ items: HistoryRow[] }>('/api/practice/history');
      setHistory(res.items || []);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to load practice history.');
    } finally {
      setLoadingHistory(false);
    }
  }, [onNotify]);

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  useEffect(() => {
    writePersistedPracticeUiState({ selectedExam, selectedSubject });
  }, [selectedExam, selectedSubject]);

  useEffect(() => {
    if (tab === 'history' && view === 'browse') {
      void loadHistory();
    }
  }, [tab, view, loadHistory]);

  // Recover in-progress attempt on page refresh
  useEffect(() => {
    const savedId = (() => {
      try {
        return sessionStorage.getItem(ACTIVE_ATTEMPT_KEY);
      } catch {
        return null;
      }
    })();
    if (!savedId) return;

    let cancelled = false;
    apiRequest<ActiveAttempt & { saved_answers: Record<string, AnswerEntry> }>(`/api/practice/attempts/${savedId}`)
      .then((res) => {
        if (cancelled) return;
        let localDraft: Record<string, AnswerEntry> = {};
        try {
          const raw = sessionStorage.getItem(draftStorageKey(savedId));
          if (raw) localDraft = JSON.parse(raw) as Record<string, AnswerEntry>;
        } catch {
          localDraft = {};
        }
        const merged: Record<string, AnswerEntry> = { ...(res.saved_answers || {}), ...localDraft };
        setActive(res);
        setAnswers(merged);
        setQIndex(0);
        autoSubmittedRef.current = false;
        setView('quiz');
        onNotify('Resumed your in-progress practice quiz.');
      })
      .catch(() => {
        try {
          sessionStorage.removeItem(ACTIVE_ATTEMPT_KEY);
          sessionStorage.removeItem(draftStorageKey(savedId));
        } catch {
          // ignore storage errors
        }
      });

    return () => {
      cancelled = true;
    };
  }, [onNotify]);

  // Persist local draft for refresh safety
  const persistLocalDraft = useCallback((attemptId: string, next: Record<string, AnswerEntry>) => {
    try {
      sessionStorage.setItem(draftStorageKey(attemptId), JSON.stringify(next));
    } catch {
      // ignore quota errors
    }
  }, []);

  // Optional countdown timer for timed practice rules
  const handleSubmitQuiz = useCallback(async () => {
    if (!active || submitting) return;
    setSubmitting(true);
    setConfirmSubmitOpen(false);
    try {
      const pending_answers = Object.entries(answers).map(([question_id, entry]) => ({
        question_id,
        selected_option_ids: entry.selected_option_ids,
        text_answer: entry.text_answer,
        is_marked_for_review: entry.is_marked_for_review,
      }));
      const res = await apiRequest<{ result: PracticeResultSummary; review: ReviewItem[] }>(
        `/api/practice/attempts/${active.attempt_id}/submit`,
        {
          method: 'POST',
          body: JSON.stringify({ pending_answers }),
        }
      );
      try {
        sessionStorage.removeItem(ACTIVE_ATTEMPT_KEY);
        sessionStorage.removeItem(draftStorageKey(active.attempt_id));
      } catch {
        // ignore
      }
      setResult(res.result);
      setReviewItems(res.review || []);
      setReviewFilter('all');
      setActive(null);
      setAnswers({});
      setView('result');
      await loadCatalog().catch(() => {});
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to submit practice quiz. Your answers are saved locally.');
    } finally {
      setSubmitting(false);
    }
  }, [active, answers, loadCatalog, onNotify, submitting]);

  useEffect(() => {
    if (view !== 'quiz' || !active || !active.is_timed || !active.server_deadline_at) {
      setRemainingSec(null);
      return;
    }
    const deadlineMs = new Date(active.server_deadline_at).getTime();
    const tick = () => {
      const left = Math.max(0, Math.floor((deadlineMs - Date.now()) / 1000));
      setRemainingSec(left);
      if (left === 0 && !autoSubmittedRef.current) {
        autoSubmittedRef.current = true;
        onNotify('Practice timer ended. Submitting your quiz automatically...');
        void handleSubmitQuiz();
      }
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [active, handleSubmitQuiz, onNotify, view]);

  const activeExamObj = useMemo(
    () => exams.find((e) => e.exam_name === selectedExam) || exams[0] || null,
    [exams, selectedExam]
  );

  const visibleSubjects = useMemo(() => {
    if (!activeExamObj) return [];
    if (selectedSubject === 'all') return activeExamObj.subjects;
    const matched = activeExamObj.subjects.filter((s) => s.subject_name === selectedSubject);
    return matched.length > 0 ? matched : activeExamObj.subjects;
  }, [activeExamObj, selectedSubject]);

  const getAvailableForFilter = useCallback(
    (ch: CatalogChapter | null, mode: 'all' | 'unanswered', diff: 'mixed' | 'easy' | 'medium' | 'hard'): number => {
      if (!ch) return 0;
      if (ch.filter_counts?.[mode]?.[diff] != null) {
        return ch.filter_counts[mode][diff];
      }
      const base = mode === 'unanswered' ? ch.unanswered_count : ch.available_count;
      if (diff === 'easy') return Math.min(base, ch.easy_count);
      if (diff === 'medium') return Math.min(base, ch.medium_count);
      if (diff === 'hard') return Math.min(base, ch.hard_count);
      return base;
    },
    []
  );

  const openConfig = (ch: CatalogChapter) => {
    const initialAvailable = getAvailableForFilter(ch, 'all', 'mixed');
    const nextSelection: PracticeSelection = {
      exam_id: ch.exam_id || '',
      exam_name: ch.exam_name || '',
      subject_id: ch.subject_id || '',
      subject_name: ch.subject_name || '',
      chapter_id: ch.chapter_id || '',
      chapter_name: ch.chapter_name || '',
      practice_mode: 'all',
      difficulty: 'mixed',
      question_count: initialAvailable > 0 ? Math.min(10, initialAvailable) : 0,
    };
    setConfigChapter(ch);
    setConfigError(null);
    setSelection(nextSelection);
    writePersistedPracticeUiState({ selection: nextSelection });
  };

  const closeConfig = () => {
    setConfigChapter(null);
    setSelection(null);
    setConfigError(null);
    writePersistedPracticeUiState({ selection: null });
  };

  const maxAvailableForConfig = useMemo(() => {
    if (!configChapter || !selection) return 0;
    return getAvailableForFilter(configChapter, selection.practice_mode, selection.difficulty);
  }, [configChapter, getAvailableForFilter, selection]);

  const updateSelectionMode = (mode: 'all' | 'unanswered') => {
    if (!configChapter) return;
    setConfigError(null);
    setSelection((prev) => {
      if (!prev) return prev;
      const nextMax = getAvailableForFilter(configChapter, mode, prev.difficulty);
      const nextCount =
        nextMax === 0
          ? 0
          : prev.question_count < 1 || prev.question_count > nextMax
          ? Math.min(10, nextMax)
          : prev.question_count;
      const next = { ...prev, practice_mode: mode, question_count: nextCount };
      writePersistedPracticeUiState({ selection: next });
      return next;
    });
  };

  const updateSelectionDifficulty = (difficulty: 'mixed' | 'easy' | 'medium' | 'hard') => {
    if (!configChapter) return;
    setConfigError(null);
    setSelection((prev) => {
      if (!prev) return prev;
      const nextMax = getAvailableForFilter(configChapter, prev.practice_mode, difficulty);
      const nextCount =
        nextMax === 0
          ? 0
          : prev.question_count < 1 || prev.question_count > nextMax
          ? Math.min(10, nextMax)
          : prev.question_count;
      const next = { ...prev, difficulty, question_count: nextCount };
      writePersistedPracticeUiState({ selection: next });
      return next;
    });
  };

  const updateSelectionCount = (rawVal: number) => {
    setConfigError(null);
    setSelection((prev) => {
      if (!prev) return prev;
      const next = { ...prev, question_count: Number.isFinite(rawVal) ? rawVal : 0 };
      writePersistedPracticeUiState({ selection: next });
      return next;
    });
  };

  const handleStartQuiz = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!configChapter || !selection || starting) return;

    if (!selection.chapter_id && !selection.chapter_name) {
      setConfigError('Selected chapter context is missing. Please close this window and choose the chapter again.');
      return;
    }
    if (maxAvailableForConfig <= 0) {
      setConfigError(
        `No eligible questions are available in "${configChapter.chapter_name}" for ${
          selection.practice_mode === 'unanswered' ? 'Unanswered' : 'All Questions'
        } (${selection.difficulty}).`
      );
      return;
    }
    if (!Number.isInteger(selection.question_count) || selection.question_count < 1) {
      setConfigError('Please enter a valid positive whole number of questions.');
      return;
    }
    if (selection.question_count > maxAvailableForConfig) {
      setConfigError(
        `Requested ${selection.question_count} question(s), but only ${maxAvailableForConfig} eligible question(s) are available for the selected filters.`
      );
      return;
    }

    setStarting(true);
    setConfigError(null);
    try {
      const res = await apiRequest<ActiveAttempt & { saved_answers: Record<string, AnswerEntry> }>('/api/practice/start', {
        method: 'POST',
        body: JSON.stringify({
          exam_id: selection.exam_id || configChapter.exam_id,
          exam_name: selection.exam_name || configChapter.exam_name,
          subject_id: selection.subject_id || configChapter.subject_id,
          subject_name: selection.subject_name || configChapter.subject_name,
          chapter_id: selection.chapter_id || configChapter.chapter_id,
          chapter_name: selection.chapter_name || configChapter.chapter_name,
          question_count: selection.question_count,
          difficulty: selection.difficulty,
          practice_mode: selection.practice_mode,
        }),
      });
      if (!res || !Array.isArray(res.questions) || res.questions.length === 0) {
        setConfigError('No questions were returned for this practice session. Please verify published questions and try again.');
        return;
      }
      setActive(res);
      setAnswers(res.saved_answers || {});
      setQIndex(0);
      setPaletteOpen(false);
      setSaveState('idle');
      autoSubmittedRef.current = false;
      try {
        sessionStorage.setItem(ACTIVE_ATTEMPT_KEY, res.attempt_id);
        sessionStorage.setItem(draftStorageKey(res.attempt_id), JSON.stringify(res.saved_answers || {}));
      } catch {
        // ignore storage errors
      }
      writePersistedPracticeUiState({ selection: null });
      setConfigChapter(null);
      setSelection(null);
      setView('quiz');
    } catch (err) {
      setConfigError(err instanceof Error ? err.message : 'Unable to start practice quiz.');
    } finally {
      setStarting(false);
    }
  };

  const syncAnswerToServer = useCallback(
    async (attemptId: string, questionId: string, entry: AnswerEntry) => {
      setSaveState('saving');
      try {
        await apiRequest(`/api/practice/attempts/${attemptId}/answer`, {
          method: 'POST',
          body: JSON.stringify({
            question_id: questionId,
            selected_option_ids: entry.selected_option_ids,
            text_answer: entry.text_answer,
            is_marked_for_review: entry.is_marked_for_review,
          }),
        });
        setSaveState('saved');
      } catch {
        setSaveState('offline');
      }
    },
    []
  );

  const updateAnswer = (q: PracticeQuestion, patch: Partial<AnswerEntry>, immediate = true) => {
    if (!active) return;
    // Keep side effects outside the React state updater. React StrictMode may
    // invoke updater functions more than once during development.
    const current: AnswerEntry = answers[q.id] || {
      selected_option_ids: [],
      text_answer: null,
      is_marked_for_review: false,
    };
    const updated: AnswerEntry = { ...current, ...patch };
    const next = { ...answers, [q.id]: updated };
    setAnswers(next);
    persistLocalDraft(active.attempt_id, next);
    if (immediate) {
      void syncAnswerToServer(active.attempt_id, q.id, updated);
    }
  };

  const openHistoryReview = async (attemptId: string) => {
    setLoadingReview(true);
    try {
      const res = await apiRequest<{ result: PracticeResultSummary; review: ReviewItem[] }>(
        `/api/practice/attempts/${attemptId}/review`
      );
      setResult(res.result);
      setReviewItems(res.review || []);
      setReviewFilter('all');
      setView('result');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to load answer review.');
    } finally {
      setLoadingReview(false);
    }
  };

  const retryChapter = (examName: string, subjectName: string, chapterName: string) => {
    for (const ex of exams) {
      if (ex.exam_name.toLowerCase() !== examName.toLowerCase()) continue;
      for (const s of ex.subjects) {
        if (s.subject_name.toLowerCase() !== subjectName.toLowerCase()) continue;
        const found = s.chapters.find((c) => c.chapter_name.toLowerCase() === chapterName.toLowerCase());
        if (found) {
          setView('browse');
          setTab('catalog');
          setSelectedExam(ex.exam_name);
          setSelectedSubject(s.subject_name);
          openConfig({
            ...found,
            exam_id: found.exam_id || ex.exam_id || '',
            exam_name: found.exam_name || ex.exam_name,
            subject_id: found.subject_id || s.subject_id || '',
            subject_name: found.subject_name || s.subject_name,
          });
          return;
        }
      }
    }
    setView('browse');
    setTab('catalog');
    onNotify('Select an available chapter to start a new practice quiz.');
  };

  const answeredCount = useMemo(() => {
    if (!active) return 0;
    return active.questions.filter((q) => isAnswered(answers[q.id])).length;
  }, [active, answers]);

  const reviewCount = useMemo(() => {
    if (!active) return 0;
    return active.questions.filter((q) => answers[q.id]?.is_marked_for_review).length;
  }, [active, answers]);

  const filteredReview = useMemo(() => {
    if (reviewFilter === 'all') return reviewItems;
    return reviewItems.filter((item) => item.status === reviewFilter);
  }, [reviewFilter, reviewItems]);

  // -------------------------------------------------------------------------
  // ACTIVE QUIZ PLAYER VIEW
  // -------------------------------------------------------------------------
  if (view === 'quiz' && active) {
    const q = active.questions[qIndex];
    if (!q) {
      return (
        <div className="mx-auto max-w-xl rounded-2xl border border-amber-200 bg-amber-50 p-5 text-sm text-amber-900">
          This practice attempt has no available question at the current position. Please return to the chapter list and start again.
          <button type="button" onClick={() => { setActive(null); setView('browse'); }} className="mt-3 block rounded-lg bg-[#101B3D] px-4 py-2 font-semibold text-white">
            Back to Chapterwise Practice
          </button>
        </div>
      );
    }
    const entry: AnswerEntry = answers[q.id] || {
      selected_option_ids: [],
      text_answer: null,
      is_marked_for_review: false,
    };
    const isTextType = q.question_type === 'numerical' || q.question_type === 'fill_blank';
    const isMulti = q.question_type === 'multi_mcq';

    const PaletteContent = () => (
      <div className="space-y-4">
        <div className="grid grid-cols-3 gap-2 text-center text-[11px]">
          <div className="rounded-lg bg-emerald-50 dark:bg-emerald-500/15 p-2 text-emerald-700 dark:text-emerald-300">
            <div className="font-display text-sm font-bold">{answeredCount}</div>
            <div>Answered</div>
          </div>
          <div className="rounded-lg bg-slate-100 dark:bg-slate-800 p-2 text-slate-600 dark:text-slate-300">
            <div className="font-display text-sm font-bold">{active.questions.length - answeredCount}</div>
            <div>Unanswered</div>
          </div>
          <div className="rounded-lg bg-amber-50 dark:bg-amber-500/15 p-2 text-amber-700 dark:text-amber-300">
            <div className="font-display text-sm font-bold">{reviewCount}</div>
            <div>Marked</div>
          </div>
        </div>
        <div className="grid grid-cols-5 gap-2">
          {active.questions.map((item, idx) => {
            const ans = answers[item.id];
            const done = isAnswered(ans);
            const flagged = Boolean(ans?.is_marked_for_review);
            const current = idx === qIndex;
            let cls = 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300';
            if (flagged) cls = 'border-amber-400 bg-amber-100 text-amber-900 dark:bg-amber-500/25 dark:text-amber-200';
            else if (done) cls = 'border-emerald-500 bg-emerald-600 text-white';
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setQIndex(idx);
                  setPaletteOpen(false);
                }}
                className={`h-10 rounded-lg border text-xs font-bold transition ${cls} ${
                  current ? 'ring-2 ring-[#2563EB] ring-offset-1 dark:ring-offset-[#0E1733]' : ''
                }`}
              >
                {idx + 1}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          onClick={() => {
            setPaletteOpen(false);
            setConfirmSubmitOpen(true);
          }}
          className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#2563EB] to-[#7C3AED] px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:opacity-95"
        >
          <Send className="h-4 w-4" /> Submit Practice Quiz
        </button>
      </div>
    );

    return (
      <div className="space-y-4 max-w-6xl mx-auto">
        {/* Sticky Quiz Header */}
        <div className="sticky top-0 z-20 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-[#0E1733]/95 backdrop-blur-sm p-3 sm:p-4 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[#2563EB] truncate">
                {active.exam_name} · {active.subject_name}
              </div>
              <h1 className="font-display text-sm sm:text-base font-bold text-[#101B3D] dark:text-white truncate">
                {active.chapter_name}
              </h1>
            </div>
            <div className="flex items-center gap-2">
              {active.is_timed && remainingSec != null ? (
                <div
                  className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-mono font-bold tabular-nums ${
                    remainingSec < 120
                      ? 'bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300'
                      : 'bg-blue-50 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300'
                  }`}
                >
                  <Timer className="h-3.5 w-3.5" />
                  {formatDuration(remainingSec)}
                </div>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-lg bg-emerald-50 dark:bg-emerald-500/15 px-2.5 py-1.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                  <Clock className="h-3.5 w-3.5" /> Untimed Practice
                </span>
              )}
              <button
                type="button"
                onClick={() => setPaletteOpen(true)}
                className="lg:hidden inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200"
              >
                <LayoutGrid className="h-3.5 w-3.5" /> {answeredCount}/{active.questions.length}
              </button>
              <button
                type="button"
                onClick={() => setConfirmSubmitOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-[#2563EB] to-[#7C3AED] px-3 py-1.5 text-xs font-semibold text-white hover:opacity-95"
              >
                <Send className="h-3.5 w-3.5" /> Submit
              </button>
            </div>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400">
            <span>Question {qIndex + 1} of {active.questions.length}</span>
            <span>Answered: {answeredCount}</span>
            <span>Unanswered: {active.questions.length - answeredCount}</span>
            {active.negative_marking_enabled && active.negative_marks_per_wrong > 0 && (
              <span className="text-amber-600 dark:text-amber-400 font-medium">
                Negative marking: -{active.negative_marks_per_wrong} per wrong
              </span>
            )}
            {saveState === 'saving' && <span>Saving...</span>}
            {saveState === 'saved' && <span className="text-emerald-600 dark:text-emerald-400">Progress saved</span>}
            {saveState === 'offline' && <span className="text-amber-600 dark:text-amber-400">Saved locally (will sync on submit)</span>}
          </div>
        </div>

        {/* Main Quiz Layout */}
        <div className="grid grid-cols-1 lg:grid-cols-[1fr_270px] gap-4 items-start">
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-4 sm:p-6 space-y-5 min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-md bg-blue-50 dark:bg-blue-500/20 px-2.5 py-1 font-bold text-[#2563EB] dark:text-blue-300">
                  Q{qIndex + 1}
                </span>
                <span className="rounded-md bg-slate-100 dark:bg-slate-800 px-2 py-1 font-medium capitalize text-slate-600 dark:text-slate-300">
                  {q.difficulty}
                </span>
                <span className="text-slate-500 font-mono">
                  +{q.marks}m{isMulti ? ' · Multiple choice' : ''}
                </span>
              </div>
              <button
                type="button"
                onClick={() => updateAnswer(q, { is_marked_for_review: !entry.is_marked_for_review })}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold transition ${
                  entry.is_marked_for_review
                    ? 'border-amber-400 bg-amber-50 text-amber-800 dark:bg-amber-500/20 dark:text-amber-200'
                    : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                }`}
              >
                <Flag className="h-3.5 w-3.5" />
                {entry.is_marked_for_review ? 'Marked for Review' : 'Mark for Review'}
              </button>
            </div>

            <div className="text-sm sm:text-base font-medium leading-relaxed text-[#101B3D] dark:text-white whitespace-pre-wrap break-words">
              {q.stem}
            </div>

            {q.assets && q.assets.length > 0 && (
              <div className="flex flex-wrap gap-3">
                {q.assets.map((asset) => (
                  <SecureAssetImage
                    key={asset.id}
                    url={asset.url}
                    alt={asset.caption || 'Question diagram'}
                    caption={asset.caption}
                    thumbClassName="max-h-[28rem] max-w-full w-auto object-contain rounded-lg border border-slate-200 dark:border-slate-700 bg-white"
                  />
                ))}
              </div>
            )}

            {/* Answer Controls */}
            {isTextType ? (
              <div className="space-y-2">
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
                  {q.question_type === 'numerical' ? 'Enter numerical answer' : 'Enter your answer'}
                </label>
                <input
                  type="text"
                  inputMode={q.question_type === 'numerical' ? 'decimal' : 'text'}
                  value={entry.text_answer || ''}
                  onChange={(e) => updateAnswer(q, { text_answer: e.target.value }, false)}
                  onBlur={() => void syncAnswerToServer(active.attempt_id, q.id, answers[q.id] || entry)}
                  placeholder={q.question_type === 'numerical' ? 'e.g. 9.8' : 'Type your answer...'}
                  className="w-full max-w-md min-h-[48px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-4 py-3 text-sm text-[#101B3D] dark:text-white focus:border-[#2563EB] focus:outline-none focus:ring-2 focus:ring-[#2563EB]/20"
                />
              </div>
            ) : (
              <div className="space-y-2.5">
                {q.options.map((opt) => {
                  const selected = entry.selected_option_ids.includes(opt.id);
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        if (isMulti) {
                          const nextIds = selected
                            ? entry.selected_option_ids.filter((id) => id !== opt.id)
                            : [...entry.selected_option_ids, opt.id];
                          updateAnswer(q, { selected_option_ids: nextIds });
                        } else {
                          updateAnswer(q, { selected_option_ids: [opt.id] });
                        }
                      }}
                      className={`w-full min-h-[52px] text-left rounded-xl border p-3.5 transition flex items-start gap-3 ${
                        selected
                          ? 'border-[#2563EB] bg-blue-50/90 dark:border-blue-500 dark:bg-blue-500/15'
                          : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900/50 hover:border-slate-300 dark:hover:border-slate-600'
                      }`}
                    >
                      <span
                        className={`mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-xs font-bold ${
                          selected
                            ? 'bg-[#2563EB] text-white'
                            : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        {opt.label}
                      </span>
                      <div className="min-w-0 flex-1 space-y-2">
                        <div className="text-sm text-[#101B3D] dark:text-slate-100 whitespace-pre-wrap break-words">
                          {opt.text}
                        </div>
                        {opt.assets && opt.assets.length > 0 && (
                          <div className="flex flex-wrap gap-2" onClick={(ev) => ev.stopPropagation()}>
                            {opt.assets.map((oa) => (
                              <SecureAssetImage
                                key={oa.id}
                                url={oa.url}
                                alt={oa.caption || `Option ${opt.label}`}
                                caption={oa.caption}
                                thumbClassName="max-h-36 w-auto object-contain rounded-md border border-slate-200 bg-white"
                              />
                            ))}
                          </div>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}

            {/* Footer Controls */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-200 dark:border-slate-800">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={qIndex === 0}
                  onClick={() => setQIndex((i) => Math.max(0, i - 1))}
                  className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 disabled:opacity-40"
                >
                  <ArrowLeft className="h-4 w-4" /> Previous
                </button>
                <button
                  type="button"
                  onClick={() => updateAnswer(q, { selected_option_ids: [], text_answer: null })}
                  className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  <Eraser className="h-3.5 w-3.5" /> Clear
                </button>
              </div>
              {qIndex < active.questions.length - 1 ? (
                <button
                  type="button"
                  onClick={() => setQIndex((i) => Math.min(active.questions.length - 1, i + 1))}
                  className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-[#101B3D] dark:bg-white px-4 py-2 text-xs font-semibold text-white dark:text-[#101B3D]"
                >
                  Next <ArrowRight className="h-4 w-4" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmSubmitOpen(true)}
                  className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#2563EB] to-[#7C3AED] px-4 py-2 text-xs font-semibold text-white"
                >
                  <Send className="h-3.5 w-3.5" /> Review & Submit
                </button>
              )}
            </div>
          </div>

          {/* Desktop Question Palette */}
          <aside className="hidden lg:block sticky top-28 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-4">
            <h2 className="font-display text-sm font-bold text-[#101B3D] dark:text-white mb-3">Question Palette</h2>
            <PaletteContent />
          </aside>
        </div>

        {/* Mobile Palette Drawer */}
        {paletteOpen && (
          <div className="fixed inset-0 z-50 flex justify-end bg-slate-950/60 backdrop-blur-xs lg:hidden" onClick={() => setPaletteOpen(false)}>
            <div
              className="h-full w-full max-w-xs overflow-y-auto bg-white dark:bg-[#0E1733] p-5 shadow-2xl space-y-4"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between">
                <h2 className="font-display text-base font-bold text-[#101B3D] dark:text-white">Question Palette</h2>
                <button type="button" onClick={() => setPaletteOpen(false)} aria-label="Close palette">
                  <X className="h-5 w-5 text-slate-500" />
                </button>
              </div>
              <PaletteContent />
            </div>
          </div>
        )}

        {/* Submit Confirmation Modal */}
        {confirmSubmitOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
            <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] p-6 shadow-2xl space-y-4">
              <h3 className="font-display text-lg font-bold text-[#101B3D] dark:text-white">Submit Practice Quiz?</h3>
              <p className="text-sm text-slate-600 dark:text-slate-300">
                You have answered <strong>{answeredCount}</strong> of <strong>{active.questions.length}</strong> questions
                {active.questions.length - answeredCount > 0 && (
                  <> ({active.questions.length - answeredCount} unanswered)</>
                )}
                . After submission, your score and full answer review will be unlocked.
              </p>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => setConfirmSubmitOpen(false)}
                  className="rounded-xl border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold"
                >
                  Continue Practice
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleSubmitQuiz()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#2563EB] to-[#7C3AED] px-4 py-2 text-xs font-semibold text-white disabled:opacity-60"
                >
                  {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  {submitting ? 'Submitting...' : 'Confirm & Submit'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // -------------------------------------------------------------------------
  // RESULT & ANSWER REVIEW VIEW
  // -------------------------------------------------------------------------
  if (view === 'result' && result) {
    return (
      <div className="space-y-5 max-w-5xl mx-auto">
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-5 sm:p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <div className="text-xs font-semibold uppercase tracking-wider text-[#2563EB]">
                {result.exam_name} · {result.subject_name}
              </div>
              <h1 className="font-display text-xl sm:text-2xl font-bold text-[#101B3D] dark:text-white mt-0.5">
                {result.chapter_name}
              </h1>
              <p className="text-xs text-slate-500 mt-1">
                Submitted {new Date(result.submitted_at).toLocaleString()} · Difficulty: <span className="capitalize">{result.difficulty}</span>
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => retryChapter(result.exam_name, result.subject_name, result.chapter_name)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#2563EB] to-[#7C3AED] px-4 py-2 text-xs font-semibold text-white"
              >
                <RotateCcw className="h-3.5 w-3.5" /> Retry Chapter
              </button>
              <button
                type="button"
                onClick={() => {
                  setView('browse');
                  setTab('catalog');
                }}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-semibold"
              >
                Back to Chapters
              </button>
              <button
                type="button"
                onClick={() => {
                  setView('browse');
                  setTab('history');
                }}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-semibold"
              >
                View History
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
            {[
              { label: 'Total Qs', value: result.total_questions, tone: 'text-[#101B3D] dark:text-white' },
              { label: 'Correct', value: result.correct_count, tone: 'text-emerald-600' },
              { label: 'Incorrect', value: result.incorrect_count, tone: 'text-rose-600' },
              { label: 'Unanswered', value: result.unanswered_count, tone: 'text-slate-500' },
              { label: 'Marks', value: `${result.marks_obtained}/${result.total_marks}`, tone: 'text-[#2563EB]' },
              { label: 'Score %', value: `${result.percentage}%`, tone: 'text-[#7C3AED]' },
              { label: 'Accuracy', value: `${result.accuracy}%`, tone: 'text-amber-600' },
            ].map((k) => (
              <div key={k.label} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 p-3">
                <div className="text-[11px] font-medium text-slate-500">{k.label}</div>
                <div className={`mt-1 font-display text-lg font-bold tabular-nums ${k.tone}`}>{k.value}</div>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600 dark:text-slate-300">
            <span className="inline-flex items-center gap-1.5 rounded-lg bg-blue-50 dark:bg-blue-500/15 px-3 py-1.5 font-medium text-blue-700 dark:text-blue-300">
              <Timer className="h-3.5 w-3.5" /> Time Taken: {formatDuration(result.time_taken_seconds)}
            </span>
            {result.negative_marking_enabled && result.negative_marks_per_wrong > 0 && (
              <span className="rounded-lg bg-amber-50 dark:bg-amber-500/15 px-3 py-1.5 font-medium text-amber-700 dark:text-amber-300">
                Negative marking applied: -{result.negative_marks_per_wrong} per wrong answer
              </span>
            )}
            {result.show_pass_fail && result.passed != null && (
              <span
                className={`rounded-lg px-3 py-1.5 font-bold ${
                  result.passed
                    ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300'
                    : 'bg-rose-100 text-rose-800 dark:bg-rose-500/20 dark:text-rose-300'
                }`}
              >
                {result.passed ? 'Passed' : 'Needs Improvement'}
                {result.passing_percentage != null ? ` (Pass mark: ${result.passing_percentage}%)` : ''}
              </span>
            )}
          </div>
        </div>

        {/* Answer Review Filters */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-display text-base font-bold text-[#101B3D] dark:text-white">Answer Review</h2>
          <div className="flex flex-wrap gap-1.5">
            {(['all', 'correct', 'incorrect', 'unanswered'] as const).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setReviewFilter(f)}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold capitalize ${
                  reviewFilter === f
                    ? 'bg-[#101B3D] text-white dark:bg-white dark:text-[#101B3D]'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                }`}
              >
                {f}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-4">
          {filteredReview.map((item, idx) => (
            <div
              key={item.question_id}
              className={`rounded-2xl border bg-white dark:bg-[#0E1733] p-4 sm:p-5 space-y-3 ${
                item.status === 'correct'
                  ? 'border-emerald-200 dark:border-emerald-800/60'
                  : item.status === 'incorrect'
                  ? 'border-rose-200 dark:border-rose-800/60'
                  : 'border-slate-200 dark:border-slate-800'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-bold text-[#101B3D] dark:text-white">Question {idx + 1}</span>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-slate-500">
                    {item.marks_awarded > 0 ? `+${item.marks_awarded}` : item.marks_awarded} / {item.marks}m
                  </span>
                  {item.status === 'correct' && (
                    <span className="inline-flex items-center gap-1 rounded-md bg-emerald-100 dark:bg-emerald-500/20 px-2 py-0.5 font-semibold text-emerald-700 dark:text-emerald-300">
                      <CheckCircle2 className="h-3.5 w-3.5" /> Correct
                    </span>
                  )}
                  {item.status === 'incorrect' && (
                    <span className="inline-flex items-center gap-1 rounded-md bg-rose-100 dark:bg-rose-500/20 px-2 py-0.5 font-semibold text-rose-700 dark:text-rose-300">
                      <XCircle className="h-3.5 w-3.5" /> Incorrect
                    </span>
                  )}
                  {item.status === 'unanswered' && (
                    <span className="rounded-md bg-slate-100 dark:bg-slate-800 px-2 py-0.5 font-semibold text-slate-600 dark:text-slate-300">
                      Unanswered
                    </span>
                  )}
                </div>
              </div>

              <p className="text-sm font-medium text-[#101B3D] dark:text-white whitespace-pre-wrap break-words">
                {item.stem}
              </p>

              {item.assets && item.assets.length > 0 && (
                <div className="flex flex-wrap gap-3">
                  {item.assets.map((a) => (
                    <SecureAssetImage
                      key={a.id}
                      url={a.url}
                      alt={a.caption || 'Question diagram'}
                      caption={a.caption}
                      thumbClassName="max-h-[28rem] max-w-full w-auto object-contain rounded-lg border border-slate-200 dark:border-slate-700 bg-white"
                    />
                  ))}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900/50 p-3">
                  <div className="font-semibold text-slate-500 mb-1">Your Answer</div>
                  <div className="font-medium text-[#101B3D] dark:text-slate-100 break-words">
                    {item.selected_text || 'Not attempted'}
                  </div>
                </div>
                <div className="rounded-lg border border-emerald-200 dark:border-emerald-800/60 bg-emerald-50/70 dark:bg-emerald-500/10 p-3">
                  <div className="font-semibold text-emerald-700 dark:text-emerald-300 mb-1">Correct Answer</div>
                  <div className="font-medium text-emerald-900 dark:text-emerald-100 break-words">
                    {item.correct_text || '—'}
                  </div>
                </div>
              </div>

              {item.explanation && (
                <div className="rounded-lg border border-blue-100 dark:border-blue-900/60 bg-blue-50/60 dark:bg-blue-500/10 p-3 text-xs text-blue-900 dark:text-blue-100 whitespace-pre-wrap break-words">
                  <span className="font-bold">Explanation: </span>
                  {item.explanation}
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    );
  }

  // -------------------------------------------------------------------------
  // BROWSE CATALOG & PRACTICE HISTORY VIEW
  // -------------------------------------------------------------------------
  return (
    <div className="space-y-5">
      {/* Header & Tabs */}
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div>
          <h1 className="font-display text-xl sm:text-2xl font-bold text-[#101B3D] dark:text-white flex items-center gap-2">
            <BookOpenCheck className="h-6 w-6 text-[#2563EB]" /> Chapterwise Practice
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 mt-0.5">
            Practice verified Question Bank MCQs organized by exam, subject, and chapter.
          </p>
        </div>
        <div className="inline-flex rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-1 w-fit">
          <button
            type="button"
            onClick={() => setTab('catalog')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
              tab === 'catalog'
                ? 'bg-gradient-to-r from-[#2563EB] to-[#7C3AED] text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            <Target className="h-3.5 w-3.5" /> Practice Chapters
          </button>
          <button
            type="button"
            onClick={() => setTab('history')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
              tab === 'history'
                ? 'bg-gradient-to-r from-[#2563EB] to-[#7C3AED] text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            <History className="h-3.5 w-3.5" /> Practice History
          </button>
        </div>
      </div>

      {tab === 'catalog' && (
        <>
          {loadingCatalog ? (
            <div className="flex items-center justify-center p-12 text-sm text-slate-500 gap-2">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading published chapters...
            </div>
          ) : catalogError ? (
            <div className="rounded-xl border border-rose-200 bg-rose-50 dark:border-rose-900 dark:bg-rose-950/30 p-4 text-sm text-rose-700 dark:text-rose-300 flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0" /> {catalogError}
            </div>
          ) : exams.length === 0 ? (
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733]">
              <EmptyState
                icon={BookOpenCheck}
                title={
                  unpublishedCount > 0
                    ? `${unpublishedCount} Question Bank question(s) are waiting to be published`
                    : 'No chapterwise practice questions published yet'
                }
                description={
                  unpublishedCount > 0
                    ? 'Your institute has approved questions ready in the Question Bank. Ask your teacher or owner to open Exams & Tests → Chapterwise Practice and click Publish (or Publish All Chapters).'
                    : 'Once your teachers approve and publish Question Bank chapters for your course and batch, they will appear here organized by exam type, subject, and chapter.'
                }
                actionLabel="Refresh Chapters"
                onAction={() => void loadCatalog()}
              />
            </div>
          ) : (
            <div className="space-y-5">
              {/* Exam Type Selector */}
              <div className="flex flex-wrap gap-2">
                {exams.map((ex) => {
                  const activeEx = activeExamObj?.exam_name === ex.exam_name;
                  return (
                    <button
                      key={ex.exam_name}
                      type="button"
                      onClick={() => {
                        setSelectedExam(ex.exam_name);
                        setSelectedSubject('all');
                      }}
                      className={`rounded-xl border px-4 py-2 text-xs font-semibold transition ${
                        activeEx
                          ? 'border-transparent bg-gradient-to-r from-[#2563EB] to-[#7C3AED] text-white shadow-sm'
                          : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] text-slate-700 dark:text-slate-200 hover:border-slate-300'
                      }`}
                    >
                      {ex.exam_name} <span className={activeEx ? 'opacity-85' : 'text-slate-400'}>({ex.total_questions})</span>
                    </button>
                  );
                })}
              </div>

              {/* Subject Filter Pills */}
              {activeExamObj && activeExamObj.subjects.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => setSelectedSubject('all')}
                    className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
                      selectedSubject === 'all'
                        ? 'bg-[#101B3D] text-white dark:bg-white dark:text-[#101B3D]'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    All Subjects
                  </button>
                  {activeExamObj.subjects.map((sub) => (
                    <button
                      key={sub.subject_name}
                      type="button"
                      onClick={() => setSelectedSubject(sub.subject_name)}
                      className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
                        selectedSubject === sub.subject_name
                          ? 'bg-[#101B3D] text-white dark:bg-white dark:text-[#101B3D]'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {sub.subject_name} ({sub.total_questions})
                    </button>
                  ))}
                </div>
              )}

              {/* Subjects & Chapter Cards */}
              <div className="space-y-6">
                {visibleSubjects.map((sub) => (
                  <section key={sub.subject_name} className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="font-display text-base sm:text-lg font-bold text-[#101B3D] dark:text-white">
                        {sub.subject_name}
                      </h2>
                      <span className="text-xs font-medium text-slate-500">
                        {sub.chapters.length} chapter(s) · {sub.total_questions} question(s)
                      </span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
                      {sub.chapters.map((ch) => (
                        <div
                          key={`${ch.exam_name}:${ch.subject_name}:${ch.chapter_name}`}
                          className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-4 sm:p-5 flex flex-col justify-between gap-4 shadow-xs hover:border-blue-300 dark:hover:border-blue-700 transition"
                        >
                          <div className="space-y-2.5">
                            <div className="flex items-start justify-between gap-2">
                              <span className="text-[11px] font-semibold uppercase tracking-wider text-[#2563EB]">
                                {ch.subject_name}
                              </span>
                              {ch.best_score_pct != null && (
                                <span className="inline-flex items-center gap-1 rounded-md bg-amber-50 dark:bg-amber-500/15 px-2 py-0.5 text-[11px] font-bold text-amber-700 dark:text-amber-300">
                                  <Award className="h-3 w-3" /> Best {ch.best_score_pct}%
                                </span>
                              )}
                            </div>
                            <h3 className="font-display text-sm sm:text-base font-bold text-[#101B3D] dark:text-white leading-snug">
                              {ch.chapter_name}
                            </h3>
                            <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                              <span className="font-semibold text-[#101B3D] dark:text-slate-200">
                                {ch.available_count} Available
                              </span>
                              <span>{ch.attempted_count} Attempted</span>
                              <span>{ch.unanswered_count} Unanswered</span>
                            </div>
                            <div className="flex flex-wrap gap-1.5 text-[11px]">
                              {ch.easy_count > 0 && (
                                <span className="rounded-md bg-emerald-50 dark:bg-emerald-500/15 px-2 py-0.5 font-medium text-emerald-700 dark:text-emerald-300">
                                  Easy: {ch.easy_count}
                                </span>
                              )}
                              {ch.medium_count > 0 && (
                                <span className="rounded-md bg-amber-50 dark:bg-amber-500/15 px-2 py-0.5 font-medium text-amber-700 dark:text-amber-300">
                                  Med: {ch.medium_count}
                                </span>
                              )}
                              {ch.hard_count > 0 && (
                                <span className="rounded-md bg-rose-50 dark:bg-rose-500/15 px-2 py-0.5 font-medium text-rose-700 dark:text-rose-300">
                                  Hard: {ch.hard_count}
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center justify-between gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                            <span className="text-[11px] text-slate-500">
                              {ch.policy.is_timed && ch.policy.duration_minutes
                                ? `${ch.policy.duration_minutes} min timed`
                                : 'Untimed practice'}
                              {ch.policy.negative_marking_enabled && ch.policy.negative_marks_per_wrong > 0
                                ? ` · -${ch.policy.negative_marks_per_wrong}`
                                : ''}
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                openConfig({
                                  ...ch,
                                  exam_id: ch.exam_id || activeExamObj?.exam_id || '',
                                  exam_name: ch.exam_name || activeExamObj?.exam_name || '',
                                  subject_id: ch.subject_id || sub.subject_id || '',
                                  subject_name: ch.subject_name || sub.subject_name,
                                })
                              }
                              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#2563EB] to-[#7C3AED] px-3.5 py-2 text-xs font-semibold text-white hover:opacity-95"
                            >
                              <Play className="h-3.5 w-3.5" /> Start Practice
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </section>
                ))}
              </div>
            </div>
          )}
        </>
      )}

      {tab === 'history' && (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] overflow-hidden">
          {loadingHistory || loadingReview ? (
            <div className="flex items-center justify-center p-12 text-sm text-slate-500 gap-2">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading practice history...
            </div>
          ) : history.length === 0 ? (
            <EmptyState
              icon={History}
              title="No practice attempts yet"
              description="Complete a chapterwise practice quiz to track your scores, accuracy, and review explanations."
              actionLabel="Browse Chapters"
              onAction={() => setTab('catalog')}
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 dark:bg-slate-900/60 text-slate-500 uppercase tracking-wider text-[11px]">
                  <tr>
                    <th className="px-4 py-3">Exam / Subject / Chapter</th>
                    <th className="px-4 py-3">Date</th>
                    <th className="px-4 py-3 text-right">Attempted</th>
                    <th className="px-4 py-3 text-right">Score</th>
                    <th className="px-4 py-3 text-right">% / Best</th>
                    <th className="px-4 py-3 text-right">Time</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {history.map((row) => (
                    <tr key={row.id} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/30">
                      <td className="px-4 py-3 min-w-[200px]">
                        <div className="font-semibold text-[#101B3D] dark:text-white">{row.chapter_name}</div>
                        <div className="text-[11px] text-slate-500">{row.exam_name} · {row.subject_name}</div>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap text-slate-500">
                        {new Date(row.submitted_at).toLocaleDateString()}
                      </td>
                      <td className="px-4 py-3 text-right font-mono">
                        {row.answered_count}/{row.total_questions}
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-semibold text-[#101B3D] dark:text-white">
                        {row.marks_obtained}/{row.total_marks}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <span className="font-bold text-[#2563EB]">{row.percentage}%</span>
                        <span className="text-slate-400"> / {row.best_score_pct}%</span>
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-slate-500 whitespace-nowrap">
                        {row.is_timed ? formatDuration(row.time_taken_seconds) : 'Untimed'}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => void openHistoryReview(row.id)}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
                          >
                            <Eye className="h-3.5 w-3.5" /> Review
                          </button>
                          <button
                            type="button"
                            onClick={() => retryChapter(row.exam_name, row.subject_name, row.chapter_name)}
                            className="inline-flex items-center gap-1 rounded-lg bg-blue-50 dark:bg-blue-500/15 px-2.5 py-1.5 font-semibold text-[#2563EB] dark:text-blue-300"
                          >
                            <RotateCcw className="h-3.5 w-3.5" /> Retry
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* QUIZ CONFIGURATION MODAL */}
      {configChapter && selection && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs overflow-y-auto">
          <form
            noValidate
            onSubmit={handleStartQuiz}
            className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] p-5 sm:p-6 shadow-2xl space-y-4 my-auto"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-[#2563EB]">
                  {selection.exam_name} · {selection.subject_name}
                </div>
                <h3 className="font-display text-lg font-bold text-[#101B3D] dark:text-white leading-snug">
                  {selection.chapter_name}
                </h3>
              </div>
              <button type="button" onClick={closeConfig} aria-label="Close">
                <X className="h-5 w-5 text-slate-400" />
              </button>
            </div>

            {configError && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 dark:border-rose-900 dark:bg-rose-950/40 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
                {configError}
              </div>
            )}

            <div className="space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-200 mb-1.5">Practice Mode</label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => updateSelectionMode('all')}
                    className={`rounded-xl border px-3 py-2 font-semibold ${
                      selection.practice_mode === 'all'
                        ? 'border-[#2563EB] bg-blue-50 text-[#2563EB] dark:bg-blue-500/15 dark:text-blue-300'
                        : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    All Questions ({configChapter.available_count})
                  </button>
                  <button
                    type="button"
                    onClick={() => updateSelectionMode('unanswered')}
                    className={`rounded-xl border px-3 py-2 font-semibold ${
                      selection.practice_mode === 'unanswered'
                        ? 'border-[#2563EB] bg-blue-50 text-[#2563EB] dark:bg-blue-500/15 dark:text-blue-300'
                        : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    Unanswered ({configChapter.unanswered_count})
                  </button>
                </div>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-200 mb-1.5">Difficulty</label>
                <div className="grid grid-cols-4 gap-1.5">
                  {(['mixed', 'easy', 'medium', 'hard'] as const).map((d) => {
                    const diffAvail = getAvailableForFilter(configChapter, selection.practice_mode, d);
                    return (
                      <button
                        key={d}
                        type="button"
                        onClick={() => updateSelectionDifficulty(d)}
                        className={`rounded-lg border px-2 py-2 font-semibold capitalize ${
                          selection.difficulty === d
                            ? 'border-[#2563EB] bg-blue-50 text-[#2563EB] dark:bg-blue-500/15 dark:text-blue-300'
                            : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        {d} ({diffAvail})
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="font-semibold text-slate-700 dark:text-slate-200">Number of Questions</label>
                  <span className="text-slate-500">Available: <strong>{maxAvailableForConfig}</strong></span>
                </div>
                {maxAvailableForConfig === 0 ? (
                  <div className="rounded-lg border border-amber-200 bg-amber-50 dark:border-amber-900/50 dark:bg-amber-950/30 px-3 py-2 text-amber-800 dark:text-amber-300">
                    No matching questions available for this filter. Try switching difficulty or practice mode.
                  </div>
                ) : (
                  <div className="space-y-2">
                    <input
                      type="number"
                      min={1}
                      max={maxAvailableForConfig}
                      value={selection.question_count || ''}
                      onChange={(e) => {
                        const raw = e.target.value;
                        updateSelectionCount(raw === '' ? 0 : Math.floor(Number(raw)));
                      }}
                      className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2.5 text-sm font-semibold"
                    />
                    {selection.question_count > maxAvailableForConfig && (
                      <div className="text-[11px] font-medium text-rose-600 dark:text-rose-400">
                        Only {maxAvailableForConfig} eligible question(s) are available for this filter.
                      </div>
                    )}
                    <div className="flex flex-wrap gap-1.5">
                      {[5, 10, 15, 20, 30]
                        .filter((n) => n < maxAvailableForConfig)
                        .map((n) => (
                          <button
                            key={n}
                            type="button"
                            onClick={() => updateSelectionCount(n)}
                            className={`rounded-lg px-2.5 py-1 font-semibold ${
                              selection.question_count === n ? 'bg-[#101B3D] text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                            }`}
                          >
                            {n}
                          </button>
                        ))}
                      <button
                        type="button"
                        onClick={() => updateSelectionCount(maxAvailableForConfig)}
                        className={`rounded-lg px-2.5 py-1 font-semibold ${
                          selection.question_count === maxAvailableForConfig ? 'bg-[#101B3D] text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        All ({maxAvailableForConfig})
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div className="rounded-xl bg-slate-50 dark:bg-slate-900/60 p-3 text-[11px] text-slate-600 dark:text-slate-300 space-y-1">
                <div>
                  Timer:{' '}
                  <strong>
                    {configChapter.policy.is_timed && configChapter.policy.duration_minutes
                      ? `${configChapter.policy.duration_minutes} minutes`
                      : 'Untimed practice'}
                  </strong>
                </div>
                <div>
                  Negative marking:{' '}
                  <strong>
                    {configChapter.policy.negative_marking_enabled && configChapter.policy.negative_marks_per_wrong > 0
                      ? `-${configChapter.policy.negative_marks_per_wrong} per wrong answer`
                      : 'None'}
                  </strong>
                </div>
                <div>Answer keys and explanations stay hidden until you submit.</div>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={closeConfig}
                className="rounded-xl border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={starting || maxAvailableForConfig === 0}
                className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#2563EB] to-[#7C3AED] px-4 py-2 text-xs font-semibold text-white disabled:opacity-50"
              >
                {starting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {starting ? 'Starting...' : 'Begin Practice'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
