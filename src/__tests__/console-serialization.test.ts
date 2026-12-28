import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrowserClient } from '../client';
import { instrumentConsole } from '../integrations/console';
import { Scope } from '../scope';

const LEVELS = ['log', 'info', 'warn', 'error', 'debug'] as const;

/** The conversion of version 0.3.0. It is the reference for usual values. */
const oldMessage = (args: unknown[]): string =>
  args
    .map((a) => (typeof a === 'string' ? a : JSON.stringify(a)))
    .join(' ')
    .slice(0, 1000);

const nested = (depth: number): unknown => {
  let value: unknown = 'end';
  for (let i = 0; i < depth; i++) value = { a: value };
  return value;
};

describe('console integration', () => {
  let scope: Scope;
  let teardown: () => void;
  let restore: () => void;
  let native: Record<(typeof LEVELS)[number], ReturnType<typeof vi.fn>>;

  beforeEach(() => {
    const saved = LEVELS.map((level) => console[level]);
    restore = () => LEVELS.forEach((level, i) => { console[level] = saved[i]; });
    native = { log: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
    LEVELS.forEach((level) => { console[level] = native[level]; });
    scope = new Scope();
    teardown = instrumentConsole({ getScope: () => scope } as unknown as BrowserClient);
  });

  afterEach(() => {
    teardown();
    restore();
  });

  const lastMessage = () => scope.getBreadcrumbs().slice(-1)[0]?.message;

  /** Log the values, check the call of the original method, return the breadcrumb text. */
  const log = (...args: unknown[]): string | undefined => {
    expect(() => console.log(...args)).not.toThrow();
    expect(native.log).toHaveBeenCalledTimes(1);
    const received = native.log.mock.calls[0];
    expect(received.length).toBe(args.length);
    args.forEach((arg, i) => expect(Object.is(received[i], arg)).toBe(true));
    expect(scope.getBreadcrumbs()).toHaveLength(1);
    return lastMessage();
  };

  const circular: Record<string, unknown> = { name: 'root' };
  circular.self = circular;
  const circularArray: unknown[] = [1];
  circularArray.push(circularArray);
  const revoked = Proxy.revocable({}, {});
  revoked.revoke();
  const throwingProxy = new Proxy({}, {
    get() { throw new Error('get'); },
    ownKeys() { throw new Error('ownKeys'); },
    getPrototypeOf() { throw new Error('getPrototypeOf'); },
  });

  it.each<[string, unknown, string]>([
    ['circular object', circular, '{"name":"root","self":"[Circular]"}'],
    ['circular array', circularArray, '[1,"[Circular]"]'],
    ['BigInt', 10n, '"10n"'],
    ['BigInt in an object', { id: 10n, ok: true }, '{"id":"10n","ok":true}'],
    ['throwing getter', { a: 1, get b() { throw new Error('no'); }, c: 2 }, '{"a":1,"b":"[Threw]","c":2}'],
    ['throwing toJSON', { a: { toJSON() { throw new Error('no'); } } }, '{"a":"[Threw]"}'],
    ['throwing toJSON getter', { get toJSON() { throw new Error('no'); } }, '"[Threw]"'],
    ['toJSON that returns a BigInt', { toJSON: () => 5n }, '"5n"'],
    ['revoked Proxy', revoked.proxy, '"[Threw]"'],
    ['revoked Proxy in an object', { a: revoked.proxy, b: 1 }, '{"a":"[Threw]","b":1}'],
    ['throwing Proxy', throwingProxy, '"[Threw]"'],
  ])('does not throw for: %s', (_name, value, expected) => {
    expect(() => oldMessage([value])).toThrow();
    expect(log(value)).toBe(expected);
  });

  it('does not throw for very deep objects', () => {
    const message = log(nested(100_000));
    expect(message).toContain('{"a":{"a":');
    expect(message).toContain('"[Object]"');
    expect(message!.length).toBeLessThanOrEqual(1000);
  });

  it('shows a DOM node without its properties', () => {
    const node = document.createElement('div');
    // React adds a property such as this one. It points back to the node.
    Object.assign(node, { __reactFiber$x: { stateNode: node, memoizedProps: { email: 'private' } } });
    expect(log(node)).toBe('"[Node]"');
  });

  it('keeps a shared reference that is not circular', () => {
    const shared = { a: 1 };
    const value = { x: shared, y: [shared, shared] };
    expect(log(value)).toBe(oldMessage([value]));
  });

  const holes = [1, , 3];
  it.each<[string, unknown[]]>([
    ['no arguments', []],
    ['string', ['hello "world"\n']],
    ['empty string', ['']],
    ['numbers', [1, -0, 1.5, 1e21, NaN, Infinity]],
    ['booleans and null', [true, false, null]],
    ['undefined, function, symbol', ['a', undefined, () => 1, Symbol('s'), 'b']],
    ['plain object', [{ a: 1, 'b c': 'x"y', n: null, d: [1, { e: 'f' }] }]],
    ['object with values that JSON omits', [{ a: undefined, b: () => 1, c: Symbol('s'), d: 1, [Symbol('k')]: 2 }]],
    ['array with values that JSON changes', [[undefined, () => 1, Symbol('s'), NaN, holes]]],
    ['empty containers', [{}, [], [[]], { a: {} }]],
    ['class instance and null prototype', [new (class A { x = 1; get y() { return 2; } })(), Object.assign(Object.create(null), { z: 3 })]],
    ['inherited and hidden properties', [Object.create({ up: 1 }, { hidden: { value: 1 }, own: { value: 2, enumerable: true } })]],
    ['Date, invalid Date, URL', [new Date(0), new Date(NaN), new URL('https://example.test/a')]],
    ['Error, Map, Set, RegExp', [new Error('x'), new Map([[1, 2]]), new Set([1]), /x/]],
    ['Error with own properties', [Object.assign(new Error('x'), { code: 'E1' })]],
    ['boxed values', [new Number(1), new String('s'), new Boolean(false), { a: Object('t') }]],
    ['typed array', [new Uint8Array([1, 2, 3])]],
    ['toJSON with a key', [{ k: { toJSON: (key: string) => `key:${key}` } }, { toJSON: (key: string) => [key] }]],
    ['toJSON on a function', [Object.assign(() => 1, { toJSON: () => 'fn' })]],
    ['Proxy', [new Proxy({ a: 1 }, {}), new Proxy([1, 2], {})]],
    ['unicode and lone surrogates', [{ a: '\u{1F600}', b: '\ud83d', c: '\u2028' }]],
    ['depth of 50', [nested(50)]],
    ['long array of small numbers', [Array.from({ length: 2000 }, (_, i) => i % 10)]],
    ['object with many keys', [Object.fromEntries(Array.from({ length: 3000 }, (_, i) => [`k${i}`, i]))]],
    ['long strings', ['x'.repeat(5000), 'y']],
    ['long string in an object', [{ a: 'x"'.repeat(5000), b: 1 }]],
    ['long key', [{ ['k'.repeat(3000)]: 1 }]],
    ['many arguments', Array.from({ length: 700 }, (_, i) => i)],
  ])('keeps the text of 0.3.0 for: %s', (_name, args) => {
    expect(log(...args)).toBe(oldMessage(args));
  });

  it('keeps the text of 0.3.0 at each position of the limit', () => {
    const value = { a: '\u{1F600}"\n', b: [1, true, null, { c: 'd' }], e: new Date(0) };
    for (let pad = 900; pad <= 1002; pad++) {
      const args = ['p'.repeat(pad), value, 'end'];
      console.log(...args);
      expect(lastMessage()).toBe(oldMessage(args));
    }
  });

  it('uses a toJSON method that the page adds to BigInt', () => {
    const proto = BigInt.prototype as unknown as { toJSON?: () => string };
    proto.toJSON = function () { return `big:${this}`; };
    try {
      expect(log({ a: 1n })).toBe('{"a":"big:1"}');
    } finally {
      delete proto.toJSON;
    }
  });

  it('reads each getter and toJSON one time at most', () => {
    const getter = vi.fn(() => ({ x: 1 }));
    const toJSON = vi.fn(() => 'json');
    const late = vi.fn(() => 1);
    const value = Object.defineProperties({}, {
      a: { enumerable: true, get: getter },
      b: { enumerable: true, value: { toJSON } },
      c: { enumerable: true, value: 'x'.repeat(2000) },
      late: { enumerable: true, get: late },
    });
    log(value);
    expect(getter).toHaveBeenCalledTimes(1);
    expect(toJSON).toHaveBeenCalledTimes(1);
    expect(late).not.toHaveBeenCalled();
  });

  it('stops after a limited number of keys that give no text', () => {
    let reads = 0;
    const value = new Proxy(Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`k${i}`, undefined])), {
      get() { reads++; return undefined; },
    });
    expect(log(value)).toBe('{}');
    expect(reads).toBeLessThanOrEqual(1001);
  });

  it.each(LEVELS)('calls the original %s one time when the SDK fails', (level) => {
    scope.addBreadcrumb = () => { throw new Error('SDK fault'); };
    const value = {};
    expect(() => console[level](value, 2)).not.toThrow();
    expect(native[level]).toHaveBeenCalledTimes(1);
    expect(native[level].mock.calls[0][0]).toBe(value);
    // The guard is open again. The next call reaches the SDK.
    const add = vi.fn();
    scope.addBreadcrumb = add;
    console[level]('next');
    expect(add).toHaveBeenCalledTimes(1);
  });

  it('does not record a console call that a getter makes', () => {
    const value = { get a() { console.info('inner'); return 1; } };
    expect(log(value)).toBe('{"a":1}');
    expect(native.info).toHaveBeenCalledTimes(1);
  });
});
