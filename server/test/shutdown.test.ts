import { EventEmitter, once } from 'node:events';
import { createServer, get } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { exitOnSignals } from '../src/shutdown';

describe('exitOnSignals', () => {
  afterEach(() => vi.useRealTimers());

  async function start(handler: (req: IncomingMessage, res: ServerResponse) => void) {
    const server = createServer(handler).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const proc = Object.assign(new EventEmitter(), { exit: vi.fn() });
    exitOnSignals(server, proc as unknown as NodeJS.Process);
    return { server, proc, port: (server.address() as AddressInfo).port };
  }

  it.each(['SIGTERM', 'SIGINT'])('lets a running request finish on %s, then exits', async (signal) => {
    let finish = () => {};
    const { proc, port } = await start((_req, res) => {
      finish = () => res.end('done');
      proc.emit(signal);
    });
    const [res] = (await once(get({ port, host: '127.0.0.1' }).on('socket', () => {
      setTimeout(() => {
        expect(proc.exit).not.toHaveBeenCalled();
        finish();
      }, 50);
    }), 'response')) as [IncomingMessage];
    expect(res.statusCode).toBe(200);
    res.resume();
    await vi.waitFor(() => expect(proc.exit).toHaveBeenCalledWith(0));
  });

  it('does not wait for a request that never ends', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    const { proc, port } = await start(() => proc.emit('SIGTERM'));
    const request = get({ port, host: '127.0.0.1' });
    const failed = once(request, 'error').catch((err: unknown) => err);
    await once(proc, 'SIGTERM');
    await vi.advanceTimersByTimeAsync(5_000);
    await failed;
    vi.useRealTimers();
    await vi.waitFor(() => expect(proc.exit).toHaveBeenCalledWith(0));
  });
});
