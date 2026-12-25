import crypto from 'node:crypto';

export interface QuestionQualityOption {
  label: string;
  text: string;
  is_correct?: boolean;
}

export interface QuestionQualityInput {
  stem: string;
  question_type?: string | null;
  subject_name?: string | null;
  chapter_name?: string | null;
  options?: QuestionQualityOption[];
  correct_option_label?: string | null;
  correct_answer_text?: string | null;
  explanation?: string | null;
  has_diagram?: boolean;
  asset_count?: number;
  is_ai_generated?: boolean;
  manually_verified?: boolean;
}

export interface QuestionQualityResult {
  ok: boolean;
  status: 'verified' | 'needs_review';
  score: number;
  issues: string[];
  warnings: string[];
  normalized_hash: string;
  subject_rules_checked: string[];
  missing_answer: boolean;
  missing_explanation: boolean;
  diagram_error: boolean;
}

const DIAGRAM_REF_RE =
  /\b(fig\.?|figure|diagram|graph|circuit|shown below|shown above|as shown|following image|given image|following picture|given diagram|given graph|following figure|ray diagram|flowchart|schematic|plot below|curve shown)\b/i;

const PHYSICS_NUMERICAL_RE =
  /\b(calculate|find the value|magnitude of|speed of|velocity|acceleration|force acting|kinetic energy|potential energy|wavelength|frequency|current|resistance|voltage|capacitance|inductance|work done|power dissipated|momentum|pressure|focal length)\b/i;

const BOILERPLATE_EXPLANATION_RE =
  /^(?:the\s+)?(?:correct\s+(?:answer|option)\s+is\s*\(?[a-d]\)?\.?|option\s*\(?[a-d]\)?\s+is\s+correct\.?|ans(?:wer)?\s*[:=-]?\s*\(?[a-d]\)?\.?|n\/?a|none|nil|tbd|refer(?:\s+to)?\s+(?:the\s+)?textbook\.?|self[- ]explanatory\.?|see\s+solution\.?)$/i;

const GARBLED_CHAR_RE = /[\uFFFD\u0000-\u0008\u000B\u000C\u000E-\u001F]/;

export function normalizeQuestionStem(stem: string): string {
  return String(stem || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[^a-z0-9\s]/g, '')
    .trim();
}

export function computeStemHash(stem: string): string {
  const normalized = normalizeQuestionStem(stem);
  return crypto.createHash('sha256').update(normalized || 'empty').digest('hex');
}

export function hasBoilerplateExplanation(text: string): boolean {
  const cleaned = String(text || '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return true;
  if (cleaned.length < 18) return true;
  return BOILERPLATE_EXPLANATION_RE.test(cleaned);
}

function hasBalancedBrackets(text: string): boolean {
  const pairs: Record<string, string> = { ')': '(', ']': '[', '}': '{' };
  const opens = new Set(['(', '[', '{']);
  const stack: string[] = [];
  for (const ch of text) {
    if (opens.has(ch)) {
      stack.push(ch);
    } else if (pairs[ch]) {
      const top = stack.pop();
      if (top !== pairs[ch]) return false;
    }
  }
  return stack.length === 0;
}

/**
 * Deterministic validation engine for imported/created/edited questions.
 * Never alters question meaning; flags uncertain items for human review.
 */
export function validateQuestionQuality(input: QuestionQualityInput): QuestionQualityResult {
  const issues: string[] = [];
  const warnings: string[] = [];
  const subjectRulesChecked: string[] = [];

  const stem = String(input.stem || '').trim();
  const qType = String(input.question_type || 'single_mcq').toLowerCase();
  const subject = String(input.subject_name || '').trim();
  const chapter = String(input.chapter_name || '').trim();
  const options = Array.isArray(input.options) ? input.options : [];
  const explanation = String(input.explanation || '').trim();
  const hasDiagram = Boolean(input.has_diagram || (Number(input.asset_count || 0) > 0));
  const isObjectiveMcq =
    qType === 'single_mcq' ||
    qType === 'multi_mcq' ||
    qType === 'assertion_reason' ||
    qType === 'true_false';

  let missingAnswer = false;
  let missingExplanation = false;
  let diagramError = false;

  // 1. Statement quality & truncation checks
  if (!stem || stem.length < 8) {
    issues.push('Question statement is missing or too short.');
  } else {
    if (GARBLED_CHAR_RE.test(stem)) {
      issues.push('Question statement contains garbled or unreadable characters.');
    }
    if (/\?{3,}/.test(stem)) {
      warnings.push('Question statement contains repeated question marks ("???") which may indicate OCR loss.');
    }
    if (/(?:\.\.\.|…)\s*$/.test(stem) && stem.length < 40) {
      issues.push('Question statement appears truncated.');
    }
  }

  // 2. Subject & chapter classification
  if (!subject || /^(unknown|general|unclassified|none)$/i.test(subject)) {
    warnings.push('Subject classification is missing or generic.');
  }
  if (!chapter || /^(unknown|general|unclassified|none)$/i.test(chapter)) {
    warnings.push('Chapter classification is missing or generic.');
  }

  // 3. Options completeness & uniqueness
  const validLabels = new Set<string>();
  const seenOptTexts = new Map<string, string>();
  if (isObjectiveMcq) {
    const minOpts = qType === 'true_false' ? 2 : 4;
    const nonEmptyOpts = options.filter((o) => String(o.text || '').trim().length > 0);
    if (nonEmptyOpts.length < 2) {
      issues.push(`At least 2 non-empty options are required (found ${nonEmptyOpts.length}).`);
    } else if (nonEmptyOpts.length < minOpts) {
      warnings.push(`Expected ${minOpts} options for ${qType.replace('_', ' ')}, found ${nonEmptyOpts.length}.`);
    }

    for (const o of options) {
      const lbl = String(o.label || '').trim().toUpperCase();
      const txt = String(o.text || '').trim();
      if (!lbl) {
        issues.push('One or more options are missing a label (A/B/C/D).');
        continue;
      }
      if (!txt) {
        issues.push(`Option ${lbl} is empty.`);
        continue;
      }
      if (GARBLED_CHAR_RE.test(txt)) {
        issues.push(`Option ${lbl} contains garbled or unreadable characters.`);
      }
      validLabels.add(lbl);
      const normOpt = txt.toLowerCase().replace(/\s+/g, ' ');
      const dupOf = seenOptTexts.get(normOpt);
      if (dupOf) {
        issues.push(`Duplicate option text detected (${dupOf} and ${lbl}).`);
      } else {
        seenOptTexts.set(normOpt, lbl);
      }
    }
  }

  // 4. Answer key validation
  if (isObjectiveMcq) {
    const flagLabels = options
      .filter((o) => o.is_correct)
      .map((o) => String(o.label || '').trim().toUpperCase())
      .filter(Boolean);
    const labelStr = String(input.correct_option_label || '').trim().toUpperCase();
    const parsedLabels = labelStr
      ? labelStr.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean)
      : [];
    const effectiveCorrect = flagLabels.length > 0 ? flagLabels : parsedLabels;

    if (effectiveCorrect.length === 0) {
      missingAnswer = true;
      issues.push('Answer key is missing.');
    } else {
      if (qType === 'single_mcq' && effectiveCorrect.length > 1) {
        issues.push(`Single-choice MCQ has multiple correct answers (${effectiveCorrect.join(', ')}).`);
      }
      for (const lbl of effectiveCorrect) {
        if (validLabels.size > 0 && !validLabels.has(lbl)) {
          missingAnswer = true;
          issues.push(`Answer key "${lbl}" does not match any option label.`);
        }
      }
    }
  } else if (qType === 'numerical' || qType === 'fill_blank') {
    const ansText = String(input.correct_answer_text || '').trim();
    if (!ansText) {
      missingAnswer = true;
      issues.push('Correct answer value is missing for numerical / fill-in-the-blank question.');
    } else if (qType === 'numerical' && !/-?\d+(?:\.\d+)?/.test(ansText)) {
      warnings.push('Numerical answer does not appear to contain a number.');
    }
  }

  // 5. Explanation quality
  if (!explanation) {
    missingExplanation = true;
    warnings.push('Explanation/solution is missing.');
  } else if (hasBoilerplateExplanation(explanation)) {
    missingExplanation = true;
    warnings.push('Explanation is too short or generic; add a concise 2–3 line concept/formula explanation.');
  }

  // 6. Diagram association
  if (DIAGRAM_REF_RE.test(stem) && !hasDiagram) {
    diagramError = true;
    issues.push('Question references a figure/diagram/graph, but no diagram image is attached.');
  }

  // 7. Subject-specific rules
  const subjLower = subject.toLowerCase();
  if (subjLower.includes('phys')) {
    subjectRulesChecked.push('physics_units_and_numerical');
    if (PHYSICS_NUMERICAL_RE.test(stem) && isObjectiveMcq && options.length >= 2) {
      const hasNumericOpt = options.some((o) => /\d/.test(String(o.text || '')));
      if (!hasNumericOpt) {
        warnings.push('Physics numerical stem has no numeric values in options; verify option extraction.');
      }
    }
    if (!hasBalancedBrackets(stem)) {
      warnings.push('Physics expression has unbalanced brackets/parentheses.');
    }
  } else if (subjLower.includes('chem')) {
    subjectRulesChecked.push('chemistry_notation_and_brackets');
    if (!hasBalancedBrackets(stem)) {
      warnings.push('Chemistry formula or equation has unbalanced brackets/parentheses.');
    }
    if (/[=-]{2,}>|<[=-]{2,}/.test(stem) && stem.includes('??')) {
      issues.push('Chemical reaction equation appears corrupted.');
    }
  } else if (subjLower.includes('math')) {
    subjectRulesChecked.push('mathematics_brackets_and_symbols');
    if (!hasBalancedBrackets(stem)) {
      issues.push('Mathematical expression has unbalanced brackets/parentheses.');
    }
    if (isObjectiveMcq && options.some((o) => !hasBalancedBrackets(String(o.text || '')))) {
      warnings.push('One or more Mathematics options have unbalanced brackets/parentheses.');
    }
  } else if (subjLower.includes('bio')) {
    subjectRulesChecked.push('biology_terminology_and_diagrams');
    if (stem.includes('figure') && !hasDiagram) {
      diagramError = true;
    }
    if (stem.length > 0 && stem.length < 18 && !hasDiagram) {
      warnings.push('Biology question stem is unusually short; verify completeness.');
    }
  }

  // 8. AI-generated content MUST NEVER auto-verify
  if (input.is_ai_generated && !input.manually_verified) {
    issues.push('AI-generated question requires manual human verification before publishing.');
  }

  // Score calculation (0-100)
  let score = 100;
  score -= issues.length * 22;
  score -= warnings.length * 7;
  score = Math.max(0, Math.min(100, score));

  const status: 'verified' | 'needs_review' = issues.length === 0 ? 'verified' : 'needs_review';
  return {
    ok: issues.length === 0,
    status,
    score,
    issues,
    warnings,
    normalized_hash: computeStemHash(stem),
    subject_rules_checked: subjectRulesChecked,
    missing_answer: missingAnswer,
    missing_explanation: missingExplanation,
    diagram_error: diagramError,
  };
}
