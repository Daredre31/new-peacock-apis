import { z } from 'zod';
import { PERMISSIONS } from '../../config/constants';
import type { OpenApiRegistry } from '../../openapi/registry';

const idParams = z.object({ id: z.string().regex(/^[a-f0-9]{24}$/) });
export const userPhotoSchemas = { params: idParams };

const photoView = z.object({ userId: z.string(), photoUrl: z.string().nullable() });

export function registerUserPhotoOperations(registry: OpenApiRegistry): void {
  const tags = ['profile-photo'];
  const own = PERMISSIONS['profile-photo:self'];
  const manage = PERMISSIONS['profile-photo:manage'];
  const done = { status: 200, description: 'Done', data: photoView };
  const fileNote = 'field "file", JPEG, PNG or WebP, max 2 MB. Cropped around the face and stored in Cloudinary, only the URL is saved. Applies immediately';

  registry.register({ method: 'put', path: '/me/photo', operationId: 'uploadMyPhoto', summary: `Upload or replace your own profile picture (${fileNote}). For a super admin, admin, teacher or parent. Students use /students/{id}/passport-photo`, tags, roles: own, upload: true, success: done, errors: ['VALIDATION_ERROR', 'SERVICE_UNAVAILABLE'] });
  registry.register({ method: 'delete', path: '/me/photo', operationId: 'deleteMyPhoto', summary: 'Remove your own profile picture', tags, roles: own, success: done });
  registry.register({ method: 'put', path: '/users/{id}/photo', operationId: 'uploadUserPhoto', summary: `Upload or replace the profile picture of a staff member or parent you may manage (${fileNote}). Admins manage teachers and parents; the super admin also manages admins. Students are not included`, tags, roles: manage, request: { params: idParams }, upload: true, success: done, errors: ['NOT_FOUND', 'FORBIDDEN', 'VALIDATION_ERROR', 'SERVICE_UNAVAILABLE'] });
  registry.register({ method: 'delete', path: '/users/{id}/photo', operationId: 'deleteUserPhoto', summary: 'Remove the profile picture of a staff member or parent you may manage', tags, roles: manage, request: { params: idParams }, success: done, errors: ['NOT_FOUND', 'FORBIDDEN'] });
}
