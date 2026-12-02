import mongoose, { type Model, type Types } from 'mongoose';

export const CONDUCT = ['EXCELLENT', 'VERY_GOOD', 'GOOD', 'FAIR', 'POOR'] as const;
export type Conduct = (typeof CONDUCT)[number];

export const REPORT_LEVELS = ['PRIMARY', 'JSS', 'SSS'] as const;
export type ReportLevel = (typeof REPORT_LEVELS)[number];

export interface AttendanceSummary { present: number; absent: number; late: number; excused: number; days: number; rate: number | null }
/** Figures typed in by the class teacher. `total` is the times the school opened, or the times the activity was held. */
export interface AttendanceFigures { total: number; present: number; late: number; absent: number }

interface ReportCardDocument {
  studentId: Types.ObjectId; classArmId: Types.ObjectId; termId: Types.ObjectId;
  conduct: Conduct | null; remark: string | null; attendance: AttendanceSummary | null;
  /** Added with the new card layout. Older cards do not have them, so every read treats a missing value as null. */
  schoolFigures?: AttendanceFigures | null; activities?: AttendanceFigures | null;
  principalComment?: string | null; remarkAt?: Date | null; principalCommentAt?: Date | null;
  updatedBy: Types.ObjectId | null; createdAt: Date; updatedAt: Date;
}
type Row = ReportCardDocument & { _id: Types.ObjectId };

const schema = new mongoose.Schema<ReportCardDocument>(
  {
    studentId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    classArmId: { type: mongoose.Schema.Types.ObjectId, ref: 'ClassArm', required: true },
    termId: { type: mongoose.Schema.Types.ObjectId, ref: 'Term', required: true },
    conduct: { type: String, enum: CONDUCT, default: null },
    remark: { type: String, default: null, maxlength: 300 },
    attendance: { type: mongoose.Schema.Types.Mixed, default: null },
    schoolFigures: { type: mongoose.Schema.Types.Mixed, default: null },
    activities: { type: mongoose.Schema.Types.Mixed, default: null },
    principalComment: { type: String, default: null, maxlength: 300 },
    remarkAt: { type: Date, default: null },
    principalCommentAt: { type: Date, default: null },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, default: null },
  },
  { timestamps: true, versionKey: false },
);
schema.index({ studentId: 1, termId: 1 }, { unique: true });
schema.index({ classArmId: 1, termId: 1 });

const ReportCardModel: Model<ReportCardDocument> =
  (mongoose.models.ReportCard as Model<ReportCardDocument> | undefined) ?? mongoose.model<ReportCardDocument>('ReportCard', schema);

export interface ReportCardRecord {
  id: string; studentId: string; classArmId: string; termId: string;
  conduct: Conduct | null; remark: string | null; attendance: AttendanceSummary | null;
  schoolFigures: AttendanceFigures | null; activities: AttendanceFigures | null;
  principalComment: string | null; remarkAt: Date | null; principalCommentAt: Date | null;
}

const toRecord = (r: Row): ReportCardRecord => ({
  id: r._id.toString(), studentId: r.studentId.toString(), classArmId: r.classArmId.toString(), termId: r.termId.toString(),
  conduct: r.conduct ?? null, remark: r.remark ?? null, attendance: r.attendance ?? null,
  schoolFigures: r.schoolFigures ?? null, activities: r.activities ?? null,
  principalComment: r.principalComment ?? null, remarkAt: r.remarkAt ?? null, principalCommentAt: r.principalCommentAt ?? null,
});

const OBJECT_ID = /^[a-f0-9]{24}$/;

async function forArmTerm(classArmId: string, termId: string): Promise<Map<string, ReportCardRecord>> {
  const rows = await ReportCardModel.find({ classArmId, termId }).lean<Row[]>();
  return new Map(rows.map((r) => [r.studentId.toString(), toRecord(r)]));
}

async function forStudentTerm(studentId: string, termId: string): Promise<ReportCardRecord | null> {
  const row = await ReportCardModel.findOne({ studentId, termId }).lean<Row>();
  return row ? toRecord(row) : null;
}

async function findById(id: string): Promise<ReportCardRecord | null> {
  if (!OBJECT_ID.test(id)) return null;
  const row = await ReportCardModel.findById(id).lean<Row>();
  return row ? toRecord(row) : null;
}

/** A student's cards, newest term first by creation. Used by the parent and student list. */
async function forStudent(studentId: string): Promise<ReportCardRecord[]> {
  const rows = await ReportCardModel.find({ studentId }).lean<Row[]>();
  return rows.map(toRecord);
}

async function upsertMany(
  entries: { studentId: string; conduct?: Conduct | undefined; remark?: string | null | undefined }[],
  classArmId: string, termId: string, updatedBy: string,
): Promise<void> {
  if (entries.length === 0) return;
  await ReportCardModel.bulkWrite(
    entries.map((e) => ({
      updateOne: {
        filter: { studentId: e.studentId, termId },
        update: { $set: { classArmId, updatedBy, ...(e.conduct !== undefined ? { conduct: e.conduct } : {}), ...(e.remark !== undefined ? { remark: e.remark, remarkAt: e.remark ? new Date() : null } : {}) } },
        upsert: true,
      },
    })),
    { ordered: false },
  );
}

/** Makes sure every student of the class has a card document, so each one has an id. Safe to repeat. */
async function ensureForArm(classArmId: string, termId: string, studentIds: string[], updatedBy: string): Promise<Map<string, ReportCardRecord>> {
  if (studentIds.length > 0) {
    await ReportCardModel.bulkWrite(
      studentIds.map((studentId) => ({
        updateOne: { filter: { studentId, termId }, update: { $setOnInsert: { classArmId, updatedBy } }, upsert: true },
      })),
      { ordered: false },
    );
  }
  return forArmTerm(classArmId, termId);
}

async function snapshotAttendance(classArmId: string, termId: string, summaries: Map<string, AttendanceSummary>): Promise<void> {
  if (summaries.size === 0) return;
  await ReportCardModel.bulkWrite(
    [...summaries].map(([studentId, attendance]) => ({
      updateOne: { filter: { studentId, termId }, update: { $set: { classArmId, attendance } }, upsert: true },
    })),
    { ordered: false },
  );
}

/** Only the fields that are present change. null clears a figure. */
async function setAttendanceFigures(id: string, patch: { schoolFigures?: AttendanceFigures | null | undefined; activities?: AttendanceFigures | null | undefined }, updatedBy: string): Promise<void> {
  const set: Record<string, unknown> = { updatedBy };
  if (patch.schoolFigures !== undefined) set.schoolFigures = patch.schoolFigures;
  if (patch.activities !== undefined) set.activities = patch.activities;
  await ReportCardModel.updateOne({ _id: id }, { $set: set });
}

async function setComments(id: string, patch: { remark?: string | null | undefined; principalComment?: string | null | undefined }, updatedBy: string): Promise<void> {
  const set: Record<string, unknown> = { updatedBy };
  const now = new Date();
  if (patch.remark !== undefined) { set.remark = patch.remark; set.remarkAt = patch.remark ? now : null; }
  if (patch.principalComment !== undefined) { set.principalComment = patch.principalComment; set.principalCommentAt = patch.principalComment ? now : null; }
  await ReportCardModel.updateOne({ _id: id }, { $set: set });
}

// ---- the layout of a card for each stage of the school

interface TemplateDocument {
  level: ReportLevel; title: string; classIds: Types.ObjectId[]; subjectIds: Types.ObjectId[];
  nextTermBegins: Date | null; updatedBy: Types.ObjectId | null; updatedAt: Date;
}
type TemplateRow = TemplateDocument & { _id: Types.ObjectId };

const templateSchema = new mongoose.Schema<TemplateDocument>(
  {
    level: { type: String, enum: REPORT_LEVELS, required: true },
    title: { type: String, required: true, trim: true, maxlength: 100 },
    classIds: { type: [mongoose.Schema.Types.ObjectId], default: [] },
    subjectIds: { type: [mongoose.Schema.Types.ObjectId], default: [] },
    nextTermBegins: { type: Date, default: null },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, default: null },
  },
  { timestamps: { createdAt: false, updatedAt: true }, versionKey: false },
);
templateSchema.index({ level: 1 }, { unique: true });
templateSchema.index({ classIds: 1 });

const TemplateModel: Model<TemplateDocument> =
  (mongoose.models.ReportCardTemplate as Model<TemplateDocument> | undefined) ?? mongoose.model<TemplateDocument>('ReportCardTemplate', templateSchema);

export interface TemplateRecord { level: ReportLevel; title: string; classIds: string[]; subjectIds: string[]; nextTermBegins: string | null }
const toTemplate = (r: TemplateRow): TemplateRecord => ({
  level: r.level, title: r.title, classIds: r.classIds.map(String), subjectIds: r.subjectIds.map(String),
  nextTermBegins: r.nextTermBegins ? r.nextTermBegins.toISOString().slice(0, 10) : null,
});

async function findTemplate(level: ReportLevel): Promise<TemplateRecord | null> {
  const row = await TemplateModel.findOne({ level }).lean<TemplateRow>();
  return row ? toTemplate(row) : null;
}

/** The template that lists this class, if the school has assigned it to one. */
async function templateOfClass(classId: string): Promise<TemplateRecord | null> {
  if (!OBJECT_ID.test(classId)) return null;
  const row = await TemplateModel.findOne({ classIds: classId }).lean<TemplateRow>();
  return row ? toTemplate(row) : null;
}

/** Class ids from the list that another level's template already holds. */
async function classesTakenElsewhere(level: ReportLevel, classIds: string[]): Promise<string[]> {
  if (classIds.length === 0) return [];
  const rows = await TemplateModel.find({ level: { $ne: level }, classIds: { $in: classIds } }).lean<TemplateRow[]>();
  const taken = new Set(rows.flatMap((r) => r.classIds.map(String)));
  return classIds.filter((id) => taken.has(id));
}

async function saveTemplate(data: { level: ReportLevel; title: string; classIds: string[]; subjectIds: string[]; nextTermBegins: string | null }, updatedBy: string): Promise<TemplateRecord> {
  const set = { title: data.title, classIds: data.classIds, subjectIds: data.subjectIds, nextTermBegins: data.nextTermBegins ? new Date(`${data.nextTermBegins}T00:00:00.000Z`) : null, updatedBy };
  const row = await TemplateModel.findOneAndUpdate({ level: data.level }, { $set: set }, { new: true, upsert: true }).lean<TemplateRow>();
  if (!row) throw new Error('Report card template was not saved');
  return toTemplate(row);
}

export const reportCardRepository = {
  forArmTerm, forStudentTerm, findById, forStudent, upsertMany, ensureForArm, snapshotAttendance, setAttendanceFigures, setComments,
  findTemplate, templateOfClass, classesTakenElsewhere, saveTemplate,
};
