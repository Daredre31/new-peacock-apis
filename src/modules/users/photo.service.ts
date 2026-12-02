import { AppError } from '../../common/errors/AppError';
import { assertCanManageRole } from '../../common/scope';
import { logger } from '../../common/utils/logger';
import { ROLES, type Role } from '../../config/constants';
import type { ImageStore } from '../../integrations/imageStore';
import { recordSafely, type AuditPort } from '../audit/audit.port';
import type { userRepository } from './user.repository';

interface Actor { id: string; role: Role }
interface Context { ip: string; requestId: string }

/** One fixed image id per person: uploading again replaces the old picture in place, so nothing is left behind. */
const publicIdOf = (userId: string): string => `peacock/users/${userId}`;

/** The profile picture of a super admin, admin, teacher or parent. Students keep their passport photo flow, which an admin approves. */
export function createUserPhotoService(deps: {
  users: Pick<typeof userRepository, 'findById' | 'setPhoto'>;
  images: ImageStore;
  audit: AuditPort;
}) {
  const { users, images, audit } = deps;

  /** Yourself, or someone whose account your role may manage. */
  async function target(actor: Actor, userId: string) {
    const user = await users.findById(userId);
    if (!user) throw new AppError('NOT_FOUND');
    if (user.role === ROLES.STUDENT) throw new AppError('FORBIDDEN', { message: 'A student photo goes through the passport photo flow' });
    if (actor.id !== user.id) assertCanManageRole(actor.role, user.role);
    return user;
  }

  const log = (action: string, actor: Actor, ctx: Context, userId: string, before: string | null, after: string | null) =>
    recordSafely(audit, { action, actorId: actor.id, entityType: 'user', entityId: userId, ip: ctx.ip, requestId: ctx.requestId, before: { photoUrl: before }, after: { photoUrl: after } });

  return {
    async set(actor: Actor, userId: string, image: Buffer, ctx: Context): Promise<{ userId: string; photoUrl: string | null }> {
      const user = await target(actor, userId);
      const stored = await images.upload(image, publicIdOf(userId));
      await users.setPhoto(userId, stored.url);
      await log('USER_PHOTO_SET', actor, ctx, userId, user.photoUrl, stored.url);
      return { userId, photoUrl: stored.url };
    },

    async remove(actor: Actor, userId: string, ctx: Context): Promise<{ userId: string; photoUrl: string | null }> {
      const user = await target(actor, userId);
      if (user.photoUrl) {
        // A failed delete only leaves a stray file, so it must not stop the picture being cleared.
        await images.remove(publicIdOf(userId)).catch((err: unknown) => logger.warn({ err }, 'could not remove a profile picture'));
        await users.setPhoto(userId, null);
        await log('USER_PHOTO_REMOVED', actor, ctx, userId, user.photoUrl, null);
      }
      return { userId, photoUrl: null };
    },

    /** Used when an account is deleted. */
    async purge(userId: string): Promise<void> {
      await images.remove(publicIdOf(userId)).catch((err: unknown) => logger.warn({ err }, 'could not remove a profile picture'));
    },
  };
}

export type UserPhotoService = ReturnType<typeof createUserPhotoService>;
