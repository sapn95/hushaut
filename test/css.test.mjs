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
  for (const name of ['--bg', '--card', '--ink', '--muted', '--positive', '--negative', '--on-ink']) {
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
