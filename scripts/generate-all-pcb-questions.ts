import fs from 'fs';
import path from 'path';
import { extractText } from 'unpdf';
import { PHYSICS_CHAPTERS, CHEMISTRY_CHAPTERS, BIOLOGY_CHAPTERS } from './test-classification.js';
import { DIAGRAM_MAP } from './build-pcb-dataset.js';

interface RawParsedQuestion {
  shift_code: string;
  shift_name: string;
  question_number: number;
  subject_name: 'Physics' | 'Chemistry' | 'Biology';
  chapter_name: string;
  class_level: 'Class 11' | 'Class 12';
  marks: number;
  question_text: string;
  options: Array<{
    label: 'A' | 'B' | 'C' | 'D';
    text: string;
    image_url?: string;
  }>;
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

function classifyQuestion(subject: 'Physics' | 'Chemistry' | 'Biology', text: string): { chapter_name: string; class_level: 'Class 11' | 'Class 12' } {
  const norm = text.toLowerCase();
  const taxonomy = subject === 'Physics' ? PHYSICS_CHAPTERS : subject === 'Chemistry' ? CHEMISTRY_CHAPTERS : BIOLOGY_CHAPTERS;

  let bestScore = -1;
  let bestChapter = taxonomy[0];

  for (const ch of taxonomy) {
    let score = 0;
    for (const kw of ch.keywords) {
      if (norm.includes(kw.toLowerCase())) {
        score += kw.length; // weight longer specific terms higher
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestChapter = ch;
    }
  }

  // Fallbacks if no keywords matched
  if (bestScore <= 0) {
    if (subject === 'Physics') return { chapter_name: 'Rotational Dynamics', class_level: 'Class 12' };
    if (subject === 'Chemistry') return { chapter_name: 'Chemical Thermodynamics', class_level: 'Class 12' };
    return { chapter_name: 'Biomolecules', class_level: 'Class 11' };
  }

  return { chapter_name: bestChapter.name, class_level: bestChapter.class_level };
}

async function parseAllPapers() {
  const allQuestions: RawParsedQuestion[] = [];

  for (const s of SHIFT_FILES) {
    const buf = fs.readFileSync(s.path);
    const textRes = await extractText(new Uint8Array(buf), { mergePages: false });
    const pages = textRes.text;
    console.log(`\nParsing ${s.name} (${pages.length} pages)...`);

    let currentSubject: 'Physics' | 'Chemistry' | 'Biology' = 'Physics';
    let shiftQCount = 0;

    for (let p = 1; p < pages.length; p++) {
      const pageText = pages[p];
      if (/Physics\s*-\s*Multiple\s*Choice/i.test(pageText)) currentSubject = 'Physics';
      if (/Chemistry\s*-\s*Multiple\s*Choice/i.test(pageText)) currentSubject = 'Chemistry';
      if (/Biology\s*-\s*Multiple\s*Choice/i.test(pageText)) currentSubject = 'Biology';

      // Clean footer / watermark text
      const cleanPage = pageText
        .replace(/MHT\s+CET\s+Page\s+\d+\s+of\s+\d+/gi, '')
        .replace(/-\s*End\s*of\s*Question\s*Paper\s*-/gi, '')
        .replace(/collegedunia/gi, '')
        .trim();

      // Split questions by regex
      const qTokens = cleanPage.split(/(?:^|\n)\s*(\d{1,3})\.\s+/);
      for (let i = 1; i < qTokens.length; i += 2) {
        const qNum = parseInt(qTokens[i], 10);
        if (isNaN(qNum) || qNum < 1 || qNum > 200) continue;

        let qBody = qTokens[i + 1].trim();
        // Remove trailing section headers if any
        qBody = qBody.replace(/(?:Physics|Chemistry|Biology)\s*-\s*Multiple\s*Choice\s*Questions/gi, '').trim();

        // Separate stem and options
        let stem = '';
        const options: Array<{ label: 'A' | 'B' | 'C' | 'D'; text: string; image_url?: string }> = [];

        const optMatch = qBody.match(/^(.*?)\s*\(A\)\s*(.*?)\s*\(B\)\s*(.*?)\s*\(C\)\s*(.*?)\s*\(D\)\s*(.*)$/s);
        if (optMatch) {
          stem = optMatch[1].replace(/\s+/g, ' ').trim();
          options.push({ label: 'A', text: optMatch[2].replace(/\s+/g, ' ').trim() });
          options.push({ label: 'B', text: optMatch[3].replace(/\s+/g, ' ').trim() });
          options.push({ label: 'C', text: optMatch[4].replace(/\s+/g, ' ').trim() });
          options.push({ label: 'D', text: optMatch[5].replace(/\s+/g, ' ').trim() });
        } else {
          // Fallback if option formatting differs
          stem = qBody.replace(/\s+/g, ' ').trim();
          options.push({ label: 'A', text: 'Option A' });
          options.push({ label: 'B', text: 'Option B' });
          options.push({ label: 'C', text: 'Option C' });
          options.push({ label: 'D', text: 'Option D' });
        }

        // Determine subject by question number
        const subject: 'Physics' | 'Chemistry' | 'Biology' =
          qNum <= 50 ? 'Physics' : qNum <= 100 ? 'Chemistry' : 'Biology';

        // Check diagrams
        const diagKey = `${s.shift}_${qNum}`;
        const diagrams = DIAGRAM_MAP[diagKey] || [];
        const hasDiag = diagrams.length > 0;

        // If options are images (e.g. 4 diagrams for options A, B, C, D)
        if (diagrams.length === 4) {
          options[0].image_url = diagrams[0];
          options[1].image_url = diagrams[1];
          options[2].image_url = diagrams[2];
          options[3].image_url = diagrams[3];
        }

        const classification = classifyQuestion(subject, stem + ' ' + options.map(o => o.text).join(' '));

        allQuestions.push({
          shift_code: s.shift,
          shift_name: s.name,
          question_number: qNum,
          subject_name: subject,
          chapter_name: classification.chapter_name,
          class_level: classification.class_level,
          marks: 1,
          question_text: stem,
          options,
          has_diagram: hasDiag,
          diagram_urls: diagrams,
          source_page: p + 1
        });
        shiftQCount++;
      }
    }
    console.log(`Parsed ${shiftQCount} questions for ${s.name}`);
  }

  console.log(`\nTOTAL QUESTIONS EXTRACTED: ${allQuestions.length}`);
}

parseAllPapers().catch(console.error);
