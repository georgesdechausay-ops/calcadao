import { openDB, type DBSchema } from 'idb';

/** FSRS memory state. Times are ms since the epoch. state: 0 new, 1 learning, 2 review, 3 relearning. */
export interface Sched {
  due: number; stability: number; difficulty: number; scheduled_days: number;
  learning_steps: number; reps: number; lapses: number; state: 0 | 1 | 2 | 3; last?: number;
}
export interface Note { pt: string; en: string; kind: string; ex: string; exEn: string; info: string }
export interface Card {
  id: string; noteId: string; deckId: string; created: number; suspended: boolean; sched: Sched;
  /** 'pt' shows Portuguese first, 'en' shows English first, 'html' is an imported Anki card. */
  type: 'pt' | 'en' | 'html';
  note?: Note; front?: string; back?: string;
}
export interface Deck { id: string; name: string }
export interface Log { id?: number; cardId: string; noteId: string; ts: number; rating: number; prev: Sched }
export interface Settings {
  newPerDay: number; retention: number; voice: string; rate: number; autoplay: boolean; apiKey: string;
}
export const DEFAULTS: Settings = { newPerDay: 15, retention: 0.9, voice: '', rate: 0.9, autoplay: true, apiKey: '' };

interface Schema extends DBSchema {
  decks: { key: string; value: Deck };
  cards: { key: string; value: Card };
  logs: { key: number; value: Log };
  media: { key: string; value: Blob };
  kv: { key: string; value: unknown };
}
export const open = () => openDB<Schema>('calcadao', 1, {
  upgrade(db) {
    db.createObjectStore('decks', { keyPath: 'id' });
    db.createObjectStore('cards', { keyPath: 'id' });
    db.createObjectStore('logs', { keyPath: 'id', autoIncrement: true });
    db.createObjectStore('media');
    db.createObjectStore('kv');
  },
});
export type DB = Awaited<ReturnType<typeof open>>;
// randomUUID is missing on plain http pages
export const uid = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), b => b.toString(16).padStart(2, '0')).join('');
