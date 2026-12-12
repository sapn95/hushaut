// What a notification says, and where a tap on it goes. The text is made on
// the server in the language of the person it is for, because the service
// worker has no texts of its own, and it is all the payload holds: a title, a
// short line, a path and a tag. It is shown on the lock screen, so it is
// short and holds only what the person may see anyway on their own pages:
// the name of whoever acted, the purpose of the expense, and the person's own
// share (never the amount of anybody else's). Nothing from the household
// notes, no address, no id other than the one in the path.
import { formatAmount } from '../../public/lib/money.js';
import { t } from '../i18n/index.mjs';

/** The purpose of an expense is cut to this many characters in a notification. */
const PURPOSE_MAX = 60;

/** The cut of a text for a notification: whole characters, an ellipsis when something was left out. */
function short(text, max) {
  const chars = [...String(text)];
  return chars.length <= max ? chars.join('') : `${chars.slice(0, max - 1).join('')}…`;
}

/**
 * The message for one person. `spec` is what a trigger decided (see
 * triggers.mjs and the notifier) and `receiver` is `{ member, language }`.
 * Returns `{ title, body, path, tag, ttl, urgency, topic? }`.
 */
export function buildMessage(spec, receiver) {
  const { language } = receiver;
  const base = `/h/${spec.household}`;
  switch (spec.kind) {
    case 'expense': {
      const share = spec.shares?.get(receiver.member);
      const values = { name: spec.name, purpose: short(spec.purpose, PURPOSE_MAX), amount: share > 0 ? formatAmount(share) : '' };
      return {
        title: t(language, 'push.expense_title'),
        body: t(language, share > 0 ? 'push.expense_body_share' : 'push.expense_body', values),
        path: `${base}/expenses/${spec.entity}`,
        tag: `expense-${spec.entity}`,
        ttl: 24 * 60 * 60,
        urgency: 'normal',
      };
    }
    case 'settlement':
      return {
        title: t(language, 'push.settlement_title'),
        body: t(language, 'push.settlement_body', { name: spec.name, amount: formatAmount(spec.amount) }),
        path: `${base}/settle`,
        tag: `settlement-${spec.entity}`,
        ttl: 24 * 60 * 60,
        urgency: 'normal',
      };
    case 'list':
      // One tag for the whole list: a newer notification replaces an older one that is still shown, and the topic lets the push service do the same for one still waiting.
      return {
        title: t(language, 'push.list_title'),
        body: t(language, 'push.list_body', { name: spec.name }),
        path: `${base}/list`,
        tag: `list-${spec.household}`,
        topic: `list-${spec.household}`,
        ttl: 60 * 60,
        urgency: 'low',
      };
    case 'chore':
      return {
        title: t(language, 'push.chore_title'),
        body: t(language, spec.stage === 'reminder' ? 'push.chore_reminder' : 'push.chore_start', { chore: short(spec.name, PURPOSE_MAX) }),
        path: `${base}/chores`,
        tag: `chore-${spec.entity}`,
        ttl: 12 * 60 * 60,
        urgency: 'normal',
      };
    default:
      throw new TypeError(`unknown kind ${String(spec.kind)}`);
  }
}
