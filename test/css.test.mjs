import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const CSS = readFileSync(join(import.meta.dirname, '..', 'public', 'app.css'), 'utf8');

/** The colour variables of each `:root` block, in the order of the file: the light theme, then what the dark theme changes. */
const blocks = [...CSS.matchAll(/:root\s*\{([^}]*)\}/g)]
  .map(block => Object.fromEntries([...block[1].matchAll(/(--[a-z-]+):\s*(#[0-9a-f]{6})\s*;/g)].map(v => [v[1], v[2]])));

/** The relative luminance of an sRGB colour written as #rrggbb. */
function luminance(hex) {
  const [r, g, b] = [1, 3, 5]
    .map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map(c => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** The contrast ratio of two colours, from 1 (the same) to 21 (black on white). */
function contrast(a, b) {
  const [lighter, darker] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (lighter + 0.05) / (darker + 0.05);
}

test('the contrast arithmetic gives the known values', () => {
  assert.equal(contrast('#000000', '#ffffff'), 21);
  assert.equal(contrast('#777777', '#777777'), 1);
  // #767676 is the lightest grey that reaches 4.5:1 on white.
  assert.ok(contrast('#767676', '#ffffff') >= 4.5);
  assert.ok(contrast('#777777', '#ffffff') < 4.5);
});

test('the stylesheet has a light theme and a dark theme that sets its own colours', () => {
  assert.equal(blocks.length, 2, 'two :root blocks');
  const [light, dark] = blocks;
  assert.ok(CSS.indexOf('@media (prefers-color-scheme: dark)') > CSS.indexOf(':root'), 'the dark block comes second');
  for (const name of ['--bg', '--card', '--ink', '--muted', '--accent', '--accent-hover', '--positive', '--negative', '--on-ink', '--on-accent', '--on-danger', '--danger-fill', '--focus', '--control', '--info-bg', '--error-bg', '--undo-bg']) {
    assert.ok(light[name], `the light theme sets ${name}`);
    assert.ok(dark[name], `the dark theme sets ${name}`);
  }
});

test('every text colour has a contrast of at least 4.5:1 on the page and on the card, in both themes', () => {
  const [light, changes] = blocks;
  // A variable the dark theme leaves out keeps its light value. That is how
  // a red made for white paper ends up on a navy card.
  const themes = { light, dark: { ...light, ...changes } };
  for (const [name, theme] of Object.entries(themes)) {
    for (const text of ['--ink', '--muted', '--accent-hover', '--positive', '--negative']) {
      for (const ground of ['--bg', '--card']) {
        const ratio = contrast(theme[text], theme[ground]);
        assert.ok(ratio >= 4.5, `${name} theme: ${text} on ${ground} is ${ratio.toFixed(2)}:1`);
      }
    }
    const filled = contrast(theme['--on-ink'], theme['--ink']);
    assert.ok(filled >= 4.5, `${name} theme: --on-ink on --ink is ${filled.toFixed(2)}:1`);
  }
});

test('text on a coloured ground has a contrast of at least 4.5:1, in both themes', () => {
  const [light, changes] = blocks;
  const themes = { light, dark: { ...light, ...changes } };
  // [text, ground]: the round button, the filled danger button, the text of
  // each banner, and the red of a danger button when it is hovered.
  const pairs = [
    ['--on-accent', '--accent'], ['--on-danger', '--danger-fill'], ['--on-ink', '--ink'],
    ['--ink', '--info-bg'], ['--ink', '--error-bg'], ['--ink', '--undo-bg'], ['--ink', '--success-bg'], ['--negative', '--error-bg'],
  ];
  for (const [name, theme] of Object.entries(themes)) {
    for (const [text, ground] of pairs) {
      const ratio = contrast(theme[text], theme[ground]);
      assert.ok(ratio >= 4.5, `${name} theme: ${text} on ${ground} is ${ratio.toFixed(2)}:1`);
    }
  }
});

test('a button with the hidden attribute is not drawn: the feed page keeps the buttons of the other state hidden', () => {
  assert.match(CSS, /\.btn\[hidden\] \{ display: none; \}/);
});

test('each person\'s colour has the ink readable on its tint and its "on" colour readable on its mark, in both themes, and the mark can be seen on the card', () => {
  const [light, changes] = blocks;
  const themes = { light, dark: { ...light, ...changes } };
  const hues = ['blue', 'green', 'violet', 'teal', 'rose', 'olive'];
  for (const [name, theme] of Object.entries(themes)) {
    for (const hue of hues) {
      // A chip sits on the card, and its stripe carries the colour where the tint is faint.
      const tint = contrast(theme[`--hue-${hue}-bg`], theme['--card']);
      assert.ok(tint >= 1.1, `${name} theme: the tint of ${hue} is lost on the card (${tint.toFixed(2)}:1)`);
      const onTint = contrast(theme['--ink'], theme[`--hue-${hue}-bg`]);
      assert.ok(onTint >= 4.5, `${name} theme: --ink on the ${hue} tint is ${onTint.toFixed(2)}:1`);
      const onMark = contrast(theme[`--hue-${hue}-on`], theme[`--hue-${hue}-mark`]);
      assert.ok(onMark >= 4.5, `${name} theme: the text on the ${hue} bar is ${onMark.toFixed(2)}:1`);
      // The mark is also the stripe and the dot, which have to be seen: 3:1 on the card.
      const mark = contrast(theme[`--hue-${hue}-mark`], theme['--card']);
      assert.ok(mark >= 3, `${name} theme: the ${hue} mark on the card is ${mark.toFixed(2)}:1`);
    }
  }
  // Every hue the page can name has its class, and the neutral one for everybody.
  for (const hue of [...hues, 'neutral']) assert.match(CSS, new RegExp(`\\.cal-hue-${hue} \\{ --h-bg:`), hue);
});

test('the focus ring and the border of a control have a contrast of at least 3:1 on the page and on the card, in both themes', () => {
  const [light, changes] = blocks;
  const themes = { light, dark: { ...light, ...changes } };
  for (const [name, theme] of Object.entries(themes)) {
    for (const mark of ['--focus', '--control']) {
      for (const ground of ['--bg', '--card']) {
        const ratio = contrast(theme[mark], theme[ground]);
        assert.ok(ratio >= 3, `${name} theme: ${mark} on ${ground} is ${ratio.toFixed(2)}:1`);
      }
    }
  }
});

test('every colour variable the stylesheet uses is set, and the dark theme only changes variables the light one has', () => {
  const [light, changes] = blocks;
  const used = new Set([...CSS.matchAll(/var\((--[a-z-]+)\)/g)].map(m => m[1]));
  // Not a colour: set once, in the light block, as a font stack or a shadow.
  const others = new Set(['--mono', '--shade']);
  for (const name of used) assert.ok(light[name] || others.has(name) || CSS.includes(`${name}:`), `${name} is used and never set`);
  for (const name of Object.keys(changes)) assert.ok(light[name], `${name} is changed in the dark theme but not set in the light one`);
});

test('the stylesheet names no pixel width for a screen: the frame changes at 48rem and 64rem, the day panel of the month view moves beside the grid at 100rem, the list table at 54rem of its own width', () => {
  const widths = new Set([...CSS.matchAll(/@media[^{]*\((?:min|max)-width:\s*([0-9.]+rem)\)/g)].map(m => m[1]));
  assert.deepEqual([...widths].sort(), ['100rem', '47.99rem', '48rem', '64rem']);
  const containers = [...CSS.matchAll(/@container[^{]*\((?:min|max)-width:\s*([0-9.]+rem)\)/g)].map(m => m[1]);
  // The list table asks at 54rem of its own width, the month grid at 46rem of its own, a shopping list row at 19rem of its own: a laptop with the day panel beside the grid has cells of 90px.
  assert.deepEqual(containers, ['54rem', '46rem', '19rem']);
  assert.match(CSS, /\.rows \{ container-type: inline-size;/, 'the list is the container its table form asks');
});

test('the stylesheet reaches its fonts by a relative path, so they carry the version of the stylesheet', () => {
  const urls = [...CSS.matchAll(/url\("([^"]+)"\)/g)].map(m => m[1]);
  // Three fonts and the two chevrons of the selects, one for each theme.
  assert.equal(urls.length, 5);
  assert.deepEqual(urls.filter(url => !url.startsWith('./fonts/')), ['./chevron-light.svg', './chevron-dark.svg']);
  for (const url of urls) assert.match(url, /^\.\/(?:fonts\/|chevron-)/);
});

test('on the wide rail the "new expense" button shows its words, and a link in a row is not given the padding of a link in a sentence', () => {
  // The rule that hides the label of the round button is more specific than the one that shows labels on the wide rail, so the wide rail names it again.
  const wide = CSS.slice(CSS.indexOf('@media (min-width: 64rem)'));
  assert.match(wide, /\.nav-new \.nav-label \{ position: static;/);
  assert.match(CSS, /\.card p a:not\(\.btn\) \{/);
  assert.ok(!/\.card a:not\(\.btn\)/.test(CSS), 'a menu row or a chip inside a card keeps its own layout');
});

test('the current-page rules of the nav leave the round "new expense" button alone: it keeps its amber on its own page', () => {
  // `.nav-item[aria-current]` is as specific as `.nav-new[aria-current]` would be and a bare `.nav-new` is less, so a rule that sets a colour for the current item would turn the button page-coloured, and in the dark theme put light ink on amber.
  const rules = [...CSS.matchAll(/([^{}]*\.nav-item[^{}]*\[aria-current\][^{}]*)\{([^}]*)\}/g)]
    .map(m => ({ selector: m[1].replace(/\/\*[\s\S]*?\*\//g, '').trim(), body: m[2] }))
    .filter(rule => /(^|[\s;])(color|background):/.test(rule.body));
  assert.ok(rules.length >= 2, 'the colour rule and the rail rule were found');
  for (const rule of rules) assert.match(rule.selector, /:not\(\.nav-new\)/, `${rule.selector} would also colour the round button`);
});

test('the list keeps room for the purpose on a phone, and a dialog spaces what is in it', () => {
  assert.match(CSS, /\.row-link, \.row-static \{[^}]*grid-template-columns: minmax\(8rem, 1fr\) auto 1rem;/);
  assert.match(CSS, /\.dialog\[open\], \.dialog form \{ display: flex; flex-direction: column; gap: 12px; \}/);
});

/** The body of the first rule whose selector is exactly `selector`. */
function rule(selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\>]/g, '\\$&');
  const match = new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(CSS);
  assert.ok(match, `a rule for ${selector}`);
  return match[1];
}

test('a receipt row keeps its label and its value on the first line, and a note goes under the label', () => {
  assert.match(rule('.leader'), /display: grid;/);
  assert.match(rule('.leader'), /grid-template-columns: minmax\(0, max-content\) minmax\(12px, 1fr\) max-content;/);
  assert.match(rule('.leader > :last-child'), /grid-row: 1; grid-column: 3; justify-self: end;/);
  assert.match(rule('.leader-note'), /grid-row: 2; grid-column: 1 \/ -1;/);
  assert.ok(!/\.leader[^{]*\{[^}]*flex-wrap/.test(CSS), 'a value that may wrap drops to a line of its own');
});

test('on a phone the whole split row and the whole row of a recent change are the tap target, and each is 44px high or more', () => {
  assert.match(rule('.split-who label::after'), /position: absolute; inset: 0;/);
  assert.match(rule('.split-row'), /position: relative;/);
  assert.match(rule('.split-value, .split-slider'), /z-index: 1;/);
  const rowHeight = /\.split-row \{[^}]*min-height: (\d+)px/.exec(CSS);
  assert.ok(rowHeight && Number(rowHeight[1]) >= 44, 'the split row is at least 44px high');
  assert.match(rule('.change a::after'), /position: absolute; inset: 0;/);
  assert.match(CSS, /\.change \{[^}]*position: relative;[^}]*min-height: 44px;/);
});

test('the notice with a link stacks the link under the text below 48rem', () => {
  const phone = /@media \(max-width: 47\.99rem\) \{\s*\.banner-stack \{([^}]*)\}/.exec(CSS);
  assert.ok(phone, 'a rule for the phone');
  assert.match(phone[1], /flex-direction: column; align-items: flex-start;/);
});

test('the expense form buttons keep their natural width at the right end from 48rem', () => {
  const wide = /@media \(min-width: 48rem\) \{\s*\.expense-form \.form-actions \{([^}]*)\}\s*\.expense-form \.form-actions > \.btn \{([^}]*)\}/.exec(CSS);
  assert.ok(wide, 'a rule for the tablet and the desktop');
  assert.match(wide[1], /justify-content: flex-end;/);
  assert.match(wide[2], /flex: 0 0 auto;/);
});

test('the chips of the list have a row of their own on a desktop, and the dot of a row stands after a value, never before one', () => {
  assert.ok(!/\.toolbar > \.chips \{[^}]*order/.test(CSS), 'the chips are not squeezed beside the totals');
  assert.match(rule('.toolbar > .chips'), /flex: 1 1 100%;/);
  assert.match(rule('.c-meta > :not(:last-child)::after'), /content: "\\00b7" \/ "";/);
  assert.ok(!/\.c-meta[^{]*::before/.test(CSS), 'a wrapped line would begin with the dot');
});

test('an intro that stands alone under the header sits in a card', () => {
  assert.match(rule('main > .lead-text'), /background: var\(--card\);/);
});

test('an amount field that is marked invalid shows it on its underline too', () => {
  assert.match(rule('.input-amount[aria-invalid="true"]'), /border-bottom-color: var\(--negative\);/);
});

test('a help summary that is a flex box draws its own chevron, and a day row is a card whose title link covers it', () => {
  // display:flex removes the browser's triangle, so without the ::after rule nothing says that the entry opens.
  assert.match(CSS, /\.cal-help summary\s*\{[^}]*display:\s*flex/);
  assert.match(CSS, /\.cal-help summary::after\s*\{[^}]*content:\s*''/);
  // The time stands above the title in the main column, so a narrow panel does not cut a long title in the middle of a word.
  assert.match(rule('.cal-main'), /flex-direction: column;/);
  assert.match(rule('.cal-row'), /grid-template-columns: auto minmax\(0, 1fr\) auto;/);
  assert.match(rule('.cal-row'), /border-left: 4px solid var\(--c-mark, var\(--line\)\);/, 'the colour of the kind is a band at the left');
  // The title is plain text and its link covers the whole row, with its own focus ring.
  assert.match(rule('.cal-title'), /text-decoration: none;/);
  assert.match(rule('.cal-title::after, .cal-skip-line::after'), /position: absolute; inset: 0;/);
  assert.match(CSS, /\.cal-title:focus-visible::after, \.cal-skip-line:focus-visible::after \{ outline: 2px solid var\(--focus\);/);
  assert.match(rule('.cal-skip-line'), /text-decoration: line-through;/);
});

test('a select has a chevron of its own for each theme, room for it, a dimmed disabled state, and the browser\'s own control in forced colours', () => {
  const rule = (text, selector) => text.match(new RegExp(`(?:^|\\n)\\s*${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`))?.[1] ?? '';
  const plain = rule(CSS, 'select');
  assert.match(plain, /appearance: none/);
  assert.match(plain, /padding-right: 2\.5rem/);
  assert.match(plain, /url\("\.\/chevron-light\.svg"\)/);
  assert.match(CSS, /@media \(prefers-color-scheme: dark\) \{\s*select \{ background-image: url\("\.\/chevron-dark\.svg"\); \}/);
  assert.match(CSS, /@media \(forced-colors: active\) \{\s*select \{ appearance: auto;/);
  assert.match(CSS, /input:disabled, select:disabled, textarea:disabled \{ opacity: 0\.6;/);
  // The two files differ in their colour only, and each has the contrast of the text of its theme.
  const light = readFileSync(join(import.meta.dirname, '..', 'public', 'chevron-light.svg'), 'utf8');
  const dark = readFileSync(join(import.meta.dirname, '..', 'public', 'chevron-dark.svg'), 'utf8');
  assert.equal(light.replace(/#[0-9a-f]{6}/i, '#'), dark.replace(/#[0-9a-f]{6}/i, '#'));
  const colour = svg => svg.match(/#[0-9a-f]{6}/i)[0];
  assert.ok(contrast(colour(light), blocks[0]['--bg']) >= 7, 'light chevron on the light field');
  assert.ok(contrast(colour(dark), blocks.at(-1)['--bg'] ?? blocks[0]['--bg']) >= 7, 'dark chevron on the dark field');
  assert.ok(!/<script|on\w+=|href=/i.test(light + dark), 'a plain drawing');
});

test('the date and time fields take the scheme of the theme, and the focus ring of a field is not removed', () => {
  assert.match(CSS, /input\[type="date"\], input\[type="month"\], input\[type="time"\] \{ color-scheme: light; \}/);
  assert.match(CSS, /prefers-color-scheme: dark\) \{\s*input\[type="date"\], input\[type="month"\], input\[type="time"\] \{ color-scheme: dark; \}/);
  assert.match(CSS, /input::-webkit-calendar-picker-indicator \{[^}]*opacity: 0\.7/);
  assert.ok(!/(?:select|input)[^{]*\{[^}]*outline:\s*(?:none|0)/.test(CSS), 'no field switches its focus ring off');
});

test('the calendar month page is wide on a wide screen, and a page that does not ask keeps its width', () => {
  const wide = CSS.slice(CSS.indexOf('@media (min-width: 64rem)'));
  assert.match(wide, /\.app-wide \.top, \.app-wide main \{ max-width: 110rem; \}/);
  // The panel of the day is about 22rem on a desktop and gives way a little on a narrow one, so that the grid keeps its room.
  assert.match(CSS, /@media \(min-width: 100rem\) \{\s*\.cal-layout \{ grid-template-columns: minmax\(0, 1fr\) clamp\(19rem, 24vw, 22rem\);/);
  assert.match(wide, /\.app-wide \.cal-chip-text \{[^}]*-webkit-line-clamp: 2/);
  assert.match(wide, /\.app-wide \.cal-bar, \.app-wide \.cal-spacer \{ min-height: calc\(2 \* 1\.35em \+ 6px\); \}/, 'every piece of a bar, a spacer and a continuation piece too, is two lines tall, so the pieces of a bar meet');
  assert.match(wide, /\.app-wide \.cal-chip-text \{[^}]*hyphens: none;/, 'a title is never hyphenated');
  assert.equal(CSS.split('.app-wide').length > 1 && !/^\s*main \{[^}]*110rem/m.test(CSS), true, 'only the class widens the page');
});

test('a picture in a circle fills it and is cut to it', () => {
  assert.match(CSS, /\.avatar \{[^}]*overflow: hidden/);
  assert.match(CSS, /\.avatar-img \{[^}]*object-fit: cover/);
  assert.match(CSS, /\.picture-preview\[hidden\] \{ display: none; \}/, 'the preview stays away until a file is chosen');
});

test('a bar with a budget has a fill for each state, and the words under it take colours that are checked above', () => {
  for (const state of ['ok', 'over']) {
    assert.match(CSS, new RegExp(`\\.bar-${state} meter::-webkit-meter-optimum-value`), `${state} in WebKit`);
    assert.match(CSS, new RegExp(`\\.bar-${state} meter::-moz-meter-bar`), `${state} in Firefox`);
  }
  // The amber of a bar without a budget is the fill of the warn state, so it needs no rule of its own.
  assert.match(CSS, /\.bar-over \.bar-state \{ color: var\(--negative\)/);
  assert.match(CSS, /\.bar-warn \.bar-state \{ color: var\(--ink\)/);
  assert.match(CSS, /\.bar-state \{[^}]*color: var\(--muted\)/);
});

/** The colour pairs of each kind of event, in both themes. */
const KINDS = ['appointment', 'outing', 'household', 'city', 'holiday', 'other'];

test('each kind of event has a colour pair with the ink readable on its tint and its "on" colour readable on its mark, in both themes, and the mark seen on the card and on its own tint', () => {
  const [light, changes] = blocks;
  const themes = { light, dark: { ...light, ...changes } };
  for (const [name, theme] of Object.entries(themes)) {
    for (const kind of KINDS) {
      const [bg, mark, on] = ['bg', 'mark', 'on'].map(part => theme[`--cat-${kind}-${part}`]);
      assert.ok(bg && mark && on, `${name} theme: ${kind} has its three colours`);
      const onTint = contrast(theme['--ink'], bg);
      assert.ok(onTint >= 4.5, `${name} theme: --ink on the ${kind} tint is ${onTint.toFixed(2)}:1`);
      const onMark = contrast(on, mark);
      assert.ok(onMark >= 4.5, `${name} theme: the text on the ${kind} bar is ${onMark.toFixed(2)}:1`);
      // The band, the dot and the icon carry the kind where the tint is faint: 3:1 on the card, and on their own tint.
      const onCard = contrast(mark, theme['--card']);
      assert.ok(onCard >= 3, `${name} theme: the ${kind} mark on the card is ${onCard.toFixed(2)}:1`);
      const onOwn = contrast(mark, bg);
      assert.ok(onOwn >= 3, `${name} theme: the ${kind} icon on its tint is ${onOwn.toFixed(2)}:1`);
      const tint = contrast(bg, theme['--card']);
      assert.ok(tint >= 1.1, `${name} theme: the tint of ${kind} is lost on the card (${tint.toFixed(2)}:1)`);
    }
    // The six kinds are told apart by their marks as well: no two share one.
    assert.equal(new Set(KINDS.map(kind => theme[`--cat-${kind}-mark`])).size, KINDS.length, `${name} theme: six different marks`);
  }
  for (const kind of KINDS) assert.match(CSS, new RegExp(`\\.cal-cat-${kind} \\{ --c-bg: var\\(--cat-${kind}-bg\\); --c-mark: var\\(--cat-${kind}-mark\\); --c-on: var\\(--cat-${kind}-on\\); \\}`), kind);
});

test('the initials badge of a person has its "on" colour readable on its mark, and the "+n" badge is readable too', () => {
  const [light, changes] = blocks;
  for (const theme of [light, { ...light, ...changes }]) {
    assert.ok(contrast(theme['--on-ink'], theme['--muted']) >= 4.5, 'the +n badge');
  }
  assert.match(rule('.cal-badge-more'), /background: var\(--muted\); color: var\(--on-ink\);/);
});

test('the calendar moves only for a person who has not asked for less, and a cell and a chip show where the keyboard is', () => {
  const motion = /@media \(prefers-reduced-motion: no-preference\) \{([^@]*)\}\s*(?:\n|$)/.exec(CSS);
  assert.ok(motion, 'a block for motion');
  assert.match(motion[1], /transition:/);
  // No transition lives outside that block in the calendar part of the stylesheet.
  const calendar = CSS.slice(CSS.indexOf('/* ---- the calendar'), CSS.indexOf('/* ---- repeating entries'));
  assert.equal([...calendar.matchAll(/transition:/g)].length, 1);
  assert.match(rule('.cal-cell:focus-visible'), /outline: 3px solid var\(--focus\);/);
  assert.match(CSS, /\.cal-fchip\[aria-pressed="true"\] \{ border: 2px solid/, 'a chosen filter is more than a colour: the border is thicker and the text bolder');
});

test('the views are a segmented control, the month title row groups previous, today and next, the agenda head sticks, and the week numbers wait for 48rem', () => {
  assert.match(rule('.cal-views > a[aria-current]'), /background: var\(--ink\); color: var\(--on-ink\);/);
  assert.match(rule('.cal-nav'), /display: inline-flex;/);
  assert.match(CSS, /\.cal-agenda-day \.cal-day-head \{ position: sticky; top: 0;/);
  assert.match(rule('.cal-grid th.cal-wk'), /display: none;/);
  assert.match(CSS, /@media \(min-width: 48rem\) \{\s*\.cal-grid \{ --wk: 2\.25rem; \}\s*\.cal-grid th\.cal-wk \{ display: table-cell;/);
  assert.match(rule('.cal-rel'), /background: var\(--accent\); color: var\(--on-accent\);/);
  // The routine mark of the corner sits under the number on a phone, so that a narrow cell does not overlap them.
  assert.match(CSS, /\.cal-marks \{ position: absolute; top: 8px; right: 8px; \}/);
});

test('the touch targets of the calendar are 44px and its filter, badges and bars keep what the reviews asked for', () => {
  // The filter chips are 44px high on a phone and with a coarse pointer, with a gap of 8px between them.
  assert.match(CSS, /@media \(max-width: 47\.99rem\), \(pointer: coarse\) \{\s*\.cal-fchip \{ min-height: 44px;/);
  assert.match(rule('.cal-fgroup'), /gap: 8px;/);
  assert.match(rule('.cal-filter'), /gap: 8px 18px;/);
  assert.match(rule('.cal-members .cal-check'), /min-height: 44px;/);
  assert.match(rule('.cal-check'), /min-height: 44px;/);
  assert.match(CSS, /\.cal-check:active \{/, 'a pressed label answers');
  assert.match(rule('.cal-skip-list a'), /display: flex;[^}]*min-height: 44px;/);
  assert.match(rule('.cal-cat-face'), /min-height: 44px;/);
  assert.match(CSS, /\.cal-cat-choice input:checked \+ \.cal-cat-face \{[^}]*border: 2\.5px solid var\(--c-mark\)/, 'the chosen kind has a thicker edge, and a tick, and not only its colour');
  // The initials stand side by side: nothing overlaps, so each one reads in full.
  assert.doesNotMatch(CSS, /\.cal-badge \+ \.cal-badge \{ margin-left: -/);
  // The last piece of a bar puts the people at the end of the ribbon, and a title ends where its ribbon ends.
  assert.match(rule('.cal-bar.cal-end'), /justify-content: flex-end;/);
  assert.match(rule('.cal-run .cal-chip-text'), /max-width: calc\(var\(--run\) \* var\(--day\) - var\(--inset\) - var\(--who\)\);/);
  // In the dark theme a bar is its colour mixed into the card, and today has an edge and no lighter ground.
  assert.match(CSS, /prefers-color-scheme: dark\) \{\s*\.cal-bar \{ background: color-mix\(in srgb, var\(--c-mark\) 42%, var\(--card\)\); color: var\(--ink\); \}/);
  assert.doesNotMatch(rule('.cal-today'), /background/);
  assert.match(rule('#cal-live'), /gap: 16px;/);
});

test('the list tools that need the server stay readable when they are off, and a row that waits has a bar that shows', () => {
  const [light, changes] = blocks;
  const themes = { light, dark: { ...light, ...changes } };
  const opacity = Number(/\.shop-tool\[aria-disabled="true"\] \{ opacity: ([0-9.]+);/.exec(CSS)?.[1]);
  assert.ok(opacity > 0 && opacity < 1, 'the off tools are dimmed by an opacity');
  const mix = (a, b, share) => `#${[1, 3, 5].map(i => Math.round(parseInt(a.slice(i, i + 2), 16) * share + parseInt(b.slice(i, i + 2), 16) * (1 - share)).toString(16).padStart(2, '0')).join('')}`;
  for (const [name, theme] of Object.entries(themes)) {
    const dimmed = mix(theme['--muted'], theme['--card'], opacity);
    assert.ok(contrast(dimmed, theme['--card']) >= 3, `${name} theme: an off tool is ${contrast(dimmed, theme['--card']).toFixed(2)}:1`);
  }
  // The bar is the control colour, not the hairline of the row, which is 1.3:1 on the card.
  assert.match(CSS, /\.shop-item\[data-pending\] \{ box-shadow: inset 3px 0 0 var\(--control\);/);
  assert.doesNotMatch(CSS, /\.shop-tool:disabled/, 'the tools are aria-disabled, never disabled');
});

test('chores: on a phone the week\'s chores come first in the overview stack, the disclosures look like the buttons beside them, and the states differ in colour and shape', () => {
  const phone = /@media not all and \(min-width: 64rem\) \{\s*\.overview-grid > \.col \{ display: contents; \}\s*\.overview-grid \.chores-first \{ order: -1; \}/.exec(CSS);
  assert.ok(phone, 'the two columns of the overview are one stack below 64rem and the chores card has order -1');
  assert.match(CSS, /\.chore-hand\[open\] \{ flex: 1 1 100%; \}/, 'an open hand-over takes its own line');
  assert.doesNotMatch(CSS, /\.chore-hand summary::after \{ content: "\+"/, 'the disclosure has the chevron of the others, not a plus sign');
  assert.match(CSS, /\.chore-done \{ border-left-color: var\(--positive\); \}/, 'a done row differs from an open one by colour');
  assert.match(CSS, /\.chore-skipped, \.chore-nobody \{ border-left-color: var\(--muted\); border-left-style: dashed; \}/, 'a skipped one by colour and by shape');
});

test('the notification switches are grouped by a rule, and the answer to a tap has a place in the switch row', () => {
  assert.match(CSS, /\.push-kinds \.field \+ \.field \{[^}]*border-top: 1px solid var\(--line\)/, 'a hint is nearer to its own switch than to the next one');
  assert.match(CSS, /\.push-kinds \.check \{ flex-wrap: wrap; \}/, 'a long error wraps inside the row instead of widening the page');
  assert.match(CSS, /\.push-saved \{[^}]*margin-left: auto;[^}]*color: var\(--ink\)/, 'the answer is in the ink colour, which the contrast test covers');
});

test('a detail of the QR bill has its label above its value, the value wraps inside the card whatever its length, and the copy button stays at the end', () => {
  assert.match(rule('.bill-row'), /display: grid;/);
  assert.match(rule('.bill-row'), /grid-template-columns: minmax\(0, 1fr\) auto;/);
  assert.match(rule('.bill-value'), /overflow-wrap: anywhere;/);
  assert.match(rule('.bill-label'), /overflow-wrap: anywhere;/);
  assert.match(rule('.bill-row > .btn'), /grid-column: 2; grid-row: 1 \/ span 2;/);
});

test('the phone bar is overview, expenses, the round button, list, calendar, more; the statement leaves it on a phone and stays in the rail', () => {
  const phone = CSS.slice(CSS.indexOf('@media (max-width: 47.99rem)'), CSS.indexOf('/* A tablet: a rail of 5rem'));
  const order = [...phone.matchAll(/(?:\.nav-item\[data-nav="([a-z]+)"\]|(\.nav-new)) \{ order: (\d); \}/g)].map(m => [m[1] ?? 'new', Number(m[3])]);
  assert.deepEqual(order.toSorted((a, b) => a[1] - b[1]).map(o => o[0]), ['overview', 'expenses', 'new', 'list', 'calendar', 'more']);
  assert.match(phone, /\.nav-item\[data-nav="settle"\] \{ display: none; \}/, 'display: none, so the hidden link is out of the tab order too');
  // Nothing outside the phone block hides it: the rail shows all seven.
  assert.equal(CSS.match(/data-nav="settle"\] \{ display: none/g).length, 1);
  // The short word under the list icon replaces the long label there; from the rail on the long one is the one drawn.
  assert.match(phone, /\.nav-item:has\(\.nav-short\) \.nav-label \{ position: absolute;/);
  const rail = CSS.slice(CSS.indexOf('@media (min-width: 48rem) {\n  .nav-short'));
  assert.match(rail, /\.nav-short \{ display: none; \}/);
  assert.match(rail, /\.phone-only \{ display: none; \}/, 'the statement card at the top of More is for the phone alone');
});

test('the list page is a narrow column for the form and a main one for the list from 64rem, with the form kept in view', () => {
  assert.match(CSS, /@media \(min-width: 64rem\) \{\n {2}\.list-cols \{ grid-template-columns: minmax\(0, 22rem\) minmax\(0, 1fr\); \}\n {2}\.list-side \{ position: sticky; top: 1\.5rem; \}/);
  // The empty state is a flex box and the hidden attribute must still win over it.
  assert.match(CSS, /\.shop-empty\[hidden\] \{ display: none; \}/);
  assert.match(CSS, /\.shop-meta\[hidden\], \.shop-badge\[hidden\] \{ display: none; \}/);
});

test('on a 320px phone a list row gives its width to the text: no symbol, one line for who and when, and a symbol never fades when its item is checked', () => {
  const narrow = /@container shop-row \(max-width: 19rem\) \{([^@]*?)\n\}/.exec(CSS)?.[1] ?? '';
  assert.match(rule('.shop-item'), /container: shop-row \/ inline-size;/, 'the row is its own container');
  assert.match(narrow, /\.shop-sym \{ display: none; \}/, 'the symbol is a hint and goes first');
  assert.match(narrow, /\.shop-who \{[^}]*white-space: nowrap;/, 'who and when keep to one line');
  assert.match(narrow, /\.shop-tick \{[^}]*padding-right: 4px;/);
  assert.doesNotMatch(CSS, /\.shop-item\[data-done="1"\] \.shop-sym/, 'a checked row dims neither the symbol nor its contrast');
  // The two tools stay 44px, so the column is what is left of the card; the symbol (22px and a gap) is the biggest thing that can go.
  assert.match(rule('.shop-tool'), /width: 44px;[^}]*height: 44px;|width: 44px;\s*height: 44px;/);
});
