import { AppError } from '../../common/errors/AppError';
import { isDuplicateKeyError } from '../../common/utils/mongoErrors';
import { sanitizeText } from '../../common/utils/text';
import type { sessionRepository, TermRecord } from '../academics/session.repository';
import type { structureRepository } from '../academics/structure.repository';
import { recordSafely, type AuditPort } from '../audit/audit.port';
import { totalOf } from '../results/results.engine';
import type { scoreRepository, ScoreRecord } from '../results/score.repository';
import {
  DEFAULT_ASSESSMENT, activeComponents, assessmentIssues, caTotalOf, examTotalOf, normalizeComponents,
  type AssessmentComponent, type AssessmentConfig, type GradeBand,
} from '../settings/assessment';
import { VERSION_STATUS, type assessmentRepository, type VersionContent, type VersionRecord } from './assessment.repository';

interface Actor { id: string }
interface Context { ip: string; requestId: string }
export interface VersionInput {
  name?: string | undefined; components?: AssessmentComponent[] | undefined; bands?: GradeBand[] | undefined;
  classIds?: string[] | undefined; caTotal?: number | undefined; examTotal?: number | undefined; notes?: string | null | undefined;
}

/**
 * The version that applies to a class in a term: among the active versions that have started by then and cover the class,
 * the one that started latest. On the same start, a version for specific classes beats a whole-school one, then the higher number wins.
 */
export function pickVersion(versions: readonly VersionRecord[], classId: string | null, at: Date): VersionRecord | null {
  const applicable = versions.filter((v) =>
    v.status === VERSION_STATUS.ACTIVE && (v.effectiveFrom === null || v.effectiveFrom.getTime() <= at.getTime())
    && (v.classIds.length === 0 || (classId !== null && v.classIds.includes(classId))));
  applicable.sort((a, b) =>
    (b.effectiveFrom?.getTime() ?? 0) - (a.effectiveFrom?.getTime() ?? 0)
    || Number(b.classIds.length > 0) - Number(a.classIds.length > 0)
    || b.number - a.number);
  return applicable[0] ?? null;
}

/** What score entry, totals and report cards work from: the components in use, in order, and the bands. */
export const configOf = (v: VersionRecord): AssessmentConfig => ({
  components: activeComponents(v.components), bands: v.bands, versionId: v.id, version: v.number,
  caTotal: caTotalOf(v.components), examTotal: examTotalOf(v.components),
});

const fail = (field: string, issue: string): AppError => new AppError('VALIDATION_ERROR', { details: [{ field, issue }] });

export function createAssessmentService(deps: {
  repo: typeof assessmentRepository;
  /** The structure saved in the settings document before versions existed. It becomes version 1. */
  legacy: { getAssessment(): Promise<AssessmentConfig | null> };
  sessions: Pick<typeof sessionRepository, 'findTerm'>;
  structure: Pick<typeof structureRepository, 'findArm' | 'classesByIds'>;
  scores: Pick<typeof scoreRepository, 'forArmTerm' | 'anyExists' | 'saveMany'>;
  audit: AuditPort;
}) {
  const { repo, legacy, sessions, structure, scores, audit } = deps;

  const log = (action: string, actor: Actor, c: Context, entityId: string, extra: { metadata?: Record<string, unknown>; before?: Record<string, unknown> | null; after?: Record<string, unknown> | null }) =>
    recordSafely(audit, { action, actorId: actor.id, entityType: 'assessmentVersion', entityId, ip: c.ip, requestId: c.requestId, ...extra });

  /** Version 1: the structure the school was already using, made the first time anything needs it. */
  async function base(): Promise<VersionRecord> {
    const existing = await repo.findByNumber(1);
    if (existing) return existing;
    const old = (await legacy.getAssessment()) ?? DEFAULT_ASSESSMENT;
    const components = normalizeComponents(old.components);
    return repo.createBase({ name: 'Original structure', components, bands: old.bands, caTotal: caTotalOf(components), examTotal: examTotalOf(components), classIds: [], notes: null });
  }

  async function resolve(classId: string | null, at: Date): Promise<VersionRecord> {
    const first = await base();
    return pickVersion(await repo.listActive(), classId, at) ?? first;
  }

  /**
   * The structure for one class in one term. Scores that already exist keep the version they were entered under, so changing the
   * school's structure later never touches them. Scores from before versions existed belong to version 1.
   */
  async function configFor(args: { classId: string; term: TermRecord; pinnedVersionId: string | null; hasScores: boolean }): Promise<AssessmentConfig> {
    if (args.pinnedVersionId) {
      const pinned = await repo.findById(args.pinnedVersionId);
      if (pinned) return configOf(pinned);
    }
    return configOf(args.hasScores ? await base() : await resolve(args.classId, args.term.startDate));
  }

  async function forArmTerm(armId: string, termId: string): Promise<AssessmentConfig> {
    const [term, arm, docs] = await Promise.all([sessions.findTerm(termId), structure.findArm(armId), scores.forArmTerm(armId, termId)]);
    if (!term || !arm) throw new AppError('NOT_FOUND');
    return configFor({ classId: arm.classId, term, pinnedVersionId: docs.find((d) => d.configVersionId)?.configVersionId ?? null, hasScores: docs.length > 0 });
  }

  /** Builds what a version holds from a request, filling in what was not sent. */
  async function contentFrom(input: VersionInput, from: VersionRecord | null): Promise<VersionContent> {
    const components = normalizeComponents((input.components ?? from?.components ?? []).map((c) => ({ ...c, name: sanitizeText(c.name) })));
    const classIds = [...new Set(input.classIds ?? from?.classIds ?? [])];
    if (classIds.length > 0) {
      const found = await structure.classesByIds(classIds);
      const missing = classIds.filter((id) => !found.has(id));
      if (missing.length > 0) throw new AppError('VALIDATION_ERROR', { details: missing.slice(0, 50).map((id) => ({ field: 'classIds', issue: `Class ${id} does not exist` })) });
    }
    const name = input.name !== undefined ? sanitizeText(input.name) : (from?.name ?? '');
    if (!name) throw fail('name', 'Give the version a name');
    return {
      name, components, bands: input.bands ?? from?.bands ?? DEFAULT_ASSESSMENT.bands, classIds,
      caTotal: input.caTotal ?? (input.components ? caTotalOf(components) : (from?.caTotal ?? caTotalOf(components))),
      examTotal: input.examTotal ?? (input.components ? examTotalOf(components) : (from?.examTotal ?? examTotalOf(components))),
      notes: input.notes !== undefined ? (input.notes === null ? null : sanitizeText(input.notes) || null) : (from?.notes ?? null),
    };
  }

  async function view(v: VersionRecord) {
    const [term, classes] = await Promise.all([v.effectiveTermId ? sessions.findTerm(v.effectiveTermId) : Promise.resolve(null), structure.classesByIds(v.classIds)]);
    return {
      id: v.id, number: v.number, name: v.name, status: v.status, components: v.components, bands: v.bands, caTotal: v.caTotal, examTotal: v.examTotal,
      classIds: v.classIds, classes: v.classIds.flatMap((id) => { const c = classes.get(id); return c ? [{ id, name: c.name }] : []; }),
      effectiveTerm: term ? { id: term.id, name: term.name } : null, notes: v.notes, activatedAt: v.activatedAt,
      /** Empty means the version is valid and can be activated. */
      issues: assessmentIssues(v),
    };
  }

  async function draftOf(id: string): Promise<VersionRecord> {
    const v = await repo.findById(id);
    if (!v) throw new AppError('NOT_FOUND');
    if (v.status !== VERSION_STATUS.DRAFT) throw new AppError('CONFLICT', { message: 'An active version never changes, because results depend on it. Create a new version instead.' });
    return v;
  }

  return {
    configFor, forArmTerm,
    /** For the backfill script: makes version 1 if it does not exist yet. */
    ensureOriginal: base,
    /** The whole-school structure that applies from a term on. */
    async forTerm(termId: string): Promise<AssessmentConfig> {
      const term = await sessions.findTerm(termId);
      if (!term) throw new AppError('NOT_FOUND');
      return configOf(await resolve(null, term.startDate));
    },
    /** The whole-school structure in force today. */
    current: async (): Promise<AssessmentConfig> => configOf(await resolve(null, new Date())),

    async list() {
      await base();
      return Promise.all((await repo.list()).map(view));
    },

    async get(id: string) {
      const v = await repo.findById(id);
      if (!v) throw new AppError('NOT_FOUND');
      return view(v);
    },

    /** A new draft. It starts as a copy of another version (default: the one in force today), so adding CA3 is one small edit. */
    async create(actor: Actor, input: VersionInput & { copyFromId?: string | undefined; name: string }, c: Context) {
      const source = input.copyFromId ? await repo.findById(input.copyFromId) : await resolve(null, new Date());
      if (!source) throw new AppError('NOT_FOUND');
      const created = await repo.createDraft(await contentFrom(input, source), actor.id);
      await log('ASSESSMENT_VERSION_CREATED', actor, c, created.id, { metadata: { number: created.number, copiedFrom: source.number } });
      return view(created);
    },

    async update(actor: Actor, id: string, input: VersionInput, c: Context) {
      const before = await draftOf(id);
      const updated = await repo.updateDraft(id, await contentFrom(input, before));
      if (!updated) throw new AppError('CONFLICT', { message: 'This version was activated or deleted while you were editing it' });
      await log('ASSESSMENT_VERSION_UPDATED', actor, c, id, { metadata: { number: updated.number }, before: { components: before.components, bands: before.bands, classIds: before.classIds }, after: { components: updated.components, bands: updated.bands, classIds: updated.classIds } });
      return view(updated);
    },

    async remove(actor: Actor, id: string, c: Context): Promise<void> {
      const v = await draftOf(id);
      if (!(await repo.removeDraft(id))) throw new AppError('CONFLICT', { message: 'This version was activated while you were deleting it' });
      await log('ASSESSMENT_VERSION_DELETED', actor, c, id, { metadata: { number: v.number } });
    },

    /** Makes a draft the structure for every term from `effectiveTermId` on. Scores already entered keep the version they were entered under. */
    async activate(actor: Actor, id: string, effectiveTermId: string, c: Context) {
      const v = await draftOf(id);
      const issues = assessmentIssues(v);
      if (issues.length > 0) throw new AppError('VALIDATION_ERROR', { message: 'This structure is not valid, so it cannot be activated', details: issues.slice(0, 50) });
      const term = await sessions.findTerm(effectiveTermId);
      if (!term) throw fail('effectiveTermId', 'That term does not exist');

      const activated = await repo.activate(id, term.id, term.startDate, actor.id);
      if (!activated) throw new AppError('CONFLICT', { message: 'This version was activated or deleted while you were working' });
      await log('ASSESSMENT_VERSION_ACTIVATED', actor, c, id, {
        metadata: { number: activated.number, effectiveTermId: term.id, effectiveTerm: term.name, components: activated.components.filter((x) => x.enabled).map((x) => x.key), classIds: activated.classIds },
      });
      return view(activated);
    },

    /**
     * The older grading-scale calls. Until the school makes a second version they edit the original in place, exactly as before:
     * the grade bands can change at any time, and the components only while no score exists.
     */
    async replaceOriginal(actor: Actor, config: AssessmentConfig, c: Context): Promise<AssessmentConfig> {
      const original = await base();
      if ((await repo.count()) > 1) {
        throw new AppError('CONFLICT', { message: 'The school now has several assessment versions. Manage them under /assessment/versions.' });
      }
      const components = normalizeComponents(config.components);
      const content: VersionContent = {
        name: original.name, components, bands: config.bands, caTotal: caTotalOf(components), examTotal: examTotalOf(components), classIds: [], notes: original.notes,
      };
      const issues = assessmentIssues(content);
      if (issues.length > 0) throw new AppError('VALIDATION_ERROR', { details: issues });
      if (JSON.stringify(original.components) !== JSON.stringify(components) && (await scores.anyExists())) {
        throw new AppError('CONFLICT', { message: 'Scores already exist, so the score components cannot change here. Create a new version under /assessment/versions to change them for a later term. You can still change the grade bands.' });
      }
      const saved = await repo.replaceContent(original.id, content);
      if (!saved) throw new AppError('NOT_FOUND');
      await log('GRADING_SCALE_CHANGED', actor, c, saved.id, { before: { components: original.components, bands: original.bands }, after: { components: saved.components, bands: saved.bands } });
      return configOf(saved);
    },

    /**
     * Moves one class's unfinished scores in a term onto another active version, for a school that activated a structure after
     * scoring began. Published or locked results are refused until a super admin unlocks them, and every score must fit the new structure.
     */
    async reprocess(actor: Actor, input: { classArmId: string; termId: string; versionId: string; reason: string }, c: Context) {
      const [target, term, arm, docs] = await Promise.all([
        repo.findById(input.versionId), sessions.findTerm(input.termId), structure.findArm(input.classArmId), scores.forArmTerm(input.classArmId, input.termId),
      ]);
      if (!term || !arm) throw new AppError('NOT_FOUND');
      if (!target || target.status !== VERSION_STATUS.ACTIVE) throw fail('versionId', 'Choose an active version');
      if (target.classIds.length > 0 && !target.classIds.includes(arm.classId)) throw fail('versionId', 'This version does not apply to this class');
      if (docs.length === 0) throw new AppError('CONFLICT', { message: 'No scores have been entered for this class and term' });
      if (docs.some((d: ScoreRecord) => d.locked || d.status === 'PUBLISHED')) throw new AppError('CONFLICT', { message: 'Published results are locked. A super admin must unlock them first.' });

      const config = configOf(target);
      const max = new Map(config.components.map((x) => [x.key, x.max]));
      const details = docs.flatMap((d) => Object.entries(d.components).flatMap(([key, value]) => {
        if (value === null) return [];
        const limit = max.get(key);
        if (limit === undefined) return [{ field: key, issue: `Scores exist for ${key}, which this version does not use` }];
        return value > limit ? [{ field: key, issue: `A score of ${value} is above this version's maximum of ${limit}` }] : [];
      }));
      if (details.length > 0) throw new AppError('VALIDATION_ERROR', { message: 'Some scores do not fit this version', details: details.slice(0, 50) });

      try {
        await scores.saveMany(docs.map((d) => ({
          studentId: d.studentId, classArmId: d.classArmId, subjectId: d.subjectId, termId: d.termId, components: d.components,
          total: totalOf(d.components, config).total, configVersionId: target.id, expect: { rev: d.rev, status: d.status, locked: d.locked },
        })), actor.id);
      } catch (err) {
        if (isDuplicateKeyError(err)) throw new AppError('CONFLICT', { message: 'Someone changed these scores while they were being moved. Try again.' });
        throw err;
      }
      await log('ASSESSMENT_REPROCESSED', actor, c, target.id, { metadata: { classArmId: arm.id, termId: term.id, toVersion: target.number, scores: docs.length, reason: sanitizeText(input.reason) } });
      return { moved: docs.length, version: target.number };
    },
  };
}

export type AssessmentService = ReturnType<typeof createAssessmentService>;
