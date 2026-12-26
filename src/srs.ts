import { fsrs, State, type Grade, type Card as FCard } from 'ts-fsrs';
import type { Card, Log, Sched, Settings } from './db';

const ROLLOVER = 4; // a study day starts at 4 am, so late-night reviews count for the day before
const AHEAD = 20 * 60_000; // learning cards due this soon are shown rather than making you wait

export const dayStart = (now: number, plus = 0) => {
  const d = new Date(now - ROLLOVER * 3600_000);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + plus, ROLLOVER).getTime();
};
export const fresh = (now: number): Sched =>
  ({ due: now, stability: 0, difficulty: 0, scheduled_days: 0, learning_steps: 0, reps: 0, lapses: 0, state: 0 });

const toF = (s: Sched): FCard => ({
  due: new Date(s.due), stability: s.stability, difficulty: s.difficulty, elapsed_days: 0,
  scheduled_days: s.scheduled_days, learning_steps: s.learning_steps, reps: s.reps, lapses: s.lapses,
  state: s.state as State, last_review: s.last === undefined ? undefined : new Date(s.last),
});
const fromF = (c: FCard): Sched => ({
  due: c.due.getTime(), stability: c.stability, difficulty: c.difficulty, scheduled_days: c.scheduled_days,
  learning_steps: c.learning_steps, reps: c.reps, lapses: c.lapses, state: c.state as Sched['state'],
  last: c.last_review?.getTime(),
});

/** The next schedule for each grade, 1 (again) to 4 (easy). */
export const preview = (s: Sched, retention: number, now: number): Record<1 | 2 | 3 | 4, Sched> => {
  const p = fsrs({ request_retention: retention, enable_fuzz: true }).repeat(toF(s), new Date(now));
  const g = (r: Grade) => fromF(p[r].card);
  return { 1: g(1), 2: g(2), 3: g(3), 4: g(4) };
};

export interface Counts { fresh: number; learning: number; review: number }
export interface Queue { next?: Card; counts: Counts }

/** What to study now. `cards` may be one deck; `logs` must hold all of today's reviews. */
export const queue = (cards: Card[], logs: Log[], settings: Settings, now: number): Queue => {
  const today = dayStart(now), end = dayStart(now, 1);
  const seen = new Set<string>();
  let introduced = 0;
  for (const l of logs) if (l.ts >= today) { seen.add(l.noteId); if (l.prev.state === 0) introduced++; }
  const learning: Card[] = [], review: Card[] = [], news: Card[] = [];
  for (const c of cards) {
    if (c.suspended) continue;
    if (c.sched.state === 0) news.push(c);
    else if (c.sched.state === 2) { if (c.sched.due < end) review.push(c); }
    else if (c.sched.due < end) learning.push(c);
  }
  const byDue = (a: Card, b: Card) => a.sched.due - b.sched.due;
  learning.sort(byDue); review.sort(byDue);
  news.sort((a, b) => a.created - b.created);
  // Only one new card per note a day: seeing the reverse right after gives the answer away.
  const pick: Card[] = [];
  const room = Math.max(0, settings.newPerDay - introduced);
  for (const c of news) {
    if (pick.length >= room) break;
    if (!seen.has(c.noteId)) { seen.add(c.noteId); pick.push(c); }
  }
  const soon = learning.find(c => c.sched.due <= now);
  const next = soon ?? review[0] ?? pick[0] ?? learning.find(c => c.sched.due <= now + AHEAD);
  return { next, counts: { fresh: pick.length, learning: learning.length, review: review.length } };
};

export const span = (ms: number) => {
  const m = Math.max(1, Math.round(ms / 60_000));
  if (m < 60) return `${m} min`;
  if (m < 60 * 24) return `${Math.round(m / 60)} h`;
  const d = Math.round(m / 1440);
  return d < 30 ? `${d} d` : d < 365 ? `${(d / 30.4).toFixed(1).replace('.0', '')} mo` : `${(d / 365).toFixed(1).replace('.0', '')} y`;
};

export const stats = (logs: Log[], now: number) => {
  const days = new Set(logs.map(l => dayStart(l.ts)));
  let streak = 0;
  for (let i = days.has(dayStart(now)) ? 0 : -1; days.has(dayStart(now, i)); i--) streak++;
  const month = logs.filter(l => l.prev.state === 2 && l.ts >= dayStart(now, -30));
  return {
    today: logs.filter(l => l.ts >= dayStart(now)).length, streak,
    recall: month.length ? Math.round(month.filter(l => l.rating > 1).length / month.length * 100) : undefined,
  };
};
