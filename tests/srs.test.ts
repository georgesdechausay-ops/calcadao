import { expect, it } from 'vitest';
import { DEFAULTS, type Card, type Log } from '../src/db';
import { dayStart, fresh, preview, queue, span, stats } from '../src/srs';

const now = new Date(2026, 5, 10, 12).getTime(), DAY = 86_400_000;
const card = (id: string, noteId = id, over = {}): Card =>
  ({ id, noteId, deckId: 'd', created: 0, suspended: false, type: 'pt', sched: { ...fresh(now), ...over } });

it('limits new cards per day and holds back the reverse card', () => {
  const cards = [card('a1', 'a'), card('a2', 'a'), card('b'), card('c')];
  expect(queue(cards, [], { ...DEFAULTS, newPerDay: 2 }, now).counts.fresh).toBe(2);
  const log: Log = { cardId: 'a1', noteId: 'a', ts: now, rating: 3, prev: fresh(now) };
  const q = queue(cards, [log], { ...DEFAULTS, newPerDay: 2 }, now);
  expect(q.next!.id).toBe('b');
  expect(q.counts.fresh).toBe(1);
});
it('puts due learning first, then reviews, then new', () => {
  const cards = [card('n'), card('r', 'r', { state: 2, due: now - DAY }), card('l', 'l', { state: 1, due: now - 1 }), card('later', 'x', { state: 2, due: now + 3 * DAY })];
  expect(queue(cards, [], DEFAULTS, now).next!.id).toBe('l');
  expect(queue(cards.slice(0, 2), [], DEFAULTS, now).next!.id).toBe('r');
  expect(queue([cards[3]], [], DEFAULTS, now).next).toBeUndefined();
});
it('skips suspended cards', () => expect(queue([{ ...card('s'), suspended: true }], [], DEFAULTS, now).next).toBeUndefined());
it('spaces cards further apart for better grades', () => {
  const p = preview({ ...fresh(now), state: 2, stability: 10, difficulty: 5, reps: 3, scheduled_days: 10, last: now - 10 * DAY }, 0.9, now);
  expect(p[1].due).toBeLessThan(p[2].due);
  expect(p[2].due).toBeLessThan(p[3].due);
  expect(p[3].due).toBeLessThan(p[4].due);
  expect(p[1].lapses).toBe(1);
});
it('counts a streak across the 4 am rollover', () => {
  const at = (ts: number): Log => ({ cardId: 'a', noteId: 'a', ts, rating: 3, prev: fresh(ts) });
  expect(dayStart(new Date(2026, 5, 10, 2).getTime())).toBe(new Date(2026, 5, 9, 4).getTime());
  expect(stats([at(now), at(now - DAY), at(now - 3 * DAY)], now).streak).toBe(2);
  expect(stats([at(now - DAY)], now).streak).toBe(1);
});
it('formats intervals', () => expect([60_000, 7_200_000, 3 * DAY, 61 * DAY, 730 * DAY].map(span)).toEqual(['1 min', '2 h', '3 d', '2 mo', '2 y']));
