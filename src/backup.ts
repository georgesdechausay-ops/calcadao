import { strToU8, strFromU8, unzipSync, zipSync, type Zippable } from 'fflate';
import type { DB, Settings } from './db';

/** Everything but the API key, as one zip. */
export const backup = async (db: DB, settings: Settings) => {
  const names = await db.getAllKeys('media'), zip: Zippable = {};
  for (const [i, n] of names.entries()) zip[`media/${i}`] = [new Uint8Array(await (await db.get('media', n))!.arrayBuffer()), { level: 0 }];
  zip['data.json'] = strToU8(JSON.stringify({
    app: 'calcadao', version: 1, names, settings: { ...settings, apiKey: '' },
    decks: await db.getAll('decks'), cards: await db.getAll('cards'), logs: await db.getAll('logs'),
  }));
  return new Blob([zipSync(zip) as Uint8Array<ArrayBuffer>], { type: 'application/zip' });
};
/** Replaces all decks, cards and history. The API key on this device is kept. */
export const restore = async (db: DB, bytes: Uint8Array, current: Settings) => {
  let zip: Record<string, Uint8Array>, d: any;
  try { zip = unzipSync(bytes); d = JSON.parse(strFromU8(zip['data.json'])); } catch { d = null; }
  if (d?.app !== 'calcadao' || d.version !== 1 || !Array.isArray(d.cards) || !Array.isArray(d.decks) || !Array.isArray(d.logs)) throw new Error('This is not a Calçadão backup.');
  const tx = db.transaction(['decks', 'cards', 'logs', 'media', 'kv'], 'readwrite');
  for (const s of ['decks', 'cards', 'logs', 'media'] as const) tx.objectStore(s).clear();
  for (const s of ['decks', 'cards', 'logs'] as const) for (const x of d[s]) tx.objectStore(s).put(x);
  (d.names as string[]).forEach((n, i) => zip[`media/${i}`] && tx.objectStore('media').put(new Blob([zip[`media/${i}`] as Uint8Array<ArrayBuffer>]), n));
  tx.objectStore('kv').put({ ...d.settings, apiKey: current.apiKey }, 'settings');
  await tx.done;
};
