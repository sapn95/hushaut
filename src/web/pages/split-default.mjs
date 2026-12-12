// The standard split of the household, a page below "more". New expenses
// start from it, and so does the MCP server's expense tool. The server writes
// the form and its texts; public/split-default.js reads the percentages and
// sends them.
import { t } from '../../i18n/index.mjs';
import { appPage, esc } from './layout.mjs';
import { banner, bannerSlot, button, card, field, formAttrs, peoplePath } from './parts.mjs';

/** `ids` share 100 percent as evenly as whole numbers allow, the first one taking what is left. */
export function evenPercent(ids) {
  const base = Math.floor(100 / ids.length);
  return new Map(ids.map((id, i) => [id, i === 0 ? 100 - base * (ids.length - 1) : base]));
}

/**
 * `split` is what `household.defaultSplit()` returns and `members` the active
 * members (`members.list()` narrowed to them). With fewer than two there is
 * nothing to split, so the page says so and has no form.
 */
export function splitDefaultPage({ member, language, version, nav, members, split, base = '' }) {
  const text = key => t(language, key);
  const title = text('more.split_title');
  const frame = body => appPage({ member, language, version, title, current: 'more', header: { title, back: '/more' }, body, script: members.length >= 2 ? 'split-default.js' : undefined, nav });
  if (members.length < 2) {
    return frame(banner({ kind: 'info', text: text('more.split_few'), stack: true, action: { href: `${base}${peoplePath(member)}`, label: text('expenses.few_members_action') } }));
  }
  const even = evenPercent(members.map(m => m.id));
  const percent = split.mode === 'percent' ? new Map(members.map(m => [m.id, split.percent[String(m.id)]])) : even;
  // Each key is written out: the i18n test finds a text by its literal key.
  const modes = [['equal', 'more.split_equal'], ['percent', 'more.split_percent']].map(([mode, key]) => `<button type="button" id="mode-${mode}" aria-pressed="${mode === split.mode}">${esc(text(key))}</button>`).join('');
  const fields = members.map(m => field({
    id: `percent_${m.id}`,
    label: t(language, 'more.split_percent_of', { name: m.name }),
    value: String(percent.get(m.id)),
    extra: { inputmode: 'numeric', autocomplete: 'off' },
  })).join('\n');
  const attrs = [['saved', 'more.split_saved'], ['invalid', 'more.split_invalid'], ['stale', 'more.split_stale']].map(([name, key]) => ` data-msg-${name}="${esc(text(key))}"`).join('');
  const form = `<form id="split-default" class="split-form" novalidate data-version="${split.version}" data-mode="${split.mode}" data-members="${esc(members.map(m => m.id).join(','))}"${formAttrs(language)}${attrs}>
${card({ body: `<p>${esc(text('more.split_intro'))}</p>
<div class="field" role="group" aria-label="${esc(text('more.split_mode'))}">
<span class="field-label">${esc(text('more.split_mode'))}</span>
<div class="segmented">${modes}</div>
</div>
<div id="split-percent" class="split-default-percent"${split.mode === 'percent' ? '' : ' hidden'}>
${fields}
<p class="split-sum mono" id="split-sum" aria-live="polite" data-text="${esc(text('more.split_sum'))}">${esc(t(language, 'more.split_sum', { sum: 100 }))}</p>
<input type="hidden" id="percent" name="percent">
<p class="field-error" id="percent-error" aria-live="polite" hidden></p>
</div>
<p class="hint">${esc(text('more.split_who'))}</p>` })}
${split.fell_back ? banner({ kind: 'info', text: text('more.split_fell_back'), stack: true }) : ''}
${bannerSlot()}
<div class="form-actions">${button({ label: text('more.split_save'), type: 'submit' })}</div>
</form>`;
  return frame(form);
}
