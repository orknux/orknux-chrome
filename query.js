// browser_query: elements found by a CSS selector, each with its text, the
// attributes asked for, and a ref the other tools take.
//
// The selector is run by the page's own querySelectorAll, in an isolated world
// the extension makes - the DOM is shared, the page's scripts are not, so a
// page that has replaced querySelectorAll or Element.prototype cannot answer
// for it. Standard CSS and nothing more: no jQuery extensions. CSS cannot match
// by text, so `text` narrows the matches after.

const LONGEST_TEXT = 300;
export const DEFAULT_LIMIT = 50;
export const MOST = 200;
// Where the matches are left between the two calls that read them: the data by
// value, then the elements themselves for their refs.
export const HELD = '__orknuxQuery';

/**
 * The function run in the page, as source: finds, narrows, keeps the elements
 * under [HELD] and answers what was found by value. An invalid selector throws
 * the browser's own SyntaxError, which says what is wrong with it.
 */
export const QUERY_SOURCE = `(asked) => {
  const flat = (value) => String(value ?? '').replace(/\\s+/g, ' ').trim();
  const cut = (text) => (text.length > ${LONGEST_TEXT} ? text.slice(0, ${LONGEST_TEXT}) + '…' : text);
  let found = [...document.querySelectorAll(asked.selector)];
  if (asked.text) {
    const wanted = asked.text.toLowerCase();
    found = found.filter((el) => (el.innerText ?? el.textContent ?? '').toLowerCase().includes(wanted));
  }
  const kept = found.slice(0, asked.limit);
  globalThis.${HELD} = kept;
  const attributesOf = (el) => {
    const said = {};
    const names = asked.attributes.includes('*') ? el.getAttributeNames() : asked.attributes;
    for (const name of names) {
      if (!el.hasAttribute(name)) continue;
      // An address whole, as the browser resolved it, rather than as the page wrote it.
      const resolved = (name === 'href' || name === 'src') && typeof el[name] === 'string' && el[name] ? el[name] : null;
      said[name] = cut(resolved ?? el.getAttribute(name) ?? '');
    }
    return said;
  };
  return {
    count: found.length,
    matches: kept.map((el) => {
      const one = { tag: el.tagName.toLowerCase(), text: cut(flat(el.innerText ?? el.textContent)) };
      const attributes = attributesOf(el);
      if (Object.keys(attributes).length) one.attributes = attributes;
      if (el.getClientRects().length === 0) one.shown = false;
      return one;
    }),
  };
}`;

/** What was asked, made safe to hand to the page: the attribute names listed, the limit bounded. */
export function askedOf({ selector, text, attributes, limit }) {
  const wanted = String(selector ?? '').trim();
  const names = attributes == null || String(attributes).trim() === ''
    ? ['href', 'src']
    : String(attributes).split(',').map((one) => one.trim()).filter(Boolean);
  const most = Math.max(1, Math.min(MOST, Number(limit) || DEFAULT_LIMIT));
  return { selector: wanted, text: text ? String(text) : '', attributes: names, limit: most };
}

/**
 * The answer: the matches with their refs, cut at `maxCharacters` on a whole
 * match, saying how many there were and how many were left out.
 */
export function answerOf({ tab, title, url, selector, count, matches, maxCharacters }) {
  const result = { tab, title, url, selector, count, matches: [] };
  let size = JSON.stringify(result).length;
  for (const match of matches) {
    const length = JSON.stringify(match).length + 1;
    if (size + length > maxCharacters) break;
    result.matches.push(match);
    size += length;
  }
  const left = count - result.matches.length;
  if (count === 0) result.note = `Nothing on the page matches ${selector}.`;
  else if (left > 0) result.cut = `${left} more matched and are not shown. Narrow the selector, give text, or raise limit.`;
  return result;
}
