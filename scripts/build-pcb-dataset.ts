import fs from 'fs';
import path from 'path';
import { extractText } from 'unpdf';

export interface ExtractedPcbQuestion {
  id: string;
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
  correct_option_label: 'A' | 'B' | 'C' | 'D' | null;
  explanation: string;
  has_diagram: boolean;
  diagram_url?: string;
  diagram_urls?: string[];
  source_page: number;
}

// Diagram registry mapping (shift_code + question_number) -> local extracted PNG path(s)
export const DIAGRAM_MAP: Record<string, string[]> = {
  // Apr 21 Shift 1
  'apr21_s1_13': ['/assets/diagrams/pcb/apr21_s1_p3_img_p2_1.png'],
  'apr21_s1_28': ['/assets/diagrams/pcb/apr21_s1_p4_img_p3_1.png'],
  'apr21_s1_30': ['/assets/diagrams/pcb/apr21_s1_p5_img_p4_1.png'],
  'apr21_s1_87': [
    '/assets/diagrams/pcb/apr21_s1_p10_img_p9_1.png',
    '/assets/diagrams/pcb/apr21_s1_p10_img_p9_2.png',
    '/assets/diagrams/pcb/apr21_s1_p10_img_p9_3.png',
    '/assets/diagrams/pcb/apr21_s1_p10_img_p9_4.png'
  ],
  'apr21_s1_96': ['/assets/diagrams/pcb/apr21_s1_p11_img_p10_1.png'],

  // Apr 22 Shift 2
  'apr22_s2_21': ['/assets/diagrams/pcb/apr22_s2_p3_img_p2_1.png'],
  'apr22_s2_34': ['/assets/diagrams/pcb/apr22_s2_p5_img_p4_1.png'],
  'apr22_s2_100': [
    '/assets/diagrams/pcb/apr22_s2_p10_img_p9_1.png',
    '/assets/diagrams/pcb/apr22_s2_p10_img_p9_2.png',
    '/assets/diagrams/pcb/apr22_s2_p10_img_p9_3.png',
    '/assets/diagrams/pcb/apr22_s2_p10_img_p9_4.png'
  ],
  'apr22_s2_101': ['/assets/diagrams/pcb/apr22_s2_p11_img_p10_1.png'],

  // Apr 23 Shift 2
  'apr23_s2_5': ['/assets/diagrams/pcb/apr23_s2_p2_img_p1_1.png'],
  'apr23_s2_10': ['/assets/diagrams/pcb/apr23_s2_p3_img_p2_1.png'],
  'apr23_s2_15': ['/assets/diagrams/pcb/apr23_s2_p4_img_p3_1.png'],
  'apr23_s2_26': ['/assets/diagrams/pcb/apr23_s2_p5_img_p4_1.png'],
  'apr23_s2_28': ['/assets/diagrams/pcb/apr23_s2_p5_img_p4_2.png'],
  'apr23_s2_32': ['/assets/diagrams/pcb/apr23_s2_p6_img_p5_1.png'],
  'apr23_s2_34': ['/assets/diagrams/pcb/apr23_s2_p6_img_p5_2.png'],
  'apr23_s2_36': ['/assets/diagrams/pcb/apr23_s2_p7_img_p6_1.png'],
  'apr23_s2_46': ['/assets/diagrams/pcb/apr23_s2_p8_img_p7_1.png'],
  'apr23_s2_65': [
    '/assets/diagrams/pcb/apr23_s2_p10_img_p9_1.png',
    '/assets/diagrams/pcb/apr23_s2_p10_img_p9_2.png'
  ],
  'apr23_s2_129': ['/assets/diagrams/pcb/apr23_s2_p15_img_p14_1.png'],
  'apr23_s2_141': ['/assets/diagrams/pcb/apr23_s2_p17_img_p16_1.png'],

  // Apr 24 Shift 2
  'apr24_s2_4': ['/assets/diagrams/pcb/apr24_s2_p2_img_p1_1.png'],
  'apr24_s2_10': ['/assets/diagrams/pcb/apr24_s2_p3_img_p2_1.png'],
  'apr24_s2_11': ['/assets/diagrams/pcb/apr24_s2_p3_img_p2_2.png'],
  'apr24_s2_15': ['/assets/diagrams/pcb/apr24_s2_p4_img_p3_1.png'],
  'apr24_s2_18': ['/assets/diagrams/pcb/apr24_s2_p4_img_p3_2.png'],
  'apr24_s2_20': ['/assets/diagrams/pcb/apr24_s2_p5_img_p4_1.png'],
  'apr24_s2_28': ['/assets/diagrams/pcb/apr24_s2_p6_img_p5_1.png'],
  'apr24_s2_30': ['/assets/diagrams/pcb/apr24_s2_p6_img_p5_2.png'],
  'apr24_s2_35': ['/assets/diagrams/pcb/apr24_s2_p7_img_p6_1.png'],
  'apr24_s2_49': ['/assets/diagrams/pcb/apr24_s2_p8_img_p7_1.png'],
  'apr24_s2_100': [
    '/assets/diagrams/pcb/apr24_s2_p13_img_p12_1.png',
    '/assets/diagrams/pcb/apr24_s2_p13_img_p12_2.png',
    '/assets/diagrams/pcb/apr24_s2_p13_img_p12_3.png',
    '/assets/diagrams/pcb/apr24_s2_p13_img_p12_4.png'
  ],
  'apr24_s2_102': ['/assets/diagrams/pcb/apr24_s2_p14_img_p13_1.png'],

  // Apr 25 Shift 2
  'apr25_s2_19': ['/assets/diagrams/pcb/apr25_s2_p3_img_p2_1.png'],
  'apr25_s2_37': ['/assets/diagrams/pcb/apr25_s2_p5_img_p4_1.png'],
  'apr25_s2_50': ['/assets/diagrams/pcb/apr25_s2_p6_img_p5_1.png'],
  'apr25_s2_63': ['/assets/diagrams/pcb/apr25_s2_p8_img_p7_1.png'],
  'apr25_s2_67': [
    '/assets/diagrams/pcb/apr25_s2_p8_img_p7_2.png',
    '/assets/diagrams/pcb/apr25_s2_p8_img_p7_3.png',
    '/assets/diagrams/pcb/apr25_s2_p8_img_p7_4.png',
    '/assets/diagrams/pcb/apr25_s2_p8_img_p7_5.png',
    '/assets/diagrams/pcb/apr25_s2_p8_img_p7_6.png',
    '/assets/diagrams/pcb/apr25_s2_p8_img_p7_7.png'
  ],
  'apr25_s2_89': ['/assets/diagrams/pcb/apr25_s2_p10_img_p9_1.png'],
  'apr25_s2_92': ['/assets/diagrams/pcb/apr25_s2_p10_img_p9_2.png'],
  'apr25_s2_128': ['/assets/diagrams/pcb/apr25_s2_p14_img_p13_1.png'],
  'apr25_s2_148': ['/assets/diagrams/pcb/apr25_s2_p16_img_p15_1.png'],
  'apr25_s2_191': [
    '/assets/diagrams/pcb/apr25_s2_p20_img_p19_1.png',
    '/assets/diagrams/pcb/apr25_s2_p20_img_p19_2.png',
    '/assets/diagrams/pcb/apr25_s2_p20_img_p19_3.png',
    '/assets/diagrams/pcb/apr25_s2_p20_img_p19_4.png'
  ]
};
