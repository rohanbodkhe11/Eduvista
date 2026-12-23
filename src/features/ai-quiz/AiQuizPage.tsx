import React from 'react';
import type { Batch, Chapter, Course, Institute, Subject } from '../../types/erp';
import { ExamsTestsHub } from '../exams-tests/ExamsTestsHub';

interface AiQuizPageProps {
  institutes?: Institute[];
  courses: Course[];
  subjects: Subject[];
  chapters: Chapter[];
  batches?: Batch[];
  onNotify: (msg: string) => void;
}

/**
 * Replaces the legacy AI Quiz Generator screen with the unified
 * Exams & Tests Management System backed by the Central Question Bank.
 */
export function AiQuizPage({
  institutes = [],
  courses,
  subjects,
  chapters,
  batches = [],
  onNotify,
}: AiQuizPageProps) {
  return (
    <ExamsTestsHub
      institutes={institutes}
      courses={courses}
      subjects={subjects}
      chapters={chapters}
      batches={batches}
      onNotify={onNotify}
    />
  );
}
