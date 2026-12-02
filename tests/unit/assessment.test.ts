import { describe, expect, it } from 'vitest';
import { configOf, pickVersion } from '../../src/modules/assessment/assessment.service';
import type { VersionRecord } from '../../src/modules/assessment/assessment.repository';
import { splitOf, totalOf } from '../../src/modules/results/results.engine';
import {
  DEFAULT_ASSESSMENT, activeComponents, assessmentIssues, gradeFor, normalizeComponents, type AssessmentComponent,
} from '../../src/modules/settings/assessment';

const c = (key: string, max: number, type: 'CA' | 'EXAM', order: number, enabled = true): AssessmentComponent => ({ key, name: `Name ${key}`, max, type, order, enabled });
const issuesOf = (components: AssessmentComponent[], extra: { caTotal?: number; examTotal?: number } = {}) =>
  assessmentIssues({ components, bands: DEFAULT_ASSESSMENT.bands, ...extra });

const version = (over: Partial<VersionRecord> & { number: number }): VersionRecord => ({
  id: `v${over.number}`, name: `Version ${over.number}`, status: 'ACTIVE', components: normalizeComponents(DEFAULT_ASSESSMENT.components), bands: DEFAULT_ASSESSMENT.bands,
  caTotal: 40, examTotal: 60, classIds: [], effectiveTermId: null, effectiveFrom: null, notes: null, activatedAt: null, ...over,
});

describe('assessment structures', () => {
  it('accepts the default CA1, CA2, Exam structure', () => {
    expect(issuesOf(DEFAULT_ASSESSMENT.components)).toEqual([]);
  });

  it('accepts a structure with more continuous assessments, with no code change', () => {
    const four = [c('CA1', 10, 'CA', 1), c('CA2', 10, 'CA', 2), c('CA3', 10, 'CA', 3), c('CA4', 10, 'CA', 4), c('EXAM', 60, 'EXAM', 5)];
    expect(issuesOf(four, { caTotal: 40, examTotal: 60 })).toEqual([]);
    const named = [c('ASSIGN', 10, 'CA', 1), c('TEST1', 10, 'CA', 2), c('TEST2', 10, 'CA', 3), c('PRACT', 10, 'CA', 4), c('EXAM', 60, 'EXAM', 5)];
    expect(issuesOf(named)).toEqual([]);
  });

  it('rejects a structure whose enabled maximums do not add up to 100', () => {
    expect(issuesOf([c('CA1', 20, 'CA', 1), c('EXAM', 60, 'EXAM', 2)]).map((i) => i.field)).toContain('components');
  });

  it('does not count a disabled component towards the 100', () => {
    const withDisabled = [c('CA1', 20, 'CA', 1), c('CA2', 20, 'CA', 2, false), c('CA3', 20, 'CA', 3), c('EXAM', 60, 'EXAM', 4)];
    expect(issuesOf(withDisabled)).toEqual([]);
  });

  it('rejects duplicate keys, a repeated position, a zero maximum and an empty name', () => {
    const bad = [c('CA1', 40, 'CA', 1), { ...c('CA1', 0, 'CA', 1), name: ' ' }, c('EXAM', 60, 'EXAM', 2)];
    const fields = issuesOf(bad).map((i) => i.field);
    expect(fields).toEqual(expect.arrayContaining(['components.1.key', 'components.1.order', 'components.1.max', 'components.1.name']));
  });

  it('rejects CA and exam allocations that do not match the components', () => {
    const fields = issuesOf(DEFAULT_ASSESSMENT.components, { caTotal: 30, examTotal: 70 }).map((i) => i.field);
    expect(fields).toEqual(expect.arrayContaining(['caTotal', 'examTotal']));
  });

  it('rejects a structure with no enabled component', () => {
    expect(issuesOf([c('CA1', 100, 'CA', 1, false)]).map((i) => i.field)).toContain('components');
  });

  it('works out the type of a structure saved before types existed', () => {
    const legacy = normalizeComponents([{ key: 'CA1', name: 'First CA', max: 20 }, { key: 'EXAM', name: 'Exam', max: 80 }]);
    expect(legacy.map((x) => x.type)).toEqual(['CA', 'EXAM']);
    expect(legacy.map((x) => x.order)).toEqual([1, 2]);
  });

  it('keeps only enabled components, in display order', () => {
    const list = activeComponents([c('EXAM', 60, 'EXAM', 3), c('CA2', 20, 'CA', 2, false), c('CA1', 40, 'CA', 1)]);
    expect(list.map((x) => x.key)).toEqual(['CA1', 'EXAM']);
  });
});

describe('score calculation', () => {
  const config = { components: [c('CA1', 15, 'CA', 1), c('CA2', 15, 'CA', 2), c('CA3', 10, 'CA', 3), c('EXAM', 60, 'EXAM', 4)], bands: DEFAULT_ASSESSMENT.bands };

  it('adds every component: 13 + 12 + 9 + 54 = 88, grade A', () => {
    const scores = { CA1: 13, CA2: 12, CA3: 9, EXAM: 54 };
    expect(totalOf(scores, config)).toEqual({ total: 88, complete: true });
    expect(splitOf(scores, config)).toEqual({ ca: 34, exam: 54 });
    expect(gradeFor(88, config.bands)).toMatchObject({ grade: 'A', remark: 'Excellent' });
  });

  it('is incomplete until every active component has a score', () => {
    expect(totalOf({ CA1: 13, CA2: 12, CA3: null, EXAM: 54 }, config)).toEqual({ total: 79, complete: false });
  });

  it('ignores a component the structure does not use', () => {
    const noCa3 = { components: activeComponents([c('CA1', 40, 'CA', 1), c('CA3', 0 + 1, 'CA', 2, false), c('EXAM', 60, 'EXAM', 3)]), bands: config.bands };
    expect(totalOf({ CA1: 30, CA3: 1, EXAM: 50 }, noCa3).total).toBe(80);
  });

  it('grades at the band edges from the configured scale, not a fixed one', () => {
    expect(gradeFor(70, DEFAULT_ASSESSMENT.bands).grade).toBe('A');
    expect(gradeFor(69.9, DEFAULT_ASSESSMENT.bands).grade).toBe('B');
    expect(gradeFor(39, DEFAULT_ASSESSMENT.bands).grade).toBe('F');
    expect(gradeFor(75, [{ grade: 'P', min: 50, remark: 'Pass' }, { grade: 'X', min: 0, remark: 'Not yet' }]).grade).toBe('P');
  });
});

describe('which version applies', () => {
  const term1 = new Date('2026-09-14');
  const term2 = new Date('2027-01-11');
  const term3 = new Date('2027-04-26');
  const v1 = version({ number: 1 });
  const v2 = version({ number: 2, effectiveFrom: term2 });

  it('keeps the original structure for terms before a new one starts', () => {
    expect(pickVersion([v1, v2], null, term1)?.number).toBe(1);
  });

  it('uses the new structure from its first term on', () => {
    expect(pickVersion([v1, v2], null, term2)?.number).toBe(2);
    expect(pickVersion([v1, v2], null, term3)?.number).toBe(2);
  });

  it('gives a class its own structure without touching other classes', () => {
    const jss1Only = version({ number: 3, effectiveFrom: term2, classIds: ['jss1'] });
    expect(pickVersion([v1, v2, jss1Only], 'jss1', term2)?.number).toBe(3);
    expect(pickVersion([v1, v2, jss1Only], 'jss2', term2)?.number).toBe(2);
    expect(pickVersion([v1, v2, jss1Only], null, term2)?.number).toBe(2);
  });

  it('never picks a draft', () => {
    expect(pickVersion([v1, version({ number: 2, status: 'DRAFT', effectiveFrom: term2 })], null, term3)?.number).toBe(1);
  });

  it('describes the structure with only the components in use', () => {
    const v = version({ number: 4, components: normalizeComponents([c('CA1', 40, 'CA', 1), c('CA2', 0 + 1, 'CA', 2, false), c('EXAM', 60, 'EXAM', 3)]) });
    const cfg = configOf(v);
    expect(cfg.components.map((x) => x.key)).toEqual(['CA1', 'EXAM']);
    expect(cfg).toMatchObject({ versionId: 'v4', version: 4, caTotal: 40, examTotal: 60 });
  });
});
