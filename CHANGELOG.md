# Changelog

Each release's section is its notes, on GitHub, on orknux.ai and in the
Chrome Web Store. Written before the tag: the release workflow refuses a tag
with no section here, and one that is not `manifest.json`'s version.

## 1.0.10

### Added

- **Pairing without pasting.** Open a pairing link from Orknux - from
  Preferences › Connected clients, or the one an agent sends you in Slack - and
  the Orknux button in the toolbar shows a badge. Click it: the side panel asks
  "Connect to <your server>?" with the link already filled in, and Connect
  connects. Only a page that is Orknux's pairing page is offered, and the offer
  goes when the tab leaves the page, the link is used, or it would have run out.
  Chrome opens the side panel only from a click, so the click on the button is
  still yours.

### Changed

- **Disconnect is said to the server.** Disconnecting, or closing the side
  panel, tells Orknux at once, so it - and Slack's Home tab - shows the browser
  gone straight away rather than about a minute later.

### Fixed

- The release reaches orknux.ai as well as GitHub and the Web Store: it was sent
  in the form orknux.ai takes only from a client with several files.

## 1.0.8

### Added

- Your agent can gather a whole list in one go (`browser_query` with
  `collect`): the page, or the box the list sits in, is scrolled to its end and
  every match is kept once, by its address. For shops that keep only the
  products near the view on the page, where one look saw a dozen of a hundred.
- Whole texts when asked (`textLength`), and a part of a page's embedded JSON
  (`json`, a path like `itemListElement.*.name`): what a shop puts in a script
  for search engines, or the data it first drew the page from, read in one
  call. A text cut at 300 characters now says so, and how to have it whole.
- `browser_query` says when its matches look doubled - a product's picture and
  its name linking to the same page - and when the page seems to draw only what
  is near the view.

### Fixed

- Switching Chrome windows no longer disconnects your browser. The connection
  was kept by the side panel, a page Chrome slows down when its window is
  minimized or covered, and it stopped asking for work while one command ran -
  so a command that took too long, or never ended, read on the server as a
  browser gone. It is kept by the extension itself now; every window's panel
  shows it, and the browser is lent until the last panel is closed.
- A screenshot of a window that is not being drawn answers in words after
  fifteen seconds rather than never, and no command can hold up the
  connection for more than forty.
- Scrolling and gathering bring the agent's tab to the front of its own
  window first: a tab behind another is not drawn, and a list that loads as it
  scrolls loaded nothing there. Where the whole window is minimized or covered,
  the answer says so.

## 1.0.7

### Added

- Your agent can find elements on a page by a CSS selector (`browser_query`
  on a server that has it): each one's text, the attributes it asks for - a
  link's whole address, say - and a ref it can click or type into. For what
  reading the page leaves out, like the address behind a link or a table's
  cells.

## 1.0.6

### Added

- A Show button beside the access token, so a pasted token can be checked
  before connecting; Hide hides it again.

## 1.0.5

### Added

- Where your agent clicks or types, the page shows it: a ring at the point it
  clicked and an outline round what it clicked or typed into, fading after a
  second and a half. It never takes a click, never moves the page, and is
  taken off before a screenshot the agent asked for. A switch in the side
  panel turns it off.
- Scrolling by an amount, sideways, inside a box of the page that scrolls on
  its own - a list, a side pane - or until an element is in view. It needs an
  Orknux server that knows to ask for it; an older extension asked for it
  says it does not know how, rather than scrolling the wrong thing.

## 1.0.4

The first release built by CI: a zip to load unpacked or to give the Chrome
Web Store.

### Added

- The side panel says the extension's version beside its name.
- Connect with the pairing link Orknux gives under Preferences › Connected
  clients › Connect a client, or with its code - no access token needed.

### Fixed

- Only the extension's own credential is sent to the server, never the
  browser's sign-in to it.
