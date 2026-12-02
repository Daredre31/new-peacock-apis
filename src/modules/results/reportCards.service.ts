import { AppError } from '../../common/errors/AppError';
import type { ScopeService } from '../../common/scope/scope.service';
import { schoolToday } from '../../common/utils/dates';
import { fetchPdfImage } from '../../common/utils/image';
import { sanitizeText } from '../../common/utils/text';
import { ROLES, type Role } from '../../config/constants';
import type { sessionRepository } from '../academics/session.repository';
import type { ArmRecord, structureRepository } from '../academics/structure.repository';
import type { attendanceRepository } from '../attendance/attendance.repository';
import { recordSafely, type AuditPort } from '../audit/audit.port';
import type { AssessmentService } from '../assessment/assessment.service';
import { gradeFor } from '../settings/assessment';
import type { SettingsService } from '../settings/settings.service';
import type { staffRepository } from '../users/staff.repository';
import { renderReportCards, type ReportCardData } from './reportCard.pdf';
import type { AttendanceFigures, Conduct, ReportLevel, reportCardRepository, ReportCardRecord } from './reportCard.repository';
import { splitOf } from './results.engine';
import { attendanceSummaryOf, termDates, type ArmTermResults, type Line, type ResultsContext, type StudentResult } from './results.context';
import { SCORE_STATUS, type ScoreStatus, type scoreRepository } from './score.repository';
import type { ReportGate } from './studentResults.service';

interface Actor { id: string; role: Role }
interface Context { ip: string; requestId: string }

/** Where a card stands: DRAFT until every subject is submitted, APPROVED once moderated, PUBLISHED when parents can see it. */
export type CardStatus = 'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'PUBLISHED';
export interface ReportCardView extends ReportCardData { id: string | null; classArmId: string; termId: string; status: CardStatus; locked: boolean }

export interface TemplateInput { title: string; classIds: string[]; subjectIds: string[]; nextTermBegins: string | null }
export interface AttendanceInput {
  school?: { opened: number; present: number; late?: number | undefined; absent: number } | null | undefined;
  activities?: { held: number; present: number; late?: number | undefined; absent: number } | null | undefined;
}
export interface CommentsInput { classTeacherComment?: string | null | undefined; principalComment?: string | null | undefined }

const DEFAULT_TITLE = 'Continuous Assessment Report';
const LEVEL_TITLES: Record<ReportLevel, string> = {
  PRIMARY: 'Continuous Assessment Report (Primary)', JSS: 'Continuous Assessment Report (JSS)', SSS: 'Continuous Assessment Report (SSS)',
};
const STAGES: ScoreStatus[] = [SCORE_STATUS.DRAFT, SCORE_STATUS.SUBMITTED, SCORE_STATUS.MODERATED, SCORE_STATUS.PUBLISHED];
const STATUS_NAMES: CardStatus[] = ['DRAFT', 'SUBMITTED', 'APPROVED', 'PUBLISHED'];

const isoDate = (d: Date | null): string | null => (d ? d.toISOString().slice(0, 10) : null);
const percentOf = (obtained: number, obtainable: number): number | null => (obtainable === 0 ? null : Math.round((obtained / obtainable) * 10_000) / 100);

/** A card is only as far along as its least advanced subject, and a card with missing subjects is still a draft. */
function statusOf(lines: Iterable<Line>, subjectCount: number): CardStatus {
  const all = [...lines];
  if (all.length === 0 || all.length < subjectCount) return 'DRAFT';
  return STATUS_NAMES[Math.min(...all.map((l) => STAGES.indexOf(l.status)))] ?? 'DRAFT';
}

const figures = (f: { present: number; late?: number | undefined; absent: number }, total: number): AttendanceFigures => ({ total, present: f.present, late: f.late ?? 0, absent: f.absent });

export function createReportCardsService(deps: {
  ctx: ResultsContext;
  reportCards: typeof reportCardRepository;
  scores: Pick<typeof scoreRepository, 'lockedExists'>;
  attendance: Pick<typeof attendanceRepository, 'summaryForMany'>;
  sessions: Pick<typeof sessionRepository, 'findSession'>;
  staff: Pick<typeof staffRepository, 'nameMap'>;
  structure: Pick<typeof structureRepository, 'findArm' | 'classesByIds' | 'subjectsByIds'>;
  settings: Pick<SettingsService, 'getBranding'>;
  assessment: Pick<AssessmentService, 'current'>;
  scope: Pick<ScopeService, 'assertCanAccessStudent'>;
  gate: ReportGate;
  audit: AuditPort;
}) {
  const { ctx, reportCards, scores, attendance, sessions, staff, structure, settings, assessment, scope, gate, audit } = deps;

  const log = (action: string, actor: Actor, c: Context, entityId: string, metadata: Record<string, unknown>) =>
    recordSafely(audit, { action, actorId: actor.id, entityType: 'reportCard', entityId, ip: c.ip, requestId: c.requestId, metadata });

  /** Only the class teacher of this arm gets in. Everyone else sees "not found". */
  async function classTeacherContext(actor: Actor, armId: string, termId: string) {
    const base = await ctx.armTerm(armId, termId);
    if (base.arm.classTeacherId !== actor.id) throw new AppError('NOT_FOUND');
    return base;
  }

  /** A teacher reaches only the class they lead. Admins reach every class. */
  function assertLeadsOrAdmin(actor: Actor, arm: ArmRecord): void {
    if (actor.role === ROLES.TEACHER && arm.classTeacherId !== actor.id) throw new AppError('NOT_FOUND');
  }

  async function recordOf(id: string): Promise<ReportCardRecord> {
    const record = await reportCards.findById(id);
    if (!record) throw new AppError('NOT_FOUND');
    return record;
  }

  /** The class teacher's work on one card: their own class only, and never once the results are locked. */
  async function openForWork(actor: Actor, id: string, asClassTeacher: boolean): Promise<ReportCardRecord> {
    const record = await recordOf(id);
    const arm = await structure.findArm(record.classArmId);
    if (!arm || (asClassTeacher && arm.classTeacherId !== actor.id)) throw new AppError('NOT_FOUND');
    if (await scores.lockedExists(record.classArmId, record.termId)) throw new AppError('RESULT_LOCKED');
    return record;
  }

  /** Builds the cards of some students of one class and term from one set of results, so a whole class costs one pass. */
  async function assemble(results: ArmTermResults, studentIds: string[]): Promise<ReportCardView[]> {
    const { term, arm, config } = results;
    const [template, cards, session, teacherNames, school] = await Promise.all([
      reportCards.templateOfClass(arm.classId), reportCards.forArmTerm(arm.id, term.id), sessions.findSession(term.sessionId),
      arm.classTeacherId ? staff.nameMap([arm.classTeacherId]) : Promise.resolve(new Map<string, string>()),
      settings.getBranding(),
    ]);
    const { from, to } = termDates(term);
    const live = await attendance.summaryForMany(studentIds.filter((id) => !(results.published && cards.get(id)?.attendance)), from, to);

    // The template's list decides which subjects print and in what order. Without one, the class's own subjects print.
    const known = new Map(results.subjects.map((s) => [s.id, s.name]));
    const order = template && template.subjectIds.length > 0 ? template.subjectIds : results.subjects.map((s) => s.id);
    const unlisted = order.filter((id) => !known.has(id));
    const extra: Map<string, { name: string }> = unlisted.length > 0 ? await structure.subjectsByIds(unlisted) : new Map();
    const subjects = order.flatMap((id) => { const name = known.get(id) ?? extra.get(id)?.name; return name ? [{ id, name }] : []; });

    const columns = config.components;
    const totalMax = columns.reduce((sum, c) => sum + c.max, 0);
    const wanted = new Set(studentIds);
    const teacher = arm.classTeacherId ? (teacherNames.get(arm.classTeacherId) ?? null) : null;

    return results.students.filter((s: StudentResult) => wanted.has(s.studentId)).map((me) => {
      const card = cards.get(me.studentId);
      const summary = results.published && card?.attendance ? card.attendance : attendanceSummaryOf(live.get(me.studentId));
      const schoolAttendance = card?.schoolFigures
        ? { opened: card.schoolFigures.total, present: card.schoolFigures.present, late: card.schoolFigures.late, absent: card.schoolFigures.absent }
        : summary.days === 0
          ? { opened: null, present: null, late: null, absent: null }
          : { opened: summary.days, present: summary.present + summary.late + summary.excused, late: summary.late, absent: summary.absent };
      const act = card?.activities;
      const obtainable = me.lines.size * totalMax;
      const average = me.lines.size === 0 ? null : Math.round((me.grandTotal / me.lines.size) * 100) / 100;
      const overall = average === null ? null : gradeFor(average, config.bands);

      return {
        id: card?.id ?? null, classArmId: arm.id, termId: term.id, studentId: me.studentId, studentName: me.name, admissionNo: me.admissionNo,
        className: results.classArmName, department: arm.department, termName: term.name, sessionName: session?.name ?? '',
        title: template?.title ?? DEFAULT_TITLE, columns, totalMax,
        rows: subjects.map((sub) => {
          const line = me.lines.get(sub.id);
          const split = line ? splitOf(line.components, config) : null;
          return {
            subjectId: sub.id, subject: sub.name, components: columns.map((c) => line?.components[c.key] ?? null),
            caSubtotal: split?.ca ?? null, examScore: split?.exam ?? null,
            total: line?.total ?? null, grade: line?.grade ?? null, remark: line?.remark ?? null,
          };
        }),
        subjectsOffered: me.lines.size, marksObtained: me.grandTotal, marksObtainable: obtainable, percentage: percentOf(me.grandTotal, obtainable),
        average, overallGrade: overall?.grade || null, overallRemark: overall?.remark || null, assessmentVersion: config.version ?? null,
        classSize: results.students.length, position: me.position,
        attendance: {
          school: schoolAttendance,
          activities: act ? { held: act.total, present: act.present, late: act.late, absent: act.absent } : { held: null, present: null, late: null, absent: null },
        },
        conduct: card?.conduct ?? null, classTeacher: teacher,
        classTeacherComment: { text: card?.remark ?? null, date: isoDate(card?.remarkAt ?? null) },
        principalComment: { text: card?.principalComment ?? null, name: school.principalName, date: isoDate(card?.principalCommentAt ?? null) },
        nextTermBegins: template?.nextTermBegins ?? null,
        provisional: !results.published, status: statusOf(me.lines.values(), subjects.length), locked: results.locked,
      };
    });
  }

  /** The printout: the school's letterhead and pictures, then one A4 page for each card. */
  async function render(cards: ReportCardData[]): Promise<Buffer> {
    const school = await settings.getBranding();
    const [logo, signature, stamp] = await Promise.all([fetchPdfImage(school.logoUrl), fetchPdfImage(school.principalSignatureUrl), fetchPdfImage(school.stampUrl)]);
    return renderReportCards(cards, { name: school.name, motto: school.motto, address: school.address, phone: school.phone, email: school.email, logo, signature, stamp, issuedOn: schoolToday() });
  }

  /** Parents and students see published cards of their own children, and not while fees are owed if the school withholds them. */
  async function authorizeView(actor: Actor, record: ReportCardRecord, results: ArmTermResults): Promise<void> {
    if (actor.role === ROLES.SUPER_ADMIN || actor.role === ROLES.ADMIN) return;
    if (actor.role === ROLES.TEACHER) {
      assertLeadsOrAdmin(actor, results.arm);
      return;
    }
    await scope.assertCanAccessStudent(actor, record.studentId);
    if (!results.published) throw new AppError('NOT_FOUND');
    if (await gate.isWithheld(record.studentId, record.termId)) {
      throw new AppError('CONFLICT', { message: 'This report card is withheld until outstanding fees are cleared. Please contact the school.' });
    }
  }

  async function cardFor(actor: Actor, id: string): Promise<ReportCardView> {
    const record = await recordOf(id);
    const results = await ctx.compute(record.classArmId, record.termId);
    await authorizeView(actor, record, results);
    const [card] = await assemble(results, [record.studentId]);
    if (!card) throw new AppError('NOT_FOUND');
    return card;
  }

  async function getTemplate(level: ReportLevel) {
    const [stored, config] = await Promise.all([reportCards.findTemplate(level), assessment.current()]);
    const t = stored ?? { level, title: LEVEL_TITLES[level], classIds: [], subjectIds: [], nextTermBegins: null };
    const [classes, subjects] = await Promise.all([structure.classesByIds(t.classIds), structure.subjectsByIds(t.subjectIds)]);
    return {
      ...t, configured: stored !== null,
      classes: t.classIds.flatMap((id) => { const found = classes.get(id); return found ? [{ id, name: found.name }] : []; }),
      subjects: t.subjectIds.flatMap((id) => { const found = subjects.get(id); return found ? [{ id, name: found.name }] : []; }),
      // The score columns and the grading scale are one school-wide setting, because every stored score is keyed by them.
      scoreColumns: config.components, gradingScale: config.bands,
    };
  }

  const fileName = (text: string): string => text.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '');

  return {
    assemble,
    render,

    /** Attendance (live until published, then frozen), conduct, remarks, plus each student's current total and position. */
    async compile(actor: Actor, armId: string, termId: string) {
      const base = await classTeacherContext(actor, armId, termId);
      const [results, cards] = await Promise.all([ctx.compute(armId, termId), reportCards.forArmTerm(armId, termId)]);
      const { from, to } = termDates(base.term);
      const live = await attendance.summaryForMany(base.studentIds, from, to);

      return {
        classArm: { id: base.arm.id, name: results.classArmName }, term: { id: base.term.id, name: base.term.name },
        published: results.published, locked: results.locked,
        students: results.students.map((s) => {
          const card = cards.get(s.studentId);
          return {
            studentId: s.studentId, name: s.name, admissionNo: s.admissionNo,
            attendance: results.published && card?.attendance ? card.attendance : attendanceSummaryOf(live.get(s.studentId)),
            conduct: card?.conduct ?? null, remark: card?.remark ?? null,
            grandTotal: s.grandTotal, average: s.average, position: s.position,
          };
        }),
      };
    },

    async save(actor: Actor, armId: string, termId: string, entries: { studentId: string; conduct?: Conduct | undefined; remark?: string | undefined }[], c: Context) {
      const base = await classTeacherContext(actor, armId, termId);
      if (await scores.lockedExists(armId, termId)) throw new AppError('RESULT_LOCKED');

      const enrolled = new Set(base.studentIds);
      const seen = new Set<string>();
      const details = entries.flatMap((e, i) => {
        if (!enrolled.has(e.studentId)) return [{ field: `entries.${i}.studentId`, issue: 'Not enrolled in this class arm' }];
        if (seen.has(e.studentId)) return [{ field: `entries.${i}.studentId`, issue: 'Listed twice' }];
        seen.add(e.studentId);
        return [];
      });
      if (details.length > 0) throw new AppError('VALIDATION_ERROR', { details: details.slice(0, 50) });

      await reportCards.upsertMany(
        entries.map((e) => ({ studentId: e.studentId, conduct: e.conduct, remark: e.remark !== undefined ? sanitizeText(e.remark) || null : undefined })),
        armId, termId, actor.id,
      );
      await recordSafely(audit, {
        action: 'REPORT_CARDS_SAVED', actorId: actor.id, entityType: 'reportCard', entityId: armId, ip: c.ip, requestId: c.requestId,
        metadata: { termId, saved: entries.length },
      });
      return { saved: entries.length };
    },

    // ---- the layout of the card for each stage of the school

    getTemplate,

    async saveTemplate(actor: Actor, level: ReportLevel, input: TemplateInput, c: Context) {
      const classIds = [...new Set(input.classIds)];
      const subjectIds = [...new Set(input.subjectIds)];
      const [classes, subjects, taken] = await Promise.all([
        structure.classesByIds(classIds), structure.subjectsByIds(subjectIds), reportCards.classesTakenElsewhere(level, classIds),
      ]);
      const details = [
        ...classIds.filter((id) => !classes.has(id)).map((id) => ({ field: 'classIds', issue: `Class ${id} does not exist` })),
        ...subjectIds.filter((id) => !subjects.has(id)).map((id) => ({ field: 'subjectIds', issue: `Subject ${id} does not exist` })),
      ];
      if (details.length > 0) throw new AppError('VALIDATION_ERROR', { details: details.slice(0, 50) });
      if (taken.length > 0) {
        throw new AppError('CONFLICT', { message: 'A class can use only one report card layout', details: taken.map((id) => ({ field: 'classIds', issue: `${classes.get(id)?.name ?? id} already uses another level's layout` })) });
      }

      const before = await reportCards.findTemplate(level);
      await reportCards.saveTemplate({ level, title: sanitizeText(input.title), classIds, subjectIds, nextTermBegins: input.nextTermBegins }, actor.id);
      await recordSafely(audit, {
        action: 'REPORT_TEMPLATE_SAVED', actorId: actor.id, entityType: 'reportCardTemplate', entityId: level, ip: c.ip, requestId: c.requestId,
        before: before ? { ...before } : null, after: { level, title: input.title, classIds, subjectIds, nextTermBegins: input.nextTermBegins },
      });
      return getTemplate(level);
    },

    // ---- cards

    /** Creates the card of every student in the class, so each has an id to work on. Safe to repeat: it never overwrites anything. */
    async generate(actor: Actor, armId: string, termId: string, sessionId: string | undefined, c: Context) {
      const base = await ctx.armTerm(armId, termId);
      assertLeadsOrAdmin(actor, base.arm);
      if (sessionId !== undefined && sessionId !== base.term.sessionId) {
        throw new AppError('VALIDATION_ERROR', { details: [{ field: 'sessionId', issue: 'This term does not belong to that session' }] });
      }
      const records = await reportCards.ensureForArm(armId, termId, base.studentIds, actor.id);
      const results = await ctx.compute(armId, termId);
      const cards = results.students.flatMap((s) => {
        const record = records.get(s.studentId);
        if (!record) return [];
        const obtainable = s.lines.size * results.config.components.reduce((sum, col) => sum + col.max, 0);
        return [{
          id: record.id, studentId: s.studentId, name: s.name, admissionNo: s.admissionNo,
          status: statusOf(s.lines.values(), results.subjects.length), position: s.position,
          marksObtained: s.grandTotal, marksObtainable: obtainable, percentage: percentOf(s.grandTotal, obtainable),
        }];
      });
      await log('REPORT_CARDS_GENERATED', actor, c, armId, { termId, cards: cards.length });
      return {
        classArm: { id: armId, name: results.classArmName }, term: { id: termId, name: results.term.name },
        published: results.published, locked: results.locked, classSize: results.students.length, cards,
      };
    },

    /** The class teacher types in the figures the attendance module does not hold (activities) or corrects the school ones. null clears a figure. */
    async setAttendance(actor: Actor, id: string, input: AttendanceInput, c: Context) {
      const record = await openForWork(actor, id, true);
      await reportCards.setAttendanceFigures(id, {
        schoolFigures: input.school === undefined ? undefined : input.school === null ? null : figures(input.school, input.school.opened),
        activities: input.activities === undefined ? undefined : input.activities === null ? null : figures(input.activities, input.activities.held),
      }, actor.id);
      await log('REPORT_CARD_ATTENDANCE_SET', actor, c, id, { termId: record.termId, school: input.school, activities: input.activities });
      return cardFor(actor, id);
    },

    /** The class teacher writes their own comment, an admin writes the principal's. Neither can write the other's. */
    async setComments(actor: Actor, id: string, input: CommentsInput, c: Context) {
      const isTeacher = actor.role === ROLES.TEACHER;
      if (isTeacher ? input.principalComment !== undefined : input.classTeacherComment !== undefined) throw new AppError('FORBIDDEN');
      const record = await openForWork(actor, id, isTeacher);
      const clean = (v: string | null | undefined): string | null | undefined => (v === undefined || v === null ? v : sanitizeText(v) || null);
      await reportCards.setComments(id, { remark: clean(input.classTeacherComment), principalComment: clean(input.principalComment) }, actor.id);
      await log('REPORT_CARD_COMMENT_SET', actor, c, id, { termId: record.termId, by: isTeacher ? 'CLASS_TEACHER' : 'PRINCIPAL' });
      return cardFor(actor, id);
    },

    view: cardFor,

    async pdf(actor: Actor, id: string): Promise<{ filename: string; buffer: Buffer }> {
      const card = await cardFor(actor, id);
      return { filename: `report-card-${fileName(card.admissionNo)}.pdf`, buffer: await render([card]) };
    },

    /** Staff only: every card of a class in one PDF, best position first. A teacher gets their own class. */
    async classPdf(actor: Actor, armId: string, termId: string): Promise<{ filename: string; buffer: Buffer }> {
      const results = await ctx.compute(armId, termId);
      assertLeadsOrAdmin(actor, results.arm);
      const cards = await assemble(results, results.students.map((s) => s.studentId));
      if (cards.length === 0) throw new AppError('NOT_FOUND');
      return { filename: `report-cards-${fileName(results.classArmName)}.pdf`, buffer: await render(cards) };
    },

    /** A student's cards, oldest term first. Parents and students get published cards only. */
    async forStudent(actor: Actor, studentId: string): Promise<ReportCardView[]> {
      await scope.assertCanAccessStudent(actor, studentId);
      const guarded = actor.role === ROLES.PARENT || actor.role === ROLES.STUDENT;
      const found: { start: number; card: ReportCardView }[] = [];
      for (const record of await reportCards.forStudent(studentId)) {
        const results = await ctx.compute(record.classArmId, record.termId);
        if (guarded && (!results.published || (await gate.isWithheld(studentId, record.termId)))) continue;
        const [card] = await assemble(results, [studentId]);
        if (card) found.push({ start: results.term.startDate.getTime(), card });
      }
      return found.sort((a, b) => a.start - b.start).map((f) => f.card);
    },
  };
}

export type ReportCardsService = ReturnType<typeof createReportCardsService>;
