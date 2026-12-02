import { z } from 'zod';
import { PERMISSIONS } from '../../config/constants';
import type { OpenApiRegistry } from '../../openapi/registry';
import { band, component } from '../settings/settings.schema';

const objectId = z.string().regex(/^[a-f0-9]{24}$/);
const idParams = z.object({ id: objectId });
export const idSchemas = { params: idParams };

/** A component of a version states its type, so nothing has to guess which part is the exam. */
const versionComponent = component.extend({ type: z.enum(['CA', 'EXAM']), enabled: z.boolean().default(true) });
const fields = {
  components: z.array(versionComponent).min(1).max(12).optional(),
  bands: z.array(band).min(2).max(12).optional(),
  classIds: z.array(objectId).max(30).optional(),
  caTotal: z.number().int().min(0).max(100).optional(),
  examTotal: z.number().int().min(0).max(100).optional(),
  notes: z.string().trim().max(500).nullable().optional(),
};
const createBody = z.object({ name: z.string().trim().min(2).max(80), copyFromId: objectId.optional(), ...fields }).strict();
const updateBody = z.object({ name: z.string().trim().min(2).max(80).optional(), ...fields }).strict()
  .refine((b) => Object.values(b).some((v) => v !== undefined), { message: 'Nothing to update', path: ['name'] });
const activateBody = z.object({ effectiveTermId: objectId }).strict();
const reprocessBody = z.object({ classArmId: objectId, termId: objectId, versionId: objectId, reason: z.string().trim().min(5).max(500) }).strict();
const activeQuery = z.object({ termId: objectId, classArmId: objectId.optional() });

export const createVersionSchemas = { body: createBody };
export const updateVersionSchemas = { params: idParams, body: updateBody };
export const activateVersionSchemas = { params: idParams, body: activateBody };
export const reprocessSchemas = { body: reprocessBody };
export const activeSchemas = { query: activeQuery };

const componentView = z.object({ key: z.string(), name: z.string(), max: z.number(), type: z.enum(['CA', 'EXAM']), order: z.number().int(), enabled: z.boolean() });
const bandView = z.object({ grade: z.string(), min: z.number(), remark: z.string() });
const versionView = z.object({
  id: z.string(), number: z.number().int(), name: z.string(), status: z.enum(['DRAFT', 'ACTIVE']),
  components: z.array(componentView), bands: z.array(bandView), caTotal: z.number(), examTotal: z.number(),
  classIds: z.array(z.string()), classes: z.array(z.object({ id: z.string(), name: z.string() })),
  effectiveTerm: z.object({ id: z.string(), name: z.string() }).nullable(), notes: z.string().nullable(), activatedAt: z.string().nullable(),
  issues: z.array(z.object({ field: z.string(), issue: z.string() })).describe('Empty when the structure is valid. A version with issues cannot be activated'),
});
const activeView = z.object({
  components: z.array(componentView).describe('Only the components in use, in display order. These are the score entry fields'),
  bands: z.array(bandView), versionId: z.string().optional(), version: z.number().int().optional(), caTotal: z.number().optional(), examTotal: z.number().optional(),
});

export function registerAssessmentOperations(registry: OpenApiRegistry): void {
  const tags = ['assessment'];
  const done = (data: z.ZodType, description = 'Done', status = 200) => ({ status, description, data });
  const read = PERMISSIONS['assessment:read'];
  const configure = PERMISSIONS['assessment:configure'];

  registry.register({ method: 'get', path: '/assessment/versions', operationId: 'listAssessmentVersions', summary: 'Every assessment structure the school has had, newest first. Version 1 is the structure the school started with', tags, roles: read, success: done(z.array(versionView), 'The versions') });
  registry.register({ method: 'post', path: '/assessment/versions', operationId: 'createAssessmentVersion', summary: 'Start a draft. It copies copyFromId (default: the structure in force today), and any field you send replaces the copy. A draft can be edited freely and is not used until activated', tags, roles: configure, request: { body: createBody }, success: done(versionView, 'Created', 201), errors: ['NOT_FOUND', 'VALIDATION_ERROR'] });
  registry.register({ method: 'get', path: '/assessment/versions/{id}', operationId: 'getAssessmentVersion', summary: 'One version with its components, grade bands, classes and any issues that stop it being activated', tags, roles: read, request: { params: idParams }, success: done(versionView, 'The version'), errors: ['NOT_FOUND'] });
  registry.register({ method: 'put', path: '/assessment/versions/{id}', operationId: 'updateAssessmentVersion', summary: 'Edit a draft: add, rename, reorder, enable or disable components, change maximums, CA/exam totals, grade bands or classes. An active version never changes', tags, roles: configure, request: { params: idParams, body: updateBody }, success: done(versionView, 'Saved'), errors: ['NOT_FOUND', 'CONFLICT', 'VALIDATION_ERROR'] });
  registry.register({ method: 'delete', path: '/assessment/versions/{id}', operationId: 'deleteAssessmentVersion', summary: 'Delete a draft that was never activated', tags, roles: configure, request: { params: idParams }, success: done(z.null(), 'Deleted'), errors: ['NOT_FOUND', 'CONFLICT'] });
  registry.register({ method: 'post', path: '/assessment/versions/{id}/activate', operationId: 'activateAssessmentVersion', summary: 'Make a valid draft the structure for every term from effectiveTermId on. Scores already entered keep the version they were entered under, so past results and report cards never change', tags, roles: PERMISSIONS['assessment:activate'], request: { params: idParams, body: activateBody }, success: done(versionView, 'Activated'), errors: ['NOT_FOUND', 'CONFLICT', 'VALIDATION_ERROR'] });
  registry.register({ method: 'get', path: '/assessment/active', operationId: 'getActiveAssessment', summary: 'The structure that applies to a term, and to a class arm when classArmId is given (a class with scores keeps the version they were entered under). Use components to draw the score entry fields', tags, roles: read, request: { query: activeQuery }, success: done(activeView, 'The structure'), errors: ['NOT_FOUND'] });
  registry.register({ method: 'post', path: '/assessment/reprocess', operationId: 'reprocessAssessment', summary: 'Super admin: move one class\'s unpublished scores in a term onto another active version. Refused for published or locked results and for scores that do not fit the new structure. The reason is audited', tags, roles: PERMISSIONS['assessment:reprocess'], request: { body: reprocessBody }, success: done(z.object({ moved: z.number().int(), version: z.number().int() }), 'Moved'), errors: ['NOT_FOUND', 'CONFLICT', 'VALIDATION_ERROR'] });
}
