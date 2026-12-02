import { describe, expect, it } from 'vitest';
import { createExamService } from '../../src/modules/cbt/exam.service';

const config = {
  components: [
    { key: 'CA1', name: 'First CA', max: 20, type: 'CA', order: 1, enabled: true },
    { key: 'CA2', name: 'Second CA', max: 20, type: 'CA', order: 2, enabled: true },
    { key: 'EXAM', name: 'Exam', max: 60, type: 'EXAM', order: 3, enabled: true },
  ],
  bands: [{ grade: 'A', min: 70, remark: 'Excellent' }, { grade: 'F', min: 0, remark: 'Fail' }],
  versionId: 'v1', version: 1,
};

interface Doc { id: string; studentId: string; classArmId: string; subjectId: string; termId: string; components: Record<string, number | null>; total: number; grade: null; remark: null; status: string; locked: boolean; rev: number; configVersionId: string | null; autoFed: Record<string, { examId: string; value: number }> }

function setup(opts: { type?: 'TERM_EXAM' | 'CLASS_TEST'; scoreComponent?: string | null; docs?: Partial<Doc>[]; score?: number; maxScore?: number; inArm?: boolean } = {}) {
  const exam = {
    id: 'exam1', title: 'Exam', status: 'PUBLISHED', type: opts.type ?? 'TERM_EXAM', teacherId: 'teacher1', subjectId: 'sub1', termId: 'term1', sessionId: 'sess1',
    classArmId: ['arm1'], classArmIds: ['arm1'], maxScore: 40, settings: { scoreComponent: opts.scoreComponent ?? null },
  };
  const docs: Doc[] = (opts.docs ?? []).map((d, i) => ({
    id: `d${i}`, studentId: 's1', classArmId: 'arm1', subjectId: 'sub1', termId: 'term1', components: {}, total: 0, grade: null, remark: null,
    status: 'DRAFT', locked: false, rev: 1, configVersionId: 'v1', autoFed: {}, ...d,
  }));
  const writes: { studentId: string; components: Record<string, number | null>; total: number; autoFed?: Record<string, { examId: string; value: number }> }[] = [];
  const attempt = { id: 'att1', examId: 'exam1', studentId: 's1', status: 'SUBMITTED', graded: true, score: opts.score ?? 30, maxScore: opts.maxScore ?? 40 };

  const service = createExamService({
    exams: { findById: async () => exam } as never,
    attempts: { findById: async () => attempt, allForExam: async () => [attempt], countForExam: async () => 1 } as never,
    enrolments: { studentIdsInArms: async () => ['s1'], forStudents: async () => new Map(opts.inArm === false ? [] : [['s1', { classArmId: 'arm1' }]]) } as never,
    assessment: { forArmTerm: async () => config } as never,
    scores: {
      forGrid: async () => docs,
      saveMany: async (w: typeof writes) => {
        for (const row of w) {
          writes.push(row);
          const doc = docs.find((d) => d.studentId === row.studentId);
          if (doc) { doc.components = row.components; doc.total = row.total; if (row.autoFed) doc.autoFed = row.autoFed; }
          else docs.push({ id: 'new', studentId: row.studentId, classArmId: 'arm1', subjectId: 'sub1', termId: 'term1', components: row.components, total: row.total, grade: null, remark: null, status: 'DRAFT', locked: false, rev: 1, configVersionId: 'v1', autoFed: row.autoFed ?? {} });
        }
      },
    } as never,
    questions: {} as never, sessions: {} as never, structure: {} as never, assignments: {} as never, staff: {} as never, users: {} as never,
    notifier: { notify: async () => undefined } as never, paper: {} as never, finalizeOverdueFor: async () => 0, audit: { record: async () => undefined } as never,
  });
  return { service, writes, docs };
}

describe('exam score goes to the score sheet when a student finishes', () => {
  it('scales a term exam score into the exam component: 30 out of 40 is 45 out of 60', async () => {
    const { service, writes } = setup();
    await service.recordAttempt('att1');
    expect(writes).toHaveLength(1);
    expect(writes[0]?.components.EXAM).toBe(45);
    expect(writes[0]?.autoFed).toEqual({ EXAM: { examId: 'exam1', value: 45 } });
  });

  it('adds the exam to the continuous assessment already entered, so the total is worked out together', async () => {
    const { service, writes } = setup({ docs: [{ components: { CA1: 15, CA2: 18, EXAM: null }, total: 33 }] });
    await service.recordAttempt('att1');
    expect(writes[0]?.components).toMatchObject({ CA1: 15, CA2: 18, EXAM: 45 });
    expect(writes[0]?.total).toBe(78);
  });

  it('does nothing for a class test with no component chosen, and fills the chosen one when there is', async () => {
    const none = setup({ type: 'CLASS_TEST' });
    await none.service.recordAttempt('att1');
    expect(none.writes).toHaveLength(0);

    const chosen = setup({ type: 'CLASS_TEST', scoreComponent: 'CA1' });
    await chosen.service.recordAttempt('att1');
    expect(chosen.writes[0]?.components.CA1).toBe(15);
  });

  it('records nothing for a student who is not in the exam classes', async () => {
    const { service, writes } = setup({ inArm: false });
    await service.recordAttempt('att1');
    expect(writes).toHaveLength(0);
  });
});

describe('a teacher can adjust the mark', () => {
  it('leaves a value the teacher changed after the exam filled it', async () => {
    const { service, writes } = setup({ docs: [{ components: { EXAM: 50 }, autoFed: { EXAM: { examId: 'exam1', value: 45 } } }] });
    await service.recordAttempt('att1');
    expect(writes).toHaveLength(0);
  });

  it('leaves a value the teacher cleared, and one the teacher typed before the exam finished', async () => {
    const cleared = setup({ docs: [{ components: { EXAM: null }, autoFed: { EXAM: { examId: 'exam1', value: 45 } } }] });
    await cleared.service.recordAttempt('att1');
    expect(cleared.writes).toHaveLength(0);

    const typed = setup({ docs: [{ components: { EXAM: 40 } }] });
    await typed.service.recordAttempt('att1');
    expect(typed.writes).toHaveLength(0);
  });

  it('updates a value an exam filled and nobody touched, as a retake would', async () => {
    const { service, writes } = setup({ score: 40, docs: [{ components: { EXAM: 45 }, autoFed: { EXAM: { examId: 'exam1', value: 45 } } }] });
    await service.recordAttempt('att1');
    expect(writes[0]?.components.EXAM).toBe(60);
  });

  it('does not write again when nothing changed', async () => {
    const { service, writes } = setup({ docs: [{ components: { EXAM: 45 }, autoFed: { EXAM: { examId: 'exam1', value: 45 } } }] });
    await service.recordAttempt('att1');
    expect(writes).toHaveLength(0);
  });

  it('never changes a sheet the teacher has submitted', async () => {
    const { service, writes } = setup({ docs: [{ status: 'SUBMITTED', components: { CA1: 10, CA2: 10, EXAM: null } }] });
    await service.recordAttempt('att1');
    expect(writes).toHaveLength(0);
  });
});
