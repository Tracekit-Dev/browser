/**
 * TraceKit Browser SDK - Bounded Serialization
 * @package @tracekit/browser
 *
 * Converts values of the page to text. The text is the same as the start
 * of the JSON.stringify text, but the work stops when the limit is full.
 * Values that JSON.stringify refuses become a marker string.
 */

/** An object below this depth becomes a marker. */
const MAX_DEPTH = 100;
/** Total number of keys and array items that one call reads. */
const MAX_READS = 1000;
const THREW = '[Threw]';

/**
 * Convert values to text, with a space between them. Strings at the top
 * level stay without quotes. The result has `limit` characters at most.
 *
 * Reads each property one time at most, in the order of JSON.stringify.
 */
export function serializeValues(values: unknown[], limit: number): string {
  const ancestors: unknown[] = [];
  let out = '';
  let reads = 0;

  const isFull = (): boolean => out.length >= limit || reads >= MAX_READS;

  // Cut before the conversion. A long string then costs no more than a short one.
  const quote = (text: string): void => {
    out += JSON.stringify(text.slice(0, Math.max(0, limit - out.length)));
  };

  /** Read one property and apply the JSON rules for toJSON and boxed values. */
  const read = (holder: any, property: string | number, key: string): unknown => {
    try {
      let value = holder[property];
      if (value === null || value === undefined) return value;
      // Only these types can have a toJSON method in the JSON rules.
      if (!['object', 'function', 'bigint'].includes(typeof value)) return value;
      // A node can hold the full component tree of a framework.
      if (typeof Node !== 'undefined' && value instanceof Node) return '[Node]';
      const toJSON = value.toJSON;
      if (typeof toJSON === 'function') value = toJSON.call(value, key);
      if (typeof value === 'bigint') return `${value}n`;
      if (value instanceof Number) return Number(value);
      if (value instanceof String) return String(value);
      if (value instanceof Boolean) return Boolean.prototype.valueOf.call(value);
      return value;
    } catch {
      return THREW;
    }
  };

  const isOmitted = (value: unknown): boolean =>
    value === undefined || typeof value === 'function' || typeof value === 'symbol';

  const write = (value: any): void => {
    if (typeof value === 'string') return quote(value);
    if (value === null || typeof value !== 'object') {
      // JSON has no NaN, no Infinity and no undefined.
      out += typeof value === 'boolean' || Number.isFinite(value) ? String(value) : 'null';
      return;
    }
    if (ancestors.includes(value)) return quote('[Circular]');

    let keys: string[] | undefined;
    let length: number;
    try {
      if (Array.isArray(value)) {
        length = +value.length;
      } else {
        // Object.keys makes the full list. This is the main cost for a very wide object.
        keys = ancestors.length < MAX_DEPTH ? Object.keys(value) : [];
        length = keys.length;
      }
    } catch {
      return quote(THREW);
    }
    if (ancestors.length >= MAX_DEPTH) return quote(keys ? '[Object]' : '[Array]');

    ancestors.push(value);
    out += keys ? '{' : '[';
    let separator = '';
    for (let i = 0; i < length && !isFull(); i++) {
      reads++;
      const key = keys ? keys[i] : String(i);
      const item = read(value, key, key);
      if (keys) {
        if (isOmitted(item)) continue;
        out += separator;
        quote(key);
        out += ':';
      } else {
        out += separator;
      }
      write(item);
      separator = ',';
    }
    out += keys ? '}' : ']';
    ancestors.pop();
  };

  for (let i = 0; i < values.length && out.length < limit; i++) {
    if (i) out += ' ';
    const value = read(values, i, '');
    if (typeof values[i] === 'string') out += (value as string).slice(0, limit);
    else if (!isOmitted(value)) write(value);
  }
  return out.slice(0, limit);
}
