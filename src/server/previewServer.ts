import { isUtf8 } from 'node:buffer';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { mimeType, type FileAccess } from './access';
import { findReferences, hasReferences } from './references';

export const HOST = '127.0.0.1';
/** Same range as `remote.portsAttributes` in package.json, which keeps VS Code from announcing the port. */
export const FIRST_PORT = 47610;
export const LAST_PORT = 47699;

const EVENTS = '~events';
const RELOAD_SCRIPT = '~reload.js';
const RELOAD_SOURCE = `(() => {
  const events = new EventSource(new URL('${EVENTS}', document.currentScript.src));
  events.addEventListener('reload', () => location.reload());
})();
`;

export interface Preview {
  /** Unguessable first path segment of all URLs of this preview. */
  readonly key: string;
  readonly access: FileAccess;
  onConnect(): void;
  onDisconnect(): void;
  /** Called for each local file the page loaded, so that it can be watched. */
  onServed(file: string): void;
}

export class PreviewServer {
  private readonly previews = new Map<string, Preview>();
  private readonly clients = new Map<string, Set<http.ServerResponse>>();
  private readonly server = http.createServer((request, response) => {
    this.handle(request, response).catch((error: unknown) => {
      this.log(`error: ${String(error)}`);
      if (response.headersSent) {
        response.destroy();
      } else {
        this.refuse(response, 500);
      }
    });
  });

  private constructor(private readonly log: (message: string) => void) {}

  static async start(log: (message: string) => void): Promise<PreviewServer> {
    const count = LAST_PORT - FIRST_PORT + 1;
    const offset = Math.floor(Math.random() * count);
    // Port 0 (any free port) is the last resort when the whole range is taken.
    const ports = [...Array.from({ length: count }, (_, i) => FIRST_PORT + ((offset + i) % count)), 0];
    for (const port of ports) {
      const instance = new PreviewServer(log);
      if (await instance.listen(port)) {
        return instance;
      }
    }
    throw new Error('No free port for the preview server.');
  }

  private listen(port: number): Promise<boolean> {
    return new Promise((resolve, reject) => {
      const onError = (error: NodeJS.ErrnoException) =>
        error.code === 'EADDRINUSE' || error.code === 'EACCES' ? resolve(false) : reject(error);
      this.server.once('error', onError);
      this.server.listen(port, HOST, () => {
        this.server.off('error', onError);
        this.server.on('error', (error) => this.log(`server error: ${String(error)}`));
        resolve(true);
      });
    });
  }

  get port(): number {
    return (this.server.address() as AddressInfo).port;
  }

  add(preview: Preview): void {
    this.previews.set(preview.key, preview);
  }

  remove(key: string): void {
    this.previews.delete(key);
    for (const client of this.clients.get(key) ?? []) {
      client.end();
    }
  }

  reload(key: string): void {
    for (const client of this.clients.get(key) ?? []) {
      client.write('event: reload\ndata:\n\n');
    }
  }

  stop(): Promise<void> {
    return new Promise((resolve) => {
      this.server.close(() => resolve());
      this.server.closeAllConnections();
    });
  }

  private refuse(response: http.ServerResponse, status: number): void {
    response.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    response.end(http.STATUS_CODES[status]);
  }

  private async handle(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
    // A foreign site can point its own host name at 127.0.0.1 (DNS rebinding), but it cannot fake this header.
    const host = request.headers.host ?? '';
    if (!/^(?:127\.0\.0\.1|localhost)(?::\d+)?$/i.test(host)) {
      return this.refuse(response, 403);
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return this.refuse(response, 405);
    }
    const match = /^\/([^/?#]+)\/([^?#]*)/.exec(request.url ?? '');
    const preview = match && this.previews.get(match[1]);
    if (!match || !preview) {
      return this.refuse(response, 404);
    }
    const rawPath = match[2];
    if (rawPath === EVENTS) {
      return this.connect(preview, response);
    }
    if (rawPath === RELOAD_SCRIPT) {
      response.writeHead(200, this.headers('text/javascript; charset=utf-8'));
      response.end(RELOAD_SOURCE);
      return;
    }

    const access = await preview.access.resolve(rawPath);
    if (!access.ok) {
      this.log(`refused ${rawPath}: ${access.reason}`);
      return this.refuse(response, 404);
    }
    await this.sendFile(preview, access.file, host, request, response);
  }

  private headers(contentType: string): http.OutgoingHttpHeaders {
    return {
      'Content-Type': contentType,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin',
    };
  }

  private connect(preview: Preview, response: http.ServerResponse): void {
    response.writeHead(200, this.headers('text/event-stream'));
    response.write('retry: 1000\n\n');
    const clients = this.clients.get(preview.key) ?? new Set();
    this.clients.set(preview.key, clients.add(response));
    preview.onConnect();
    response.on('close', () => {
      clients.delete(response);
      if (clients.size === 0) {
        this.clients.delete(preview.key);
      }
      preview.onDisconnect();
    });
  }

  private async sendFile(
    preview: Preview,
    file: string,
    host: string,
    request: http.IncomingMessage,
    response: http.ServerResponse,
  ): Promise<void> {
    const info = await stat(file);
    if (!info.isFile()) {
      return this.refuse(response, 404);
    }
    preview.onServed(file);
    let type = mimeType(file);

    if (hasReferences(file)) {
      let body: Buffer = await readFile(file);
      for (const reference of findReferences(file, body.toString('utf8'))) {
        preview.access.addReference(reference);
      }
      if (type === 'text/html') {
        // Other encodings are left to the <meta charset> of the page.
        if (isUtf8(body)) {
          type += '; charset=utf-8';
        }
        // At the end, so that line numbers in the developer tools stay right. UTF-16 pages would show it as text.
        if (!body.includes(0)) {
          body = Buffer.concat([body, Buffer.from(`\n<script src="http://${host}/${preview.key}/${RELOAD_SCRIPT}"></script>\n`)]);
        }
      }
      response.writeHead(200, { ...this.headers(type), 'Content-Length': body.length });
      response.end(request.method === 'HEAD' ? undefined : body);
      return;
    }

    const headers = { ...this.headers(type), 'Accept-Ranges': 'bytes' };
    const range = parseRange(request.headers.range, info.size);
    if (range === 'invalid') {
      response.writeHead(416, { 'Content-Range': `bytes */${info.size}` });
      response.end();
      return;
    }
    const { start, end } = range ?? { start: 0, end: info.size - 1 };
    response.writeHead(range ? 206 : 200, {
      ...headers,
      'Content-Length': end - start + 1,
      ...(range ? { 'Content-Range': `bytes ${start}-${end}/${info.size}` } : {}),
    });
    if (request.method === 'HEAD' || info.size === 0) {
      response.end();
      return;
    }
    const stream = createReadStream(file, { start, end });
    stream.on('error', (error) => {
      this.log(`cannot read ${path.basename(file)}: ${error.message}`);
      response.destroy();
    });
    response.on('close', () => stream.destroy());
    stream.pipe(response);
  }
}

/** Single ranges only, which is what browsers send to seek in audio and video. */
export function parseRange(header: string | undefined, size: number): { start: number; end: number } | 'invalid' | undefined {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header ?? '');
  if (!match || (!match[1] && !match[2])) {
    return undefined;
  }
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  return start > end || start >= size ? 'invalid' : { start, end };
}
