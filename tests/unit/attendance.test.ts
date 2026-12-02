import { describe, expect, it } from 'vitest';
import { addDays, schoolToday } from '../../src/common/utils/dates';
import { ROLES } from '../../src/config/constants';
import { createAttendanceService } from '../../src/modules/attendance/attendance.service';

const ctx = { ip: '127.0.0.1', requestId: 'r1' };
const teacher = { id: 't1', role: ROLES.TEACHER };
const admin = { id: 'a1', role: ROLES.ADMIN };

/** A term that began 60 days ago and ends 60 days from now, with in-memory attendance and breaks. */
function setup(locked = false) {
  const today = schoolToday();
  const start = addDays(today, -60);
  const term = { id: 'term1', name: 'Term', sessionId: 'sess1', startDate: new Date(`${start}T00:00:00Z`), endDate: new Date(`${addDays(today, 60)}T00:00:00Z`), locked };
  const marks: { date: string; classArmId: string; studentId: string }[] = [];
  const breaks: { id: string; name: string; type: 'PUBLIC_HOLIDAY' | 'TERM_BREAK' | 'OTHER'; startDate: string; endDate: string }[] = [];
  const within = (d: string, a: string, b: string) => d >= a && d <= b;

  const service = createAttendanceService({
    repo: {
      findBreakOn: async (d: string) => breaks.find((b) => within(d, b.startDate, b.endDate)) ?? null,
      listBreaks: async (from?: string, to?: string) => breaks.filter((b) => (!to || b.startDate <= to) && (!from || b.endDate >= from)),
      findBreak: async (id: string) => breaks.find((b) => b.id === id) ?? null,
      createBreak: async (data: { name: string; type: 'PUBLIC_HOLIDAY'; startDate: string; endDate: string }) => { const b = { id: `b${breaks.length + 1}`, ...data }; breaks.push(b); return b; },
      deleteBreak: async (id: string) => { const i = breaks.findIndex((b) => b.id === id); if (i >= 0) breaks.splice(i, 1); return i >= 0; },
      countMarks: async (from: string, to: string) => marks.filter((m) => within(m.date, from, to)).length,
      clearMarks: async (from: string, to: string) => { const keep = marks.filter((m) => !within(m.date, from, to)); const n = marks.length - keep.length; marks.length = 0; marks.push(...keep); return n; },
      markedDates: async (armId: string, from: string, to: string) => [...new Set(marks.filter((m) => m.classArmId === armId && within(m.date, from, to)).map((m) => m.date))],
      noticesCovering: async () => [],
      upsertAttendance: async (rows: { date: string; classArmId: string; studentId: string }[]) => { for (const r of rows) marks.push({ date: r.date, classArmId: r.classArmId, studentId: r.studentId }); },
    } as never,
    scope: { assertCanAccessStudent: async () => undefined, assertCanMarkAttendance: async () => undefined },
    enrolments: { forStudents: async () => new Map(), studentIdsInArms: async () => ['s1', 's2'] },
    sessions: { findTermByDate: async (d: string) => (within(d, start, addDays(today, 60)) ? term : null), findCurrentSession: async () => null, findTerm: async () => term } as never,
    structure: { findArm: async () => ({ id: 'arm1' }) } as never,
    students: { nameMap: async () => new Map() },
    staff: { nameMap: async () => new Map(), activeUserIds: async () => new Set() },
    teacherArms: { armIdsOf: async () => ['arm1'] },
    notifier: { notify: async () => undefined } as never,
    events: { onDecided: () => undefined } as never,
    audit: { record: async () => undefined } as never,
  });
  const mark = (actor: typeof teacher, date: string) => service.markClassDay(actor, 'arm1', { date, entries: [{ studentId: 's1', status: 'PRESENT' }, { studentId: 's2', status: 'ABSENT' }] }, ctx);
  return { service, mark, today, start, marks, breaks };
}

describe('teachers marking earlier days', () => {
  it('lets a teacher mark a day well over 14 days ago, and the first day of the term', async () => {
    const { mark, today, start } = setup();
    expect((await mark(teacher, addDays(today, -40))).saved).toBe(2);
    expect((await mark(teacher, start)).saved).toBe(2);
  });

  it('still refuses a future date, a date outside any term and a closed term', async () => {
    const { mark, today, start } = setup();
    await expect(mark(teacher, addDays(today, 1))).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(mark(teacher, addDays(start, -1))).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(setup(true).mark(teacher, addDays(today, -5))).rejects.toMatchObject({ code: 'CONFLICT' });
  });
});

describe('school breaks', () => {
  it('refuses attendance on a public holiday and says which one', async () => {
    const { service, mark, today } = setup();
    const holiday = addDays(today, -10);
    await service.createBreak(admin, { name: 'Independence Day', type: 'PUBLIC_HOLIDAY', startDate: holiday }, ctx);
    await expect(mark(teacher, holiday)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect((await mark(teacher, addDays(holiday, 1))).saved).toBe(2);
  });

  it('refuses a break over days that already have marks unless the admin asks to clear them', async () => {
    const { service, mark, today, marks } = setup();
    const day = addDays(today, -12);
    await mark(teacher, day);
    await expect(service.createBreak(admin, { name: 'Closure', type: 'OTHER', startDate: day }, ctx)).rejects.toMatchObject({ code: 'CONFLICT' });
    const created = await service.createBreak(admin, { name: 'Closure', type: 'OTHER', startDate: day, clearMarks: true }, ctx);
    expect(created.endDate).toBe(day);
    expect(marks.filter((m) => m.date === day)).toEqual([]);
  });

  it('rejects an end date before the start and a break that is far too long', async () => {
    const { service, today } = setup();
    await expect(service.createBreak(admin, { name: 'Bad', type: 'OTHER', startDate: today, endDate: addDays(today, -1) }, ctx)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(service.createBreak(admin, { name: 'Long', type: 'TERM_BREAK', startDate: today, endDate: addDays(today, 200) }, ctx)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('lets attendance be taken again once the break is removed', async () => {
    const { service, mark, today } = setup();
    const day = addDays(today, -9);
    const b = await service.createBreak(admin, { name: 'Closure', type: 'OTHER', startDate: day }, ctx);
    await expect(mark(teacher, day)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await service.deleteBreak(admin, b.id, ctx);
    expect(await service.listBreaks({})).toEqual([]);
    expect((await mark(teacher, day)).saved).toBe(2);
  });
});

describe('attendance calendar', () => {
  it('lists every day from the first day of the term and counts what is still unmarked', async () => {
    const { service, mark, today, start } = setup();
    const holiday = addDays(today, -7);
    await service.createBreak(admin, { name: 'Holiday', type: 'PUBLIC_HOLIDAY', startDate: holiday }, ctx);
    await mark(teacher, addDays(today, -3));
    const cal = await service.calendar(teacher, 'arm1', 'term1');

    expect(cal.days[0]?.date).toBe(start);
    expect(cal.days.at(-1)?.date).toBe(today);
    expect(cal.days.find((d) => d.date === holiday)).toMatchObject({ state: 'BREAK', marked: false });
    expect(cal.days.find((d) => d.date === addDays(today, -3))?.marked).toBe(true);
    expect(cal.schoolDays).toBe(cal.days.filter((d) => d.state === 'SCHOOL_DAY').length);
    expect(cal.unmarked).toBe(cal.schoolDays - cal.marked);
    expect(cal.days.every((d) => d.state !== 'WEEKEND' || d.weekday >= 6)).toBe(true);
  });
});
