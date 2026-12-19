/**
 * The extension driving a real Chromium, end to end.
 *
 * A stub stands in for the server - the same four endpoints, holding the
 * commands a test sends and the answers the extension posts - so what is
 * proved here is the extension's half: that each browser_* action does to a
 * page what it says, through chrome.debugger, from inside an extension page.
 * The server's half is BrowserToolsTest.
 *
 *   orknux-chrome/test/run.sh
 */
import { chromium } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TOKEN = 'orkx_test';
const queue = [];
const waiting = new Map();
const pollers = [];
const paired = [];
let failures = 0;
let polls = 0;

function check(what, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${what}${detail ? ' - ' + detail : ''}`);
  if (!ok) failures++;
}

const PAGE = `<!doctype html><title>Form page</title>
<h1>Welcome</h1><p>Some text about the form.</p>
<label>Name <input id="name" value="old"></label>
<button id="go" onclick="document.getElementById('out').textContent='Hello ' + document.getElementById('name').value">Greet</button>
<p id="out">nobody yet</p>
<input id="enter" aria-label="Search" onkeydown="if(event.key==='Enter'){document.getElementById('out').textContent='searched ' + this.value}">
<a href="/second.html">Second page</a>
<table id="nutrition"><tr><td>Energy</td><td>190 kJ</td></tr><tr><td>Carbohydrate</td><td>4.8 g</td></tr><tr><td>Protein</td><td>3.2 g</td></tr></table>
<span data-sku="A-17" hidden>kept out of sight</span>
<div id="pane" style="height:60px;overflow:auto"><button id="inner">Inside the pane</button><div style="height:400px"></div><button id="deep">Deep in the pane</button></div>
<script type="application/ld+json">${JSON.stringify({ '@type': 'ItemList', itemListElement: Array.from({ length: 40 }, (_, i) => ({ position: i + 1, name: `Lactose-free product number ${i + 1}, with a long name` })) })}</script>
<script>window.__STATE__ = ${JSON.stringify({ products: { a1: { id: 'a1', name: 'Milk', price: 4.15 }, b2: { id: 'b2', name: 'Kefir', price: 3.5 } } })};</script>
<div style="height:4000px"></div><p>The very end</p>`;

/**
 * A shop's grid as Auchan draws one: 150 products, each tile linking to its
 * product twice - the picture and the name - and only the tiles near the view
 * kept in the DOM, redrawn on every scroll. In the window, or in a box of its
 * own with ?box.
 */
const ITEMS = 150;
const virtualPage = (box) => `<!doctype html><title>Virtual list</title><style>body{margin:0}
  #list{position:relative;height:${ITEMS * 100}px} .tile{position:absolute;left:0;right:0;height:100px}
  ${box ? '#pane{height:600px;overflow:auto}' : ''}</style>
<h1>Products</h1>
${box ? '<div id="pane">' : ''}<div id="list"></div>${box ? '</div>' : ''}
<footer style="height:300px">Footer</footer>
<script>
  const list = document.getElementById('list');
  const scroller = ${box ? "document.getElementById('pane')" : 'window'};
  function draw() {
    const top = ${box ? 'scroller.scrollTop' : 'scrollY - list.offsetTop'};
    const height = ${box ? 'scroller.clientHeight' : 'innerHeight'};
    const first = Math.max(0, Math.floor((top - 100) / 100));
    const last = Math.min(${ITEMS} - 1, Math.ceil((top + height + 100) / 100));
    list.replaceChildren(...Array.from({ length: last - first + 1 }, (_, k) => {
      const i = first + k;
      const tile = document.createElement('div');
      tile.className = 'tile';
      tile.style.top = (i * 100) + 'px';
      tile.innerHTML = '<a class="item" href="/products/' + i + '"><img alt="" width="10" height="10"></a> <a class="item" href="/products/' + i + '">Product ' + i + '</a>';
      return tile;
    }));
  }
  scroller.addEventListener('scroll', draw);
  draw();
</script>`;

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const send = (status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(body === undefined ? '' : JSON.stringify(body));
  };
  if (url.pathname === '/page.html') return res.end(PAGE);
  if (url.pathname === '/virtual.html') return res.end(virtualPage(url.searchParams.has('box')));
  if (url.pathname === '/second.html') return res.end('<title>Second</title><p>Second page here</p>');
  // Orknux's pairing page, as the interface draws it: titled Orknux.
  if (url.pathname.startsWith('/pair/')) return res.end('<!doctype html><title>Orknux</title><h1>Pairing link</h1>');
  if (url.pathname === '/api/client/compatibility') return send(200, { product: 'Orknux', server: '1.3.6', serverMajor: 1, compatible: true, reason: null });
  if (url.pathname === '/api/clients/pair' && req.method === 'POST') {
    let body = '';
    for await (const chunk of req) body += chunk;
    const asked = JSON.parse(body);
    paired.push(asked);
    return asked.code.toUpperCase().replace('-', '') === 'K7P4QX' ? send(200, { credential: TOKEN, user: 'alice' }) : send(400, { error: 'That pairing code is not valid.' });
  }
  if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { error: 'no' });
  if (url.pathname === '/api/browser/hello') return send(200, { user: 'alice' });
  if (url.pathname === '/api/browser/next') {
    polls++;
    if (queue.length) return send(200, queue.shift());
    const timer = setTimeout(() => {
      pollers.splice(pollers.indexOf(poller), 1);
      send(204);
    }, 2000);
    const poller = (command) => {
      clearTimeout(timer);
      send(200, command);
    };
    pollers.push(poller);
    // A poll the extension gave up on - it disconnected - must not be handed the next command.
    res.on('close', () => {
      clearTimeout(timer);
      const at = pollers.indexOf(poller);
      if (at >= 0) pollers.splice(at, 1);
    });
    return;
  }
  const answer = /^\/api\/browser\/answers\/(.+)$/.exec(url.pathname);
  if (answer && req.method === 'POST') {
    let body = '';
    for await (const chunk of req) body += chunk;
    const resolve = waiting.get(answer[1]);
    waiting.delete(answer[1]);
    resolve?.(JSON.parse(body));
    return send(resolve ? 204 : 410);
  }
  send(404, {});
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const BASE = `http://127.0.0.1:${server.address().port}`;

// Somebody else's site, with a /pair/ page of its own: not Orknux, so nothing is offered for it.
const elsewhere = http.createServer((req, res) => {
  if (req.url.startsWith('/pair/')) return res.end('<!doctype html><title>Pair your headphones</title><p>Pairing</p>');
  res.writeHead(404);
  res.end();
});
await new Promise((resolve) => elsewhere.listen(0, '127.0.0.1', resolve));
const ELSEWHERE = `http://127.0.0.1:${elsewhere.address().port}`;

/**
 * The marks drawn on a page, read the way the agent's own driver could not be
 * fooled into reading them: through the protocol, piercing the closed shadow
 * root, with each ring and box measured where Chrome drew it.
 */
async function marksOn(page) {
  const cdp = await context.newCDPSession(page);
  try {
    const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true });
    const found = { hosts: 0, rings: [], boxes: [] };
    const classOf = (node) => {
      const at = (node.attributes ?? []).indexOf('class');
      return at >= 0 ? node.attributes[at + 1] : '';
    };
    const walk = async (node, inMark) => {
      if (node.nodeName === 'ORKNUX-MARK') found.hosts++;
      const kind = classOf(node);
      if (inMark && node.nodeName === 'DIV' && (kind === 'ring' || kind === 'box')) {
        const { model } = await cdp.send('DOM.getBoxModel', { nodeId: node.nodeId });
        const q = model.border;
        const xs = [q[0], q[2], q[4], q[6]];
        const ys = [q[1], q[3], q[5], q[7]];
        const rect = { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
        (kind === 'ring' ? found.rings : found.boxes).push(rect);
      }
      for (const child of [...(node.children ?? []), ...(node.shadowRoots ?? [])]) {
        await walk(child, inMark || node.nodeName === 'ORKNUX-MARK');
      }
    };
    await walk(root, false);
    return found;
  } finally {
    await cdp.detach().catch(() => {});
  }
}

const near = (a, b, by = 2) => Math.abs(a - b) <= by;
const sameRect = (a, b) => near(a.x, b.x) && near(a.y, b.y) && near(a.width, b.width) && near(a.height, b.height);
const centreOf = (r) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
const rectIn = (page, selector) => page.evaluate((s) => {
  const r = document.querySelector(s).getBoundingClientRect();
  return { x: r.x, y: r.y, width: r.width, height: r.height };
}, selector);

let next = 0;
function command(action, args = {}) {
  const id = String(++next);
  const sent = { id, action, arguments: args };
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${action} was not answered`)), 30_000);
    waiting.set(id, (answer) => {
      clearTimeout(timer);
      resolve(answer);
    });
    const poller = pollers.shift();
    if (poller) poller(sent);
    else queue.push(sent);
  });
}

// The extension as shipped, plus a host permission for the stub so no permission prompt is drawn.
const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'orknux-ext-'));
const SOURCE = process.env.EXT_DIR ?? path.resolve(import.meta.dirname, '..');
fs.cpSync(SOURCE, copy, { recursive: true, filter: (from) => path.relative(SOURCE, from).split(path.sep)[0] !== 'test' });
const manifest = JSON.parse(fs.readFileSync(path.join(copy, 'manifest.json'), 'utf8'));
manifest.host_permissions = ['http://127.0.0.1/*'];
fs.writeFileSync(path.join(copy, 'manifest.json'), JSON.stringify(manifest));

const context = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'profile-')), {
  channel: 'chromium',
  headless: true,
  args: [`--disable-extensions-except=${copy}`, `--load-extension=${copy}`],
});
let [worker] = context.serviceWorkers();
if (!worker) worker = await context.waitForEvent('serviceworker');
const extensionId = new URL(worker.url()).host;

const panel = await context.newPage();
await panel.goto(`chrome-extension://${extensionId}/panel.html`);
{
  const shown = (await panel.textContent('[data-testid="version"]'))?.trim();
  const loaded = await panel.evaluate(() => chrome.runtime.getManifest().version);
  check('the panel says which version it is, beside its name', Boolean(shown) && shown === loaded, `${shown} / ${loaded}`);
}
// The access token is hidden, and Show shows it and Hide hides it again.
{
  await panel.fill('#token', 'orkx_seen');
  const hidden = await panel.getAttribute('#token', 'type');
  await panel.click('#show-token');
  const shown = await panel.getAttribute('#token', 'type');
  const said = (await panel.textContent('#show-token'))?.trim();
  await panel.click('#show-token');
  const again = await panel.getAttribute('#token', 'type');
  const row = await panel.evaluate(() => {
    const field = document.getElementById('token').getBoundingClientRect();
    const button = document.getElementById('show-token').getBoundingClientRect();
    return { sameRow: Math.abs(field.top + field.height / 2 - (button.top + button.height / 2)) <= 1, beside: button.left >= field.right };
  });
  check('the access token is hidden, Show shows it and Hide hides it again',
    hidden === 'password' && shown === 'text' && said === 'Hide' && again === 'password', `${hidden} ${shown} ${said} ${again}`);
  check('and the button sits beside the field, on its line', row.sameRow && row.beside, JSON.stringify(row));
  await panel.fill('#token', '');
}
// A pairing page open in a tab: the button wears a badge, and the panel offers it with the link filled in.
{
  const badge = () => worker.evaluate(() => chrome.action.getBadgeText({}));

  const shop = await context.newPage();
  await shop.goto(`${ELSEWHERE}/pair/K7P-4QX`);
  await shop.waitForTimeout(1500);
  const shopBadge = await badge();
  const shopPanel = await context.newPage();
  await shopPanel.goto(`chrome-extension://${extensionId}/panel.html`);
  await shopPanel.waitForTimeout(500);
  check('a /pair/ page that is not Orknux is offered nowhere', shopBadge === '' && await shopPanel.isHidden('#offer'), `badge "${shopBadge}"`);
  await shopPanel.close();
  await shop.close();

  const pairing = await context.newPage();
  await pairing.goto(`${BASE}/pair/K7P-4QX`);
  let shown = '';
  for (let i = 0; i < 20 && shown !== '1'; i++) {
    await pairing.waitForTimeout(200);
    shown = await badge();
  }
  const title = await worker.evaluate(() => chrome.action.getTitle({}));
  check('Orknux\'s pairing page puts a badge on the button, which asks to connect', shown === '1' && title.includes('127.0.0.1'), `"${shown}" / ${title}`);

  const offering = await context.newPage();
  await offering.goto(`chrome-extension://${extensionId}/panel.html`);
  await offering.waitForSelector('#offer:not([hidden])', { timeout: 5_000 }).catch(() => {});
  const offer = {
    shown: await offering.isVisible('#offer'),
    title: (await offering.textContent('#offer-title'))?.trim(),
    server: await offering.inputValue('#server'),
    button: (await offering.textContent('#offer-connect'))?.trim(),
  };
  check('the panel offers it: Connect to the host, the link in Server, one Connect button',
    offer.shown && offer.title === `Connect to ${new URL(BASE).host}?` && offer.server === `${BASE}/pair/K7P-4QX` && offer.button === 'Connect',
    JSON.stringify(offer));

  await pairing.close();
  await offering.waitForSelector('#offer[hidden]', { state: 'attached', timeout: 5_000 }).catch(() => {});
  check('closing the tab takes the offer and the badge away', (await badge()) === '' && await offering.isHidden('#offer'), `badge "${await badge()}"`);
  await offering.close();
}
await panel.fill('#server', BASE);
// A pairing code, as Orknux shows it: traded for the browser's own credential.
await panel.fill('#token', 'k7p-4qx');
await panel.click('#connect');
await panel.waitForFunction(() => document.getElementById('state').textContent.includes('alice'), null, { timeout: 10_000 });
check('a pairing code connects the panel, which says who it is', paired.length === 1 && paired[0].client === 'Chrome', JSON.stringify(paired));
check('and the code is replaced by the credential it was traded for', (await panel.inputValue('#token')) === TOKEN);

try {
  const opened = await command('open', { url: `${BASE}/page.html` });
  check('open loads a page in a tab of its own', opened.result?.title === 'Form page', JSON.stringify(opened));
  const tab = opened.result.tab;

  const snap = (await command('snapshot', { maxCharacters: 20000 })).result;
  check('snapshot names the page and its heading', snap.text.includes('Page: Form page') && snap.text.includes('heading 1 "Welcome"'), snap.text);
  const field = /\[(e\d+)\] textbox "Name"/.exec(snap.text)?.[1];
  const button = /\[(e\d+)\] button "Greet"/.exec(snap.text)?.[1];
  const search = /\[(e\d+)\] textbox "Search"/.exec(snap.text)?.[1];
  check('snapshot gives the controls refs', !!field && !!button && !!search, snap.text);
  check('snapshot shows a field\'s value', /textbox "Name" value="old"/.test(snap.text), snap.text);

  const agentPage = context.pages().find((open) => open.url().endsWith('/page.html'));
  const outBefore = await rectIn(agentPage, '#out');

  await command('type', { ref: field, text: 'Michal' });
  const typed = await marksOn(agentPage);
  const nameRect = await rectIn(agentPage, '#name');
  check('typing outlines the field it typed into', typed.boxes.some((box) => sameRect(box, nameRect)) && typed.rings.length === 0,
    `${JSON.stringify(typed)} / ${JSON.stringify(nameRect)}`);

  await command('click', { ref: button });
  const clicked = await marksOn(agentPage);
  const goRect = await rectIn(agentPage, '#go');
  const ring = clicked.rings[0];
  check('a click draws one ring, centred where it clicked',
    clicked.rings.length === 1 && near(centreOf(ring).x, centreOf(goRect).x) && near(centreOf(ring).y, centreOf(goRect).y),
    `${JSON.stringify(clicked.rings)} / ${JSON.stringify(goRect)}`);
  check('and outlines what it clicked', clicked.boxes.some((box) => sameRect(box, goRect)), JSON.stringify(clicked.boxes));
  const host = await agentPage.evaluate(() => {
    const mark = document.querySelector('orknux-mark');
    if (!mark) return null;
    const style = getComputedStyle(mark);
    return { position: style.position, pointerEvents: style.pointerEvents, hidden: mark.getAttribute('aria-hidden'), open: mark.shadowRoot !== null };
  });
  check('the mark is fixed, takes no pointer, is hidden from a reader and closed to the page',
    host?.position === 'fixed' && host.pointerEvents === 'none' && host.hidden === 'true' && host.open === false, JSON.stringify(host));
  const outAfter = await rectIn(agentPage, '#out');
  check('and the page did not move for it', sameRect(outBefore, outAfter), `${JSON.stringify(outBefore)} / ${JSON.stringify(outAfter)}`);

  const after = (await command('snapshot', { find: 'hello' })).result;
  check('type replaces a field and click presses a button', after.text.includes('Hello Michal'), after.text);

  await agentPage.waitForTimeout(2000);
  check('the marks fade and are taken off the page', (await marksOn(agentPage)).hosts === 0);

  await command('click', { ref: button });
  await command('screenshot');
  check('a screenshot right after a click shows the page without the mark', (await marksOn(agentPage)).hosts === 0);

  await panel.uncheck('#show-actions');
  await command('click', { ref: button });
  check('switched off in the panel, a click draws nothing', (await marksOn(agentPage)).hosts === 0);
  await panel.check('#show-actions');
  await command('click', { ref: button });
  check('and switched on again, it does', (await marksOn(agentPage)).hosts === 1);
  await agentPage.waitForTimeout(2000);

  await command('type', { ref: search, text: 'kicad', submit: true });
  const searched = (await command('snapshot', { find: 'searched' })).result;
  check('submit presses Enter in the field', searched.text.includes('searched kicad'), searched.text);

  const only = (await command('snapshot', { interactiveOnly: true })).result;
  check('interactiveOnly leaves the text out', !only.text.includes('Some text about the form') && only.text.includes('button "Greet"'), only.text);

  const small = (await command('snapshot', { maxCharacters: 120 })).result;
  check('a long page is cut and says so', !!small.cut && small.text.length <= 120, JSON.stringify(small));

  {
    const links = (await command('query', { selector: 'a' })).result;
    const second = links.matches?.[0];
    check('query finds a link with its text and its whole address', links.count === 1 && second?.text === 'Second page' &&
      second.attributes?.href === `${BASE}/second.html` && /^e\d+$/.test(second.ref ?? ''), JSON.stringify(links));
    check('and its ref is the one the snapshot gives', second?.ref === /\[(e\d+)\] link "Second page"/.exec(snap.text)?.[1], JSON.stringify(second));

    const carbs = (await command('query', { selector: '#nutrition tr', text: 'carbo' })).result;
    check('text narrows the matches to those containing it', carbs.count === 1 && /Carbohydrate\s*4\.8 g/.test(carbs.matches[0].text), JSON.stringify(carbs));

    const cells = (await command('query', { selector: 'td', limit: 2 })).result;
    check('limit keeps the first matches and says how many more there were', cells.count === 6 && cells.matches.length === 2 && /4 more/.test(cells.cut ?? ''), JSON.stringify(cells));

    const sku = (await command('query', { selector: '[data-sku]', attributes: '*' })).result;
    check('* answers every attribute, and an element not drawn says so',
      sku.matches[0]?.attributes?.['data-sku'] === 'A-17' && 'hidden' in (sku.matches[0]?.attributes ?? {}) && sku.matches[0]?.shown === false, JSON.stringify(sku));

    const greet = (await command('query', { selector: '#go' })).result.matches[0].ref;
    await command('type', { ref: field, text: 'Query' });
    await command('click', { ref: greet });
    const greeted = (await command('snapshot', { find: 'hello' })).result;
    check('a ref from query is clicked like one from a snapshot', greeted.text.includes('Hello Query'), greeted.text);

    const none = (await command('query', { selector: 'video' })).result;
    check('nothing matching is said in words', none.count === 0 && /Nothing on the page matches/.test(none.note ?? ''), JSON.stringify(none));

    const broken = await command('query', { selector: 'a[' });
    check('a selector that is not CSS is refused with the browser\'s reason', /could not be run/.test(broken.error ?? ''), JSON.stringify(broken));
    await agentPage.waitForTimeout(1600);
  }

  {
    // A script's JSON, cut at 300 characters unless asked whole - the cut said, with how to have it all.
    const cut = (await command('query', { selector: 'script[type="application/ld+json"]' })).result;
    check('a long text is trimmed, and the answer says how long it is and how to have it whole',
      cut.matches[0]?.text.length === 301 && cut.matches[0].fullLength > 300 && /trimmed at 300/.test(cut.note ?? '') && /textLength/.test(cut.note ?? ''),
      JSON.stringify(cut).slice(0, 400));
    const whole = (await command('query_read', { selector: 'script[type="application/ld+json"]', textLength: 20000, maxCharacters: 20000 })).result;
    let list = null;
    try { list = JSON.parse(whole.matches[0]?.text ?? ''); } catch {}
    check('textLength has the whole of it, which reads as JSON', list?.itemListElement?.length === 40 && !whole.matches[0].fullLength && !/trimmed/.test(whole.note ?? ''),
      JSON.stringify(whole).slice(0, 300));
    const names = (await command('query_read', { selector: 'script[type*=json]', json: 'itemListElement.*.name', maxCharacters: 20000 })).result;
    check('json answers a part of a script\'s JSON', Array.isArray(names.matches[0]?.json) && names.matches[0].json.length === 40 &&
      names.matches[0].json[39] === 'Lactose-free product number 40, with a long name' && names.matches[0].text === undefined, JSON.stringify(names).slice(0, 300));
    const state = (await command('query_read', { selector: 'script', text: '__STATE__', json: 'products.*.{name,price}' })).result;
    check('and of a name = JSON assignment, picking fields', JSON.stringify(state.matches[0]?.json) === JSON.stringify([{ name: 'Milk', price: 4.15 }, { name: 'Kefir', price: 3.5 }]),
      JSON.stringify(state));
    const notJson = (await command('query_read', { selector: 'h1', json: 'a' })).result;
    check('text that is not JSON is said so', /not JSON/.test(notJson.matches[0]?.jsonError ?? ''), JSON.stringify(notJson));
  }

  const scrolled = (await command('scroll', { direction: 'down' })).result;
  check('scroll moves down the page', scrolled.scrolledTo > 0, JSON.stringify(scrolled));

  {
    const inner = /\[(e\d+)\] button "Inside the pane"/.exec(snap.text)?.[1];
    const deep = /\[(e\d+)\] button "Deep in the pane"/.exec(snap.text)?.[1];
    const pageY = () => agentPage.evaluate(() => scrollY);
    const paneY = () => agentPage.evaluate(() => document.getElementById('pane').scrollTop);

    const startY = await pageY();
    const by = (await command('scroll_by', { direction: 'down', amount: 100 })).result;
    check('scroll_by moves the page by the amount asked', by.scrolled === 'page' && by.moved === true && by.scrolledTo === startY + 100 && (await pageY()) === startY + 100,
      JSON.stringify(by));

    const before = await pageY();
    const inside = (await command('scroll_by', { direction: 'down', amount: 50, within: inner })).result;
    check('scroll_by within a ref moves the box around it, not the page',
      inside.scrolled === 'box' && inside.moved === true && (await paneY()) === 50 && (await pageY()) === before, JSON.stringify(inside));

    await command('scroll_by', { direction: 'up', amount: 1000, within: inner });
    const stuck = (await command('scroll_by', { direction: 'up', within: inner })).result;
    check('at its end it says it did not move, in words', stuck.moved === false && /did not move/.test(stuck.note ?? ''), JSON.stringify(stuck));

    const sideways = await command('scroll_by', { direction: 'sideways' });
    check('a direction it does not know is refused in words', /not a direction/.test(sideways.error ?? ''), JSON.stringify(sideways));

    const to = (await command('scroll_to', { ref: deep })).result;
    const seen = await agentPage.evaluate(() => {
      const pane = document.getElementById('pane').getBoundingClientRect();
      const it = document.getElementById('deep').getBoundingClientRect();
      return it.top >= pane.top && it.bottom <= pane.bottom + 1 && it.top >= 0 && it.bottom <= innerHeight;
    });
    check('scroll_to brings an element into view, inside the box it sits in', to.moved === true && to.shown === true && to.ref === deep && typeof to.scrolledTo === 'number' && seen, JSON.stringify(to));
    await agentPage.waitForTimeout(1600);
  }

  const shot = (await command('screenshot')).result;
  check('screenshot answers a picture', shot.mimeType === 'image/jpeg' && shot.data.length > 1000, `${shot.data?.length} chars`);

  const link = /\[(e\d+)\] link "Second page"/.exec(snap.text)?.[1];
  const went = (await command('click', { ref: link })).result;
  check('clicking a link waits for the next page', went.title === 'Second', JSON.stringify(went));
  const back = (await command('back')).result;
  check('back returns to the page before', back.title === 'Form page', JSON.stringify(back));

  const stale = await command('click', { ref: 'e999999' });
  check('a ref that points at nothing is refused in words', /fresh browser_snapshot|nothing/.test(stale.error ?? ''), JSON.stringify(stale));

  const theirs = await command('click', { ref: field, tab: 123456 });
  check('a tab it did not open is refused', /not one of yours/.test(theirs.error ?? ''), JSON.stringify(theirs));

  const tabs = (await command('tabs')).result;
  check('tabs lists its own tab', tabs.tabs.length === 1 && tabs.tabs[0].tab === tab, JSON.stringify(tabs));

  const unknown = await command('fly', {});
  check('an unknown action is refused in words', /does not know the action/.test(unknown.error ?? ''), JSON.stringify(unknown));

  await command('close', { tab });
  const none = (await command('tabs')).result;
  check('close closes it', none.tabs.length === 0, JSON.stringify(none));

  {
    // The virtualized grid, in the window: a plain query sees a few tiles, each twice.
    const grid = (await command('open', { url: `${BASE}/virtual.html` })).result;
    const plain = (await command('query', { selector: 'a.item', tab: grid.tab })).result;
    check('a query counting each tile twice says the matches share addresses', plain.count > 0 && plain.count <= 60 && /share an address/.test(plain.note ?? ''),
      `${plain.count} ${plain.note}`);
    await command('scroll_by', { direction: 'down', amount: 3000, tab: grid.tab });
    const again = (await command('query', { selector: 'a.item', tab: grid.tab })).result;
    check('asked again further down, it says the earlier matches are gone and points at collect',
      /gone from the page/.test(again.note ?? '') && /collect: true/.test(again.note ?? ''), again.note);
    await command('scroll_by', { direction: 'up', amount: 99999, tab: grid.tab });

    // Collect, from a tab put behind another: it is brought to the front, or the page would draw nothing new.
    const front = (await command('open', { url: `${BASE}/second.html` })).result;
    const started = Date.now();
    const all = (await command('query_collect', { selector: 'a.item', tab: grid.tab, limit: 200 })).result;
    const hrefs = all.matches.map((match) => match.attributes?.href);
    check('collect scrolls to the end and gathers every tile once, by its address',
      all.count === ITEMS && new Set(hrefs).size === ITEMS && hrefs[0] === `${BASE}/products/0` && hrefs[ITEMS - 1] === `${BASE}/products/${ITEMS - 1}` &&
      all.key === 'href' && all.atEnd === true && all.stopped === 'end' && all.scrolled === 'page' && all.steps > 5,
      JSON.stringify({ ...all, matches: all.matches.length }));
    const gone = all.matches.filter((match) => match.gone);
    check('the ones the page has dropped are marked gone and carry no ref; the ones still drawn do',
      gone.length > 100 && gone.every((match) => !match.ref) && all.matches.filter((match) => !match.gone).every((match) => /^e\d+$/.test(match.ref ?? '')) &&
      /left the page/.test(all.note ?? ''), `${gone.length} gone; ${all.note}`);
    check('in one call, well inside the server\'s wait', Date.now() - started < 30_000, `${Date.now() - started} ms`);
    const few = (await command('query_collect', { selector: 'a.item', tab: grid.tab, limit: 3 })).result;
    check('collect stops at limit and says so', few.matches.length === 3 && few.stopped === 'limit' && /limit/.test(few.note ?? ''), JSON.stringify(few).slice(0, 300));

    const live = all.matches.find((match) => !match.gone);
    const clicked = (await command('click', { ref: live.ref, tab: grid.tab })).result;
    check('and a ref it gives is one a click takes', /\/products\/\d+$/.test(clicked?.url ?? ''), JSON.stringify(clicked));
    await command('close', { tab: front.tab });

    // The same grid in a box of its own: found by the matches, without being named.
    await command('open', { url: `${BASE}/virtual.html?box`, tab: grid.tab });
    const boxed = (await command('query_collect', { selector: 'a.item', tab: grid.tab, limit: 200 })).result;
    check('collect scrolls the box the matches are in when the page does not scroll them',
      boxed.count === ITEMS && boxed.scrolled === 'box' && boxed.atEnd === true, JSON.stringify({ ...boxed, matches: boxed.matches.length }));
    const heading = (await command('query', { selector: 'a.item', tab: grid.tab, limit: 1 })).result.matches[0].ref;
    const within = (await command('query_collect', { selector: 'a.item', tab: grid.tab, limit: 200, within: heading, key: 'text' })).result;
    check('and within a ref, keyed by text when asked', within.count === ITEMS + 1 && within.key === 'text' && within.scrolled === 'box',
      `${within.count} ${within.key} ${within.scrolled}`);
    await command('close', { tab: grid.tab });
  }


  const log = await panel.locator('#log li').allTextContents();
  check('the panel logs what was done', log.some((line) => line.includes('Clicked')), log.slice(0, 3).join(' | '));

  // A pairing link alone, pasted into the server field: split into the server and the code, and traded.
  await panel.click('#disconnect');
  await panel.waitForFunction(() => document.getElementById('state').textContent.includes('Not connected'), null, { timeout: 10_000 });
  await panel.fill('#server', `${BASE}/pair/k7p4qx`);
  await panel.fill('#token', '');
  await panel.click('#connect');
  await panel.waitForFunction(() => document.getElementById('state').textContent.includes('alice'), null, { timeout: 10_000 });
  check('a pairing link alone connects the panel', paired.length === 2, JSON.stringify(paired));
  check('and is split into the server and the credential', (await panel.inputValue('#server')) === BASE && (await panel.inputValue('#token')) === TOKEN,
    `${await panel.inputValue('#server')} / ${(await panel.inputValue('#token')).slice(0, 6)}`);

  // Every window has its own side panel; each is a view of the one connection the worker keeps.
  const other = await context.newPage();
  await other.goto(`chrome-extension://${extensionId}/panel.html`);
  await other.waitForFunction(() => document.getElementById('state').textContent.includes('alice'), null, { timeout: 10_000 });
  check('a second window\'s panel shows the connection already there, without connecting again', paired.length === 2 && !(await other.isVisible('#connect')));
  check('and the same log', (await other.locator('#log li').allTextContents()).some((line) => line.includes('Clicked')));
  await panel.close();
  const kept = (await command('tabs')).result;
  check('closing one panel leaves the browser lent while another is open', Array.isArray(kept?.tabs), JSON.stringify(kept));
  await other.close();
  await new Promise((resolve) => setTimeout(resolve, 3000));
  const asked = polls;
  await new Promise((resolve) => setTimeout(resolve, 5000));
  check('closing the last panel takes the browser back: it stops asking for work', polls === asked, `${asked} then ${polls}`);
} catch (failed) {
  check('the run finished', false, failed.message);
}

await context.close();
server.close();
elsewhere.close();
console.log(failures ? `${failures} failed` : 'all passed');
process.exit(failures ? 1 : 0);
