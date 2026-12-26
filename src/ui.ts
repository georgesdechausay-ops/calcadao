import DOMPurify from 'dompurify';

export const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
class Raw { constructor(public s: string) {} }
export const raw = (s: string) => new Raw(s);
const out = (v: unknown): string => Array.isArray(v) ? v.map(out).join('') : v instanceof Raw ? v.s : v === false || v == null ? '' : esc(v);
/** HTML template: every value is escaped unless it is itself html`` or raw(). */
export const html = (s: TemplateStringsArray, ...v: unknown[]) => new Raw(s.reduce((a, x, i) => a + out(v[i - 1]) + x));

export const $ = <T extends HTMLElement = HTMLElement>(sel: string, root: ParentNode = document) => root.querySelector<T>(sel)!;
export const app = $('#app');
const dlg = $<HTMLDialogElement>('#dlg');

let timer = 0;
export const toast = (msg: string) => {
  const t = $('#toast');
  t.textContent = msg; t.classList.add('on');
  clearTimeout(timer); timer = window.setTimeout(() => t.classList.remove('on'), 4000);
};
export const errText = (e: unknown) => e instanceof DOMException && e.name === 'QuotaExceededError'
  ? 'This device is out of storage space for the app.' : e instanceof Error ? e.message : String(e);

/** Shows a form in a dialog. Resolves with its values, or undefined if it was closed. */
export const ask = (body: Raw, ok: string, danger = false) => new Promise<Record<string, string> | undefined>(done => {
  dlg.innerHTML = html`<form method="dialog">${body}<div class="row end"><button type="button" class="quiet" data-x>Cancel</button><button class="${danger ? 'danger' : 'main'}" value="ok">${ok}</button></div></form>`.s;
  dlg.returnValue = '';
  $('[data-x]', dlg).onclick = () => dlg.close('');
  dlg.onclose = () => done(dlg.returnValue === 'ok' ? Object.fromEntries(new FormData($<HTMLFormElement>('form', dlg))) as Record<string, string> : undefined);
  dlg.showModal();
});
export const dialogOpen = () => dlg.open;

export const save = (blob: Blob, name: string) => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
};

/** Anki card HTML, made safe: no scripts, styles or forms. Images and sounds point at stored media. */
export const ankiHtml = (s: string) => {
  const doc = new DOMParser().parseFromString(DOMPurify.sanitize(s, { FORBID_TAGS: ['style', 'form', 'input', 'textarea', 'select', 'iframe', 'video', 'audio', 'link'], FORBID_ATTR: ['style', 'id', 'class'] }), 'text/html');
  doc.querySelectorAll('img').forEach(i => {
    const src = i.getAttribute('src') ?? '';
    i.removeAttribute('src'); i.removeAttribute('srcset');
    let name = src; try { name = decodeURIComponent(src); } catch { /* a plain name with a % in it */ }
    if (/^(https?:|\/\/)/i.test(src)) i.replaceWith('[online image]'); else i.dataset.media = name.normalize('NFC');
  });
  return doc.body.innerHTML.replace(/\[sound:([^\]]+)\]/g, (_, n: string) => `<button type="button" class="play" data-sound="${n.replace(/"/g, '&quot;')}">Play sound</button>`);
};
export const textOf = (s: string) => {
  const d = new DOMParser().parseFromString(s.replace(/\[sound:[^\]]*\]/g, '').replace(/<(br|\/div|\/p|hr|\/li)[^>]*>/gi, ' $&'), 'text/html');
  d.querySelectorAll('style,script').forEach(x => x.remove());
  return (d.body.textContent ?? '').replace(/\s+/g, ' ').trim();
};
