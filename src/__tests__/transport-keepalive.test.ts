import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveConfig } from '../config';
import { BrowserTransport } from '../transport';
import type { OTLPPayload } from '../types';

const payload = (name: string) => ({ resourceSpans: [], name }) as unknown as OTLPPayload;
const ok = () => new Response('{}', { status: 200 });

describe('error transport and the keepalive limit of the browser', () => {
  let transport: BrowserTransport;
  const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    transport = new BrowserTransport(resolveConfig({ apiKey: 'key', endpoint: 'https://example.test' }));
    transport.setupUnloadHandlers();
  });

  afterEach(() => {
    transport.destroy();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('sends the event one time when the browser accepts keepalive', async () => {
    fetchMock.mockImplementation(async () => ok());
    expect(await transport.send(payload('one'))).toBe(true);
    expect(fetchMock.mock.calls.map(([, init]) => init.keepalive)).toEqual([true]);
  });

  it('sends the event immediately without keepalive when the browser refuses keepalive', async () => {
    fetchMock.mockImplementation(async (_url, init) => {
      if (init.keepalive) throw new TypeError('Failed to fetch');
      return ok();
    });
    expect(await transport.send(payload('two'))).toBe(true);
    expect(fetchMock.mock.calls.map(([, init]) => init.keepalive)).toEqual([true, false]);
    expect(fetchMock.mock.calls[1][1].body).toBe(fetchMock.mock.calls[0][1].body);
  });

  it('keeps the event for the next connection when the network fails', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    await transport.send(payload('three'));
    fetchMock.mockReset().mockImplementation(async () => ok());
    window.dispatchEvent(new Event('online'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1].body).toContain('three');
  });

  it('keeps an event that sendBeacon refuses', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    await transport.send(payload('four'));
    const beacon = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
    Object.defineProperty(navigator, 'sendBeacon', { value: beacon, configurable: true });
    for (let i = 0; i < 3; i++) window.dispatchEvent(new Event('pagehide'));
    expect(beacon).toHaveBeenCalledTimes(2);
  });
});
