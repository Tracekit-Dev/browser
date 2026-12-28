import { describe, expect, it } from 'vitest';
import { BrowserClient } from '../client';
import { resolveConfig } from '../config';
import { eventToOTLP } from '../otlp';
import { Scope } from '../scope';
import type { BrowserEvent } from '../types';

const config = resolveConfig({ apiKey: 'test', serviceName: 'app', endpoint: 'http://127.0.0.1:9', enableAnalytics: false } as Parameters<typeof resolveConfig>[0]);
const event = { type: 'Error', message: 'm', level: 'error', timestamp: 0 } as BrowserEvent;
const circular: Record<string, unknown> = { id: 1n };
circular.self = circular;

const attributes = (scope: Scope): Record<string, string | undefined> => {
  const span = eventToOTLP(event, scope, config).resourceSpans[0].scopeSpans[0].spans[0];
  return Object.fromEntries((span.attributes ?? []).map((a) => [a.key, a.value.stringValue]));
};

describe('customer values in an error event', () => {
  it('keeps the event when an extra value is circular or a BigInt', () => {
    const scope = new Scope();
    scope.setExtra('bad', circular);
    scope.setExtra('good', { a: [1, 'x'] });
    scope.setExtra('none', undefined);
    const result = attributes(scope);
    expect(result['extra.bad']).toBe('{"id":"1n","self":"[Circular]"}');
    expect(result['extra.good']).toBe('{"a":[1,"x"]}');
    expect('extra.none' in result).toBe(false);
  });

  it('keeps valid JSON when breadcrumb data is circular', () => {
    const scope = new Scope();
    scope.addBreadcrumb({ type: 'a', category: 'a', message: 'bad', level: 'info', data: circular });
    scope.addBreadcrumb({ type: 'a', category: 'a', message: 'good', level: 'info', data: { n: 1 } });
    const crumbs = JSON.parse(attributes(scope)['tracekit.breadcrumbs']!);
    expect(crumbs[0]).toMatchObject({ message: 'bad', data: { value: '{"id":"1n","self":"[Circular]"}' } });
    expect(crumbs[1]).toMatchObject({ message: 'good', data: { n: 1 } });
  });

  it('does not throw from captureException, and the next capture works', () => {
    const client = new BrowserClient(config);
    expect(client.captureException(new Error('first'), { circular })).not.toBe('');
    expect(client.captureException(new Error('second'))).not.toBe('');
  });
});
