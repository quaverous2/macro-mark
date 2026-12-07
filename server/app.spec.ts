import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { DocumentStore } from './document-store';

const empty = { schemaVersion: 1, foods: [], history: [] };

describe('optional server HTTP contract', () => {
  let directory: string;
  let app: ReturnType<typeof createApp>;
  let base: string;
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'macro-mark-http-'));
    await writeFile(join(directory, 'index.html'), '<title>MacroMark</title>');
    await writeFile(join(directory, 'deployment.json'), '{"storage":"local"}');
    const store = new DocumentStore(join(directory, 'private-data', 'macro-mark.json'));
    await store.initialize();
    app = createApp(store, directory);
    await new Promise<void>((resolve) => app.listen(0, '127.0.0.1', resolve));
    const address = app.address();
    if (!address || typeof address === 'string') throw new Error('Expected server address.');
    base = `http://127.0.0.1:${address.port}`;
  });
  afterEach(async () => {
    await new Promise<void>((resolve, reject) => {
      app.close((error) => (error ? reject(error) : resolve()));
      app.closeAllConnections();
    });
    await rm(directory, { recursive: true, force: true });
  });

  it('serves the application and announces hosted storage without changing the static build', async () => {
    expect(await (await fetch(base)).text()).toContain('MacroMark');
    expect(await (await fetch(`${base}/deployment.json`)).json()).toEqual({ storage: 'server' });
  });

  it('requires revisions and rejects outdated writes', async () => {
    const response = await fetch(`${base}/api/document`);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const revision = response.headers.get('etag')!;
    expect(await response.json()).toEqual(empty);
    const put = (headers: Record<string, string>, document: unknown = empty) =>
      fetch(`${base}/api/document`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(document),
      });
    expect((await put({})).status).toBe(428);
    expect((await put({ 'If-Match': '"outdated"' })).status).toBe(412);
    expect((await put({ 'If-Match': revision }, { schemaVersion: 99 })).status).toBe(422);
    expect((await put({ 'If-Match': revision })).status).toBe(200);
  });

  it('does not allow cross-site writes or unknown API methods', async () => {
    const response = await fetch(`${base}/api/document`);
    const put = await fetch(`${base}/api/document`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'If-Match': response.headers.get('etag')!,
        Origin: 'https://some-other-site.example',
      },
      body: JSON.stringify(empty),
    });
    expect(put.status).toBe(403);
    expect((await fetch(`${base}/api/document`, { method: 'DELETE' })).status).toBe(405);
    expect((await fetch(`${base}/api/missing`)).status).toBe(404);
  });
});
