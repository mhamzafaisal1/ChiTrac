import { loadDefaultConfiguration, readStartupMode } from './setup-api';

function reply(status: number, body: unknown): Promise<Response> {
  return Promise.resolve({
    status,
    ok: status >= 200 && status < 300,
    json: () => body instanceof Error ? Promise.reject(body) : Promise.resolve(body)
  } as Response);
}

describe('setup API', () => {
  let fetchSpy: jasmine.Spy;

  beforeEach(() => {
    fetchSpy = spyOn(window, 'fetch');
  });

  it('treats the normal-mode 404 marker as the normal application', async () => {
    fetchSpy.and.returnValue(reply(404, { code: 'INIT_MODE_UNAVAILABLE' }));
    await expectAsync(readStartupMode()).toBeResolvedTo('normal');
    expect(fetchSpy.calls.mostRecent().args[0]).toBe('/api/init/status');
  });

  it('reports each setup state the server returns', async () => {
    for (const state of ['setup', 'seeding', 'restarting'] as const) {
      fetchSpy.and.returnValue(reply(200, { state }));
      await expectAsync(readStartupMode()).toBeResolvedTo(state);
    }
  });

  it('does not guess a mode from unexpected answers', async () => {
    for (const [status, body] of [
      [404, { error: 'Not found' }],
      [503, { error: 'ChiTrac configuration needs setup.' }],
      [200, { state: 'something-else' }],
      [200, new SyntaxError('Unexpected token <')]
    ] as const) {
      fetchSpy.and.returnValue(reply(status, body));
      await expectAsync(readStartupMode()).toBeRejected();
    }
  });

  it('posts JSON to load defaults and maps the server answers', async () => {
    fetchSpy.and.returnValue(reply(202, { state: 'restarting' }));
    await expectAsync(loadDefaultConfiguration()).toBeResolvedTo('restarting');
    const [url, options] = fetchSpy.calls.mostRecent().args as [string, RequestInit];
    expect(url).toBe('/api/init/defaults');
    expect(options.method).toBe('POST');
    expect((options.headers as Record<string, string>)['Content-Type']).toBe('application/json');

    fetchSpy.and.returnValue(reply(409, { state: 'seeding' }));
    await expectAsync(loadDefaultConfiguration()).toBeResolvedTo('seeding');

    fetchSpy.and.returnValue(reply(500, { error: 'Could not finish loading defaults.' }));
    await expectAsync(loadDefaultConfiguration()).toBeRejectedWithError('Could not finish loading defaults.');
  });
});
