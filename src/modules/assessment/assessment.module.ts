import { Router } from 'express';
import { authorize } from '../../common/middleware/authorize';
import { validate, type Validated } from '../../common/middleware/validate';
import { sendCreated, sendSuccess } from '../../common/utils/apiResponse';
import { contextOf, requireUser } from '../../common/utils/request';
import { sessionRepository } from '../academics/session.repository';
import { structureRepository } from '../academics/structure.repository';
import type { AuditService } from '../audit/audit.service';
import type { AuthModule } from '../auth/auth.module';
import { scoreRepository } from '../results/score.repository';
import { settingsRepository } from '../settings/settings.repository';
import { assessmentRepository } from './assessment.repository';
import { activateVersionSchemas, activeSchemas, createVersionSchemas, idSchemas, reprocessSchemas, updateVersionSchemas } from './assessment.schema';
import { createAssessmentService } from './assessment.service';

export function createAssessmentModule(deps: { audit: AuditService; auth: AuthModule }) {
  const auth = deps.auth.middleware.authenticate;
  const service = createAssessmentService({
    repo: assessmentRepository, legacy: settingsRepository, sessions: sessionRepository, structure: structureRepository, scores: scoreRepository, audit: deps.audit,
  });

  const router = Router();
  router.get('/assessment/versions', auth, authorize('assessment:read'), validate({}), async (_req, res) => {
    sendSuccess(res, await service.list());
  });
  router.post('/assessment/versions', auth, authorize('assessment:configure'), validate(createVersionSchemas), async (req, res) => {
    const { body } = req.validated as Validated<typeof createVersionSchemas>;
    sendCreated(res, await service.create(requireUser(req), body, contextOf(req)));
  });
  router.get('/assessment/versions/:id', auth, authorize('assessment:read'), validate(idSchemas), async (req, res) => {
    const { params } = req.validated as Validated<typeof idSchemas>;
    sendSuccess(res, await service.get(params.id));
  });
  router.put('/assessment/versions/:id', auth, authorize('assessment:configure'), validate(updateVersionSchemas), async (req, res) => {
    const { params, body } = req.validated as Validated<typeof updateVersionSchemas>;
    sendSuccess(res, await service.update(requireUser(req), params.id, body, contextOf(req)));
  });
  router.delete('/assessment/versions/:id', auth, authorize('assessment:configure'), validate(idSchemas), async (req, res) => {
    const { params } = req.validated as Validated<typeof idSchemas>;
    await service.remove(requireUser(req), params.id, contextOf(req));
    sendSuccess(res, null);
  });
  router.post('/assessment/versions/:id/activate', auth, authorize('assessment:activate'), validate(activateVersionSchemas), async (req, res) => {
    const { params, body } = req.validated as Validated<typeof activateVersionSchemas>;
    sendSuccess(res, await service.activate(requireUser(req), params.id, body.effectiveTermId, contextOf(req)));
  });
  router.get('/assessment/active', auth, authorize('assessment:read'), validate(activeSchemas), async (req, res) => {
    const { query } = req.validated as Validated<typeof activeSchemas>;
    sendSuccess(res, query.classArmId ? await service.forArmTerm(query.classArmId, query.termId) : await service.forTerm(query.termId));
  });
  router.post('/assessment/reprocess', auth, authorize('assessment:reprocess'), validate(reprocessSchemas), async (req, res) => {
    const { body } = req.validated as Validated<typeof reprocessSchemas>;
    sendSuccess(res, await service.reprocess(requireUser(req), body, contextOf(req)));
  });

  return { router, service };
}
