import type { Pool } from 'pg';

export interface SeedChapterDef {
  name: string;
  class_level?: 'Class 11' | 'Class 12' | null;
  section_group?: string | null;
}

export interface SeedSubjectDef {
  code: string;
  /** Additional legacy codes that map to the same subject without creating duplicates */
  aliasCodes?: string[];
  name: string;
  sort_order: number;
  streams: string[];
  subject_group?: string | null;
  chapters: SeedChapterDef[];
}

export interface SeedCourseDef {
  code: string;
  syllabus_note: string;
  academic_year: string;
  subjects: SeedSubjectDef[];
}

const HSC_12_PHYSICS_CHAPTERS: SeedChapterDef[] = [
  { name: 'Rotational Dynamics', class_level: 'Class 12' },
  { name: 'Mechanical Properties of Fluids', class_level: 'Class 12' },
  { name: 'Kinetic Theory of Gases and Radiation', class_level: 'Class 12' },
  { name: 'Thermodynamics', class_level: 'Class 12' },
  { name: 'Oscillations', class_level: 'Class 12' },
  { name: 'Superposition of Waves', class_level: 'Class 12' },
  { name: 'Wave Optics', class_level: 'Class 12' },
  { name: 'Electrostatics', class_level: 'Class 12' },
  { name: 'Current Electricity', class_level: 'Class 12' },
  { name: 'Magnetic Fields due to Electric Current', class_level: 'Class 12' },
  { name: 'Magnetic Materials', class_level: 'Class 12' },
  { name: 'Electromagnetic Induction', class_level: 'Class 12' },
  { name: 'AC Circuits', class_level: 'Class 12' },
  { name: 'Dual Nature of Radiation and Matter', class_level: 'Class 12' },
  { name: 'Structure of Atoms and Nuclei', class_level: 'Class 12' },
  { name: 'Semiconductor Devices', class_level: 'Class 12' },
];

const HSC_12_CHEMISTRY_CHAPTERS: SeedChapterDef[] = [
  { name: 'Solid State', class_level: 'Class 12' },
  { name: 'Solutions', class_level: 'Class 12' },
  { name: 'Ionic Equilibria', class_level: 'Class 12' },
  { name: 'Chemical Thermodynamics', class_level: 'Class 12' },
  { name: 'Electrochemistry', class_level: 'Class 12' },
  { name: 'Chemical Kinetics', class_level: 'Class 12' },
  { name: 'Elements of Groups 16, 17 and 18', class_level: 'Class 12' },
  { name: 'Transition and Inner Transition Elements', class_level: 'Class 12' },
  { name: 'Coordination Compounds', class_level: 'Class 12' },
  { name: 'Halogen Derivatives', class_level: 'Class 12' },
  { name: 'Alcohols, Phenols and Ethers', class_level: 'Class 12' },
  { name: 'Aldehydes, Ketones and Carboxylic Acids', class_level: 'Class 12' },
  { name: 'Amines', class_level: 'Class 12' },
  { name: 'Biomolecules', class_level: 'Class 12' },
  { name: 'Introduction to Polymer Chemistry', class_level: 'Class 12' },
  { name: 'Green Chemistry and Nanochemistry', class_level: 'Class 12' },
];

const HSC_12_MATHEMATICS_CHAPTERS: SeedChapterDef[] = [
  // Part 1 (Balbharati)
  { name: 'Mathematical Logic', class_level: 'Class 12', section_group: 'Part 1' },
  { name: 'Matrices', class_level: 'Class 12', section_group: 'Part 1' },
  { name: 'Trigonometric Functions', class_level: 'Class 12', section_group: 'Part 1' },
  { name: 'Pair of Straight Lines', class_level: 'Class 12', section_group: 'Part 1' },
  { name: 'Vectors', class_level: 'Class 12', section_group: 'Part 1' },
  { name: 'Line and Plane', class_level: 'Class 12', section_group: 'Part 1' },
  { name: 'Linear Programming', class_level: 'Class 12', section_group: 'Part 1' },
  // Part 2 (Balbharati)
  { name: 'Differentiation', class_level: 'Class 12', section_group: 'Part 2' },
  { name: 'Applications of Derivatives', class_level: 'Class 12', section_group: 'Part 2' },
  { name: 'Indefinite Integration', class_level: 'Class 12', section_group: 'Part 2' },
  { name: 'Definite Integration', class_level: 'Class 12', section_group: 'Part 2' },
  { name: 'Application of Definite Integration', class_level: 'Class 12', section_group: 'Part 2' },
  { name: 'Differential Equations', class_level: 'Class 12', section_group: 'Part 2' },
  { name: 'Probability Distributions', class_level: 'Class 12', section_group: 'Part 2' },
  { name: 'Binomial Distribution', class_level: 'Class 12', section_group: 'Part 2' },
];

const HSC_12_BIOLOGY_CHAPTERS: SeedChapterDef[] = [
  { name: 'Reproduction in Lower and Higher Plants', class_level: 'Class 12' },
  { name: 'Reproduction in Lower and Higher Animals', class_level: 'Class 12' },
  { name: 'Inheritance and Variation', class_level: 'Class 12' },
  { name: 'Molecular Basis of Inheritance', class_level: 'Class 12' },
  { name: 'Origin and Evolution of Life', class_level: 'Class 12' },
  { name: 'Plant Water Relation', class_level: 'Class 12' },
  { name: 'Plant Growth and Mineral Nutrition', class_level: 'Class 12' },
  { name: 'Respiration and Circulation', class_level: 'Class 12' },
  { name: 'Control and Co-ordination', class_level: 'Class 12' },
  { name: 'Human Health and Diseases', class_level: 'Class 12' },
  { name: 'Enhancement of Food Production', class_level: 'Class 12' },
  { name: 'Biotechnology', class_level: 'Class 12' },
  { name: 'Organisms and Populations', class_level: 'Class 12' },
  { name: 'Ecosystems and Energy Flow', class_level: 'Class 12' },
  { name: 'Biodiversity, Conservation and Environmental Issues', class_level: 'Class 12' },
];

const HSC_12_ENGLISH_CHAPTERS: SeedChapterDef[] = [
  // Section 1: Prose (Yuvakbharati)
  { name: "An Astrologer's Day", class_level: 'Class 12', section_group: 'Prose' },
  { name: 'On Saying "Please"', class_level: 'Class 12', section_group: 'Prose' },
  { name: 'The Cop and the Anthem', class_level: 'Class 12', section_group: 'Prose' },
  { name: 'Big Data – Big Insights', class_level: 'Class 12', section_group: 'Prose' },
  { name: 'The New Dress', class_level: 'Class 12', section_group: 'Prose' },
  { name: 'Into the Wild', class_level: 'Class 12', section_group: 'Prose' },
  { name: 'Why We Travel', class_level: 'Class 12', section_group: 'Prose' },
  { name: 'Voyaging Towards Excellence', class_level: 'Class 12', section_group: 'Prose' },
  // Section 2: Poetry (Yuvakbharati)
  { name: 'Song of the Open Road', class_level: 'Class 12', section_group: 'Poetry' },
  { name: 'Indian Weavers', class_level: 'Class 12', section_group: 'Poetry' },
  { name: 'The Inchcape Rock', class_level: 'Class 12', section_group: 'Poetry' },
  { name: 'Have You Earned Your Tomorrow', class_level: 'Class 12', section_group: 'Poetry' },
  { name: 'Father Returning Home', class_level: 'Class 12', section_group: 'Poetry' },
  { name: 'Money', class_level: 'Class 12', section_group: 'Poetry' },
  { name: 'She Walks in Beauty', class_level: 'Class 12', section_group: 'Poetry' },
  { name: 'Small Towns and Rivers', class_level: 'Class 12', section_group: 'Poetry' },
  // Section 3: Writing Skills
  { name: 'Summary Writing', class_level: 'Class 12', section_group: 'Writing Skills' },
  { name: 'Mind-Mapping', class_level: 'Class 12', section_group: 'Writing Skills' },
  { name: 'Note-Making', class_level: 'Class 12', section_group: 'Writing Skills' },
  { name: 'Statement of Purpose (SOP)', class_level: 'Class 12', section_group: 'Writing Skills' },
  { name: 'Drafting a Virtual Message', class_level: 'Class 12', section_group: 'Writing Skills' },
  { name: 'Group Discussion', class_level: 'Class 12', section_group: 'Writing Skills' },
  // Section 4: Genre – Novel
  { name: 'History of Novel', class_level: 'Class 12', section_group: 'Genre – Novel' },
  { name: 'To Sir, with Love', class_level: 'Class 12', section_group: 'Genre – Novel' },
  { name: 'Around the World in Eighty Days', class_level: 'Class 12', section_group: 'Genre – Novel' },
  { name: 'The Sign of Four', class_level: 'Class 12', section_group: 'Genre – Novel' },
];

const NTA_PHYSICS_UNITS: SeedChapterDef[] = [
  { name: 'Physics and Measurement', class_level: 'Class 11', section_group: 'Section A – Theory' },
  { name: 'Kinematics', class_level: 'Class 11', section_group: 'Section A – Theory' },
  { name: 'Laws of Motion', class_level: 'Class 11', section_group: 'Section A – Theory' },
  { name: 'Work, Energy and Power', class_level: 'Class 11', section_group: 'Section A – Theory' },
  { name: 'Rotational Motion', class_level: 'Class 11', section_group: 'Section A – Theory' },
  { name: 'Gravitation', class_level: 'Class 11', section_group: 'Section A – Theory' },
  { name: 'Properties of Solids and Liquids', class_level: 'Class 11', section_group: 'Section A – Theory' },
  { name: 'Thermodynamics', class_level: 'Class 11', section_group: 'Section A – Theory' },
  { name: 'Kinetic Theory of Gases', class_level: 'Class 11', section_group: 'Section A – Theory' },
  { name: 'Oscillations and Waves', class_level: 'Class 11', section_group: 'Section A – Theory' },
  { name: 'Electrostatics', class_level: 'Class 12', section_group: 'Section A – Theory' },
  { name: 'Current Electricity', class_level: 'Class 12', section_group: 'Section A – Theory' },
  { name: 'Magnetic Effects of Current and Magnetism', class_level: 'Class 12', section_group: 'Section A – Theory' },
  { name: 'Electromagnetic Induction and Alternating Currents', class_level: 'Class 12', section_group: 'Section A – Theory' },
  { name: 'Electromagnetic Waves', class_level: 'Class 12', section_group: 'Section A – Theory' },
  { name: 'Optics', class_level: 'Class 12', section_group: 'Section A – Theory' },
  { name: 'Dual Nature of Matter and Radiation', class_level: 'Class 12', section_group: 'Section A – Theory' },
  { name: 'Atoms and Nuclei', class_level: 'Class 12', section_group: 'Section A – Theory' },
  { name: 'Electronic Devices', class_level: 'Class 12', section_group: 'Section A – Theory' },
  { name: 'Experimental Skills', class_level: 'Class 12', section_group: 'Section B – Practical' },
];

const NTA_PHYSICAL_CHEMISTRY: SeedChapterDef[] = [
  { name: 'Some Basic Concepts in Chemistry', class_level: 'Class 11' },
  { name: 'Atomic Structure', class_level: 'Class 11' },
  { name: 'Chemical Bonding and Molecular Structure', class_level: 'Class 11' },
  { name: 'Chemical Thermodynamics', class_level: 'Class 11' },
  { name: 'Solutions', class_level: 'Class 12' },
  { name: 'Equilibrium', class_level: 'Class 11' },
  { name: 'Redox Reactions and Electrochemistry', class_level: 'Class 12' },
  { name: 'Chemical Kinetics', class_level: 'Class 12' },
];

const NTA_ORGANIC_CHEMISTRY: SeedChapterDef[] = [
  { name: 'Purification and Characterisation of Organic Compounds', class_level: 'Class 11' },
  { name: 'Some Basic Principles of Organic Chemistry', class_level: 'Class 11' },
  { name: 'Hydrocarbons', class_level: 'Class 11' },
  { name: 'Organic Compounds Containing Halogens', class_level: 'Class 12' },
  { name: 'Organic Compounds Containing Oxygen', class_level: 'Class 12' },
  { name: 'Organic Compounds Containing Nitrogen', class_level: 'Class 12' },
  { name: 'Biomolecules', class_level: 'Class 12' },
  { name: 'Principles Related to Practical Chemistry', class_level: 'Class 12' },
];

const NTA_INORGANIC_CHEMISTRY: SeedChapterDef[] = [
  { name: 'Classification of Elements and Periodicity in Properties', class_level: 'Class 11' },
  { name: 'p-Block Elements (Groups 13 to 18)', class_level: 'Class 12' },
  { name: 'd- and f-Block Elements', class_level: 'Class 12' },
  { name: 'Coordination Compounds', class_level: 'Class 12' },
];

export const OFFICIAL_SYLLABI: SeedCourseDef[] = [
  {
    code: 'HSC-12',
    academic_year: '2026-27',
    syllabus_note:
      'Latest Maharashtra State Board (Balbharati) Class 12 HSC syllabus. Select your Science stream (PCM, PCB, or PCMB) to view the applicable subjects.',
    subjects: [
      {
        code: 'PHY-12',
        aliasCodes: ['PHY', 'PHY001'],
        name: 'Physics',
        sort_order: 1,
        streams: ['PCM', 'PCB', 'PCMB'],
        chapters: HSC_12_PHYSICS_CHAPTERS,
      },
      {
        code: 'CHE-12',
        aliasCodes: ['CHE', 'CHE002'],
        name: 'Chemistry',
        sort_order: 2,
        streams: ['PCM', 'PCB', 'PCMB'],
        chapters: HSC_12_CHEMISTRY_CHAPTERS,
      },
      {
        code: 'MAT-12',
        aliasCodes: ['MAT', 'MAT003'],
        name: 'Mathematics',
        sort_order: 3,
        streams: ['PCM', 'PCMB'],
        chapters: HSC_12_MATHEMATICS_CHAPTERS,
      },
      {
        code: 'BIO-12',
        aliasCodes: ['BIO', 'BIO004'],
        name: 'Biology',
        sort_order: 4,
        streams: ['PCB', 'PCMB'],
        chapters: HSC_12_BIOLOGY_CHAPTERS,
      },
      {
        code: 'ENG-12',
        aliasCodes: ['ENG'],
        name: 'English',
        sort_order: 5,
        streams: ['PCM', 'PCB', 'PCMB'],
        chapters: HSC_12_ENGLISH_CHAPTERS,
      },
    ],
  },
  {
    code: 'JEE-MAIN',
    academic_year: '2026-27',
    syllabus_note:
      'Official NTA JEE Main (Paper 1 – B.E./B.Tech.) syllabus based on rationalized NCERT Class 11 & 12. Distinct from Maharashtra State Board HSC syllabus (Polymers, Environmental Chemistry & Chemistry in Everyday Life are excluded).',
    subjects: [
      {
        code: 'JEE-PHY',
        aliasCodes: ['PHY'],
        name: 'Physics',
        sort_order: 1,
        streams: [],
        chapters: NTA_PHYSICS_UNITS,
      },
      {
        code: 'JEE-CHE-PHY',
        name: 'Physical Chemistry',
        sort_order: 2,
        streams: [],
        subject_group: 'Chemistry',
        chapters: NTA_PHYSICAL_CHEMISTRY,
      },
      {
        code: 'JEE-CHE-ORG',
        name: 'Organic Chemistry',
        sort_order: 3,
        streams: [],
        subject_group: 'Chemistry',
        chapters: NTA_ORGANIC_CHEMISTRY,
      },
      {
        code: 'JEE-CHE-INO',
        name: 'Inorganic Chemistry',
        sort_order: 4,
        streams: [],
        subject_group: 'Chemistry',
        chapters: NTA_INORGANIC_CHEMISTRY,
      },
      {
        code: 'JEE-MAT',
        aliasCodes: ['MAT'],
        name: 'Mathematics',
        sort_order: 5,
        streams: [],
        chapters: [
          { name: 'Sets, Relations and Functions', class_level: 'Class 11' },
          { name: 'Complex Numbers and Quadratic Equations', class_level: 'Class 11' },
          { name: 'Matrices and Determinants', class_level: 'Class 12' },
          { name: 'Permutations and Combinations', class_level: 'Class 11' },
          { name: 'Binomial Theorem and Its Simple Applications', class_level: 'Class 11' },
          { name: 'Sequence and Series', class_level: 'Class 11' },
          { name: 'Limit, Continuity and Differentiability', class_level: 'Class 12' },
          { name: 'Integral Calculus', class_level: 'Class 12' },
          { name: 'Differential Equations', class_level: 'Class 12' },
          { name: 'Co-ordinate Geometry', class_level: 'Class 11' },
          { name: 'Three Dimensional Geometry', class_level: 'Class 12' },
          { name: 'Vector Algebra', class_level: 'Class 12' },
          { name: 'Statistics and Probability', class_level: 'Class 12' },
          { name: 'Trigonometry', class_level: 'Class 11' },
        ],
      },
    ],
  },
  {
    code: 'MHT-CET',
    academic_year: '2026-27',
    syllabus_note:
      'Official State CET Cell Maharashtra (SCERT) MHT-CET syllabus: ~20% weightage from selected Class 11 chapters and ~80% weightage from the complete Class 12 syllabus. No negative marking.',
    subjects: [
      {
        code: 'PHY001',
        aliasCodes: ['PHY', 'CET-PHY'],
        name: 'Physics',
        sort_order: 1,
        streams: ['PCM', 'PCB'],
        chapters: [
          // Class 11 (20% weightage)
          { name: 'Vectors', class_level: 'Class 11', section_group: 'Class 11 (Selected)' },
          { name: 'Error Analysis', class_level: 'Class 11', section_group: 'Class 11 (Selected)' },
          { name: 'Motion in a Plane', class_level: 'Class 11', section_group: 'Class 11 (Selected)' },
          { name: 'Laws of Motion', class_level: 'Class 11', section_group: 'Class 11 (Selected)' },
          { name: 'Gravitation', class_level: 'Class 11', section_group: 'Class 11 (Selected)' },
          { name: 'Thermal Properties of Matter', class_level: 'Class 11', section_group: 'Class 11 (Selected)' },
          { name: 'Sound', class_level: 'Class 11', section_group: 'Class 11 (Selected)' },
          { name: 'Optics', class_level: 'Class 11', section_group: 'Class 11 (Selected)' },
          { name: 'Electrostatics (Class 11)', class_level: 'Class 11', section_group: 'Class 11 (Selected)' },
          { name: 'Semiconductors', class_level: 'Class 11', section_group: 'Class 11 (Selected)' },
          // Class 12 (80% weightage)
          ...HSC_12_PHYSICS_CHAPTERS.map((c) => ({ ...c, section_group: 'Class 12 (Full Syllabus)' })),
        ],
      },
      {
        code: 'CHE002',
        aliasCodes: ['CHE', 'CET-CHE'],
        name: 'Chemistry',
        sort_order: 2,
        streams: ['PCM', 'PCB'],
        chapters: [
          // Class 11 (20% weightage)
          { name: 'Some Basic Concepts of Chemistry', class_level: 'Class 11', section_group: 'Class 11 (Selected)' },
          { name: 'Structure of Atom', class_level: 'Class 11', section_group: 'Class 11 (Selected)' },
          { name: 'Chemical Bonding', class_level: 'Class 11', section_group: 'Class 11 (Selected)' },
          { name: 'Redox Reactions', class_level: 'Class 11', section_group: 'Class 11 (Selected)' },
          { name: 'Elements of Group 1 and 2', class_level: 'Class 11', section_group: 'Class 11 (Selected)' },
          { name: 'States of Matter (Gaseous and Liquids)', class_level: 'Class 11', section_group: 'Class 11 (Selected)' },
          { name: 'Adsorption and Colloids (Surface Chemistry)', class_level: 'Class 11', section_group: 'Class 11 (Selected)' },
          { name: 'Hydrocarbons', class_level: 'Class 11', section_group: 'Class 11 (Selected)' },
          { name: 'Basic Principles of Organic Chemistry', class_level: 'Class 11', section_group: 'Class 11 (Selected)' },
          { name: 'Chemistry in Everyday Life', class_level: 'Class 11', section_group: 'Class 11 (Selected)' },
          // Class 12 (80% weightage)
          ...HSC_12_CHEMISTRY_CHAPTERS.map((c) => ({ ...c, section_group: 'Class 12 (Full Syllabus)' })),
        ],
      },
      {
        code: 'MAT003',
        aliasCodes: ['MAT', 'CET-MAT'],
        name: 'Mathematics',
        sort_order: 3,
        streams: ['PCM'],
        chapters: [
          // Class 11 (20% weightage)
          { name: 'Trigonometry II', class_level: 'Class 11', section_group: 'Class 11 (Selected)' },
          { name: 'Straight Line', class_level: 'Class 11', section_group: 'Class 11 (Selected)' },
          { name: 'Circle', class_level: 'Class 11', section_group: 'Class 11 (Selected)' },
          { name: 'Probability', class_level: 'Class 11', section_group: 'Class 11 (Selected)' },
          { name: 'Complex Numbers', class_level: 'Class 11', section_group: 'Class 11 (Selected)' },
          { name: 'Permutations and Combinations', class_level: 'Class 11', section_group: 'Class 11 (Selected)' },
          { name: 'Functions', class_level: 'Class 11', section_group: 'Class 11 (Selected)' },
          { name: 'Limits', class_level: 'Class 11', section_group: 'Class 11 (Selected)' },
          { name: 'Continuity', class_level: 'Class 11', section_group: 'Class 11 (Selected)' },
          { name: 'Conic Section', class_level: 'Class 11', section_group: 'Class 11 (Selected)' },
          // Class 12 (80% weightage)
          ...HSC_12_MATHEMATICS_CHAPTERS.map((c) => ({ ...c, section_group: 'Class 12 (Full Syllabus)' })),
        ],
      },
      {
        code: 'BIO004',
        aliasCodes: ['BIO', 'CET-BIO'],
        name: 'Biology',
        sort_order: 4,
        streams: ['PCB'],
        chapters: [
          // Class 11 (20% weightage)
          { name: 'Biomolecules', class_level: 'Class 11', section_group: 'Class 11 (Selected)' },
          { name: 'Respiration and Energy Transfer', class_level: 'Class 11', section_group: 'Class 11 (Selected)' },
          { name: 'Human Nutrition', class_level: 'Class 11', section_group: 'Class 11 (Selected)' },
          { name: 'Excretion and Osmoregulation', class_level: 'Class 11', section_group: 'Class 11 (Selected)' },
          // Class 12 (80% weightage)
          ...HSC_12_BIOLOGY_CHAPTERS.map((c) => ({ ...c, section_group: 'Class 12 (Full Syllabus)' })),
        ],
      },
    ],
  },
  {
    code: 'NEET',
    academic_year: '2026-27',
    syllabus_note:
      'Official NMC / NTA NEET-UG syllabus aligned with rationalized NCERT Class 11 & 12 textbooks (20 Physics units, 20 Chemistry units, and 10 Biology units split into Botany & Zoology).',
    subjects: [
      {
        code: 'NEET-PHY',
        aliasCodes: ['PHY'],
        name: 'Physics',
        sort_order: 1,
        streams: [],
        chapters: NTA_PHYSICS_UNITS,
      },
      {
        code: 'NEET-CHE-PHY',
        name: 'Physical Chemistry',
        sort_order: 2,
        streams: [],
        subject_group: 'Chemistry',
        chapters: NTA_PHYSICAL_CHEMISTRY,
      },
      {
        code: 'NEET-CHE-ORG',
        name: 'Organic Chemistry',
        sort_order: 3,
        streams: [],
        subject_group: 'Chemistry',
        chapters: NTA_ORGANIC_CHEMISTRY,
      },
      {
        code: 'NEET-CHE-INO',
        name: 'Inorganic Chemistry',
        sort_order: 4,
        streams: [],
        subject_group: 'Chemistry',
        chapters: NTA_INORGANIC_CHEMISTRY,
      },
      {
        code: 'NEET-BOT',
        name: 'Botany',
        sort_order: 5,
        streams: [],
        subject_group: 'Biology',
        chapters: [
          { name: 'The Living World', class_level: 'Class 11', section_group: 'Diversity in Living World' },
          { name: 'Biological Classification', class_level: 'Class 11', section_group: 'Diversity in Living World' },
          { name: 'Plant Kingdom', class_level: 'Class 11', section_group: 'Diversity in Living World' },
          { name: 'Morphology of Flowering Plants', class_level: 'Class 11', section_group: 'Structural Organisation in Plants' },
          { name: 'Anatomy of Flowering Plants', class_level: 'Class 11', section_group: 'Structural Organisation in Plants' },
          { name: 'Cell: The Unit of Life', class_level: 'Class 11', section_group: 'Cell Structure and Function' },
          { name: 'Cell Cycle and Cell Division', class_level: 'Class 11', section_group: 'Cell Structure and Function' },
          { name: 'Photosynthesis in Higher Plants', class_level: 'Class 11', section_group: 'Plant Physiology' },
          { name: 'Respiration in Plants', class_level: 'Class 11', section_group: 'Plant Physiology' },
          { name: 'Plant Growth and Development', class_level: 'Class 11', section_group: 'Plant Physiology' },
          { name: 'Sexual Reproduction in Flowering Plants', class_level: 'Class 12', section_group: 'Reproduction' },
          { name: 'Principles of Inheritance and Variation', class_level: 'Class 12', section_group: 'Genetics and Evolution' },
          { name: 'Molecular Basis of Inheritance', class_level: 'Class 12', section_group: 'Genetics and Evolution' },
          { name: 'Microbes in Human Welfare', class_level: 'Class 12', section_group: 'Biology and Human Welfare' },
          { name: 'Organisms and Populations', class_level: 'Class 12', section_group: 'Ecology and Environment' },
          { name: 'Ecosystem', class_level: 'Class 12', section_group: 'Ecology and Environment' },
          { name: 'Biodiversity and Conservation', class_level: 'Class 12', section_group: 'Ecology and Environment' },
        ],
      },
      {
        code: 'NEET-ZOO',
        name: 'Zoology',
        sort_order: 6,
        streams: [],
        subject_group: 'Biology',
        chapters: [
          { name: 'Animal Kingdom', class_level: 'Class 11', section_group: 'Diversity in Living World' },
          { name: 'Structural Organisation in Animals', class_level: 'Class 11', section_group: 'Structural Organisation in Animals' },
          { name: 'Biomolecules', class_level: 'Class 11', section_group: 'Cell Structure and Function' },
          { name: 'Breathing and Exchange of Gases', class_level: 'Class 11', section_group: 'Human Physiology' },
          { name: 'Body Fluids and Circulation', class_level: 'Class 11', section_group: 'Human Physiology' },
          { name: 'Excretory Products and their Elimination', class_level: 'Class 11', section_group: 'Human Physiology' },
          { name: 'Locomotion and Movement', class_level: 'Class 11', section_group: 'Human Physiology' },
          { name: 'Neural Control and Coordination', class_level: 'Class 11', section_group: 'Human Physiology' },
          { name: 'Chemical Coordination and Integration', class_level: 'Class 11', section_group: 'Human Physiology' },
          { name: 'Human Reproduction', class_level: 'Class 12', section_group: 'Reproduction' },
          { name: 'Reproductive Health', class_level: 'Class 12', section_group: 'Reproduction' },
          { name: 'Evolution', class_level: 'Class 12', section_group: 'Genetics and Evolution' },
          { name: 'Human Health and Disease', class_level: 'Class 12', section_group: 'Biology and Human Welfare' },
          { name: 'Biotechnology: Principles and Processes', class_level: 'Class 12', section_group: 'Biotechnology and its Applications' },
          { name: 'Biotechnology and its Applications', class_level: 'Class 12', section_group: 'Biotechnology and its Applications' },
        ],
      },
    ],
  },
];

let schemaBootstrapped = false;

export async function ensureSyllabusSchema(pool: Pool): Promise<void> {
  if (schemaBootstrapped) return;
  await pool.query(`ALTER TABLE public.courses ADD COLUMN IF NOT EXISTS academic_year text`);
  await pool.query(`ALTER TABLE public.courses ADD COLUMN IF NOT EXISTS syllabus_note text`);
  await pool.query(`ALTER TABLE public.subjects ADD COLUMN IF NOT EXISTS streams text[] NOT NULL DEFAULT '{}'::text[]`);
  await pool.query(`ALTER TABLE public.subjects ADD COLUMN IF NOT EXISTS subject_group text`);
  await pool.query(`ALTER TABLE public.chapters ADD COLUMN IF NOT EXISTS class_level text`);
  await pool.query(`ALTER TABLE public.chapters ADD COLUMN IF NOT EXISTS section_group text`);
  await pool.query(`ALTER TABLE public.batches ADD COLUMN IF NOT EXISTS stream text`);
  await pool.query(`ALTER TABLE public.batches ADD COLUMN IF NOT EXISTS start_date date`);
  await pool.query(`ALTER TABLE public.batches ADD COLUMN IF NOT EXISTS faculty_name text`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS public.course_syllabus_pdfs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      course_id uuid NOT NULL REFERENCES public.courses(id) ON DELETE CASCADE,
      title text NOT NULL,
      academic_year text,
      original_filename text NOT NULL,
      mime_type text NOT NULL DEFAULT 'application/pdf',
      size_bytes integer NOT NULL DEFAULT 0,
      file_bytes bytea NOT NULL,
      uploaded_by uuid,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await pool.query(
    `CREATE INDEX IF NOT EXISTS idx_course_syllabus_pdfs_course ON public.course_syllabus_pdfs (course_id, created_at DESC)`
  );
  schemaBootstrapped = true;
}

/**
 * Idempotently updates HSC-12 fee from ₹24,000 -> ₹30,000 (leaving all other fees intact)
 * and ensures all 4 courses have their official subjects and chapters.
 * Never deletes existing subjects/batches/chapters or breaks foreign keys.
 */
export async function syncOfficialSyllabi(
  pool: Pool,
  options: { onlyIfNoChapters?: boolean } = {}
): Promise<{ feeUpdated: boolean; subjectsUpserted: number; chaptersInserted: number }> {
  await ensureSyllabusSchema(pool);

  // 1. Update ONLY Maharashtra HSC Class 12 fee from 24000 -> 30000
  const feeRes = await pool.query(
    `UPDATE public.courses
     SET default_fee = 30000, updated_at = now()
     WHERE upper(code) = 'HSC-12' AND coalesce(default_fee, 0) = 24000
     RETURNING id`
  );
  const feeUpdated = (feeRes.rowCount ?? 0) > 0;

  if (options.onlyIfNoChapters) {
    const cntRes = await pool.query('SELECT count(*)::int AS cnt FROM public.chapters');
    if ((cntRes.rows[0]?.cnt ?? 0) > 0) {
      return { feeUpdated, subjectsUpserted: 0, chaptersInserted: 0 };
    }
  }

  let subjectsUpserted = 0;
  let chaptersInserted = 0;

  for (const crsDef of OFFICIAL_SYLLABI) {
    const crsRes = await pool.query(
      'SELECT id, academic_year, syllabus_note FROM public.courses WHERE upper(code) = upper($1) LIMIT 1',
      [crsDef.code]
    );
    const course = crsRes.rows[0];
    if (!course) continue;

    // Set syllabus_note and academic_year if missing
    await pool.query(
      `UPDATE public.courses
       SET syllabus_note = coalesce(nullif(syllabus_note, ''), $1),
           academic_year = coalesce(nullif(academic_year, ''), $2),
           updated_at = now()
       WHERE id = $3`,
      [crsDef.syllabus_note, crsDef.academic_year, course.id]
    );

    const existingSubsRes = await pool.query(
      'SELECT id, code, name, sort_order, streams, subject_group FROM public.subjects WHERE course_id = $1',
      [course.id]
    );
    const existingSubs = existingSubsRes.rows;

    for (const subDef of crsDef.subjects) {
      const candidateCodes = [subDef.code, ...(subDef.aliasCodes || [])].map((c) => c.toUpperCase());
      let matched = existingSubs.find(
        (s) => candidateCodes.includes(String(s.code || '').toUpperCase())
      );
      if (!matched) {
        matched = existingSubs.find(
          (s) => String(s.name || '').trim().toLowerCase() === subDef.name.toLowerCase()
        );
      }

      let subjectId: string;
      if (matched) {
        subjectId = matched.id;
        // Preserve existing subject code/id, normalize display name, sort_order, streams, group
        await pool.query(
          `UPDATE public.subjects
           SET name = $1,
               sort_order = $2,
               streams = $3::text[],
               subject_group = $4,
               is_active = true
           WHERE id = $5`,
          [subDef.name, subDef.sort_order, subDef.streams, subDef.subject_group ?? null, subjectId]
        );
      } else {
        const ins = await pool.query(
          `INSERT INTO public.subjects (course_id, code, name, sort_order, streams, subject_group, is_active)
           VALUES ($1, $2, $3, $4, $5::text[], $6, true)
           RETURNING id`,
          [course.id, subDef.code, subDef.name, subDef.sort_order, subDef.streams, subDef.subject_group ?? null]
        );
        subjectId = ins.rows[0].id;
      }
      subjectsUpserted++;

      // Only seed chapters for this subject if it has no chapters yet
      const chCntRes = await pool.query(
        'SELECT count(*)::int AS cnt FROM public.chapters WHERE subject_id = $1',
        [subjectId]
      );
      if ((chCntRes.rows[0]?.cnt ?? 0) === 0) {
        for (let i = 0; i < subDef.chapters.length; i++) {
          const ch = subDef.chapters[i];
          await pool.query(
            `INSERT INTO public.chapters (subject_id, chapter_number, name, class_level, section_group)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (subject_id, chapter_number) DO NOTHING`,
            [subjectId, i + 1, ch.name, ch.class_level ?? null, ch.section_group ?? null]
          );
          chaptersInserted++;
        }
      }
    }
  }

  return { feeUpdated, subjectsUpserted, chaptersInserted };
}
