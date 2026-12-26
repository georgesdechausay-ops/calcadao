import Anthropic from '@anthropic-ai/sdk';
import type { Note } from './db';

export const MODEL = 'claude-opus-5-6';
const text = { type: 'string' } as const;
const KEYS = ['pt', 'en', 'kind', 'ex', 'exEn', 'info'] as const;
const schema = {
  type: 'object', additionalProperties: false, required: ['cards'],
  properties: {
    cards: {
      type: 'array',
      items: { type: 'object', additionalProperties: false, required: [...KEYS], properties: Object.fromEntries(KEYS.map(k => [k, text])) },
    },
  },
};
const SYSTEM = `You write flashcards for an English speaker learning Brazilian Portuguese.
The user sends either a list of words or phrases (in Portuguese or English) or a description of the cards they want. For a list, write one card per item, in order. For a description, write the number they ask for, or 10. Never write more than 25.

Each card:
- pt: the word or phrase as used in Brazil, never the European variant (ônibus, not autocarro). Nouns take their article ("a janela"), verbs are in the infinitive, adjectives in the masculine singular. Fix typos and missing accents.
- en: a short, natural translation. Separate distinct common meanings with a semicolon.
- kind: noun, verb, adjective, adverb, phrase or similar, in one or two words.
- ex: one natural, everyday Brazilian sentence of at most 12 words that uses the word and makes its meaning clear.
- exEn: a natural translation of that sentence.
- info: one short remark only when it helps, such as an irregular form, a false friend, a pronunciation trap or how formal it is. Otherwise an empty string.`;

export const makeCards = async (apiKey: string, request: string): Promise<Note[]> => {
  // The key is the user's own and stays on their device, so calling from the browser is safe here.
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });
  let res;
  try {
    res = await client.beta.messages.create({
      model: MODEL, max_tokens: 16000, system: SYSTEM,
      betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
      output_config: { effort: 'low', format: { type: 'json_schema', schema } },
      messages: [{ role: 'user', content: request }],
    });
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) throw new Error('Your API key was not accepted. Check it in Settings.');
    if (e instanceof Anthropic.PermissionDeniedError) throw new Error('Your API key is not allowed to use this model.');
    if (e instanceof Anthropic.RateLimitError) throw new Error('Too many requests just now. Wait a minute and try again.');
    if (e instanceof Anthropic.APIConnectionError) throw new Error('Could not reach Claude. Creating cards needs an internet connection.');
    if (e instanceof Anthropic.APIError) throw new Error(`Claude returned an error: ${e.message}`);
    throw e;
  }
  if (res.stop_reason === 'refusal') throw new Error('Claude declined this request. Try different words.');
  if (res.stop_reason === 'max_tokens') throw new Error('That was too much for one go. Ask for fewer cards.');
  if (res.stop_reason !== 'end_turn') throw new Error('Claude’s answer was incomplete. Try again.');
  let cards: unknown;
  try { cards = JSON.parse(res.content.map(b => (b.type === 'text' ? b.text : '')).join('')).cards; }
  catch { throw new Error('Claude’s answer could not be read. Try again.'); }
  const good = (Array.isArray(cards) ? cards : []).filter((c): c is Note => !!c && KEYS.every(k => typeof c[k] === 'string') && !!c.pt.trim() && !!c.en.trim());
  if (!good.length) throw new Error('Claude returned no cards. Try rewording your request.');
  return good;
};
