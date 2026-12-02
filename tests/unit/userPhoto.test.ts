import { describe, expect, it } from 'vitest';
import { createUserPhotoService } from '../../src/modules/users/photo.service';
import { ROLES, type Role } from '../../src/config/constants';

const ctx = { ip: '127.0.0.1', requestId: 'r1' };
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

function setup(users: Record<string, { role: Role; photoUrl: string | null }>) {
  const stored = new Map<string, string>();
  const removed: string[] = [];
  const audited: string[] = [];
  const service = createUserPhotoService({
    users: {
      findById: async (id: string) => (users[id] ? ({ id, ...users[id] } as never) : null),
      setPhoto: async (id: string, url: string | null) => { if (users[id]) users[id].photoUrl = url; return Boolean(users[id]); },
    },
    images: {
      upload: async (_b: Buffer, publicId: string) => { stored.set(publicId, `https://img/${publicId}`); return { url: `https://img/${publicId}` }; },
      remove: async (publicId: string) => { removed.push(publicId); stored.delete(publicId); },
      promote: async () => ({ url: '' }),
    },
    audit: { record: async (e: { action: string }) => { audited.push(e.action); } } as never,
  });
  return { service, stored, removed, audited, users };
}

describe('profile photo', () => {
  it('lets a teacher set and remove their own picture', async () => {
    const { service, users, removed, audited } = setup({ t1: { role: ROLES.TEACHER, photoUrl: null } });
    const set = await service.set({ id: 't1', role: ROLES.TEACHER }, 't1', png, ctx);
    expect(set.photoUrl).toBe('https://img/peacock/users/t1');
    expect(users.t1?.photoUrl).toBe('https://img/peacock/users/t1');
    const gone = await service.remove({ id: 't1', role: ROLES.TEACHER }, 't1', ctx);
    expect(gone.photoUrl).toBe(null);
    expect(removed).toEqual(['peacock/users/t1']);
    expect(audited).toEqual(['USER_PHOTO_SET', 'USER_PHOTO_REMOVED']);
  });

  it('lets an admin set a teacher or parent picture, but never an admin or super admin one', async () => {
    const { service } = setup({ t1: { role: ROLES.TEACHER, photoUrl: null }, p1: { role: ROLES.PARENT, photoUrl: null }, a2: { role: ROLES.ADMIN, photoUrl: null }, s1: { role: ROLES.SUPER_ADMIN, photoUrl: null } });
    const admin = { id: 'a1', role: ROLES.ADMIN };
    expect((await service.set(admin, 't1', png, ctx)).photoUrl).not.toBe(null);
    expect((await service.set(admin, 'p1', png, ctx)).photoUrl).not.toBe(null);
    await expect(service.set(admin, 'a2', png, ctx)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(service.set(admin, 's1', png, ctx)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('lets the super admin manage an admin, and anyone manage themselves', async () => {
    const { service } = setup({ a2: { role: ROLES.ADMIN, photoUrl: null } });
    expect((await service.set({ id: 's1', role: ROLES.SUPER_ADMIN }, 'a2', png, ctx)).photoUrl).not.toBe(null);
    expect((await service.set({ id: 'a2', role: ROLES.ADMIN }, 'a2', png, ctx)).photoUrl).not.toBe(null);
  });

  it('refuses a teacher touching someone else, and any student', async () => {
    const { service } = setup({ t2: { role: ROLES.TEACHER, photoUrl: null }, st: { role: ROLES.STUDENT, photoUrl: null } });
    await expect(service.set({ id: 't1', role: ROLES.TEACHER }, 't2', png, ctx)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(service.set({ id: 'a1', role: ROLES.ADMIN }, 'st', png, ctx)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('answers not found for an unknown account and does nothing when removing a picture that was never set', async () => {
    const { service, removed } = setup({ t1: { role: ROLES.TEACHER, photoUrl: null } });
    await expect(service.set({ id: 'a1', role: ROLES.ADMIN }, 'nobody', png, ctx)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await service.remove({ id: 't1', role: ROLES.TEACHER }, 't1', ctx);
    expect(removed).toEqual([]);
  });
});
