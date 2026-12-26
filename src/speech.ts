const synth = window.speechSynthesis as SpeechSynthesis | undefined;
/** Brazilian voices; other Portuguese ones only when there is no Brazilian one. */
export const voices = () => {
  const pt = (synth?.getVoices() ?? []).filter(v => /^pt/i.test(v.lang));
  const br = pt.filter(v => /br/i.test(v.lang));
  return br.length ? br : pt;
};
export const onVoices = (f: () => void) => synth?.addEventListener?.('voiceschanged', f);
export const speak = (text: string, name: string, rate: number) => {
  if (!synth || !text) return;
  synth.cancel();
  const u = new SpeechSynthesisUtterance(text);
  const all = voices(), v = all.find(x => x.name === name) ?? all[0];
  if (v) u.voice = v;
  u.lang = 'pt-BR';
  u.rate = rate;
  synth.speak(u);
};
export const hush = () => synth?.cancel();

const PT = /[ãõçáéíóúâêôà]|\b(o|a|os|as|um|uma|de|do|da|em|no|na|eu|você|não|que|é|com|para|muito|está|meu|minha)\b/gi;
const EN = /\b(the|a|an|to|of|in|is|are|i|you|it|and|my|for|with|not|this|that|very|on|at|he|she|we)\b/gi;
const score = (s: string) => (s.match(PT)?.length ?? 0) - (s.match(EN)?.length ?? 0);
/** Which side of an imported card is Portuguese, judged from its words. undefined: can't tell. */
export const ptSide = (front: string, back: string) => {
  const d = score(front) - score(back);
  return d > 0 ? 'front' : d < 0 ? 'back' : undefined;
};
