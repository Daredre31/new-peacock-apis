export type ComponentType = 'CA' | 'EXAM';
/** The most score components one structure can have, active or not. */
export const MAX_COMPONENTS = 12;

/** `type`, `order` and `enabled` are optional so a structure saved before versions existed keeps working. */
export interface AssessmentComponent { key: string; name: string; max: number; type?: ComponentType; order?: number; enabled?: boolean }
export interface GradeBand { grade: string; min: number; remark: string }
/**
 * `components` holds the components that are in use (enabled, in display order), because that is what score entry,
 * totals and report cards work from. The version the structure came from travels with it, so a result can say which rules it was graded by.
 */
export interface AssessmentConfig {
  components: AssessmentComponent[]; bands: GradeBand[];
  versionId?: string; version?: number; caTotal?: number; examTotal?: number;
}

/** Used until the school saves its own. Two continuous assessments and an exam, out of 100. */
export const DEFAULT_ASSESSMENT: AssessmentConfig = {
  components: [
    { key: 'CA1', name: 'First CA', max: 20, type: 'CA', order: 1, enabled: true },
    { key: 'CA2', name: 'Second CA', max: 20, type: 'CA', order: 2, enabled: true },
    { key: 'EXAM', name: 'Exam', max: 60, type: 'EXAM', order: 3, enabled: true },
  ],
  bands: [
    { grade: 'A', min: 70, remark: 'Excellent' },
    { grade: 'B', min: 60, remark: 'Very good' },
    { grade: 'C', min: 50, remark: 'Good' },
    { grade: 'D', min: 45, remark: 'Fair' },
    { grade: 'E', min: 40, remark: 'Pass' },
    { grade: 'F', min: 0, remark: 'Fail' },
  ],
};

/** A structure saved before components had a type: the one that looks like an exam is the exam, everything else is continuous assessment. */
export const typeOf = (c: AssessmentComponent): ComponentType => c.type ?? (/exam/i.test(`${c.key} ${c.name}`) ? 'EXAM' : 'CA');
export const isEnabled = (c: AssessmentComponent): boolean => c.enabled !== false;

/** Every component with its type, order and enabled flag filled in, in display order. */
export function normalizeComponents(components: readonly AssessmentComponent[]): Required<AssessmentComponent>[] {
  return components
    .map((c, i) => ({ key: c.key, name: c.name, max: c.max, type: typeOf(c), order: c.order ?? i + 1, enabled: isEnabled(c) }))
    .sort((a, b) => a.order - b.order);
}

/** The components in use, in display order. */
export const activeComponents = (components: readonly AssessmentComponent[]): Required<AssessmentComponent>[] => normalizeComponents(components).filter((c) => c.enabled);

const sumOf = (components: readonly AssessmentComponent[], type: ComponentType): number =>
  components.filter((c) => isEnabled(c) && typeOf(c) === type).reduce((sum, c) => sum + c.max, 0);
export const caTotalOf = (components: readonly AssessmentComponent[]): number => sumOf(components, 'CA');
export const examTotalOf = (components: readonly AssessmentComponent[]): number => sumOf(components, 'EXAM');

/** Everything wrong with a structure. A structure with any issue cannot be activated. */
export function assessmentIssues(config: { components: readonly AssessmentComponent[]; bands: readonly GradeBand[]; caTotal?: number | undefined; examTotal?: number | undefined }): { field: string; issue: string }[] {
  const issues: { field: string; issue: string }[] = [];

  if (config.components.length > MAX_COMPONENTS) issues.push({ field: 'components', issue: `At most ${MAX_COMPONENTS} components` });
  const keys = new Set<string>();
  const orders = new Set<number>();
  config.components.forEach((c, i) => {
    if (keys.has(c.key)) issues.push({ field: `components.${i}.key`, issue: 'Duplicate key' });
    keys.add(c.key);
    if (c.name.trim().length < 2) issues.push({ field: `components.${i}.name`, issue: 'Every component needs a name' });
    if (!Number.isInteger(c.max) || c.max <= 0) issues.push({ field: `components.${i}.max`, issue: 'The maximum score must be a whole number above zero' });
    if (c.order !== undefined) {
      if (orders.has(c.order)) issues.push({ field: `components.${i}.order`, issue: 'Two components have the same position' });
      orders.add(c.order);
    }
  });

  const active = config.components.filter(isEnabled);
  if (active.length === 0) issues.push({ field: 'components', issue: 'At least one component must be enabled' });
  const total = active.reduce((sum, c) => sum + c.max, 0);
  if (total !== 100) issues.push({ field: 'components', issue: `Maximum scores of the enabled components must add up to 100 (they add up to ${total})` });
  if (config.caTotal !== undefined && config.caTotal !== caTotalOf(config.components)) {
    issues.push({ field: 'caTotal', issue: `Continuous assessment components add up to ${caTotalOf(config.components)}, not ${config.caTotal}` });
  }
  if (config.examTotal !== undefined && config.examTotal !== examTotalOf(config.components)) {
    issues.push({ field: 'examTotal', issue: `Exam components add up to ${examTotalOf(config.components)}, not ${config.examTotal}` });
  }

  const grades = new Set<string>();
  const mins = new Set<number>();
  config.bands.forEach((b, i) => {
    if (grades.has(b.grade)) issues.push({ field: `bands.${i}.grade`, issue: 'Duplicate grade' });
    if (mins.has(b.min)) issues.push({ field: `bands.${i}.min`, issue: 'Duplicate starting mark' });
    grades.add(b.grade);
    mins.add(b.min);
  });
  if (!mins.has(0)) issues.push({ field: 'bands', issue: 'One band must start at 0, so every mark has a grade' });
  return issues;
}

/** The band a total falls in: the highest band whose starting mark it reaches. */
export function gradeFor(total: number, bands: readonly GradeBand[]): GradeBand {
  const sorted = [...bands].sort((a, b) => b.min - a.min);
  return sorted.find((band) => total >= band.min) ?? { grade: '', min: 0, remark: '' };
}
