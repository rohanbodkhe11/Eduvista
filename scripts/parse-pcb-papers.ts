import fs from 'fs';
import path from 'path';
import { extractText, getDocumentProxy } from 'unpdf';

interface ParsedOption {
  label: 'A' | 'B' | 'C' | 'D';
  text: string;
}

interface RawQuestion {
  shift: string;
  shiftName: string;
  questionNumber: number;
  subject: 'Physics' | 'Chemistry' | 'Biology';
  stem: string;
  options: ParsedOption[];
  pageNumber: number;
  diagrams: string[];
}

const SHIFT_FILES = [
  { shift: 'apr21_s1', name: 'MHT-CET 2026 PCB Apr 21 Shift 1', path: 'public/assets/aistudio/1793786865_MHT-CET-2026-PCB-Apr-21-Shift-1-Question-Paper_41e7ac6f.pdf' },
  { shift: 'apr22_s2', name: 'MHT-CET 2026 PCB Apr 22 Shift 2', path: 'public/assets/aistudio/1793786874_MHT-CET-2026-PCB-Apr-22-Shift-2-Question-Paper_f2f87e21.pdf' },
  { shift: 'apr23_s2', name: 'MHT-CET 2026 PCB Apr 23 Shift 2', path: 'public/assets/aistudio/1793786878_MHT-CET-2026-PCB-Apr-23-Shift-2-Question-Paper_ea83e268.pdf' },
  { shift: 'apr24_s2', name: 'MHT-CET 2026 PCB Apr 24 Shift 2', path: 'public/assets/aistudio/1793786879_MHT-CET-2026-PCB-Apr-24-Shift-2-Question-Paper_bcf95e3c.pdf' },
  { shift: 'apr25_s2', name: 'MHT-CET 2026 PCB Apr 25 Shift 2', path: 'public/assets/aistudio/1793786881_MHT-CET-2026-PCB-Apr-25-Shift-2-Question-Paper_bbbc6477.pdf' }
];

async function testParse() {
  const f = SHIFT_FILES[0];
  const buf = fs.readFileSync(f.path);
  const textRes = await extractText(new Uint8Array(buf), { mergePages: false });
  const pages = textRes.text;

  console.log(`Analyzing ${f.name} (${pages.length} pages)...`);
  for (let p = 1; p < pages.length; p++) {
    const raw = pages[p];
    const qHeaders = [...raw.matchAll(/(?:^|\n)\s*(\d{1,3})\.\s+/g)].map(m => Number(m[1]));
    console.log(`Page ${p + 1}: ${qHeaders.length} questions: [${qHeaders.join(', ')}]`);
  }
}

testParse().catch(console.error);
