import { readFileSync } from 'node:fs';
import initSqlJs from 'sql.js';
import { describe, expect, it } from 'vitest';
import { readApkg, render } from '../src/anki';

const now = Date.now();
describe.each(['legacy', 'modern'])('%s package', kind => {
  it('reads decks, cards, schedule and media', async () => {
    const r = readApkg(await initSqlJs(), new Uint8Array(readFileSync(`tests/fixtures/${kind}.apkg`)), now);
    expect(r.decks.map(d => d.name)).toEqual(['Português::Básico']);
    expect(r.cards).toHaveLength(5);
    const by = (s: string) => r.cards.find(c => c.front!.startsWith(s))!;
    expect(by('a maçã').back).toContain('the <b>apple</b>');
    expect(by('a maçã').back).not.toContain('[sound:');
    expect(by('a maçã').sched).toMatchObject({ state: 2, scheduled_days: 20, reps: 4 });
    // The fixture was due 5 days after it was made: 25 Dec 2026 or later
    expect(new Date(by('a maçã').sched.due).getFullYear()).toBeGreaterThanOrEqual(2026);
    expect(by('the street').back).toContain('a rua');
    expect(by('a rua').sched.state).toBe(0);
    expect(by('Eu <b class="cloze">[verb]').back).toContain('moro');
    expect(by('Eu moro em').front).toContain('[...]');
    const media = [...r.media];
    expect(media[0][0]).toBe('maçã.mp3');
    expect(new TextDecoder().decode(media[0][1])).toBe('ID3fake-audio');
  });
});
it('rejects other files', async () => {
  const SQL = await initSqlJs();
  expect(() => readApkg(SQL, new Uint8Array([1, 2, 3]), now)).toThrow(/not an Anki package/);
});
it('renders sections, nested sections and hints', () => {
  const f = { A: 'x', B: '', C: 'z' };
  expect(render('{{#A}}1{{#B}}2{{/B}}{{^B}}3{{/B}}{{/A}}', f, 0, false)).toBe('13');
  expect(render('{{FrontSide}}|{{text:C}}', f, 0, false, 'q[sound:a.mp3]')).toBe('q|z');
});
