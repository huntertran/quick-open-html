import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FileAccess, normalizeExtensions } from '../../src/server/access';
import { FIRST_PORT, LAST_PORT, parseRange, PreviewServer } from '../../src/server/previewServer';

interface Reply { status: number; headers: http.IncomingHttpHeaders; body: string }

/** `http.request` sends the path as it is; `fetch` would resolve `..` first. */
function get(port: number, urlPath: string, options: http.RequestOptions = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    http.request({ host: '127.0.0.1', port, path: urlPath, agent: false, ...options }, (response) => {
      let body = '';
      response.setEncoding('utf8').on('data', (d: string) => (body += d));
      response.on('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body }));
    }).on('error', reject).end();
  });
}

describe('PreviewServer', () => {
  const key = 'k';
  let base: string;
  let server: PreviewServer;
  let extra: Set<string>;
  let served: string[];
  let connections: number;
  const status = async (p: string, options?: http.RequestOptions) => (await get(server.port, p, options)).status;

  beforeEach(async () => {
    base = await mkdtemp(path.join(tmpdir(), 'quick-open-html-'));
    const files: Record<string, string> = {
      'ws/site/index.html': '<link href="../shared/a.css"><h1>é</h1>',
      'ws/site/app.js': 'x',
      'ws/site/movie.mp4': '0123456789',
      'ws/site/data.json': '{}',
      'ws/site/.env': 'S=1',
      'ws/site/.git/x.js': 'x',
      'ws/site/server.py': 'x',
      'ws/shared/a.css': '@import "b.css";',
      'ws/shared/b.css': 'b',
      'ws/shared/c.css': 'c',
      'outside.css': 'x',
    };
    for (const [name, content] of Object.entries(files)) {
      await mkdir(path.dirname(path.join(base, name)), { recursive: true });
      await writeFile(path.join(base, name), content);
    }
    await symlink(path.join(base, 'outside.css'), path.join(base, 'ws/site/link.css'));
    await symlink(path.join(base, 'ws/site/.git'), path.join(base, 'ws/site/git'));
    extra = new Set();
    served = [];
    connections = 0;
    server = await PreviewServer.start(() => undefined);
    server.add({
      key,
      access: await FileAccess.create(path.join(base, 'ws/site/index.html'), path.join(base, 'ws'), () => extra),
      onConnect: () => connections++,
      onDisconnect: () => connections--,
      onServed: (f) => served.push(path.basename(f)),
    });
  });
  afterEach(async () => {
    await server.stop();
    await rm(base, { recursive: true });
  });

  it('listens in the announced range and serves the page with the reload script at the end', async () => {
    assert.ok(server.port >= FIRST_PORT && server.port <= LAST_PORT);
    const reply = await get(server.port, `/${key}/site/index.html`);
    assert.equal(reply.status, 200);
    assert.equal(reply.headers['content-type'], 'text/html; charset=utf-8');
    assert.ok(reply.body.startsWith('<link href="../shared/a.css"><h1>é</h1>'));
    assert.match(reply.body, /<script src="http:\/\/127\.0\.0\.1:\d+\/k\/~reload\.js"><\/script>\n$/);
    assert.deepEqual(served, ['index.html']);
  });

  it('serves web files next to the page but no data, source or hidden files', async () => {
    assert.equal(await status(`/${key}/site/app.js`), 200);
    for (const name of ['data.json', 'server.py', '.env', '.git/x.js', 'git/x.js', 'link.css', 'missing.js', '']) {
      assert.equal(await status(`/${key}/site/${name}`), 404, name);
    }
    extra = normalizeExtensions(['json']);
    assert.equal(await status(`/${key}/site/data.json`), 200);
  });

  it('serves files outside the page folder only after something names them', async () => {
    assert.equal(await status(`/${key}/shared/a.css`), 404);
    await get(server.port, `/${key}/site/index.html`);
    assert.equal(await status(`/${key}/shared/b.css`), 404);
    assert.equal(await status(`/${key}/shared/a.css`), 200);
    assert.equal(await status(`/${key}/shared/b.css`), 200);
    assert.equal(await status(`/${key}/shared/c.css`), 404);
  });

  it('refuses path tricks, wrong keys, foreign hosts and writes', async () => {
    for (const p of ['/', '/k', '/x/site/index.html', '/k/../outside.css', '/k/%2e%2e/outside.css', '/k/site%2findex.html', '/k/site/..%5cindex.html', '/k/%00', '/k/%zz', '/k//site/index.html']) {
      assert.equal(await status(p), 404, p);
    }
    assert.equal(await status(`/${key}/site/index.html`, { headers: { Host: 'evil.example:80' } }), 403);
    assert.equal(await status(`/${key}/site/index.html`, { method: 'POST' }), 405);
  });

  it('answers ranges', async () => {
    const reply = await get(server.port, `/${key}/site/movie.mp4`, { headers: { Range: 'bytes=2-4' } });
    assert.deepEqual([reply.status, reply.body, reply.headers['content-range']], [206, '234', 'bytes 2-4/10']);
    assert.deepEqual(parseRange('bytes=-3', 10), { start: 7, end: 9 });
    assert.equal(parseRange('bytes=10-', 10), 'invalid');
    assert.equal(parseRange('bytes=0-1,3-4', 10), undefined);
  });

  it('tells connected pages to reload and frees the port on stop', async () => {
    const port = server.port;
    let text = '';
    const closed = new Promise<void>((resolve, reject) => {
      http.get({ host: '127.0.0.1', port, path: `/${key}/~events`, agent: false }, (response) => {
        response.setEncoding('utf8').on('data', (d: string) => {
          text += d;
          if (text.includes('event: reload')) {
            assert.equal(connections, 1);
            server.remove(key);
          } else {
            server.reload(key);
          }
        });
        response.on('end', resolve);
      }).on('error', reject);
    });
    await closed;
    await server.stop();
    await assert.rejects(get(port, '/'), /ECONNREFUSED/);
    assert.equal(connections, 0);
    server = await PreviewServer.start(() => undefined);
  });
});
