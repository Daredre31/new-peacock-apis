import mongoose, { type Model, type Types } from 'mongoose';
import type { AssessmentComponent, GradeBand } from '../settings/assessment';

export const VERSION_STATUS = { DRAFT: 'DRAFT', ACTIVE: 'ACTIVE' } as const;
export type VersionStatus = (typeof VERSION_STATUS)[keyof typeof VERSION_STATUS];

interface VersionDocument {
  number: number; name: string; status: VersionStatus;
  components: Required<AssessmentComponent>[]; bands: GradeBand[]; caTotal: number; examTotal: number;
  /** Empty: the whole school. Otherwise only these classes. */
  classIds: Types.ObjectId[];
  /** The first term the version applies to. Null only for the original version, which applies to every term. */
  effectiveTermId: Types.ObjectId | null; effectiveFrom: Date | null;
  notes: string | null;
  createdBy: Types.ObjectId | null; activatedBy: Types.ObjectId | null; activatedAt: Date | null;
  createdAt: Date; updatedAt: Date;
}
type Row = VersionDocument & { _id: Types.ObjectId };

const schema = new mongoose.Schema<VersionDocument>(
  {
    number: { type: Number, required: true },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    status: { type: String, enum: Object.values(VERSION_STATUS), default: VERSION_STATUS.DRAFT },
    components: { type: mongoose.Schema.Types.Mixed, default: [] },
    bands: { type: mongoose.Schema.Types.Mixed, default: [] },
    caTotal: { type: Number, default: 0 },
    examTotal: { type: Number, default: 0 },
    classIds: { type: [mongoose.Schema.Types.ObjectId], default: [] },
    effectiveTermId: { type: mongoose.Schema.Types.ObjectId, default: null },
    effectiveFrom: { type: Date, default: null },
    notes: { type: String, default: null, maxlength: 500 },
    createdBy: { type: mongoose.Schema.Types.ObjectId, default: null },
    activatedBy: { type: mongoose.Schema.Types.ObjectId, default: null },
    activatedAt: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false, minimize: false },
);
schema.index({ number: 1 }, { unique: true });
schema.index({ status: 1, effectiveFrom: -1 });

const VersionModel: Model<VersionDocument> =
  (mongoose.models.AssessmentVersion as Model<VersionDocument> | undefined) ?? mongoose.model<VersionDocument>('AssessmentVersion', schema);

export interface VersionRecord {
  id: string; number: number; name: string; status: VersionStatus;
  components: Required<AssessmentComponent>[]; bands: GradeBand[]; caTotal: number; examTotal: number;
  classIds: string[]; effectiveTermId: string | null; effectiveFrom: Date | null; notes: string | null; activatedAt: Date | null;
}
export interface VersionContent {
  name: string; components: Required<AssessmentComponent>[]; bands: GradeBand[]; caTotal: number; examTotal: number; classIds: string[]; notes: string | null;
}

const OBJECT_ID = /^[a-f0-9]{24}$/;
const toRecord = (r: Row): VersionRecord => ({
  id: r._id.toString(), number: r.number, name: r.name, status: r.status, components: r.components ?? [], bands: r.bands ?? [],
  caTotal: r.caTotal ?? 0, examTotal: r.examTotal ?? 0, classIds: (r.classIds ?? []).map(String),
  effectiveTermId: r.effectiveTermId?.toString() ?? null, effectiveFrom: r.effectiveFrom ?? null, notes: r.notes ?? null, activatedAt: r.activatedAt ?? null,
});

async function findById(id: string): Promise<VersionRecord | null> {
  if (!OBJECT_ID.test(id)) return null;
  const row = await VersionModel.findById(id).lean<Row>();
  return row ? toRecord(row) : null;
}
const findByNumber = async (number: number): Promise<VersionRecord | null> => {
  const row = await VersionModel.findOne({ number }).lean<Row>();
  return row ? toRecord(row) : null;
};
const list = async (): Promise<VersionRecord[]> => (await VersionModel.find({}).sort({ number: -1 }).lean<Row[]>()).map(toRecord);
const listActive = async (): Promise<VersionRecord[]> => (await VersionModel.find({ status: VERSION_STATUS.ACTIVE }).lean<Row[]>()).map(toRecord);
const count = (): Promise<number> => VersionModel.countDocuments({});

const fieldsOf = (c: VersionContent) => ({
  name: c.name, components: c.components, bands: c.bands, caTotal: c.caTotal, examTotal: c.examTotal,
  classIds: c.classIds, notes: c.notes,
});

/** A new draft, numbered after the highest number. Two admins creating at once cannot share a number: the unique index refuses the second, and it retries. */
async function createDraft(content: VersionContent, createdBy: string): Promise<VersionRecord> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const last = await VersionModel.findOne({}).sort({ number: -1 }).select({ number: 1 }).lean<{ number: number }>();
    try {
      const row = await VersionModel.create({ ...fieldsOf(content), number: (last?.number ?? 0) + 1, status: VERSION_STATUS.DRAFT, createdBy });
      return toRecord(row.toObject() as Row);
    } catch (err) {
      if (typeof err === 'object' && err !== null && 'code' in err && err.code === 11000 && attempt < 2) continue;
      throw err;
    }
  }
  throw new Error('Could not number the assessment version');
}

/** The original version (number 1), made from the structure the school was already using. Safe to call twice. */
async function createBase(content: VersionContent): Promise<VersionRecord> {
  try {
    const row = await VersionModel.create({ ...fieldsOf(content), number: 1, status: VERSION_STATUS.ACTIVE, activatedAt: new Date() });
    return toRecord(row.toObject() as Row);
  } catch (err) {
    const existing = await findByNumber(1);
    if (existing) return existing;
    throw err;
  }
}

async function updateDraft(id: string, content: Partial<VersionContent>): Promise<VersionRecord | null> {
  const set = Object.fromEntries(Object.entries(fieldsOf(content as VersionContent)).filter(([, v]) => v !== undefined));
  const row = await VersionModel.findOneAndUpdate({ _id: id, status: VERSION_STATUS.DRAFT }, { $set: set }, { new: true }).lean<Row>();
  return row ? toRecord(row) : null;
}

/** Only a draft can be deleted. The filter makes the check and the delete one step. */
async function removeDraft(id: string): Promise<boolean> {
  const result = await VersionModel.deleteOne({ _id: id, status: VERSION_STATUS.DRAFT });
  return result.deletedCount === 1;
}

async function activate(id: string, termId: string, from: Date, by: string): Promise<VersionRecord | null> {
  const row = await VersionModel.findOneAndUpdate(
    { _id: id, status: VERSION_STATUS.DRAFT },
    { $set: { status: VERSION_STATUS.ACTIVE, effectiveTermId: termId, effectiveFrom: from, activatedBy: by, activatedAt: new Date() } },
    { new: true },
  ).lean<Row>();
  return row ? toRecord(row) : null;
}

/** The old single grading scale, edited in place while the school still has only its original version. */
async function replaceContent(id: string, content: VersionContent): Promise<VersionRecord | null> {
  const row = await VersionModel.findByIdAndUpdate(id, { $set: fieldsOf(content) }, { new: true }).lean<Row>();
  return row ? toRecord(row) : null;
}

export const assessmentRepository = { findById, findByNumber, list, listActive, count, createDraft, createBase, updateDraft, removeDraft, activate, replaceContent };
