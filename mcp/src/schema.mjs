// A small JSON Schema validator for the input of the tools: just the
// keywords the tool schemas use, so the checks run here, before any request,
// from the very schema that tools/list shows to the client. An unknown
// keyword in a schema is a bug of this package and throws, so a typo cannot
// turn a check off quietly.

const KNOWN = new Set([
  'type', 'description', 'enum', 'minLength', 'maxLength', 'pattern', 'format', 'minimum', 'maximum', 'exclusiveMinimum',
  'minItems', 'maxItems', 'items', 'properties', 'required', 'additionalProperties', 'oneOf', 'default',
]);

/** Whether `text` is a real calendar day written YYYY-MM-DD. */
export function isDay(text) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d;
}

const FORMATS = {
  date: text => isDay(text),
  month: text => /^\d{4}-(0[1-9]|1[0-2])$/.test(text),
  'local-datetime': text => /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/.test(text) && isDay(text.slice(0, 10)),
};

/** The longest part of a caller's field name that a diagnostic repeats. */
const NAME_SHOWN = 40;

/**
 * A field name chosen by the caller, as a JSON string that is safe inside one
 * diagnostic: control characters replaced, cut to a bound. It never opens a
 * line of its own.
 */
function shown(name) {
  const chars = [...name.replace(new RegExp(CONTROL, 'gu'), '?')];
  return JSON.stringify(chars.length > NAME_SHOWN ? `${chars.slice(0, NAME_SHOWN).join('')}...` : chars.join(''));
}

const typeOf = value => (value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value);

function matchesType(type, value) {
  if (type === 'integer') return Number.isSafeInteger(value);
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value);
  return typeOf(value) === type;
}

/** The characters a text of a person may not hold: control characters (a newline in a title is a way to forge a line). */
// eslint-disable-next-line no-control-regex
const CONTROL = new RegExp('[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029]');

/**
 * Checks `value` against `schema`. Returns a list of short problems, each
 * starting with the path (`amount`, `split.members[1]`), empty when it fits.
 * Stops collecting after six problems.
 */
export function validate(schema, value, path = '') {
  const problems = [];
  check(schema, value, path, problems);
  return problems.slice(0, 6);
}

function check(schema, value, path, problems) {
  if (problems.length >= 6) return;
  for (const key of Object.keys(schema)) if (!KNOWN.has(key)) throw new Error(`schema keyword ${key} is not supported`);
  const at = path || 'input';
  if (schema.oneOf) {
    const fits = schema.oneOf.filter(option => {
      const inner = [];
      check(option, value, path, inner);
      return inner.length === 0;
    });
    if (fits.length !== 1) problems.push(`${at}: does not fit any of the allowed forms${schema.description ? ` (${schema.description.replace(/\.$/, '')})` : ''}`);
    return;
  }
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some(type => matchesType(type, value))) {
      problems.push(`${at}: must be ${types.join(' or ')}`);
      return;
    }
  }
  if (schema.enum && !schema.enum.includes(value)) problems.push(`${at}: must be one of ${schema.enum.join(', ')}`);
  if (typeof value === 'string') {
    const length = [...value].length;
    if (CONTROL.test(value)) problems.push(`${at}: must not hold control characters`);
    if (schema.minLength !== undefined && length < schema.minLength) problems.push(`${at}: must have at least ${schema.minLength} characters`);
    if (schema.maxLength !== undefined && length > schema.maxLength) problems.push(`${at}: must have at most ${schema.maxLength} characters`);
    if (schema.pattern && !new RegExp(schema.pattern, 'u').test(value)) problems.push(`${at}: has the wrong form`);
    if (schema.format && !FORMATS[schema.format]?.(value)) problems.push(`${at}: must be a ${schema.format} (${{ date: 'YYYY-MM-DD', month: 'YYYY-MM', 'local-datetime': 'YYYY-MM-DDTHH:MM' }[schema.format]})`);
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) problems.push(`${at}: must be at least ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) problems.push(`${at}: must be at most ${schema.maximum}`);
    if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) problems.push(`${at}: must be above ${schema.exclusiveMinimum}`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) problems.push(`${at}: must have at least ${schema.minItems} entries`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) problems.push(`${at}: must have at most ${schema.maxItems} entries`);
    if (schema.items) value.forEach((item, i) => check(schema.items, item, `${path}[${i}]`, problems));
  }
  if (typeOf(value) === 'object' && (schema.properties || schema.required)) {
    const props = schema.properties ?? {};
    for (const name of schema.required ?? []) if (!Object.hasOwn(value, name)) problems.push(`${path ? `${path}.` : ''}${name}: is required`);
    for (const name of Object.keys(value)) {
      if (!Object.hasOwn(props, name)) {
        if (schema.additionalProperties === false) problems.push(`${path ? `${path}.` : ''}${shown(name)}: is not a known field`);
        continue;
      }
      check(props[name], value[name], `${path ? `${path}.` : ''}${name}`, problems);
    }
  }
}
