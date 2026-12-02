import { Router, type Request, type RequestHandler } from 'express';
import multer from 'multer';
import { AppError } from '../../common/errors/AppError';
import { authorize } from '../../common/middleware/authorize';
import { validate, type Validated } from '../../common/middleware/validate';
import { sendSuccess } from '../../common/utils/apiResponse';
import { detectImageType } from '../../common/utils/image';
import { contextOf, requireUser } from '../../common/utils/request';
import { userPhotoSchemas } from './photo.schema';
import type { UserPhotoService } from './photo.service';

const uploadImage = multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024, files: 1, fields: 0 } });

/** The attached picture, checked by what it really is and not by what the client says it is. */
function imageOf(req: Request): Buffer {
  const file = req.file;
  if (!file || !detectImageType(file.buffer)) {
    throw new AppError('VALIDATION_ERROR', { details: [{ field: 'file', issue: 'Attach a JPEG, PNG or WebP image in the "file" field' }] });
  }
  return file.buffer;
}

export function createUserPhotoRouter(deps: { service: UserPhotoService; authenticate: RequestHandler }): Router {
  const { service, authenticate: auth } = deps;
  const router = Router();

  router.put('/me/photo', auth, authorize('profile-photo:self'), uploadImage.single('file'), validate({}), async (req, res) => {
    const user = requireUser(req);
    sendSuccess(res, await service.set(user, user.id, imageOf(req), contextOf(req)));
  });
  router.delete('/me/photo', auth, authorize('profile-photo:self'), validate({}), async (req, res) => {
    const user = requireUser(req);
    sendSuccess(res, await service.remove(user, user.id, contextOf(req)));
  });

  router.put('/users/:id/photo', auth, authorize('profile-photo:manage'), uploadImage.single('file'), validate(userPhotoSchemas), async (req, res) => {
    const { params } = req.validated as Validated<typeof userPhotoSchemas>;
    sendSuccess(res, await service.set(requireUser(req), params.id, imageOf(req), contextOf(req)));
  });
  router.delete('/users/:id/photo', auth, authorize('profile-photo:manage'), validate(userPhotoSchemas), async (req, res) => {
    const { params } = req.validated as Validated<typeof userPhotoSchemas>;
    sendSuccess(res, await service.remove(requireUser(req), params.id, contextOf(req)));
  });

  return router;
}
