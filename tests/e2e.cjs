// Browser check of the built app: npm run build, then node tests/e2e.cjs [folder for screenshots]
const { chromium, devices } = require('playwright'), http = require('http'), fs = require('fs'), path = require('path'), assert = require('assert');
const root = path.join(__dirname, '../dist'), shots = process.argv[2];
const types = { '.html': 'text/html', '.js': 'text/javascript', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const server = http.createServer((q, r) => { const f = path.join(root, q.url === '/' ? 'index.html' : path.basename(q.url)); fs.existsSync(f) ? r.writeHead(200, { 'content-type': types[path.extname(f)] }).end(fs.readFileSync(f)) : r.writeHead(404).end(); });
(async () => {
  await new Promise(r => server.listen(4179, r));
  const b = await chromium.launch(), ctx = await b.newContext({ ...devices['iPhone 13'], defaultBrowserType: undefined, acceptDownloads: true }), p = await ctx.newPage();
  p.setDefaultTimeout(5000); const errors = []; p.on('pageerror', e => errors.push(e.message));
  p.on('console', m => m.type() === 'error' && !/ERR_|Failed to load/.test(m.text()) && errors.push(m.text()));
  const shot = n => shots && p.screenshot({ path: `${shots}/${n}.png` });
  const noScroll = async () => assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'page scrolls sideways');
  const nav = t => p.click(`nav a:text-is("${t}")`);
  await p.goto('http://localhost:4179/');
  await p.waitForSelector('h1:text("15 cards to study")'); await noScroll(); await shot('home');
  // study, grade, undo
  await p.click('text=Study now'); await p.waitForSelector('.word:text("tudo bem?")'); await shot('front');
  await p.click('#show'); await p.waitForSelector('.answer'); await noScroll(); await shot('back');
  await p.click('.g3'); await p.waitForSelector('.word:text("obrigado")');
  await p.click('#undo'); await p.waitForSelector('.word:text("tudo bem?")');
  await p.keyboard.press('Space'); await p.keyboard.press('4'); await p.waitForSelector('.word:text("obrigado")');
  for (let i = 0; i < 60 && await p.$('#show'); i++) { await p.click('#show'); await p.click('.g4'); await p.waitForTimeout(15); }
  await p.waitForSelector('text=Muito bem!'); await shot('done');
  await p.click('text=Back to decks'); await p.waitForSelector('h1:text("All done for today")');
  assert.equal(await p.textContent('.stats dd'), '15');
  // import both package formats: the second one updates the first
  await nav('Add'); await noScroll(); await shot('add');
  const fix = n => path.join(__dirname, 'fixtures', n);
  await p.setInputFiles('#apkg', fix('modern.apkg')); await p.waitForSelector('#imp:text("Imported 5 new cards")');
  await p.setInputFiles('#apkg', fix('legacy.apkg')); await p.waitForSelector('#imp:text("updated 5")');
  await p.setInputFiles('#apkg', __filename); await p.waitForSelector('#imp:text("not an Anki package")');
  // Claude, with a stand-in for the API
  await nav('Settings'); await noScroll(); await shot('settings');
  await p.fill('#apiKey', 'sk-test'); await p.press('#apiKey', 'Tab');
  let sent, status = 200;
  await ctx.route('https://api.anthropic.com/**', r => {
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
    if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors });
    sent = r.request().postDataJSON();
    if (status !== 200) return r.fulfill({ status, headers: cors, json: { type: 'error', error: { type: 'authentication_error', message: 'bad' } } });
    r.fulfill({ headers: cors, json: { id: 'm', type: 'message', role: 'assistant', model: sent.model, stop_reason: 'end_turn', usage: {}, content: [{ type: 'text', text: JSON.stringify({ cards: [{ pt: 'o guarda-chuva', en: 'umbrella <img src=x onerror=alert(1)>', kind: 'noun', ex: 'Leva o guarda-chuva.', exEn: 'Take the umbrella.', info: '' }] }) }] } });
  });
  await nav('Add'); await p.fill('#req', 'umbrella'); await p.click('#make'); await p.waitForSelector('.drafts >> text=o guarda-chuva');
  assert.equal(sent.messages[0].content, 'umbrella'); assert(!await p.$('.drafts img')); await shot('drafts');
  await p.click('#keep'); await p.waitForSelector('#toast:text("Saved 1 word")');
  status = 401; await p.fill('#req', 'x'); await p.click('#make'); await p.waitForSelector('#toast:text("API key was not accepted")');
  // search ignores accents; edit; delete with the reverse card
  await nav('Cards'); await p.fill('#find', 'maca'); await p.waitForSelector('#list >> text=1 card'); 
  await p.fill('#find', 'guarda'); await p.waitForSelector('#list >> text=2 cards'); await noScroll(); await shot('cards');
  await p.click('.cards button'); await p.fill('dialog #en', 'umbrella'); await shot('edit'); await p.click('dialog .main');
  await p.waitForSelector('.cards >> text=umbrella');
  // backup, wreck, restore
  await nav('Settings');
  const [dl] = await Promise.all([p.waitForEvent('download'), p.click('#backup')]); const zip = await dl.path() + '.zip'; await dl.saveAs(zip);
  assert(!fs.readFileSync(zip).includes('sk-test'), 'API key is in the backup');
  await nav('Cards'); await p.fill('#find', ''); await p.selectOption('#dfilter', { label: 'First words' }); await p.click('#deldeck'); await p.click('dialog .danger'); await p.waitForSelector('#list >> text=5 cards');
  await nav('Settings'); await p.setInputFiles('#restore', zip); await p.click('dialog .danger'); await p.waitForSelector('.decks >> text=First words');
  // the imported deck shows its cards and sound
  await p.click('.decks >> text=Português::Básico'); await p.click('#more'); await p.waitForSelector('.anki'); await shot('anki'); await p.click('text=Close');
  // offline
  await p.evaluate(() => navigator.serviceWorker.ready); await p.waitForTimeout(300);
  server.closeAllConnections(); await new Promise(r => server.close(r));
  await p.reload(); await p.waitForSelector('.decks >> text=First words');
  assert.deepEqual(errors, []);
  // opened straight from disk, wide screen, dark
  const q = await b.newPage({ viewport: { width: 1200, height: 800 }, colorScheme: 'dark' }); q.on('pageerror', e => errors.push(e.message));
  await q.goto('file://' + path.join(root, 'index.html')); await q.waitForSelector('text=Study now'); if (shots) await q.screenshot({ path: `${shots}/wide.png` });
  assert.deepEqual(errors, []);
  await b.close(); console.log('All browser checks passed.');
})().catch(e => { console.error(e); process.exit(1); });
