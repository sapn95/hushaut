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
    ['--ink', '--info-bg'], ['--ink', '--error-bg'], ['--ink', '--undo-bg'], ['--negative', '--error-bg'],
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

test('the stylesheet names no pixel width for a screen: the frame changes at 48rem and 64rem, the list table at 54rem of its own width', () => {
  const widths = new Set([...CSS.matchAll(/@media[^{]*\((?:min|max)-width:\s*([0-9.]+rem)\)/g)].map(m => m[1]));
  assert.deepEqual([...widths].sort(), ['47.99rem', '48rem', '64rem']);
  const containers = [...CSS.matchAll(/@container[^{]*\((?:min|max)-width:\s*([0-9.]+rem)\)/g)].map(m => m[1]);
  assert.deepEqual(containers, ['54rem']);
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

test('a help summary that is a flex box draws its own chevron, and the day panel stacks the time above the title', () => {
  // display:flex removes the browser's triangle, so without the ::after rule nothing says that the entry opens.
  assert.match(CSS, /\.cal-help summary\s*\{[^}]*display:\s*flex/);
  assert.match(CSS, /\.cal-help summary::after\s*\{[^}]*content:\s*''/);
  // A narrow panel with the time beside the title cuts a long title in the middle of a word.
  assert.match(CSS, /\.cal-day \.cal-row\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\) auto/);
  assert.match(CSS, /\.cal-day \.cal-time\s*\{[^}]*grid-column:\s*1 \/ -1/);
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
  assert.match(wide, /\.app-wide \.cal-layout \{ grid-template-columns: minmax\(0, 1fr\) 16rem;/);
  assert.match(wide, /\.app-wide \.cal-chip \{[^}]*-webkit-line-clamp: 3/);
  assert.match(wide, /\.app-wide \.cal-chip \{ min-height: calc\(3 \* 1\.4em \+ 2px\); \}/, 'every chip, a spacer and a continuation piece too, is three lines tall, so the pieces of a bar meet');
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
