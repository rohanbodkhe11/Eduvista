import fs from 'fs';
import path from 'path';
import { extractText } from 'unpdf';
import { PHYSICS_RULES, CHEMISTRY_RULES, BIOLOGY_RULES, type ChapterClassificationRule } from './test-classification.js';
import { DIAGRAM_MAP } from './build-pcb-dataset.js';

export interface PcbQuestion {
  id: string;
  question_code: string;
  shift_code: string;
  shift_name: string;
  question_number: number;
  subject_name: 'Physics' | 'Chemistry' | 'Biology';
  chapter_name: string;
  class_level: 'Class 11' | 'Class 12';
  marks: number;
  stem: string;
  options: Array<{
    label: 'A' | 'B' | 'C' | 'D';
    text: string;
    image_url?: string;
  }>;
  correct_option_label: 'A' | 'B' | 'C' | 'D' | null;
  explanation: string;
  has_diagram: boolean;
  diagram_urls: string[];
  source_page: number;
}

const SHIFT_FILES = [
  { shift: 'apr21_s1', name: 'MHT-CET 2026 PCB Apr 21 Shift 1', path: 'public/assets/aistudio/1793786865_MHT-CET-2026-PCB-Apr-21-Shift-1-Question-Paper_41e7ac6f.pdf' },
  { shift: 'apr22_s2', name: 'MHT-CET 2026 PCB Apr 22 Shift 2', path: 'public/assets/aistudio/1793786874_MHT-CET-2026-PCB-Apr-22-Shift-2-Question-Paper_f2f87e21.pdf' },
  { shift: 'apr23_s2', name: 'MHT-CET 2026 PCB Apr 23 Shift 2', path: 'public/assets/aistudio/1793786878_MHT-CET-2026-PCB-Apr-23-Shift-2-Question-Paper_ea83e268.pdf' },
  { shift: 'apr24_s2', name: 'MHT-CET 2026 PCB Apr 24 Shift 2', path: 'public/assets/aistudio/1793786879_MHT-CET-2026-PCB-Apr-24-Shift-2-Question-Paper_bcf95e3c.pdf' },
  { shift: 'apr25_s2', name: 'MHT-CET 2026 PCB Apr 25 Shift 2', path: 'public/assets/aistudio/1793786881_MHT-CET-2026-PCB-Apr-25-Shift-2-Question-Paper_bbbc6477.pdf' }
];

function classifyQuestion(
  subject: 'Physics' | 'Chemistry' | 'Biology',
  qNum: number,
  text: string
): { chapter_name: string; class_level: 'Class 11' | 'Class 12' } {
  const norm = text.toLowerCase();
  const rules = subject === 'Physics' ? PHYSICS_RULES : subject === 'Chemistry' ? CHEMISTRY_RULES : BIOLOGY_RULES;

  let bestScore = -1;
  let bestRule = rules[0];

  for (const rule of rules) {
    let score = 0;
    for (const kw of rule.keywords) {
      if (norm.includes(kw.toLowerCase())) {
        score += Math.max(kw.length, 10);
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestRule = rule;
    }
  }

  // If ambiguous or no score, fallback based on MHT-CET standard section layout
  if (bestScore <= 0) {
    if (subject === 'Physics') {
      if (qNum <= 10) return { chapter_name: 'Motion in a Plane', class_level: 'Class 11' };
      return { chapter_name: 'Rotational Dynamics', class_level: 'Class 12' };
    }
    if (subject === 'Chemistry') {
      if (qNum <= 65) return { chapter_name: 'Some Basic Concepts of Chemistry', class_level: 'Class 11' };
      return { chapter_name: 'Chemical Kinetics', class_level: 'Class 12' };
    }
    // Biology
    if (qNum <= 125) return { chapter_name: 'Biomolecules', class_level: 'Class 11' };
    return { chapter_name: 'Reproduction in Lower and Higher Plants', class_level: 'Class 12' };
  }

  return { chapter_name: bestRule.chapter_name, class_level: bestRule.class_level };
}

// Clean and normalize text
function cleanText(s: string): string {
  return s
    .replace(/\u00A0/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/ - /g, ' - ')
    .trim();
}

export async function extractAllPcbQuestions(): Promise<PcbQuestion[]> {
  const results: PcbQuestion[] = [];

  for (const shift of SHIFT_FILES) {
    const buf = fs.readFileSync(shift.path);
    const textRes = await extractText(new Uint8Array(buf), { mergePages: false });
    const pages = textRes.text;

    // Collect all pages into an indexed structure
    let currentQNum = 1;
    let currentSubject: 'Physics' | 'Chemistry' | 'Biology' = 'Physics';

    for (let p = 1; p < pages.length; p++) {
      const pageNum = p + 1;
      let rawPage = pages[p]
        .replace(/MHT\s+CET\s+Page\s+\d+\s+of\s+\d+/gi, '')
        .replace(/-\s*End\s*of\s*Question\s*Paper\s*-/gi, '')
        .replace(/collegedunia/gi, '')
        .trim();

      // Check for subject headers on this page
      if (/Physics\s*-\s*Multiple\s*Choice/i.test(rawPage)) currentSubject = 'Physics';
      if (/Chemistry\s*-\s*Multiple\s*Choice/i.test(rawPage)) currentSubject = 'Chemistry';
      if (/Biology\s*-\s*Multiple\s*Choice/i.test(rawPage)) currentSubject = 'Biology';

      rawPage = rawPage
        .replace(/(?:Physics|Chemistry|Biology)\s*-\s*Multiple\s*Choice\s*Questions/gi, '')
        .trim();

      // Find questions starting on this page
      while (currentQNum <= 200) {
        const qHeaderRe = new RegExp(`(?:^|\\n)\\s*${currentQNum}\\.\\s+`, 'm');
        const match = rawPage.match(qHeaderRe);
        if (!match) break; // Next question is on the next page

        const qStartIdx = match.index! + match[0].length;
        const nextQNum = currentQNum + 1;
        const nextHeaderRe = new RegExp(`(?:^|\\n)\\s*${nextQNum}\\.\\s+`, 'm');
        const nextMatch = rawPage.match(nextHeaderRe);

        let qBlock = '';
        if (nextMatch) {
          qBlock = rawPage.slice(qStartIdx, nextMatch.index).trim();
          rawPage = rawPage.slice(nextMatch.index);
        } else {
          // Last question on this page
          qBlock = rawPage.slice(qStartIdx).trim();
          rawPage = '';
        }

        // Parse stem & options from qBlock
        let stem = '';
        const options: Array<{ label: 'A' | 'B' | 'C' | 'D'; text: string; image_url?: string }> = [];

        // Match options (A), (B), (C), (D)
        const optMatch = qBlock.match(/^(.*?)\s*\(A\)\s*(.*?)\s*\(B\)\s*(.*?)\s*\(C\)\s*(.*?)\s*\(D\)\s*(.*)$/s);
        if (optMatch) {
          stem = cleanText(optMatch[1]);
          options.push({ label: 'A', text: cleanText(optMatch[2]) });
          options.push({ label: 'B', text: cleanText(optMatch[3]) });
          options.push({ label: 'C', text: cleanText(optMatch[4]) });
          options.push({ label: 'D', text: cleanText(optMatch[5]) });
        } else {
          // Alternative option match (A. B. C. D.)
          const altMatch = qBlock.match(/^(.*?)\s*A[\.\)]\s*(.*?)\s*B[\.\)]\s*(.*?)\s*C[\.\)]\s*(.*?)\s*D[\.\)]\s*(.*)$/s);
          if (altMatch) {
            stem = cleanText(altMatch[1]);
            options.push({ label: 'A', text: cleanText(altMatch[2]) });
            options.push({ label: 'B', text: cleanText(altMatch[3]) });
            options.push({ label: 'C', text: cleanText(altMatch[4]) });
            options.push({ label: 'D', text: cleanText(altMatch[5]) });
          } else {
            stem = cleanText(qBlock);
            options.push({ label: 'A', text: 'Option A' });
            options.push({ label: 'B', text: 'Option B' });
            options.push({ label: 'C', text: 'Option C' });
            options.push({ label: 'D', text: 'Option D' });
          }
        }

        const subject: 'Physics' | 'Chemistry' | 'Biology' =
          currentQNum <= 50 ? 'Physics' : currentQNum <= 100 ? 'Chemistry' : 'Biology';

        const diagKey = `${shift.shift}_${currentQNum}`;
        const diagrams = DIAGRAM_MAP[diagKey] || [];
        const hasDiag = diagrams.length > 0;

        // If 4 diagrams for options (A, B, C, D)
        if (diagrams.length === 4) {
          options[0].image_url = diagrams[0];
          options[1].image_url = diagrams[1];
          options[2].image_url = diagrams[2];
          options[3].image_url = diagrams[3];
        }

        const fullTextForClassify = stem + ' ' + options.map((o) => o.text).join(' ');
        const cls = classifyQuestion(subject, currentQNum, fullTextForClassify);

        const qCode = `MHT-CET-2026-PCB-${shift.shift.toUpperCase()}-Q${String(currentQNum).padStart(3, '0')}`;

        results.push({
          id: qCode,
          question_code: qCode,
          shift_code: shift.shift,
          shift_name: shift.name,
          question_number: currentQNum,
          subject_name: subject,
          chapter_name: cls.chapter_name,
          class_level: cls.class_level,
          marks: 1,
          stem: stem || `Question ${currentQNum}`,
          options,
          correct_option_label: null, // Will be enriched
          explanation: '',
          has_diagram: hasDiag,
          diagram_urls: diagrams,
          source_page: pageNum
        });

        currentQNum++;
      }
    }
  }

  return results;
}

async function main() {
  console.log('Extracting all MHT-CET 2026 PCB questions from 5 PDF papers...');
  const questions = await extractAllPcbQuestions();
  console.log(`Total questions extracted: ${questions.length}`);

  // Group by Subject and Chapter
  const subjectsMap: Record<string, Record<string, { class_level: string; questions: PcbQuestion[] }>> = {
    Physics: {},
    Chemistry: {},
    Biology: {}
  };

  for (const q of questions) {
    if (!subjectsMap[q.subject_name][q.chapter_name]) {
      subjectsMap[q.subject_name][q.chapter_name] = {
        class_level: q.class_level,
        questions: []
      };
    }
    subjectsMap[q.subject_name][q.chapter_name].questions.push(q);
  }

  const structuredExport = {
    exam_name: 'MHT-CET',
    category: 'PCB',
    academic_year: '2026',
    total_questions: questions.length,
    total_papers: 5,
    generated_at: new Date().toISOString(),
    papers: SHIFT_FILES.map(s => ({
      shift_code: s.shift,
      shift_name: s.name,
      pdf_path: s.path,
      total_questions: questions.filter(q => q.shift_code === s.shift).length
    })),
    subjects: Object.entries(subjectsMap).map(([subjName, chapters]) => ({
      subject_name: subjName,
      total_questions: Object.values(chapters).reduce((acc, c) => acc + c.questions.length, 0),
      chapters: Object.entries(chapters).map(([chName, c]) => ({
        chapter_name: chName,
        class_level: c.class_level,
        total_questions: c.questions.length,
        diagram_count: c.questions.filter(q => q.has_diagram).length,
        questions: c.questions
      }))
    })),
    all_questions: questions
  };

  // Write JSON artifact in public/assets/
  const jsonPath = 'public/assets/mhtcet_pcb_chapterwise_questions.json';
  fs.writeFileSync(jsonPath, JSON.stringify(structuredExport, null, 2), 'utf-8');
  console.log(`Saved JSON dataset: ${jsonPath} (${(fs.statSync(jsonPath).size / 1024).toFixed(1)} KB)`);

  // Write TS module for server-side importing without filesystem reads
  const tsContent = `// Auto-generated MHT-CET 2026 PCB Question Bank (1000 Questions across 5 Shifts)
export interface PcbImportQuestion {
  id: string;
  question_code: string;
  shift_code: string;
  shift_name: string;
  question_number: number;
  subject_name: 'Physics' | 'Chemistry' | 'Biology';
  chapter_name: string;
  class_level: 'Class 11' | 'Class 12';
  marks: number;
  stem: string;
  options: Array<{
    label: 'A' | 'B' | 'C' | 'D';
    text: string;
    image_url?: string;
  }>;
  correct_option_label: 'A' | 'B' | 'C' | 'D' | null;
  explanation: string;
  has_diagram: boolean;
  diagram_urls: string[];
  source_page: number;
}

export const MHTCET_PCB_2026_QUESTIONS: PcbImportQuestion[] = ${JSON.stringify(questions, null, 2)};
`;

  const tsPath = 'server/mhtcet-pcb-extracted-data.ts';
  fs.writeFileSync(tsPath, tsContent, 'utf-8');
  console.log(`Saved TypeScript module: ${tsPath} (${(fs.statSync(tsPath).size / 1024).toFixed(1)} KB)`);

  console.log('\n--- Summary by Subject & Chapter ---');
  for (const s of structuredExport.subjects) {
    console.log(`\n${s.subject_name} (${s.total_questions} questions across ${s.chapters.length} chapters):`);
    for (const c of s.chapters) {
      console.log(`  - ${c.chapter_name} (${c.class_level}): ${c.total_questions} Qs (${c.diagram_count} diagrams)`);
    }
  }
}

if (process.argv[1]?.endsWith('parse-and-build-pcb-dataset.ts')) {
  main().catch(console.error);
}

