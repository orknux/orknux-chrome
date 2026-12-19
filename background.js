// The connection: ask the server for work, do it, post the answer, ask again.
// Long polling over ordinary authenticated requests, so nothing has to listen
// on this machine and any network that lets the person reach Orknux lets this
// reach it too.
//
// It lives here, in the service worker, and not in the side panel, because a
// side panel is a page of one window. A page in a window that is minimized or
// covered is hidden, and Chrome slows a hidden page's timers - after a few
// minutes to once a minute - and the loop does not ask for work while it does
// a command, so a command slowed past the server's wait, or one that never
// ended (a screenshot of a window nobody can see), left the server counting
// the browser gone: "it disconnects when I switch windows". A worker has no
// window to be hidden in, and [COMMAND_MS] bounds a command. Each window's
// panel is a view of this one connection.
//
// The browser is still lent exactly while a panel is open: each panel holds a
// port here, and when the last one closes the connection ends, so closing the
// panel is still how a person takes their browser back.

import { Driver } from './driver.js';

const VERSION = chrome.runtime.getManifest().version;
const WAIT_SECONDS = 25;
const RETRY_MS = 3_000;
const LOG_LENGTH = 100;
// A command answers within this or is answered for: the loop does not ask for work while it does one, and the
// server counts a browser that has not asked for 45 seconds as gone.
const COMMAND_MS = 40_000;
// A worker with nothing to do is stopped after 30 seconds, and a fetch left waiting on the server is not something
// to do. Calling any extension API resets that clock.
const KEEP_ALIVE_MS = 20_000;

const panels = new Set();
const view = { state: 'Not connected', kind: 'off', message: null, connected: false, log: [] };
let running = false;
let controller = null;
let server = null;
let token = null;
let keepAlive = null;
// Which connection a loop belongs to: one left over from before a disconnect - asleep in a retry when it came -
// must not run beside the next one and take its commands.
let generation = 0;

const driver = new Driver({ onUserStop: () => stop('You cancelled the debugging bar, so the browser was disconnected.') });
chrome.storage.local.get(['showActions']).then(({ showActions }) => {
  // On unless somebody turned it off: watching the agent is what the window is for.
  driver.showActions = showActions !== false;
});
chrome.storage.onChanged.addListener((changes) => {
  if (changes.showActions) driver.showActions = changes.showActions.newValue !== false;
});

// A pairing page open in a tab: Orknux's /pair/<code>, the link Connect a client makes and an agent sends from
// Slack. Seen here, it is offered in the side panel - "Connect to <host>?" with the link filled in - and the toolbar
// button wears a badge until it is used, the tab leaves the page or the code would have run out. Chrome opens a side
// panel only from a click, so this is as far as it can go by itself: one click on the button, one on Connect.
//
// The page is known by its shape and its title, "Orknux", and nothing is asked of the server here: a server this
// browser was never granted answers no request from the worker (no CORS header), and that is exactly the first
// pairing. Connect is where the server is asked, and a page that only looked like Orknux's fails there in words.
const PAIRING_PAGE = /^(https?:\/\/.+)\/pair\/([A-HJ-NP-Za-hj-np-z2-9]{3}-?[A-HJ-NP-Za-hj-np-z2-9]{3})\/?$/;
// A code works for minutes (ten, unless the server is told otherwise); an offer outlives it by a margin, then goes.
const PAIRING_OFFER_MS = 15 * 60_000;
const BADGE_COLOUR = '#7b8cde';

async function offered() {
  const { pairing } = await chrome.storage.session.get(['pairing']);
  if (pairing && Date.now() - pairing.at > PAIRING_OFFER_MS) {
    await withdraw();
    return null;
  }
  return pairing ?? null;
}

async function withdraw() {
  await chrome.storage.session.remove('pairing');
  await chrome.action.setBadgeText({ text: '' }).catch(() => {});
  await chrome.action.setTitle({ title: 'Orknux' }).catch(() => {});
}

/** Whether a tab's title is Orknux's: the pairing page is "Orknux", a page inside it "<page> - Orknux". */
const orknuxTitle = (title) => /^(.+ - )?Orknux$/.test(String(title ?? '').trim());

/** Looks at what a tab shows now: a pairing page of an Orknux server is offered, and an offer whose tab moved on goes. */
async function lookAt(tabId, url, title) {
  const held = await offered();
  const page = PAIRING_PAGE.exec(String(url ?? '').split(/[?#]/)[0]);
  if (page === null || !orknuxTitle(title)) {
    if (held?.tabId === tabId) await withdraw();
    return;
  }
  const [, base, code] = page;
  const link = `${base}/pair/${code.toUpperCase()}`;
  if (held?.link === link) return;
  // Already connected to that server: nothing to offer.
  if (view.connected && server !== null && server.replace(/\/+$/, '') === base) return;
  const host = new URL(base).host;
  await chrome.storage.session.set({ pairing: { tabId, link, server: base, host, at: Date.now() } });
  await chrome.action.setBadgeBackgroundColor({ color: BADGE_COLOUR }).catch(() => {});
  await chrome.action.setBadgeText({ text: '1' }).catch(() => {});
  await chrome.action.setTitle({ title: `Orknux: connect to ${host}? Click to open the panel.` }).catch(() => {});
}

chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
  if (change.url !== undefined || change.title !== undefined || change.status === 'complete') lookAt(tabId, tab.url, tab.title);
});
chrome.tabs.onRemoved.addListener(async (tabId) => {
  if ((await offered())?.tabId === tabId) await withdraw();
});
// A worker started again finds an offer that ran out while it slept.
offered();

// The toolbar button opens the side panel, which is where a person connects and watches.
chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
});
chrome.runtime.onStartup.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'panel') return;
  panels.add(port);
  port.postMessage({ type: 'view', view });
  port.onMessage.addListener((message) => {
    if (message?.type === 'connect') connect(message.server, message.token);
    if (message?.type === 'disconnect') stop();
  });
  port.onDisconnect.addListener(() => {
    panels.delete(port);
    // The last panel closed: the browser is taken back.
    if (panels.size === 0 && running) stop();
  });
});

function show() {
  for (const port of panels) {
    try {
      port.postMessage({ type: 'view', view });
    } catch {
      panels.delete(port);
    }
  }
}

function setState(text, kind) {
  view.state = text;
  view.kind = kind;
  show();
}

function say(text) {
  view.message = text ?? null;
  show();
}

function log(text, failed = false) {
  view.log.unshift({ time: Date.now(), text, failed });
  view.log.length = Math.min(view.log.length, LOG_LENGTH);
  show();
}

function describe(action, args) {
  switch (action) {
    case 'open': return `Opened ${args.url}`;
    case 'click': return `Clicked ${args.ref}`;
    case 'type': return `Typed into ${args.ref}${args.submit ? ' and pressed Enter' : ''}`;
    case 'press': return `Pressed ${args.key}`;
    case 'snapshot': return 'Read the page';
    case 'query': case 'query_read': return `Looked for ${args.selector}`;
    case 'query_collect': return `Scrolled through the page for ${args.selector}`;
    case 'screenshot': return 'Took a screenshot';
    case 'scroll': return `Scrolled ${args.direction ?? 'down'}`;
    case 'scroll_by': return `Scrolled ${args.within ? args.within + ' ' : ''}${args.direction ?? 'down'}${args.amount ? ` by ${args.amount}px` : ''}`;
    case 'scroll_to': return `Scrolled to ${args.ref}`;
    case 'back': return 'Went back';
    case 'close': return 'Closed a tab';
    case 'tabs': return 'Listed its tabs';
    default: return action;
  }
}

async function request(path, init = {}) {
  return fetch(server + path, {
    ...init,
    headers: { ...(init.headers ?? {}), Authorization: `Bearer ${token}` },
    // Its own credential and nothing else: Chrome would otherwise send the
    // browser's Orknux sign-in along, and act as whoever is signed in there.
    credentials: 'omit',
    signal: controller?.signal,
  });
}

/** Connects to [address] with [credential]: the panel has already been granted the server and traded any pairing code. */
async function connect(address, credential) {
  if (running) return;
  server = String(address ?? '').replace(/\/+$/, '');
  token = String(credential ?? '').trim();
  say(null);
  controller = new AbortController();
  setState('Connecting…', 'busy');
  try {
    const compatible = await fetch(`${server}/api/client/compatibility?client=${encodeURIComponent(VERSION)}`).then((r) => r.json());
    if (compatible && compatible.compatible === false) {
      setState('Not connected', 'off');
      say(compatible.reason ?? 'This server and this extension do not work together.');
      return;
    }
    const hello = await request('/api/browser/hello');
    if (hello.status === 401) throw new Error('The server refused the token. Check it, or make a new one.');
    if (!hello.ok) throw new Error(`The server answered ${hello.status}. Is it Orknux, and new enough to have browsers?`);
    const { user } = await hello.json();
    running = true;
    view.connected = true;
    setState(`Connected as ${user}`, 'on');
    log(`Connected to ${new URL(server).origin} as ${user}`);
    // Connected: an offer of this server, or of the pairing link just used, has nothing left to offer.
    withdraw();
    keepAlive = setInterval(() => chrome.runtime.getPlatformInfo().catch(() => {}), KEEP_ALIVE_MS);
    loop(++generation);
  } catch (failed) {
    setState('Not connected', 'off');
    say(failed.message);
  }
}

async function loop(mine) {
  while (running && mine === generation) {
    let response;
    try {
      response = await request(`/api/browser/next?wait=${WAIT_SECONDS}&client=Chrome&version=${encodeURIComponent(VERSION)}`);
    } catch {
      if (!running || mine !== generation) return;
      setState('Reconnecting…', 'busy');
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
      continue;
    }
    if (response.status === 401) {
      stop('The server no longer accepts the token.');
      return;
    }
    if (response.status === 204) {
      if (view.kind === 'busy') setState('Connected', 'on');
      continue;
    }
    if (!response.ok) {
      setState('Reconnecting…', 'busy');
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
      continue;
    }
    if (view.kind === 'busy') setState('Connected', 'on');
    const command = await response.json();
    await perform(command);
  }
}

async function perform({ id, action, arguments: args }) {
  let body;
  try {
    // Bounded, so one command that never ends - a picture of a window nobody can see - cannot stop the asking.
    const result = await Promise.race([
      driver.run(action, args),
      new Promise((_, reject) => setTimeout(() => reject(new Error(
        `The browser did not finish this in ${COMMAND_MS / 1000} seconds; what it shows may still have changed - take a snapshot before acting again.`,
      )), COMMAND_MS)),
    ]);
    body = { result };
    log(describe(action, args ?? {}));
  } catch (failed) {
    body = { error: failed.message || String(failed) };
    log(`${describe(action, args ?? {})} - ${body.error}`, true);
  }
  const posted = await request(`/api/browser/answers/${encodeURIComponent(id)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }).catch(() => null);
  if (posted?.status === 410) log('The agent had stopped waiting for that answer.', true);
}

function stop(reason) {
  const was = running;
  running = false;
  // Said to the server, so it shows the browser gone at once - Slack's Home tab, the corner - rather than when its
  // wait runs out. Its own request, not the loop's: the loop's is being cut off. Nobody waits on the answer.
  if (was && server && token) {
    fetch(server + '/api/browser/bye?client=Chrome', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      credentials: 'omit',
    }).catch(() => {});
  }
  controller?.abort();
  controller = null;
  clearInterval(keepAlive);
  keepAlive = null;
  driver.detachAll();
  view.connected = false;
  setState('Not connected', 'off');
  if (reason) say(reason);
  if (was) log('Disconnected');
}
