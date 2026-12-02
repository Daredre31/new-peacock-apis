import { z } from 'zod';
import { PERMISSIONS, ROLES } from '../../config/constants';
import type { OpenApiRegistry } from '../../openapi/registry';
import { CONDUCT, REPORT_LEVELS } from './reportCard.repository';

const objectId = z.string().regex(/^[a-f0-9]{24}$/);
const componentsInput = z.record(z.string(), z.number().min(0).max(100).nullable());

export const gridQuery = z.object({ classArmId: objectId, subjectId: objectId, termId: objectId });
export const gridSchemas = { query: gridQuery };

const saveGridBody = z.object({
  classArmId: objectId, subjectId: objectId, termId: objectId,
  entries: z.array(z.object({ studentId: objectId, components: componentsInput })).min(1).max(200),
});
export const saveGridSchemas = { body: saveGridBody };
export const submitSchemas = { body: z.object({ classArmId: objectId, subjectId: objectId, termId: objectId }) };

export const importQuerySchemas = { query: gridQuery };
const confirmBody = z.object({ importToken: z.string().regex(/^[A-Za-z0-9_-]{43}$/) });
export const confirmImportSchemas = { body: confirmBody };

const armTermParams = z.object({ classArmId: objectId, termId: objectId });
const annualParams = z.object({ classArmId: objectId, sessionId: objectId });
export const annualSchemas = { params: annualParams };
export const armTermSchemas = { params: armTermParams };

const reportEntries = z.object({ entries: z.array(z.object({ studentId: objectId, conduct: z.enum(CONDUCT).optional(), remark: z.string().trim().max(300).optional() })).min(1).max(200) });
export const saveReportCardsSchemas = { params: armTermParams, body: reportEntries };

const moderateBody = z.object({
  adjustments: z.array(z.object({ studentId: objectId, subjectId: objectId, components: componentsInput })).max(500).optional(),
  note: z.string().trim().max(500).optional(),
});
export const moderateSchemas = { params: armTermParams, body: moderateBody };
const unlockBody = z.object({ reason: z.string().trim().min(5).max(500) });
export const unlockSchemas = { params: armTermParams, body: unlockBody };

const idParams = z.object({ id: objectId });
export const studentResultsSchemas = { params: idParams, query: z.object({ termId: objectId.optional() }) };
export const reportCardPdfSchemas = { params: idParams, query: z.object({ termId: objectId }) };

// ---- the new report card: layout, generate, attendance, comments, one card, a class of cards
const levelParams = z.object({ level: z.enum(REPORT_LEVELS) });
const templateBody = z.object({
  title: z.string().trim().min(3).max(100),
  classIds: z.array(objectId).max(30),
  subjectIds: z.array(objectId).max(60),
  nextTermBegins: z.iso.date().nullable(),
}).strict();
export const getTemplateSchemas = { params: levelParams };
export const saveTemplateSchemas = { params: levelParams, body: templateBody };

const generateBody = z.object({ classArmId: objectId, termId: objectId, sessionId: objectId.optional() }).strict();
export const generateCardsSchemas = { body: generateBody };

const count = z.number().int().min(0).max(1000);
const consistent = (total: number, f: { present: number; late?: number | undefined; absent: number }): boolean => f.present + f.absent <= total && (f.late ?? 0) <= f.present;
const consistency = { message: 'Present and absent together cannot exceed the times held, and late cannot exceed present', path: ['present'] };
const schoolFigures = z.object({ opened: count, present: count, late: count.optional(), absent: count }).strict().refine((f) => consistent(f.opened, f), consistency);
const activityFigures = z.object({ held: count, present: count, late: count.optional(), absent: count }).strict().refine((f) => consistent(f.held, f), consistency);
const attendanceBody = z.object({ school: schoolFigures.nullable().optional(), activities: activityFigures.nullable().optional() }).strict()
  .refine((b) => b.school !== undefined || b.activities !== undefined, { message: 'Send school or activities', path: ['school'] });
export const cardAttendanceSchemas = { params: idParams, body: attendanceBody };

const comment = z.string().trim().max(300).nullable().optional();
const commentsBody = z.object({ classTeacherComment: comment, principalComment: comment }).strict()
  .refine((b) => b.classTeacherComment !== undefined || b.principalComment !== undefined, { message: 'Send a comment', path: ['classTeacherComment'] });
export const cardCommentsSchemas = { params: idParams, body: commentsBody };

export const cardIdSchemas = { params: idParams };
export const classCardsPdfSchemas = { params: z.object({ classArmId: objectId }), query: z.object({ termId: objectId }) };

const componentDef = z.object({ key: z.string(), name: z.string(), max: z.number(), type: z.enum(['CA', 'EXAM']).optional(), order: z.number().int().optional() });
const stage = z.enum(['IN_PROGRESS', 'SUBMITTED', 'MODERATED', 'PUBLISHED']);
const att = z.object({ present: z.number().int(), absent: z.number().int(), late: z.number().int(), excused: z.number().int(), days: z.number().int(), rate: z.number().nullable() });

const cardStatus = z.enum(['DRAFT', 'SUBMITTED', 'APPROVED', 'PUBLISHED']);
const nullableNum = z.number().int().nullable();
const attendanceBlock = { present: nullableNum, late: nullableNum, absent: nullableNum };
const cardView = z.object({
  id: z.string().nullable().describe('Null until the cards of the class have been generated'), classArmId: z.string(), termId: z.string(),
  status: cardStatus.describe('DRAFT until every subject is submitted, APPROVED once moderated, PUBLISHED when parents can see it'),
  locked: z.boolean(), provisional: z.boolean(),
  studentId: z.string(), studentName: z.string(), admissionNo: z.string(), className: z.string(), department: z.string().nullable().describe('The arm\'s department, for example Science. Printed beside the class'), termName: z.string(), sessionName: z.string(),
  title: z.string(), columns: z.array(componentDef), totalMax: z.number(),
  rows: z.array(z.object({ subjectId: z.string(), subject: z.string(), components: z.array(z.number().nullable()).describe('In the order of columns'), caSubtotal: z.number().nullable().describe('The continuous assessment components added up'), examScore: z.number().nullable(), total: z.number().nullable(), grade: z.string().nullable(), remark: z.string().nullable() })),
  subjectsOffered: z.number().int(), marksObtained: z.number(), marksObtainable: z.number().describe('Subjects taken times the total of the columns'), percentage: z.number().nullable().describe('Two decimals'),
  average: z.number().nullable().describe('Marks obtained over subjects taken, two decimals'), overallGrade: z.string().nullable(), overallRemark: z.string().nullable(),
  assessmentVersion: z.number().int().nullable().describe('The assessment structure the results were graded under. It never changes for a finished term'),
  classSize: z.number().int(), position: z.number().int().nullable(),
  attendance: z.object({ school: z.object({ opened: nullableNum, ...attendanceBlock }), activities: z.object({ held: nullableNum, ...attendanceBlock }) }),
  conduct: z.enum(CONDUCT).nullable(), classTeacher: z.string().nullable(),
  classTeacherComment: z.object({ text: z.string().nullable(), date: z.string().nullable() }),
  principalComment: z.object({ text: z.string().nullable(), name: z.string().nullable(), date: z.string().nullable() }),
  nextTermBegins: z.string().nullable(),
});
const templateView = z.object({
  level: z.enum(REPORT_LEVELS), title: z.string(), classIds: z.array(z.string()), subjectIds: z.array(z.string()), nextTermBegins: z.string().nullable(),
  configured: z.boolean(), classes: z.array(z.object({ id: z.string(), name: z.string() })), subjects: z.array(z.object({ id: z.string(), name: z.string() })),
  scoreColumns: z.array(componentDef), gradingScale: z.array(z.object({ grade: z.string(), min: z.number(), remark: z.string() })),
});

export function registerResultsOperations(registry: OpenApiRegistry): void {
  const tags = ['results'];
  const teacher = PERMISSIONS['scores:enter'];
  const done = (data: z.ZodType, description = 'Done') => ({ status: 200, description, data });
  const num = z.number().int();

  registry.register({ method: 'get', path: '/scores/grid', operationId: 'getScoreGrid', summary: 'The score grid for one class, subject and term, with each student\'s CA task average', tags, roles: teacher, request: { query: gridQuery }, success: done(z.object({ classArm: z.object({ id: z.string(), name: z.string() }), term: z.object({ id: z.string(), name: z.string() }), subject: z.object({ id: z.string(), name: z.string(), code: z.string() }), components: z.array(componentDef), version: num.nullable(), caTotal: z.number().nullable(), examTotal: z.number().nullable(), caTaskCount: num, rows: z.array(z.object({ studentId: z.string(), studentName: z.string(), admissionNo: z.string(), components: z.record(z.string(), z.number().nullable()), caSubtotal: z.number(), examScore: z.number(), total: z.number(), complete: z.boolean(), grade: z.string().nullable(), autoFilled: z.array(z.string()).describe('Components still holding the score an exam filled in automatically'), taskAverage: z.number().nullable(), tasksGraded: num, status: z.string().nullable(), editable: z.boolean() })) }), 'The grid'), errors: ['NOT_FOUND'] });
  registry.register({ method: 'put', path: '/scores/grid', operationId: 'saveScoreGrid', summary: 'Save scores. Leave a component out to keep it, send null to clear it. Locked results return RESULT_LOCKED', tags, roles: teacher, request: { body: saveGridBody }, success: done(z.object({ saved: num }), 'Saved'), errors: ['NOT_FOUND', 'CONFLICT', 'RESULT_LOCKED'] });
  registry.register({ method: 'post', path: '/scores/import', operationId: 'importScores', summary: 'Upload a CSV (field "file") with admissionNo and score columns. Returns a preview and every problem; saves nothing', tags, roles: teacher, request: { query: gridQuery }, upload: true, success: done(z.object({ rowCount: num, validCount: num, errors: z.array(z.object({ row: num, field: z.string(), issue: z.string() })), truncated: z.boolean(), preview: z.array(z.object({ admissionNo: z.string(), studentName: z.string(), components: z.record(z.string(), z.number().nullable()), total: z.number(), grade: z.string().nullable() })), importToken: z.string().nullable() }), 'Validation report'), errors: ['IMPORT_INVALID', 'NOT_FOUND'] });
  registry.register({ method: 'post', path: '/scores/import/confirm', operationId: 'confirmScoreImport', summary: 'Save a clean import', tags, roles: teacher, request: { body: confirmBody }, success: done(z.object({ saved: num }), 'Saved'), errors: ['IMPORT_TOKEN_EXPIRED', 'CONFLICT', 'RESULT_LOCKED'] });
  registry.register({ method: 'post', path: '/scores/submit', operationId: 'submitScores', summary: 'Submit a subject for moderation. Every student needs every component (enter 0 for an absentee)', tags, roles: teacher, request: { body: submitSchemas.body }, success: done(z.object({ submitted: num, alreadySubmitted: num }), 'Submitted'), errors: ['NOT_FOUND', 'CONFLICT', 'RESULT_LOCKED'] });

  registry.register({ method: 'get', path: '/report-cards/{classArmId}/{termId}', operationId: 'getReportCardSheet', summary: 'Class teacher: attendance, conduct, remarks, totals and positions for the class', tags, roles: PERMISSIONS['report-cards:compile'], request: { params: armTermParams }, success: done(z.object({ classArm: z.object({ id: z.string(), name: z.string() }), term: z.object({ id: z.string(), name: z.string() }), published: z.boolean(), locked: z.boolean(), students: z.array(z.object({ studentId: z.string(), name: z.string(), admissionNo: z.string(), attendance: att, conduct: z.enum(CONDUCT).nullable(), remark: z.string().nullable(), grandTotal: z.number(), average: z.number().nullable(), position: num })) }), 'The sheet'), errors: ['NOT_FOUND'] });
  registry.register({ method: 'put', path: '/report-cards/{classArmId}/{termId}', operationId: 'saveReportCards', summary: 'Class teacher: save conduct and remarks. Not allowed once results are locked', tags, roles: PERMISSIONS['report-cards:compile'], request: { params: armTermParams, body: reportEntries }, success: done(z.object({ saved: num }), 'Saved'), errors: ['NOT_FOUND', 'RESULT_LOCKED'] });

  registry.register({ method: 'get', path: '/results/{classArmId}/{termId}', operationId: 'getResultsSheet', summary: 'The class results sheet for moderation: students against subjects, with positions and each subject\'s stage', tags, roles: PERMISSIONS['results:sheet'], request: { params: armTermParams }, success: done(z.object({ classArm: z.object({ id: z.string(), name: z.string() }), term: z.object({ id: z.string(), name: z.string() }), stage, published: z.boolean(), locked: z.boolean(), subjects: z.array(z.object({ subjectId: z.string(), subjectName: z.string(), students: num, entered: num, stage: z.string() })), students: z.array(z.object({ studentId: z.string(), name: z.string(), admissionNo: z.string(), position: num, grandTotal: z.number(), average: z.number().nullable(), scores: z.array(z.object({ subjectId: z.string(), total: z.number().nullable(), grade: z.string().nullable(), status: z.string().nullable() })) })) }), 'The sheet'), errors: ['NOT_FOUND'] });
  registry.register({ method: 'post', path: '/results/{classArmId}/{termId}/moderate', operationId: 'moderateResults', summary: 'Moderate a class: optionally adjust scores, then move all submitted subjects to moderated. Every subject must be submitted', tags, roles: PERMISSIONS['results:moderate'], request: { params: armTermParams, body: moderateBody }, success: done(z.object({ moderated: num, adjusted: num }), 'Moderated'), errors: ['NOT_FOUND', 'CONFLICT', 'RESULT_LOCKED'] });
  registry.register({ method: 'post', path: '/results/{classArmId}/{termId}/publish', operationId: 'publishResults', summary: 'Publish a class\'s results. Locks them at once. Students and parents are notified', tags, roles: PERMISSIONS['results:publish'], request: { params: armTermParams }, success: done(z.object({ published: num, alreadyPublished: z.boolean() }), 'Published'), errors: ['NOT_FOUND', 'CONFLICT'] });
  registry.register({ method: 'post', path: '/results/{classArmId}/{termId}/lock', operationId: 'lockResults', summary: 'Lock published results again after a correction', tags, roles: PERMISSIONS['results:lock'], request: { params: armTermParams }, success: done(z.object({ changed: num }), 'Locked'), errors: ['NOT_FOUND', 'CONFLICT'] });
  registry.register({ method: 'post', path: '/results/{classArmId}/{termId}/unlock', operationId: 'unlockResults', summary: 'Open published results for correction. A reason is required and audited', tags, roles: PERMISSIONS['results:lock'], request: { params: armTermParams, body: unlockBody }, success: done(z.object({ changed: num }), 'Unlocked'), errors: ['NOT_FOUND', 'CONFLICT'] });

  registry.register({ method: 'get', path: '/results/annual/{classArmId}/{sessionId}', operationId: 'getAnnualResults', summary: 'The yearly average for a class in a session: each subject averaged over the terms, then the subjects averaged. Published scores only. A student is complete only with published results in every term', tags, roles: PERMISSIONS['results:annual'], request: { params: annualParams }, success: done(z.object({ session: z.object({ id: z.string(), name: z.string() }), classArm: z.object({ id: z.string(), name: z.string() }), terms: z.array(z.object({ id: z.string(), name: z.string(), locked: z.boolean() })), subjects: z.array(z.object({ id: z.string(), name: z.string(), code: z.string() })), complete: z.boolean(), students: z.array(z.object({ studentId: z.string(), name: z.string(), admissionNo: z.string(), average: z.number().nullable(), grade: z.string().nullable(), remark: z.string().nullable(), position: num.nullable(), termsWithResults: num, complete: z.boolean(), missingTermIds: z.array(z.string()), termAverages: z.array(z.object({ termId: z.string(), average: z.number() })), subjects: z.array(z.object({ subjectId: z.string(), average: z.number(), termsCounted: num })) })) }), 'The sheet'), errors: ['NOT_FOUND'] });
  registry.register({ method: 'get', path: '/students/{id}/results', operationId: 'getStudentResults', summary: 'Published scores, grades, positions and trend per term. Parents and students see published terms only', tags, roles: PERMISSIONS['results:read'], request: { params: idParams, query: studentResultsSchemas.query }, success: done(z.object({ terms: z.array(z.object({ termId: z.string(), termName: z.string(), sessionName: z.string(), classArmName: z.string(), published: z.boolean(), components: z.array(componentDef), subjects: z.array(z.object({ subjectId: z.string(), subjectName: z.string(), subjectCode: z.string(), components: z.record(z.string(), z.number().nullable()), total: z.number(), grade: z.string(), remark: z.string() })), grandTotal: z.number(), average: z.number().nullable(), position: num, classSize: num, reportCard: z.object({ available: z.boolean(), withheld: z.boolean() }) })), trend: z.array(z.object({ termId: z.string(), termName: z.string(), sessionName: z.string(), average: z.number().nullable(), position: num })) }), 'Results'), errors: ['NOT_FOUND'] });
  registry.register({ method: 'get', path: '/students/{id}/report-card.pdf', operationId: 'getReportCardPdf', summary: 'The report card as a PDF for a term. Published results only (admins can preview). Withheld cards return CONFLICT', tags, roles: PERMISSIONS['report-cards:read'], request: { params: idParams, query: reportCardPdfSchemas.query }, binaryResponse: 'application/pdf', success: { status: 200, description: 'The PDF', data: z.null() }, errors: ['NOT_FOUND', 'CONFLICT'] });

  const cards = PERMISSIONS['report-cards:view'];
  registry.register({ method: 'get', path: '/report-cards/templates/{level}', operationId: 'getReportCardTemplate', summary: 'The report card layout for PRIMARY, JSS or SSS: its title, the classes that use it, the subjects it prints in order (empty: each class prints its own subjects) and the date next term begins. The score columns and grading scale are read-only here, and are changed in /settings/grading-scale', tags, roles: PERMISSIONS['report-templates:read'], request: { params: levelParams }, success: done(templateView, 'The layout') });
  registry.register({ method: 'put', path: '/report-cards/templates/{level}', operationId: 'saveReportCardTemplate', summary: 'Replace a level\'s layout. A class can belong to one level only', tags, roles: PERMISSIONS['report-templates:write'], request: { params: levelParams, body: templateBody }, success: done(templateView, 'Saved'), errors: ['VALIDATION_ERROR', 'CONFLICT'] });
  registry.register({ method: 'post', path: '/report-cards/generate', operationId: 'generateReportCards', summary: 'Create the card of every student in a class for a term, so each has an id. Safe to repeat: nothing already entered is changed. A teacher can do this only for the class they lead', tags, roles: PERMISSIONS['report-cards:generate'], request: { body: generateBody }, success: done(z.object({ classArm: z.object({ id: z.string(), name: z.string() }), term: z.object({ id: z.string(), name: z.string() }), published: z.boolean(), locked: z.boolean(), classSize: num, cards: z.array(z.object({ id: z.string(), studentId: z.string(), name: z.string(), admissionNo: z.string(), status: cardStatus, position: num, marksObtained: z.number(), marksObtainable: z.number(), percentage: z.number().nullable() })) }), 'The cards'), errors: ['NOT_FOUND', 'VALIDATION_ERROR'] });
  registry.register({ method: 'get', path: '/report-cards/class/{classArmId}/pdf', operationId: 'getClassReportCardsPdf', summary: 'Staff only: every card of a class and term in one PDF, one A4 page each, best position first. Unpublished cards are marked provisional. A teacher gets only the class they lead', tags, roles: PERMISSIONS['report-cards:generate'], request: { params: classCardsPdfSchemas.params, query: classCardsPdfSchemas.query }, binaryResponse: 'application/pdf', success: { status: 200, description: 'The PDF', data: z.null() }, errors: ['NOT_FOUND'] });
  registry.register({ method: 'get', path: '/report-cards/{id}', operationId: 'getReportCard', summary: 'One report card as JSON. The class teacher and admins see it at any stage; a student or a parent sees it only once published, and not while it is withheld for fees', tags, roles: cards, request: { params: idParams }, success: done(cardView, 'The card'), errors: ['NOT_FOUND', 'CONFLICT'] });
  registry.register({ method: 'get', path: '/report-cards/{id}/pdf', operationId: 'getReportCardPdfById', summary: 'One report card as a printable A4 PDF, with the school logo, motto, principal\'s signature and stamp. Same access rules as the JSON card', tags, roles: cards, request: { params: idParams }, binaryResponse: 'application/pdf', success: { status: 200, description: 'The PDF', data: z.null() }, errors: ['NOT_FOUND', 'CONFLICT'] });
  registry.register({ method: 'patch', path: '/report-cards/{id}/attendance', operationId: 'setReportCardAttendance', summary: 'Class teacher: type in the school and/or activities attendance. Anything sent for school replaces the figures taken from the attendance module; send null to go back to them. Not allowed once results are locked', tags, roles: PERMISSIONS['report-cards:compile'], request: { params: idParams, body: attendanceBody }, success: done(cardView, 'Saved'), errors: ['NOT_FOUND', 'VALIDATION_ERROR', 'RESULT_LOCKED'] });
  registry.register({ method: 'patch', path: '/report-cards/{id}/comments', operationId: 'setReportCardComments', summary: 'The class teacher sets classTeacherComment, an admin sets principalComment. Neither may set the other\'s. Up to 300 characters; null clears. Not allowed once results are locked', tags, roles: PERMISSIONS['report-cards:comment'], request: { params: idParams, body: commentsBody }, success: done(cardView, 'Saved'), errors: ['NOT_FOUND', 'FORBIDDEN', 'VALIDATION_ERROR', 'RESULT_LOCKED'] });
  registry.register({ method: 'get', path: '/students/{id}/report-cards', operationId: 'listStudentReportCards', summary: 'A student\'s report cards, oldest term first. Parents and students get published cards only, and not those withheld for fees', tags, roles: [ROLES.SUPER_ADMIN, ROLES.ADMIN, ROLES.PARENT, ROLES.STUDENT], request: { params: idParams }, success: done(z.array(cardView), 'The cards'), errors: ['NOT_FOUND'] });
}