// browser_query: elements found by a CSS selector, each with its text, the
// attributes asked for, and a ref the other tools take.
//
// The selector is run by the page's own querySelectorAll, in an isolated world
// the extension makes - the DOM is shared, the page's scripts are not, so a
// page that has replaced querySelectorAll or Element.prototype cannot answer
// for it. Standard CSS and nothing more: no jQuery extensions. CSS cannot match
// by text, so `text` narrows the matches after.
//
// `collect` is the same query run while the page scrolls to its end, because a
// shop's product grid is often virtualized: it keeps only the tiles near the
// view in the DOM, so a plain query at any one place sees a dozen of a hundred
// and an agent scanning it strip by strip spends a model round on each strip.
// Scrolling and gathering happen here, in one call.

/** A match's text is cut here unless textLength asks for more: most texts are a name or a price. */
export const TEXT_LENGTH = 300;
export const DEFAULT_LIMIT = 50;
export const MOST = 200;
/** How long a collect scrolls where the server says nothing: well inside the server's wait for an answer. */
export const COLLECT_SECONDS = 25;
const MOST_COLLECT_SECONDS = 40;
// Where the matches are left between the two calls that read them: the data by
// value, then the elements themselves for their refs.
export const HELD = '__orknuxQuery';

/**
 * The function run in the page, as source, called on the element `within`
 * names or on the document: finds, narrows - and with `collect` scrolls and
 * gathers - keeps the elements under [HELD] and answers what was found by
 * value. An invalid selector throws the browser's own SyntaxError, which says
 * what is wrong with it.
 */
export const QUERY_SOURCE = `async function (asked) {
  const flat = (value) => String(value ?? '').replace(/\\s+/g, ' ').trim();
  // A script's text is code or JSON, and collapsing its spaces would change what a string inside it says.
  const textOf = (el) => /^(SCRIPT|STYLE|TEMPLATE|PRE|TEXTAREA)$/.test(el.tagName) ? String(el.textContent ?? '').trim() : flat(el.innerText ?? el.textContent);
  const find = () => {
    let found = [...document.querySelectorAll(asked.selector)];
    if (asked.text) {
      const wanted = asked.text.toLowerCase();
      found = found.filter((el) => textOf(el).toLowerCase().includes(wanted));
    }
    return found;
  };
  const addressOf = (el) => (typeof el.href === 'string' && el.href) || (el.getAttribute && el.getAttribute('href')) || '';
  let found = find();
  // What makes two matches one: the address where the matches have one - a tile's picture and its name both
  // link to the product - and the text where they do not.
  const keyName = asked.key || (asked.collect ? (found.some((el) => addressOf(el)) ? 'href' : 'text') : '');
  const keyOf = (el) => {
    if (keyName === 'text') return textOf(el);
    if (keyName === 'href') return addressOf(el) || textOf(el);
    return el.getAttribute(keyName) ?? textOf(el);
  };

  const parsed = (text) => {
    try { return JSON.parse(text); } catch {}
    // window.__STATE__ = {...}; - how most shops embed what they first drew.
    const assigned = /^\\s*(?:(?:var|let|const)\\s+)?[\\w$.\\[\\]'"]+\\s*=\\s*([\\s\\S]*?);?\\s*$/.exec(text);
    if (assigned) return JSON.parse(assigned[1]);
    throw new Error('not JSON');
  };
  const pick = (value, path) => {
    if (!path.length || value === undefined || value === null) return value;
    const [first, ...rest] = path;
    if (first === '*') return (Array.isArray(value) ? value : Object.values(value)).map((one) => pick(one, rest));
    if (first.startsWith('{') && first.endsWith('}')) {
      return Object.fromEntries(first.slice(1, -1).split(',').map((name) => name.trim()).filter(Boolean).map((name) => [name, pick(value[name], rest)]));
    }
    return pick(value[first], rest);
  };
  const pathOf = (asked) => {
    const parts = [];
    let depth = 0, part = '';
    for (const c of asked) {
      if (c === '{') depth++;
      if (c === '}') depth--;
      if (c === '.' && depth === 0) { parts.push(part); part = ''; } else part += c;
    }
    if (part) parts.push(part);
    return parts.filter(Boolean);
  };

  const attributesOf = (el) => {
    const said = {};
    const names = asked.attributes.includes('*') ? el.getAttributeNames() : asked.attributes;
    for (const name of names) {
      if (!el.hasAttribute(name)) continue;
      // An address whole, as the browser resolved it, rather than as the page wrote it.
      const resolved = (name === 'href' || name === 'src') && typeof el[name] === 'string' && el[name] ? el[name] : null;
      const value = resolved ?? el.getAttribute(name) ?? '';
      said[name] = value.length > ${TEXT_LENGTH} ? value.slice(0, ${TEXT_LENGTH}) + '…' : value;
    }
    return said;
  };
  const describe = (el) => {
    const one = { tag: el.tagName.toLowerCase() };
    const text = textOf(el);
    if (asked.json) {
      try {
        one.json = pick(parsed(text), pathOf(asked.json)) ?? null;
      } catch (failed) {
        one.jsonError = failed.message === 'not JSON'
          ? 'Its text is not JSON, nor a name = JSON assignment.'
          : 'Its text could not be read as JSON: ' + failed.message;
      }
    } else {
      one.text = text.length > asked.textLength ? text.slice(0, asked.textLength) + '…' : text;
      if (text.length > asked.textLength) one.fullLength = text.length;
    }
    const attributes = attributesOf(el);
    if (Object.keys(attributes).length) one.attributes = attributes;
    if (el.getClientRects().length === 0) one.shown = false;
    return one;
  };

  // The box the matches scroll in: the one around the element named, else the one around the first match,
  // else the page. A list in a side pane scrolls in its pane, and scrolling the page would move nothing.
  const scrolls = (el) => {
    const style = getComputedStyle(el);
    return el.scrollHeight > el.clientHeight + 1 && /(auto|scroll|overlay)/.test(style.overflowY);
  };
  const boxAround = (el) => {
    while (el && el !== document.body && el !== document.documentElement && !scrolls(el)) el = el.parentElement;
    return el && el !== document.body && el !== document.documentElement ? el : null;
  };
  const named = this instanceof Element ? this : null;
  const inner = named ? boxAround(named) : (found[0] ? boxAround(found[0]) : null);
  const box = inner ?? document.scrollingElement ?? document.documentElement;
  const view = () => (inner ? box.clientHeight : innerHeight);
  const top = () => Math.round(box.scrollTop);
  const atEnd = () => box.scrollTop + view() >= box.scrollHeight - 2;

  // The matches seen, in the order first seen, each under its key; the element kept is the latest one drawn.
  const seen = new Map();
  let doubled = 0;
  const over = new Set();
  const harvest = () => {
    for (const el of found) {
      const key = keyName ? keyOf(el) : seen.size + ':' + Math.random();
      const had = seen.get(key);
      if (had) {
        had.el = el;
        continue;
      }
      if (seen.size >= asked.limit) { over.add(key); continue; }
      seen.set(key, { el, data: describe(el) });
    }
  };

  let steps = 0, stopped = null;
  if (!asked.collect) {
    // Without a key every element is its own match; whether two of them share an address is said, not acted on.
    harvest();
    if (!keyName) {
      const addresses = found.map(addressOf).filter(Boolean);
      doubled = addresses.length - new Set(addresses).size;
    }
  } else {
    const started = Date.now();
    // Quiet for a moment after the last change, or a while at most: what a page draws on a scroll it draws soon.
    const settle = (quiet, most) => new Promise((resolve) => {
      let timer = null;
      const done = () => { observer.disconnect(); clearTimeout(timer); clearTimeout(limit); resolve(); };
      const observer = new MutationObserver(() => { clearTimeout(timer); timer = setTimeout(done, quiet); });
      observer.observe(document, { childList: true, subtree: true, characterData: true });
      timer = setTimeout(done, quiet);
      const limit = setTimeout(done, most);
    });
    // From the top, wherever the page was left: the whole list is what was asked for.
    box.scrollTo({ top: 0, behavior: 'instant' });
    await settle(250, 2000);
    found = find();
    harvest();
    for (;;) {
      if (seen.size >= asked.limit) { stopped = 'limit'; break; }
      if (Date.now() - started > asked.seconds * 1000) { stopped = 'time'; break; }
      const before = top();
      const height = box.scrollHeight;
      box.scrollBy({ top: Math.max(50, Math.round(view() * 0.8)), behavior: 'instant' });
      await settle(250, 2000);
      found = find();
      harvest();
      steps++;
      if (top() === before) {
        // At the end - unless the page is still adding to it, as an endless list does when its end is reached.
        await settle(600, 2500);
        found = find();
        harvest();
        if (box.scrollHeight <= height && atEnd()) { stopped = 'end'; break; }
      }
    }
  }

  // Shaped like a list the page keeps only partly drawn: the box holding the matches runs far beyond them.
  let virtual = false;
  if (!asked.collect && found.length >= 3) {
    const first = found[0], last = found[found.length - 1];
    let common = first.parentElement;
    while (common && !common.contains(last)) common = common.parentElement;
    if (common) {
      const span = last.getBoundingClientRect().bottom - first.getBoundingClientRect().top;
      const held = common.getBoundingClientRect().height;
      virtual = span > 0 && held > Math.max(3 * span, 2 * view());
    }
  }

  const kept = [...seen.values()];
  // An element the page has since taken out has no ref worth giving: it points at nothing now.
  globalThis.${HELD} = kept.map(({ el }) => (el.isConnected ? el : null));
  const matches = kept.map(({ el, data }) => (el.isConnected ? data : { ...data, gone: true }));
  const answer = { count: keyName ? seen.size + over.size : found.length, matches };
  if (keyName) answer.key = keyName;
  if (doubled) answer.doubled = doubled;
  if (virtual) answer.virtual = true;
  answer.keys = kept.map(({ el }) => addressOf(el) || textOf(el).slice(0, 200));
  if (asked.collect) {
    Object.assign(answer, { steps, stopped, atEnd: atEnd(), scrolled: inner ? 'box' : 'page', scrolledTo: top(), height: Math.round(box.scrollHeight) });
  }
  answer.hidden = document.visibilityState === 'hidden';
  return answer;
}`;

/** What was asked, made safe to hand to the page: the attribute names listed, the limit and lengths bounded. */
export function askedOf({ selector, text, attributes, limit, collect, key, textLength, json, seconds, maxCharacters }) {
  const wanted = String(selector ?? '').trim();
  const names = attributes == null || String(attributes).trim() === ''
    ? ['href', 'src']
    : String(attributes).split(',').map((one) => one.trim()).filter(Boolean);
  const most = Math.max(1, Math.min(MOST, Number(limit) || DEFAULT_LIMIT));
  const room = Number(maxCharacters) || 20_000;
  return {
    selector: wanted,
    text: text ? String(text) : '',
    attributes: names,
    limit: most,
    collect: collect === true || collect === 'true',
    key: key ? String(key).trim() : '',
    // Up to the whole answer, so one element - a script holding a page's JSON - can come back uncut.
    textLength: Math.max(1, Math.min(room, Number(textLength) || TEXT_LENGTH)),
    json: json ? String(json).trim() : '',
    seconds: Math.max(1, Math.min(MOST_COLLECT_SECONDS, Number(seconds) || COLLECT_SECONDS)),
  };
}

/**
 * The answer: the matches with their refs, cut at `maxCharacters` on a whole
 * match, saying how many there were, how many were left out, and what about
 * them the model should know before it reads them as the page's whole list.
 */
export function answerOf({ tab, title, url, selector, found, matches, maxCharacters, asked, lost = 0 }) {
  const { count } = found;
  const result = { tab, title, url, selector, count, matches: [] };
  for (const name of ['key', 'steps', 'stopped', 'atEnd', 'scrolled', 'scrolledTo', 'height']) {
    if (found[name] !== undefined && found[name] !== null) result[name] = found[name];
  }
  let size = JSON.stringify(result).length + 400;
  for (const match of matches) {
    const length = JSON.stringify(match).length + 1;
    if (size + length > maxCharacters) break;
    result.matches.push(match);
    size += length;
  }
  const notes = [];
  const left = count - result.matches.length;
  if (count === 0) notes.push(`Nothing on the page matches ${selector}${asked.text ? ` with "${asked.text}" in its text` : ''}.`);
  else if (result.matches.length === 0) {
    result.cut = 'The first match alone is longer than maxCharacters. Lower textLength, or give json to take a part of it.';
  } else if (left > 0) {
    result.cut = `${left} more matched and are not shown. Narrow the selector, give text, or raise limit.`;
  }
  const trimmed = result.matches.filter((match) => match.fullLength).length;
  if (trimmed) {
    notes.push(`The text of ${trimmed === 1 ? 'one match was' : `${trimmed} matches were`} trimmed at ${asked.textLength} characters - fullLength says how long it is. ` +
      'Ask again with textLength (up to maxCharacters) for the whole of it, or with json for a part of a script\'s JSON.');
  }
  if (found.doubled) {
    notes.push(`${found.doubled} of these share an address with another match - a picture and a name linking to one thing, say - so count is not how many things there are. ` +
      'key: "href" counts each address once.');
  }
  if (found.virtual || lost) {
    const why = lost
      ? `${lost} matched the last time you asked and are gone from the page now: it keeps only what is near the view.`
      : 'The page holds these in a box that runs far beyond them: it likely draws only what is near the view.';
    notes.push(`${why} collect: true scrolls to the end and gathers every match in one call.`);
  }
  if (asked.collect) {
    const gone = result.matches.filter((match) => match.gone).length;
    if (gone) notes.push(`${gone} matches have left the page since they were seen - it keeps only what is near the view - so they have no ref; scroll back to one with browser_query or browser_snapshot to act on it.`);
    if (found.stopped === 'time') notes.push(`It stopped before the end because the time for one call ran out, at ${found.scrolledTo} of ${found.height} pixels; what is further down is not in this list.`);
    if (found.stopped === 'limit') notes.push('It stopped at limit; raise it, up to 200, for more.');
  }
  if (found.hidden && asked.collect) {
    notes.push('The tab is not being drawn - the agent\'s window is minimized, or covered by another window - so the page may not load what scrolling should. ' +
      'Ask the person to keep the Orknux window visible.');
  }
  if (notes.length) result.note = notes.join(' ');
  return result;
}
