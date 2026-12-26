// Reads Anki packages (.apkg, .colpkg): the old JSON-in-SQLite layout and the current zstd + protobuf one.
import { unzipSync } from 'fflate';
import { decompress } from 'fzstd';
import type { Database, SqlJsStatic, SqlValue } from 'sql.js';
import type { Card, Deck, Sched } from './db';
import { fresh } from './srs';

const DAY = 86_400_000, utf8 = new TextDecoder();

/** Just enough protobuf: field number -> raw values. */
export const pb = (b: Uint8Array) => {
  const out = new Map<number, (number | Uint8Array)[]>();
  let i = 0;
  const varint = () => { let n = 0, mul = 1, x; do { x = b[i++] ?? 0; n += (x & 127) * mul; mul *= 128; } while (x & 128); return n; };
  while (i < b.length) {
    const key = varint(), wire = key & 7, field = Math.floor(key / 8);
    let v: number | Uint8Array;
    if (wire === 0) v = varint();
    else if (wire === 2) { const n = varint(); v = b.subarray(i, i += n); }
    else if (wire === 1) v = b.subarray(i, i += 8);
    else if (wire === 5) v = b.subarray(i, i += 4);
    else throw new Error('This Anki file has data that could not be read.');
    out.set(field, [...(out.get(field) ?? []), v]);
  }
  return out;
};
const str = (m: Map<number, (number | Uint8Array)[]>, f: number) => { const v = m.get(f)?.[0]; return v instanceof Uint8Array ? utf8.decode(v) : ''; };

interface Model { cloze: boolean; fields: string[]; tmpls: { q: string; a: string }[] }

const plain = (s: string) => s.replace(/<(?!img)[^>]*>|&nbsp;/gi, '').trim();

const cloze = (text: string, n: number, back: boolean) => {
  const inner = /\{\{c(\d+)::((?:(?!\{\{c\d+::|\}\})[\s\S])*)\}\}/g; // innermost first, so nested ones work
  for (let prev = ''; prev !== text;) {
    prev = text;
    text = text.replace(inner, (_, c: string, body: string) => {
      const [shown, hint] = body.split('::');
      if (+c !== n) return shown;
      return `<b class="cloze">${back ? shown : `[${hint || '...'}]`}</b>`;
    });
  }
  return text;
};
export const render = (tmpl: string, fields: Record<string, string>, ord: number, isCloze: boolean, front?: string) => {
  const back = front !== undefined;
  // Conditional sections, innermost first
  const section = /\{\{([#^])\s*([^{}]+?)\s*\}\}((?:(?!\{\{[#^])[\s\S])*?)\{\{\/\s*\2\s*\}\}/g;
  const filled = (name: string) => isCloze && /^c\d+$/.test(name) ? +name.slice(1) === ord + 1 : !!plain(fields[name] ?? '');
  for (let prev = ''; prev !== tmpl;) {
    prev = tmpl;
    tmpl = tmpl.replace(section, (_, kind, name, body) => (filled(name) === (kind === '#') ? body : ''));
  }
  return tmpl.replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, '').replace(/\{\{([^{}]+)\}\}/g, (_, tag: string) => {
    const parts = tag.trim().split(':'), name = parts.pop()!.trim(), filters = parts.map(p => p.trim());
    if (name === 'FrontSide') return (front ?? '').replace(/\[sound:[^\]]*\]/g, '');
    const v = fields[name] ?? '';
    if (filters.some(f => f.startsWith('tts'))) return '';
    if (filters.includes('cloze')) return cloze(v, ord + 1, back);
    if (filters.includes('type')) return back ? v : '';
    if (filters.includes('hint')) return v ? `<details><summary>${name}</summary>${v}</details>` : '';
    if (filters.includes('text')) return v.replace(/<[^>]*>/g, '');
    return v;
  });
};

const rows = (db: Database, sql: string): SqlValue[][] => db.exec(sql)[0]?.values ?? [];

export interface Imported { decks: Deck[]; cards: Card[]; skipped: number; media: Generator<[string, Uint8Array]>; mediaCount: number }

export const readApkg = (SQL: SqlJsStatic, file: Uint8Array, now: number): Imported => {
  const only = (names: string[]) => unzipSync(file, { filter: f => names.includes(f.name) });
  let head: Record<string, Uint8Array>;
  try { head = only(['collection.anki21b', 'collection.anki21', 'collection.anki2', 'media']); }
  catch { throw new Error('This is not an Anki package. Choose a file that ends in .apkg or .colpkg.'); }
  const modern = !!head['collection.anki21b'];
  const raw = modern ? decompress(head['collection.anki21b']) : head['collection.anki21'] ?? head['collection.anki2'];
  if (!raw) throw new Error('No Anki collection was found in this file.');

  const db = new SQL.Database(raw);
  // Anki's own "unicase" collation is unknown here and makes queries fail. Swap it out, in this copy only.
  db.exec(`pragma writable_schema = on;
    update sqlite_master set sql = replace(replace(sql, 'COLLATE unicase', 'COLLATE nocase'), 'collate unicase', 'collate nocase') where sql like '%unicase%';
    pragma writable_schema = reset;`);
  const models = new Map<string, Model>(), deckNames = new Map<string, string>();
  const [crt, mjson, djson] = rows(db, 'select crt, models, decks from col')[0] as [number, string, string];
  // IDs are 13-digit numbers, safe in a double
  if (rows(db, "select 1 from sqlite_master where name = 'notetypes'").length) {
    for (const [id, cfg] of rows(db, 'select id, config from notetypes'))
      models.set(String(id), { cloze: pb(cfg as Uint8Array).get(1)?.[0] === 1, fields: [], tmpls: [] });
    for (const [nt, ord, name] of rows(db, 'select ntid, ord, name from fields')) { const m = models.get(String(nt)); if (m) m.fields[+ord!] = String(name); } // Anki leaves rows of dropped note types behind
    for (const [nt, ord, cfg] of rows(db, 'select ntid, ord, config from templates')) {
      const m = pb(cfg as Uint8Array);
      const model = models.get(String(nt)); if (model) model.tmpls[+ord!] = { q: str(m, 1), a: str(m, 2) };
    }
    for (const [id, name] of rows(db, 'select id, name from decks')) deckNames.set(String(id), String(name).replaceAll('\x1f', '::'));
  } else {
    for (const [id, m] of Object.entries<any>(JSON.parse(mjson)))
      models.set(id, { cloze: m.type === 1, fields: m.flds.map((f: any) => f.name), tmpls: m.tmpls.map((t: any) => ({ q: t.qfmt, a: t.afmt })) });
    for (const [id, d] of Object.entries<any>(JSON.parse(djson))) deckNames.set(id, d.name);
  }

  const notes = new Map<string, { guid: string; mid: string; flds: string[] }>();
  for (const [id, guid, mid, flds] of rows(db, 'select id, guid, mid, flds from notes'))
    notes.set(String(id), { guid: String(guid), mid: String(mid), flds: String(flds).split('\x1f') });

  const decks = new Map<string, Deck>(), cards: Card[] = [];
  let skipped = 0;
  for (const [nid, did, odid, ord, type, queue, due, odue, ivl, factor, reps, lapses, data] of
    rows(db, 'select nid, did, odid, ord, type, queue, due, odue, ivl, factor, reps, lapses, data from cards order by due, id')) {
    const n = notes.get(String(nid)), m = n && models.get(n.mid), t = m?.tmpls[m.cloze ? 0 : +ord!];
    if (!n || !m || !t) { skipped++; continue; }
    const fields: Record<string, string> = Object.fromEntries(m.fields.map((f, i) => [f, n.flds[i] ?? '']));
    const front = render(t.q, fields, +ord!, m.cloze), back = render(t.a, fields, +ord!, m.cloze, front);
    if (!plain(front) && !/\[sound:/.test(front)) { skipped++; continue; }
    const home = String(+odid! ? odid : did), deckId = 'anki-' + home; // odid: the real deck of a card in a filtered deck
    decks.set(deckId, { id: deckId, name: deckNames.get(home) ?? 'Imported deck' });
    cards.push({
      id: `anki-${n.guid}-${ord}`, noteId: `anki-${n.guid}`, deckId, created: now + cards.length, suspended: queue === -1,
      type: 'html', front, back,
      sched: schedule(+type!, +(+odid! ? odue! : due!), +ivl!, +factor!, +reps!, +lapses!, String(data ?? ''), crt * 1000, now),
    });
  }
  db.close();

  // Media files are stored under numbers; this maps each to its real name.
  const names: [string, string][] = !head.media?.length ? [] : modern
    ? (pb(decompress(head.media)).get(1) ?? []).map((e, i) => { const m = pb(e as Uint8Array); return [String(m.get(255)?.[0] ?? i), str(m, 1)]; })
    : Object.entries(JSON.parse(utf8.decode(head.media)));
  function* media(): Generator<[string, Uint8Array]> {
    for (let i = 0; i < names.length; i += 100) { // in batches, to keep memory low
      const part = names.slice(i, i + 100), files = only(part.map(p => p[0]));
      for (const [key, name] of part) if (files[key]) yield [name.normalize('NFC'), modern ? decompress(files[key]) : files[key]];
    }
  }
  return { decks: [...decks.values()], cards, skipped, media: media(), mediaCount: names.length };
};

/** Anki's own FSRS state when the file has it, else an estimate from the interval and ease. */
const schedule = (type: number, due: number, ivl: number, factor: number, reps: number, lapses: number, data: string, crt: number, now: number): Sched => {
  if ((type !== 2 && type !== 3) || ivl <= 0) return fresh(now);
  let s: number | undefined, d: number | undefined;
  try { ({ s, d } = JSON.parse(data)); } catch { /* older files have no JSON here */ }
  const dueAt = type === 3 ? now : crt + due * DAY;
  const ease = factor ? factor / 1000 : 2.5;
  return {
    due: dueAt, stability: s || ivl, difficulty: d || Math.min(10, Math.max(1, 5 + (2.5 - ease) * 5)), scheduled_days: ivl,
    learning_steps: 0, reps, lapses, state: 2, last: Math.min(now, dueAt - ivl * DAY),
  };
};
