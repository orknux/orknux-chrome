// The side panel: where a person connects, and a view of the connection the
// service worker keeps (background.js says why it is kept there and not here).
// Every window's panel shows the same one. An open panel is what lends the
// browser: it holds a port to the worker, and the last one closing ends it.

const VERSION = chrome.runtime.getManifest().version;
// Said where the name is, so whoever is asked which version they run can read it off the panel.
document.getElementById('version').textContent = VERSION;

const $ = (id) => document.getElementById(id);

// Show and Hide the access token: it is hidden by default, and showing it is how a pasted one is checked.
$('show-token').addEventListener('click', () => {
  const shown = $('token').type === 'password';
  $('token').type = shown ? 'text' : 'password';
  $('show-token').textContent = shown ? 'Hide' : 'Show';
  $('show-token').setAttribute('aria-pressed', String(shown));
  $('show-token').setAttribute('aria-label', shown ? 'Hide the access token' : 'Show the access token');
});

function serverOf() {
  return $('server').value.trim().replace(/\/+$/, '');
}

/** A pairing code as shown in Orknux, K7P-4QX: any case, with or without its dash. */
const PAIRING_CODE = /^\s*[A-HJ-NP-Za-hj-np-z2-9]{3}-?[A-HJ-NP-Za-hj-np-z2-9]{3}\s*$/;

/**
 * A pairing link, which Connect a client shows: the server and a code in one
 * thing to copy - https://orknux.example.com/pair/K7P-4QX. Everything before
 * the last /pair/ is the server, so one under a path prefix works too.
 */
const PAIRING_LINK = /^\s*(https?:\/\/.+)\/pair\/([A-HJ-NP-Za-hj-np-z2-9]{3}-?[A-HJ-NP-Za-hj-np-z2-9]{3})\/?\s*$/;

/** Splits a pairing link pasted into either field into the server and the code; leaves anything else as it is. */
function splitPairingLink() {
  for (const field of ['server', 'token']) {
    const link = PAIRING_LINK.exec($(field).value);
    if (link !== null) {
      $('server').value = link[1];
      $('token').value = link[2];
      return;
    }
  }
}

/**
 * Trades a pairing code for this browser's own credential, which then stands
 * in the token field and in storage. A code works once and for minutes, so it
 * is never kept.
 */
async function pairWith(server, code) {
  const answer = await fetch(`${server}/api/clients/pair`, {
    method: 'POST',
    credentials: 'omit',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: code.trim(), client: 'Chrome', name: `Chrome on ${navigator.userAgentData?.platform ?? navigator.platform ?? 'this computer'}` }),
  });
  const said = await answer.json().catch(() => ({}));
  if (!answer.ok) throw new Error(said.error ?? `The server answered ${answer.status} to the pairing code.`);
  return said.credential;
}

let port = null;
// Whether this panel's person asked to be connected: if the worker is stopped and started again by Chrome, the
// port breaks, and the panel connects it again rather than leaving them disconnected without having asked.
let wanted = false;

// The pairing page a tab shows, as the worker offers it (background.js); null when there is nothing to offer.
const PAIRING_OFFER_MS = 15 * 60_000;
let offer = null;
let connectedNow = false;

function showOffer(pairing) {
  offer = pairing && Date.now() - pairing.at <= PAIRING_OFFER_MS && !connectedNow ? pairing : null;
  $('offer').hidden = offer === null;
  if (offer === null) return;
  $('offer-title').textContent = `Connect to ${offer.host}?`;
  $('offer-link').textContent = offer.link;
  if (!$('server').disabled) {
    $('server').value = offer.link;
    $('token').value = '';
  }
}

$('offer-connect').addEventListener('click', () => {
  if (offer === null) return;
  $('server').value = offer.link;
  $('token').value = '';
  // Straight on, with no wait in between: the permission for the server is asked inside this click.
  connect();
});

function draw(view) {
  $('state').textContent = view.state;
  $('state').className = 'state ' + view.kind;
  $('message').hidden = !view.message;
  $('message').textContent = view.message ?? '';
  showConnected(view.connected);
  const items = view.log.map(({ time, text, failed }) => {
    const item = document.createElement('li');
    if (failed) item.className = 'failed';
    const at = document.createElement('time');
    at.textContent = new Date(time).toLocaleTimeString();
    item.append(at, text);
    return item;
  });
  $('log').replaceChildren(...items);
  if (view.connected !== connectedNow) {
    connectedNow = view.connected;
    if (connectedNow) showOffer(null);
  }
  if (view.connected) wanted = true;
  else if (view.kind === 'off') wanted = false;
}

function open() {
  port = chrome.runtime.connect({ name: 'panel' });
  port.onMessage.addListener((message) => {
    if (message?.type === 'view') draw(message.view);
  });
  port.onDisconnect.addListener(() => {
    port = null;
    setTimeout(async () => {
      open();
      if (!wanted) return;
      const { server, token } = await chrome.storage.local.get(['server', 'token']);
      if (server && token) port.postMessage({ type: 'connect', server, token });
    }, 500);
  });
}
open();

async function connect() {
  $('message').hidden = true;
  splitPairingLink();
  const server = serverOf();
  let origin;
  try {
    origin = new URL(server).origin;
  } catch {
    say('That is not a server address.');
    return;
  }
  // Only this one server, asked for when it is chosen rather than every site at install.
  const granted = await chrome.permissions.request({ origins: [origin + '/*'] }).catch(() => false);
  if (!granted) {
    say('The extension needs permission to reach your server.');
    return;
  }
  if ($('token').value.trim() === '') {
    say('Paste the pairing link from Orknux, or a server address and an access token.');
    return;
  }
  if (PAIRING_CODE.test($('token').value)) {
    try {
      $('token').value = await pairWith(server, $('token').value);
    } catch (failed) {
      say(failed.message);
      return;
    }
  }
  const token = $('token').value.trim();
  await chrome.storage.local.set({ server, token });
  wanted = true;
  port.postMessage({ type: 'connect', server, token });
}

function say(text) {
  $('message').hidden = !text;
  $('message').textContent = text ?? '';
}

function showConnected(on) {
  $('connect').hidden = on;
  $('disconnect').hidden = !on;
  $('server').disabled = on;
  $('token').disabled = on;
}

$('settings').addEventListener('submit', (event) => {
  event.preventDefault();
  connect();
});
$('disconnect').addEventListener('click', () => {
  wanted = false;
  port?.postMessage({ type: 'disconnect' });
});

chrome.storage.local.get(['server', 'token', 'showActions']).then(({ server, token, showActions }) => {
  if (server) $('server').value = server;
  if (token) $('token').value = token;
  $('show-actions').checked = showActions !== false;
  // After the stored server, so a pairing page open in a tab is what the form holds.
  return chrome.storage.session.get(['pairing']);
}).then(({ pairing }) => showOffer(pairing));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && changes.pairing) showOffer(changes.pairing.newValue ?? null);
});
$('show-actions').addEventListener('change', () => {
  chrome.storage.local.set({ showActions: $('show-actions').checked });
});
