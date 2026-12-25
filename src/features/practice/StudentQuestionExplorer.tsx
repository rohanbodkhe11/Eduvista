import { useCallback, useEffect, useState } from 'react';
import {
  Bookmark,
  BookmarkCheck,
  CheckCircle2,
  Loader2,
  Search,
  SlidersHorizontal,
  XCircle,
} from 'lucide-react';
import { apiRequest } from '../../services/api';
import { EmptyState } from '../../components/ui/EmptyState';
import { SecureAssetImage } from '../exams-tests/SecureAssetImage';

interface ExplorerAsset {
  id: string;
  url: string;
  caption: string | null;
}

interface ExplorerOption {
  id: string;
  label: string;
  text: string;
  assets?: ExplorerAsset[];
}

interface ExplorerQuestion {
  id: string;
  question_code: string | null;
  stem: string;
  question_type: string;
  exam_name: string | null;
  subject_name: string;
  chapter_name: string | null;
  topic: string | null;
  exam_year: number | null;
  exam_shift: string | null;
  difficulty: string;
  marks: number;
  has_diagram: boolean;
  has_solution: boolean;
  is_bookmarked: boolean;
  is_attempted: boolean;
  last_is_correct: boolean | null;
  assets: ExplorerAsset[];
  options: ExplorerOption[];
}

interface CheckResult {
  is_correct: boolean;
  correct_option_ids: string[];
  correct_answer_text: string;
  explanation: string;
  detailed_solution: string;
  formula_used: string;
  concept_tested: string;
  diagram_explanation: string;
}

interface Props {
  onNotify: (msg: string) => void;
}

export function StudentQuestionExplorer({ onNotify }: Props) {
  const [exam, setExam] = useState('all');
  const [subject, setSubject] = useState('all');
  const [chapter, setChapter] = useState('all');
  const [year, setYear] = useState('all');
  const [difficulty, setDifficulty] = useState('all');
  const [hasDiagram, setHasDiagram] = useState('all');
  const [hasSolution, setHasSolution] = useState('all');
  const [bookmarkedOnly, setBookmarkedOnly] = useState(false);
  const [attemptedFilter, setAttemptedFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState('latest_year');
  const [offset, setOffset] = useState(0);

  const [facets, setFacets] = useState<{ exams: string[]; subjects: string[]; chapters: string[]; years: number[] }>({
    exams: [],
    subjects: [],
    chapters: [],
    years: [],
  });
  const [items, setItems] = useState<ExplorerQuestion[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);

  const [selectedByQ, setSelectedByQ] = useState<Record<string, string>>({});
  const [checkedByQ, setCheckedByQ] = useState<Record<string, CheckResult>>({});
  const [checkingId, setCheckingId] = useState<string | null>(null);

  const limit = 20;

  const loadQuestions = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        exam,
        subject,
        chapter,
        year,
        difficulty,
        hasDiagram,
        hasSolution,
        bookmarkedOnly: String(bookmarkedOnly),
        attemptedFilter,
        sort,
        limit: String(limit),
        offset: String(offset),
      });
      if (search.trim()) qs.set('search', search.trim());
      const res = await apiRequest<{
        total: number;
        facets: { exams: string[]; subjects: string[]; chapters: string[]; years: number[] };
        items: ExplorerQuestion[];
      }>(`/api/practice/questions/browse?${qs.toString()}`);
      setTotal(res.total);
      setFacets(res.facets);
      setItems(res.items);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to load question library.');
    } finally {
      setLoading(false);
    }
  }, [exam, subject, chapter, year, difficulty, hasDiagram, hasSolution, bookmarkedOnly, attemptedFilter, search, sort, offset, onNotify]);

  useEffect(() => {
    void loadQuestions();
  }, [loadQuestions]);

  const toggleBookmark = async (qId: string) => {
    try {
      const res = await apiRequest<{ bookmarked: boolean }>('/api/practice/bookmarks/toggle', {
        method: 'POST',
        body: JSON.stringify({ question_id: qId }),
      });
      setItems((prev) => prev.map((it) => (it.id === qId ? { ...it, is_bookmarked: res.bookmarked } : it)));
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not update bookmark.');
    }
  };

  const checkAnswer = async (qId: string) => {
    const selectedOptId = selectedByQ[qId];
    if (!selectedOptId) {
      onNotify('Select an option first to check your answer.');
      return;
    }
    setCheckingId(qId);
    try {
      const res = await apiRequest<CheckResult>(`/api/practice/questions/${qId}/check`, {
        method: 'POST',
        body: JSON.stringify({ selected_option_id: selectedOptId }),
      });
      setCheckedByQ((prev) => ({ ...prev, [qId]: res }));
      setItems((prev) => prev.map((it) => (it.id === qId ? { ...it, is_attempted: true, last_is_correct: res.is_correct } : it)));
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not submit answer.');
    } finally {
      setCheckingId(null);
    }
  };

  const clearFilters = () => {
    setExam('all');
    setSubject('all');
    setChapter('all');
    setYear('all');
    setDifficulty('all');
    setHasDiagram('all');
    setHasSolution('all');
    setBookmarkedOnly(false);
    setAttemptedFilter('all');
    setSearch('');
    setSort('latest_year');
    setOffset(0);
  };

  const resetOffset = (fn: () => void) => {
    setOffset(0);
    fn();
  };

  return (
    <div className="space-y-4">
      {/* Combined Multi-Filter Panel (changing one filter never resets unrelated filters) */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-4 space-y-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="font-semibold text-[#101B3D] dark:text-white flex items-center gap-1.5">
            <SlidersHorizontal className="h-4 w-4 text-[#2563EB]" /> Filter & Sort Published Questions ({total} found)
          </div>
          <button type="button" onClick={clearFilters} className="text-[#2563EB] font-semibold hover:underline">
            Reset All Filters
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
          <div className="relative sm:col-span-2">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400" />
            <input
              value={search}
              onChange={(e) => resetOffset(() => setSearch(e.target.value))}
              placeholder="Search question text, chapter, topic, or year..."
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 pl-8 pr-3 py-2"
            />
          </div>

          <select value={exam} onChange={(e) => resetOffset(() => setExam(e.target.value))} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-2">
            <option value="all">All Examinations</option>
            <option value="MHT-CET">MHT-CET</option>
            <option value="JEE Main">JEE Main</option>
            <option value="JEE Advanced">JEE Advanced</option>
            <option value="NEET">NEET</option>
            {facets.exams
              .filter((ex) => !['MHT-CET', 'JEE Main', 'JEE Advanced', 'NEET'].includes(ex))
              .map((ex) => (
                <option key={ex} value={ex}>{ex}</option>
              ))}
          </select>

          <select value={subject} onChange={(e) => resetOffset(() => setSubject(e.target.value))} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-2">
            <option value="all">All Subjects</option>
            {facets.subjects.map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>

          <select value={chapter} onChange={(e) => resetOffset(() => setChapter(e.target.value))} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-2">
            <option value="all">All Chapters</option>
            {facets.chapters.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>

          <select value={year} onChange={(e) => resetOffset(() => setYear(e.target.value))} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-2">
            <option value="all">All Years</option>
            {facets.years.map((y) => (
              <option key={y} value={String(y)}>{y}</option>
            ))}
          </select>

          <select value={difficulty} onChange={(e) => resetOffset(() => setDifficulty(e.target.value))} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-2">
            <option value="all">All Difficulties</option>
            <option value="easy">Easy</option>
            <option value="medium">Medium</option>
            <option value="hard">Hard</option>
          </select>

          <select value={sort} onChange={(e) => resetOffset(() => setSort(e.target.value))} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-2">
            <option value="latest_year">Sort: Latest Year</option>
            <option value="oldest_year">Sort: Oldest Year</option>
            <option value="difficulty">Sort: Difficulty</option>
            <option value="question_number">Sort: Question Number</option>
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-1">
          <select value={hasDiagram} onChange={(e) => resetOffset(() => setHasDiagram(e.target.value))} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-1.5">
            <option value="all">Diagram: All</option>
            <option value="true">Diagram-Based Only</option>
            <option value="false">Text Only</option>
          </select>
          <select value={hasSolution} onChange={(e) => resetOffset(() => setHasSolution(e.target.value))} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-1.5">
            <option value="all">Solutions: All</option>
            <option value="true">With Solutions Only</option>
          </select>
          <select value={attemptedFilter} onChange={(e) => resetOffset(() => setAttemptedFilter(e.target.value))} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-1.5">
            <option value="all">Attempt Status: All</option>
            <option value="attempted">Previously Attempted</option>
            <option value="unattempted">Not Attempted Yet</option>
          </select>
          <label className="inline-flex items-center gap-1.5 cursor-pointer font-medium text-slate-700 dark:text-slate-200">
            <input
              type="checkbox"
              checked={bookmarkedOnly}
              onChange={(e) => resetOffset(() => setBookmarkedOnly(e.target.checked))}
              className="rounded border-slate-300"
            />
            Bookmarked Only
          </label>
        </div>
      </div>

      {/* Results List */}
      {loading ? (
        <div className="flex items-center justify-center p-12 gap-2 text-sm text-slate-500">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading questions...
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733]">
          <EmptyState
            icon={Search}
            title="No published questions match these filters"
            description="Try switching an examination, year, subject, or clearing filters."
            actionLabel="Reset All Filters"
            onAction={clearFilters}
          />
        </div>
      ) : (
        <div className="space-y-4">
          {items.map((q, idx) => {
            const chosen = selectedByQ[q.id];
            const res = checkedByQ[q.id];
            const correctIds = new Set(res?.correct_option_ids || []);
            return (
              <div
                key={q.id}
                className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-4 sm:p-5 space-y-3 text-xs"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 text-[11px]">
                    <span className="font-bold text-[#2563EB]">Q{offset + idx + 1}</span>
                    <span className="rounded bg-slate-100 dark:bg-slate-800 px-2 py-0.5 font-semibold">{q.exam_name || 'General'}</span>
                    <span className="text-slate-500">{q.subject_name}{q.chapter_name ? ` · ${q.chapter_name}` : ''}</span>
                    {q.exam_year && <span className="text-[#7C3AED] font-semibold">{q.exam_year}{q.exam_shift ? ` (${q.exam_shift})` : ''}</span>}
                    <span className="capitalize rounded bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 text-slate-600 dark:text-slate-300">{q.difficulty}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void toggleBookmark(q.id)}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1 font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
                  >
                    {q.is_bookmarked ? (
                      <>
                        <BookmarkCheck className="h-3.5 w-3.5 text-[#2563EB]" /> Saved
                      </>
                    ) : (
                      <>
                        <Bookmark className="h-3.5 w-3.5 text-slate-400" /> Save
                      </>
                    )}
                  </button>
                </div>

                <p className="text-sm font-medium text-[#101B3D] dark:text-white whitespace-pre-wrap">{q.stem}</p>

                {q.assets && q.assets.length > 0 && (
                  <div className="flex flex-wrap gap-3">
                    {q.assets.map((a) => (
                      <SecureAssetImage key={a.id} url={a.url} alt={a.caption || 'Question diagram'} caption={a.caption} />
                    ))}
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {q.options.map((opt) => {
                    const isPicked = chosen === opt.id;
                    const isCorrect = res && correctIds.has(opt.id);
                    const isWrongPicked = res && isPicked && !isCorrect;
                    let cls = 'border-slate-200 dark:border-slate-700 bg-slate-50/40 dark:bg-slate-900/40 hover:border-blue-300';
                    if (isCorrect) cls = 'border-emerald-400 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-900 dark:text-emerald-100';
                    else if (isWrongPicked) cls = 'border-rose-400 bg-rose-50 dark:bg-rose-950/40 text-rose-900 dark:text-rose-100';
                    else if (isPicked) cls = 'border-[#2563EB] bg-blue-50 dark:bg-blue-950/40';
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        disabled={Boolean(res)}
                        onClick={() => setSelectedByQ((p) => ({ ...p, [q.id]: opt.id }))}
                        className={`text-left rounded-xl border p-3 transition flex items-start gap-2.5 ${cls}`}
                      >
                        <span className="font-bold shrink-0">{opt.label}.</span>
                        <span className="flex-1 whitespace-pre-wrap">{opt.text}</span>
                      </button>
                    );
                  })}
                </div>

                {!res ? (
                  <div className="flex items-center justify-between pt-1">
                    <span className="text-[11px] text-slate-400">
                      {q.has_solution ? 'Solution unlocked after checking answer' : 'Answer check enabled'}
                    </span>
                    <button
                      type="button"
                      disabled={checkingId === q.id || !chosen}
                      onClick={() => void checkAnswer(q.id)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-[#2563EB] to-[#7C3AED] px-4 py-2 font-semibold text-white disabled:opacity-50"
                    >
                      {checkingId === q.id && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      Check Answer & View Solution
                    </button>
                  </div>
                ) : (
                  <div className="rounded-xl border border-blue-200 dark:border-blue-900/50 bg-blue-50/60 dark:bg-blue-950/30 p-3.5 space-y-2">
                    <div className="flex items-center gap-2 font-bold">
                      {res.is_correct ? (
                        <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400">
                          <CheckCircle2 className="h-4 w-4" /> Correct!
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-rose-700 dark:text-rose-400">
                          <XCircle className="h-4 w-4" /> Incorrect — Correct answer: {res.correct_answer_text}
                        </span>
                      )}
                    </div>
                    {res.explanation && <p className="text-slate-700 dark:text-slate-200 whitespace-pre-wrap">{res.explanation}</p>}
                    {res.formula_used && (
                      <div className="text-[11px] text-blue-800 dark:text-blue-200">
                        <strong>Formula:</strong> {res.formula_used}
                      </div>
                    )}
                    {res.detailed_solution && res.detailed_solution !== res.explanation && (
                      <div className="pt-1 border-t border-blue-200/70 dark:border-blue-800/50 text-slate-700 dark:text-slate-200 whitespace-pre-wrap">
                        <strong>Detailed Solution:</strong> {res.detailed_solution}
                      </div>
                    )}
                    {res.concept_tested && (
                      <div className="text-[11px] text-slate-500">
                        <strong>Concept:</strong> {res.concept_tested}
                      </div>
                    )}
                    {res.diagram_explanation && (
                      <div className="text-[11px] text-slate-600 dark:text-slate-300">
                        <strong>Diagram Explanation:</strong> {res.diagram_explanation}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}

          {/* Pagination */}
          <div className="flex items-center justify-between pt-2 text-xs">
            <span className="text-slate-500">
              Showing {offset + 1}–{Math.min(offset + limit, total)} of {total}
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={offset === 0}
                onClick={() => setOffset((o) => Math.max(0, o - limit))}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 font-semibold disabled:opacity-40"
              >
                Previous
              </button>
              <button
                type="button"
                disabled={offset + limit >= total}
                onClick={() => setOffset((o) => o + limit)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 font-semibold disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
