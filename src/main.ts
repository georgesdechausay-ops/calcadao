import '@fontsource-variable/figtree/index.css';
import './style.css';
import initSqlJs from 'sql.js';
import wasm from 'sql.js/dist/sql-wasm.wasm?url';
import { makeCards } from './ai';
import { readApkg } from './anki';
import { backup, restore } from './backup';
import { DEFAULTS, open, uid, type Card, type Deck, type Log, type Note, type Settings } from './db';
import { hush, onVoices, ptSide, speak, voices } from './speech';
import { dayStart, fresh, preview, queue, span, stats } from './srs';
import { STARTER } from './starter';
import { $, ankiHtml, app, ask, dialogOpen, errText, html, raw, save, textOf, toast } from './ui';

const db = await open();
let decks: Deck[] = [], cards = new Map<string, Card>(), logs: Log[] = [], settings: Settings = DEFAULTS;
const load = async () => {
  decks = await db.getAll('decks');
  cards = new Map((await db.getAll('cards')).map(c => [c.id, c]));
  logs = await db.getAll('logs');
  settings = { ...DEFAULTS, ...(await db.get('kv', 'settings') as Partial<Settings> | undefined) };
};
const setting = async (patch: Partial<Settings>) => { settings = { ...settings, ...patch }; await db.put('kv', settings, 'settings'); };
const inDeck = (id: string) => [...cards.values()].filter(c => !id || c.deckId === id);
const putCards = async (list: Card[]) => {
  const tx = db.transaction('cards', 'readwrite');
  for (const c of list) tx.store.put(c);
  await tx.done;
  for (const c of list) cards.set(c.id, c);
};
const addNotes = (notes: Note[], deckId: string, both: boolean) => {
  const now = Date.now();
  return putCards(notes.flatMap((note, i) => {
    const noteId = uid();
    // The reverse cards come after the whole batch, so they are not all met on day two
    const make = (type: 'pt' | 'en', at: number): Card => ({ id: uid(), noteId, deckId, type, note, created: at, suspended: false, sched: fresh(now) });
    return both ? [make('pt', now + i), make('en', now + notes.length + i)] : [make('pt', now + i)];
  }));
};
const newDeck = async (name: string) => { const d = { id: uid(), name }; await db.put('decks', d); decks.push(d); return d; };

await load();
if (!await db.get('kv', 'started')) {
  await addNotes(STARTER, (await newDeck('First words')).id, true);
  await db.put('kv', true, 'started');
}

const plural = (n: number, one: string, many = one + 's') => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;
const sortedDecks = () => [...decks].sort((a, b) => a.name.localeCompare(b.name));
const deckSelect = (id: string, chosen = '', all = false) => html`<select id="${id}" name="${id}">${all && html`<option value="">All decks</option>`}${sortedDecks().map(d => html`<option value="${d.id}" ${raw(d.id === chosen ? 'selected' : '')}>${d.name}</option>`)}</select>`;

// ---------- Home ----------
const home = () => {
  const now = Date.now(), all = queue(inDeck(''), logs, settings, now).counts, due = all.fresh + all.learning + all.review, s = stats(logs, now);
  app.innerHTML = html`
    <header class="hero"><div>
      <h1>${due ? plural(due, 'card') + ' to study' : cards.size ? 'All done for today' : 'No cards yet'}</h1>
      <p>${due ? `${all.review} to review, ${all.learning} in progress, ${all.fresh} new` : cards.size ? 'Your next reviews arrive tomorrow or later.' : 'Add your first words or import an Anki deck.'}</p>
      ${due ? html`<a class="btn sun" href="#study">Study now</a>` : html`<a class="btn sun" href="#add">Add cards</a>`}
    </div></header>
    <section class="page">
      <dl class="stats"><div><dt>Reviewed today</dt><dd>${s.today}</dd></div><div><dt>Day streak</dt><dd>${s.streak}</dd></div><div><dt>Recall, 30 days</dt><dd>${s.recall === undefined ? '–' : s.recall + '%'}</dd></div></dl>
      <h2>Decks</h2>
      <ul class="decks">${sortedDecks().map(d => {
        const list = inDeck(d.id), c = queue(list, logs, settings, now).counts;
        return html`<li><a href="#study-${d.id}"><b>${d.name}</b><span>${plural(list.length, 'card')}</span></a><span class="n"><b>${c.review + c.learning}</b> due</span><span class="n"><b>${c.fresh}</b> new</span></li>`;
      })}</ul>
    </section>`.s;
};

// ---------- Study ----------
let extra = { day: 0, n: 0 }; // new cards asked for beyond today's limit
const limits = (): Settings => ({ ...settings, newPerDay: settings.newPerDay + (extra.day === dayStart(Date.now()) ? extra.n : 0) });
let studyDeck = '', current: Card | undefined, shown = false, undoable: Log[] = [], busy = false;
const urls: string[] = [];
const freeUrls = () => urls.splice(0).forEach(u => URL.revokeObjectURL(u));
const player = new Audio();
const playMedia = async (name: string) => {
  const b = await db.get('media', name.normalize('NFC'));
  if (!b) return toast('This sound was not in the imported file.');
  const u = URL.createObjectURL(b); urls.push(u);
  player.src = u;
  await player.play().catch(() => toast('Tap “Play sound” to hear it.'));
};
const stopSound = () => { hush(); player.pause(); };
const say = (t: string) => { player.pause(); speak(t, settings.voice, settings.rate); };

/** The Portuguese text on each side, for the speaker button. auto: sure enough to play by itself. */
const spoken = (c: Card) => {
  if (c.note) return { front: c.type === 'pt' ? c.note.pt : '', back: c.type === 'en' ? c.note.pt : '', auto: true };
  // Anki answers usually repeat the question above a line
  const f = textOf(c.front!), b = textOf(c.back!), rest = b.startsWith(f) ? b.slice(f.length).trim() : b, side = ptSide(f, rest);
  return { front: side === 'back' ? '' : f.replace(/\[[^\]]*\]/g, ''), back: side === 'front' ? '' : rest, auto: !!side };
};
const speaker = (t: string, label = 'Listen') => t && html`<button type="button" class="speak" data-say="${t}" aria-label="${label}: ${t}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9H4z" fill="currentColor"/><path d="M16 8.5a5 5 0 0 1 0 7M18.5 6a8.5 8.5 0 0 1 0 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg></button>`;

const face = (c: Card, back: boolean) => {
  const sp = spoken(c), n = c.note;
  if (!n) return html`<div class="anki">${raw(ankiHtml(back ? c.back! : c.front!))}</div>${speaker(back ? sp.back || sp.front : sp.front)}`;
  const ptFirst = c.type === 'pt';
  return html`<p class="ask">${ptFirst ? 'What does this mean?' : 'How do you say this?'}</p>
    <p class="word" lang="${ptFirst ? 'pt-BR' : 'en'}">${ptFirst ? n.pt : n.en}</p>${ptFirst && speaker(n.pt)}
    ${back && html`<hr><p class="word answer" lang="${ptFirst ? 'en' : 'pt-BR'}">${ptFirst ? n.en : n.pt}</p>${!ptFirst && speaker(n.pt)}
      ${n.kind && html`<p class="kind">${n.kind}</p>`}
      ${n.ex && html`<div class="ex"><p lang="pt-BR">${n.ex} ${speaker(n.ex)}</p><p>${n.exEn}</p></div>`}
      ${n.info && html`<p class="info">${n.info}</p>`}`}`;
};
const GRADES = [[1, 'Again'], [2, 'Hard'], [3, 'Good'], [4, 'Easy']] as const;
let plan: ReturnType<typeof preview> | undefined;

const study = () => {
  freeUrls();
  const now = Date.now(), q = queue(inDeck(studyDeck), logs, limits(), now);
  current = q.next; shown = false; plan = undefined;
  if (!current) {
    const more = queue(inDeck(studyDeck), logs, { ...settings, newPerDay: 1e6 }, now).counts.fresh > 0;
    app.innerHTML = html`<section class="page done"><h1>Muito bem!</h1><p>${q.counts.learning ? 'You are done for now. A few cards you are still learning come back later today.' : 'You are done with this deck for today.'}</p>
      <div class="row"><a class="btn main" href="#home">Back to decks</a>${more && html`<button class="quiet" id="more">Study 10 more new cards</button>`}${undoable.length > 0 && html`<button class="quiet" id="undo">Undo last answer</button>`}</div></section>`.s;
    return;
  }
  drawCard();
  if (settings.autoplay) autoplay(false);
};
const drawCard = () => {
  const c = current!, k = queue(inDeck(studyDeck), logs, limits(), Date.now()).counts;
  if (shown) plan = preview(c.sched, settings.retention, Date.now());
  app.innerHTML = html`<section class="study">
    <div class="bar"><a href="#home" class="quiet btn">Close</a><p><b>${k.review}</b> review <b>${k.learning}</b> learning <b>${k.fresh}</b> new</p>
      <div class="row"><button class="quiet" id="undo" ${raw(undoable.length ? '' : 'disabled')}>Undo</button><button class="quiet" id="edit">Edit</button></div></div>
    <article class="card">${face(c, shown)}</article>
    <div class="answers">${shown
      ? GRADES.map(([g, name]) => html`<button class="g${g}" data-grade="${g}"><b>${name}</b><span>${span(plan![g].due - Date.now())}</span></button>`)
      : html`<button class="main" id="show">Show answer</button>`}</div></section>`.s;
  app.querySelectorAll<HTMLImageElement>('img[data-media]').forEach(async i => {
    const b = await db.get('media', i.dataset.media!);
    if (b) { const u = URL.createObjectURL(/\.svg$/i.test(i.dataset.media!) ? new Blob([b], { type: 'image/svg+xml' }) : b); urls.push(u); i.src = u; }
    else i.replaceWith('[missing image]');
  });
};
const autoplay = (back: boolean) => {
  const sound = [...app.querySelectorAll<HTMLElement>('[data-sound]')].at(back ? -1 : 0);
  if (sound && (!back || !/\[sound:/.test(current!.front ?? ''))) return void playMedia(sound.dataset.sound!);
  const sp = spoken(current!), t = back ? sp.back : sp.front;
  if (t && sp.auto && !sound) say(t);
};
const reveal = () => { if (!current || shown) return; shown = true; drawCard(); if (settings.autoplay) autoplay(true); };
const grade = async (g: 1 | 2 | 3 | 4) => {
  if (!current || !shown || !plan || busy) return;
  busy = true;
  try {
    const c = current, log: Log = { cardId: c.id, noteId: c.noteId, ts: Date.now(), rating: g, prev: c.sched };
    const next = { ...c, sched: plan[g] };
    const tx = db.transaction(['cards', 'logs'], 'readwrite');
    tx.objectStore('cards').put(next);
    log.id = await tx.objectStore('logs').add(log);
    await tx.done;
    cards.set(c.id, next); logs.push(log); undoable.push(log);
    stopSound(); study();
  } catch (e) { toast('Your answer was not saved. ' + errText(e)); } finally { busy = false; }
};
const undo = async () => {
  const l = undoable.at(-1), c = l && cards.get(l.cardId);
  if (!l || !c || busy) return;
  busy = true;
  try {
    const old = { ...c, sched: l.prev }, tx = db.transaction(['cards', 'logs'], 'readwrite');
    tx.objectStore('cards').put(old); tx.objectStore('logs').delete(l.id!);
    await tx.done;
    undoable.pop(); cards.set(c.id, old); logs = logs.filter(x => x !== l);
    stopSound(); current = old; shown = false; drawCard();
  } catch (e) { toast('Could not undo. ' + errText(e)); } finally { busy = false; }
};

// ---------- Edit ----------
const noteFields = (n?: Partial<Note>) => html`
  <label>Portuguese<input name="pt" id="pt" lang="pt-BR" autocapitalize="off" required value="${n?.pt}"></label>
  <label>English<input name="en" id="en" autocapitalize="off" required value="${n?.en}"></label>
  <label>Example in Portuguese<input name="ex" id="ex" lang="pt-BR" value="${n?.ex}"></label>
  <label>Example in English<input name="exEn" id="exEn" value="${n?.exEn}"></label>
  <label>Type of word<input name="kind" id="kind" autocapitalize="off" value="${n?.kind}"></label>
  <label>Note<input name="info" id="info" value="${n?.info}"></label>`;
const toNote = (v: Record<string, string>): Note => ({ pt: v.pt.trim(), en: v.en.trim(), kind: v.kind.trim(), ex: v.ex.trim(), exEn: v.exEn.trim(), info: v.info.trim() });

const edit = async (c: Card) => {
  const v = await ask(html`<h2>Edit card</h2>${c.note ? noteFields(c.note) : html`<label>Front (HTML)<textarea name="front" rows="5">${c.front}</textarea></label><label>Back (HTML)<textarea name="back" rows="5">${c.back}</textarea></label>`}
    <label>Deck${deckSelect('deck', c.deckId)}</label><label class="check"><input type="checkbox" name="pause" ${raw(c.suspended ? 'checked' : '')}>Pause this card</label>
    <label class="check"><input type="checkbox" name="del">Delete ${c.note ? 'this word and its reverse card' : 'this card'}</label>`, 'Save');
  if (!v) return false;
  const siblings = c.note ? [...cards.values()].filter(x => x.noteId === c.noteId) : [c];
  if (v.del) {
    const tx = db.transaction('cards', 'readwrite');
    siblings.forEach(x => tx.store.delete(x.id));
    await tx.done;
    siblings.forEach(x => cards.delete(x.id));
    undoable = undoable.filter(l => cards.has(l.cardId));
    toast('Deleted.');
  } else {
    await putCards(siblings.map(x => ({ ...x, deckId: v.deck, ...(c.note ? { note: toNote(v) } : { front: v.front, back: v.back }), suspended: x.id === c.id ? !!v.pause : x.suspended })));
    toast('Saved.');
  }
  return true;
};

// ---------- Add ----------
let drafts: Note[] = [], request = '';
const targetDeck = async () => {
  const v = $<HTMLSelectElement>('#into').value;
  if (v) return v;
  const r = await ask(html`<h2>New deck</h2><label>Name<input name="name" required maxlength="100"></label>`, 'Create deck');
  return r ? (await newDeck(r.name.trim() || 'New deck')).id : undefined;
};
const into = () => html`<label>Deck<select id="into">${sortedDecks().map(d => html`<option value="${d.id}">${d.name}</option>`)}<option value="">New deck…</option></select></label>
  <label class="check"><input type="checkbox" id="both" checked>Also make the reverse card, English to Portuguese</label>`;
const add = () => {
  app.innerHTML = html`<section class="page"><h1>Add cards</h1>
    <div class="cols"><div>
      <h2>Create with Claude</h2>
      <form id="ai"><label>Words, or what you want to learn<textarea id="req" rows="4" required placeholder="janela, umbrella, dar certo&#10;or: 10 phrases for ordering at a bakery">${request}</textarea></label>
      ${settings.apiKey ? html`<button class="main" id="make">Create cards</button>` : html`<p class="info">This needs an Anthropic API key, which you pay for by use. <a href="#settings">Add it in Settings</a>.</p>`}</form>
      <div id="drafts"></div>
      <h2>Import from Anki</h2>
      <p>Choose an .apkg or .colpkg file. Your intervals are kept if the file has them. Importing a deck again updates its cards and keeps your progress here.</p>
      <label class="btn quiet file">Choose file<input type="file" id="apkg" accept=".apkg,.colpkg,application/zip,application/octet-stream"></label><p id="imp" role="status"></p>
    </div><div>
      <h2>Write a card</h2>
      <form id="write">${noteFields()}${into()}<button class="main">Add card</button></form>
    </div></div></section>`.s;
  drawDrafts();
};
const drawDrafts = () => {
  const box = $('#drafts');
  if (!box) return;
  box.innerHTML = drafts.length ? html`<h2>Check before saving</h2><ul class="drafts">${drafts.map((n, i) => html`<li><div><b lang="pt-BR">${n.pt}</b> ${speaker(n.pt)}<br>${n.en}${n.ex && html`<br><i lang="pt-BR">${n.ex}</i><br>${n.exEn}`}${n.info && html`<br><small>${n.info}</small>`}</div><div class="row"><button class="quiet" data-dedit="${i}">Edit</button><button class="quiet" data-drop="${i}">Remove</button></div></li>`)}</ul>
    <p>Cards go into the deck chosen under “Write a card”.</p><button class="main" id="keep">Save ${plural(drafts.length, 'word')}</button>`.s : '';
};
const importApkg = async (file: File) => {
  const st = $('#imp');
  const tell = (s: string) => new Promise(r => { st.textContent = s; setTimeout(r, 30); });
  try {
    await tell('Reading the file…');
    const SQL = await initSqlJs({ locateFile: () => wasm });
    const r = readApkg(SQL, new Uint8Array(await file.arrayBuffer()), Date.now());
    if (!r.cards.length) throw new Error('No usable cards were found in this file.');
    let n = 0;
    for (const [name, bytes] of r.media) {
      const ext = name.split('.').pop()!.toLowerCase(), type = { mp3: 'audio/mpeg', m4a: 'audio/mp4', ogg: 'audio/ogg', wav: 'audio/wav' }[ext];
      await db.put('media', new Blob([bytes as Uint8Array<ArrayBuffer>], { type }), name);
      if (++n % 50 === 0) await tell(`Saving media, ${n} of ${r.mediaCount}…`);
    }
    await tell('Saving cards…');
    for (const d of r.decks) if (!decks.some(x => x.id === d.id)) { await db.put('decks', d); decks.push(d); }
    let updated = 0;
    await putCards(r.cards.map(c => { const o = cards.get(c.id); if (!o) return c; updated++; return { ...o, front: c.front, back: c.back }; }));
    st.textContent = `Imported ${plural(r.cards.length - updated, 'new card')}${updated ? `, updated ${updated}` : ''}${r.skipped ? `, skipped ${plural(r.skipped, 'empty card')}` : ''}. Find them under Study.`;
  } catch (e) { st.textContent = 'Import failed. ' + errText(e); }
};

// ---------- Cards ----------
let find = '', deckFilter = '', page = 0;
const label = (c: Card) => c.note ? (c.type === 'pt' ? [c.note.pt, c.note.en] : [c.note.en, c.note.pt]) : [textOf(c.front!), textOf(c.back!)];
const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const cardsView = () => {
  if (deckFilter && !decks.some(d => d.id === deckFilter)) deckFilter = '';
  app.innerHTML = html`<section class="page"><h1>Cards</h1>
    <div class="filters"><label>Search<input id="find" type="search" value="${find}" placeholder="Portuguese or English"></label><label>Deck${deckSelect('dfilter', deckFilter, true)}</label></div>
    ${deckFilter && html`<div class="row"><button class="quiet" id="rename">Rename deck</button><button class="quiet" id="deldeck">Delete deck</button></div>`}<div id="list"></div></section>`.s;
  drawList();
};
const drawList = () => {
  const q = fold(find.trim()), now = Date.now();
  const hits = inDeck(deckFilter).filter(c => !q || fold(c.note ? Object.values(c.note).join(' ') : c.front + ' ' + c.back).includes(q)).sort((a, b) => a.created - b.created);
  const pages = Math.max(1, Math.ceil(hits.length / 50));
  page = Math.min(page, pages - 1);
  $('#list').innerHTML = html`<p>${plural(hits.length, 'card')}</p><ul class="cards">${hits.slice(page * 50, page * 50 + 50).map(c => {
    const [f, b] = label(c);
    return html`<li><button data-card="${c.id}"><b>${f || '(sound or image)'}</b><span>${b}</span><small>${c.suspended ? 'Paused' : c.sched.state === 0 ? 'New' : c.sched.due <= now ? 'Due now' : 'Due in ' + span(c.sched.due - now)}</small></button></li>`;
  })}</ul>${pages > 1 && html`<div class="row"><button class="quiet" id="prev" ${raw(page ? '' : 'disabled')}>Previous</button><span>Page ${page + 1} of ${pages}</span><button class="quiet" id="nextp" ${raw(page < pages - 1 ? '' : 'disabled')}>Next</button></div>`}`.s;
};

// ---------- Settings ----------
const settingsView = () => {
  const vs = voices(), s = settings;
  app.innerHTML = html`<section class="page narrow"><h1>Settings</h1>
    <h2>Study</h2>
    <label>New cards a day<input id="newPerDay" type="number" min="0" max="999" value="${s.newPerDay}"></label>
    <label>Target recall<select id="retention">${[0.8, 0.85, 0.9, 0.95].map(r => html`<option value="${r}" ${raw(r === s.retention ? 'selected' : '')}>${Math.round(r * 100)}%${r === 0.9 ? ', recommended' : r > 0.9 ? ', many more reviews' : ''}</option>`)}</select></label>
    <h2>Audio</h2>
    ${vs.length ? html`<label>Voice<select id="voice">${vs.map(v => html`<option ${raw(v.name === s.voice ? 'selected' : '')} value="${v.name}">${v.name} (${v.lang})</option>`)}</select></label>`
      : html`<p class="info">No Portuguese voice was found on this device. On an iPhone, add one in Settings, Accessibility, Spoken Content, Voices, Portuguese (Brazil).</p>`}
    <label>Speed<input id="rate" type="range" min="0.5" max="1.2" step="0.1" value="${s.rate}"></label>
    <label class="check"><input id="autoplay" type="checkbox" ${raw(s.autoplay ? 'checked' : '')}>Play Portuguese automatically</label>
    <button class="quiet" data-say="Oi! Tudo bem com você?">Test the voice</button>
    <h2>Claude</h2>
    <label>Anthropic API key<input id="apiKey" type="password" autocomplete="off" value="${s.apiKey}" placeholder="sk-ant-…"></label>
    <p>Create a key at <a href="https://platform.claude.com/settings/keys" target="_blank" rel="noopener">platform.claude.com</a> and set a spending limit there. It is stored unencrypted on this device, sent only to Anthropic, and left out of backups.</p>
    <h2>Backup</h2>
    <p>Your cards exist only in this browser. Clearing its data deletes them, so save a backup now and then.</p>
    <div class="row"><button class="main" id="backup">Save backup</button><label class="btn quiet file">Restore backup<input type="file" id="restore" accept=".zip,application/zip"></label></div></section>`.s;
};
onVoices(() => { if (location.hash === '#settings' && !(document.activeElement instanceof HTMLInputElement)) settingsView(); });

// ---------- Events ----------
const route = () => {
  stopSound();
  const h = location.hash.slice(1) || 'home', [view, id = ''] = h.split('-').length > 1 ? [h.slice(0, h.indexOf('-')), h.slice(h.indexOf('-') + 1)] : [h];
  document.body.dataset.view = view;
  document.querySelectorAll('nav a').forEach(a => a.toggleAttribute('aria-current', a.getAttribute('href') === '#' + view));
  if (view === 'study') { studyDeck = id; undoable = []; study(); }
  else { current = undefined; freeUrls(); ({ add, cards: cardsView, settings: settingsView } as Record<string, () => void>)[view]?.() ?? (['add', 'cards', 'settings'].includes(view) || home()); }
  scrollTo(0, 0);
};
const guard = (f: () => unknown) => Promise.resolve().then(f).catch(e => toast(errText(e)));

document.addEventListener('click', ev => guard(async () => {
  const t = (ev.target as HTMLElement).closest<HTMLElement>('button');
  if (!t || dialogOpen()) return;
  const d = t.dataset;
  if (d.say) say(d.say);
  else if (d.sound) await playMedia(d.sound);
  else if (d.grade) await grade(+d.grade as 1 | 2 | 3 | 4);
  else if (d.card) { if (await edit(cards.get(d.card)!)) drawList(); }
  else if (d.drop) { drafts.splice(+d.drop, 1); drawDrafts(); }
  else if (d.dedit) { const v = await ask(html`<h2>Edit</h2>${noteFields(drafts[+d.dedit])}`, 'Save'); if (v) { drafts[+d.dedit] = toNote(v); drawDrafts(); } }
  else switch (t.id) {
    case 'show': reveal(); break;
    case 'undo': await undo(); break;
    case 'more': extra = { day: dayStart(Date.now()), n: limits().newPerDay - settings.newPerDay + 10 }; study(); break;
    case 'edit': if (current && await edit(current)) { const c = cards.get(current.id); if (!c || c.suspended || (studyDeck && c.deckId !== studyDeck)) study(); else { current = c; drawCard(); } } break;
    case 'prev': page--; drawList(); break;
    case 'nextp': page++; drawList(); scrollTo(0, 0); break;
    case 'keep': { const both = $<HTMLInputElement>('#both').checked, id = await targetDeck(); if (id) { const n = drafts.length; await addNotes(drafts, id, both); drafts = []; request = ''; add(); toast(`Saved ${plural(n, 'word')}.`); } break; }
    case 'rename': { const k = decks.find(x => x.id === deckFilter)!, v = await ask(html`<h2>Rename deck</h2><label>Name<input name="name" required value="${k.name}"></label>`, 'Rename'); if (v?.name.trim()) { k.name = v.name.trim(); await db.put('decks', k); cardsView(); } break; }
    case 'deldeck': {
      const k = decks.find(x => x.id === deckFilter)!, list = inDeck(k.id);
      if (!await ask(html`<h2>Delete “${k.name}”?</h2><p>This deletes ${plural(list.length, 'card')} and your progress on them. It can’t be undone.</p>`, 'Delete deck', true)) break;
      const tx = db.transaction(['decks', 'cards'], 'readwrite');
      tx.objectStore('decks').delete(k.id); list.forEach(c => tx.objectStore('cards').delete(c.id));
      await tx.done;
      decks = decks.filter(x => x !== k); list.forEach(c => cards.delete(c.id)); cardsView(); break;
    }
    case 'backup': save(await backup(db, settings), `calcadao-${new Date().toLocaleDateString('sv')}.zip`); break;
  }
}));
document.addEventListener('submit', ev => guard(async () => {
  const f = ev.target as HTMLFormElement;
  if (f.id === 'write') {
    const v = toNote(Object.fromEntries(new FormData(f)) as Record<string, string>), both = $<HTMLInputElement>('#both').checked, id = await targetDeck();
    if (!v.pt || !v.en || !id) return;
    await addNotes([v], id, both);
    add(); $<HTMLSelectElement>('#into').value = id; $<HTMLInputElement>('#both').checked = both; $('#pt').focus();
    toast(`Added “${v.pt}”.`);
  } else if (f.id === 'ai') {
    const b = $<HTMLButtonElement>('#make');
    if (!b || b.disabled) return;
    b.disabled = true; b.textContent = 'Creating cards…';
    try { drafts = [...drafts, ...await makeCards(settings.apiKey, request.trim())]; drawDrafts(); }
    catch (e) { toast(errText(e)); }
    finally { b.disabled = false; b.textContent = 'Create cards'; }
  }
}));
document.addEventListener('submit', ev => { if ((ev.target as HTMLFormElement).method !== 'dialog') ev.preventDefault(); }, true);
document.addEventListener('input', ev => {
  const t = ev.target as HTMLInputElement;
  if (t.id === 'find') { find = t.value; page = 0; drawList(); }
  if (t.id === 'req') request = t.value;
});
document.addEventListener('change', ev => guard(async () => {
  const t = ev.target as HTMLInputElement, file = t.files?.[0];
  switch (t.id) {
    case 'dfilter': deckFilter = t.value; page = 0; cardsView(); break;
    case 'apkg': if (file) await importApkg(file); t.value = ''; break;
    case 'restore':
      t.value = '';
      if (file && await ask(html`<h2>Restore this backup?</h2><p>It replaces all decks, cards and progress in this browser.</p>`, 'Replace everything', true)) { await restore(db, new Uint8Array(await file.arrayBuffer()), settings); await load(); location.hash = 'home'; toast('Backup restored.'); }
      break;
    case 'newPerDay': await setting({ newPerDay: Math.max(0, Math.min(999, Math.round(+t.value) || 0)) }); break;
    case 'retention': await setting({ retention: +t.value }); break;
    case 'voice': await setting({ voice: t.value }); break;
    case 'rate': await setting({ rate: +t.value }); break;
    case 'autoplay': await setting({ autoplay: t.checked }); break;
    case 'apiKey': await setting({ apiKey: t.value.trim() }); toast(t.value.trim() ? 'API key saved on this device.' : 'API key removed.'); break;
  }
}));
document.addEventListener('keydown', ev => {
  if (!current || dialogOpen() || ev.ctrlKey || ev.metaKey || ev.altKey || ev.repeat || /INPUT|TEXTAREA|SELECT/.test((ev.target as HTMLElement).tagName)) return;
  const k = ev.key.toLowerCase();
  if (k === ' ' || k === 'enter') { if ((ev.target as HTMLElement).closest('a,button')) return; ev.preventDefault(); if (shown) guard(() => grade(3)); else reveal(); }
  else if (shown && /^[1-4]$/.test(k)) guard(() => grade(+k as 1 | 2 | 3 | 4));
  else if (k === 'r') app.querySelector<HTMLElement>('[data-sound],[data-say]')?.click();
  else if (k === 'z') guard(undo);
});
addEventListener('hashchange', route);
// Coming back the next day: refresh the counts
document.addEventListener('visibilitychange', () => { if (!document.hidden && document.body.dataset.view === 'home') home(); });
route();

navigator.storage?.persist?.().catch(() => {}); // ask the browser not to clear the cards when space is short
if ('serviceWorker' in navigator && import.meta.env.PROD && location.protocol.startsWith('http')) navigator.serviceWorker.register('./sw.js').catch(() => {});
