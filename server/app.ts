import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer, IncomingMessage, ServerResponse } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { ZodError } from 'zod';
import { DocumentConflictError, DocumentStore, HistoryChangedError } from './document-store';

const MAX_BODY_BYTES = 10 * 1024 * 1024;
const contentTypes: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

export function createApp(store: DocumentStore, staticDirectory: string) {
  const root = resolve(staticDirectory);
  return createServer((request, response) => {
    void handle(request, response).catch((error: unknown) => {
      if (response.headersSent) {
        response.destroy();
        return;
      }
      if (error instanceof DocumentConflictError) json(response, 412, { error: error.message });
      else if (error instanceof HistoryChangedError) json(response, 422, { error: error.message });
      else if (error instanceof ZodError)
        json(response, 422, {
          error: 'The document has invalid data.',
          issues: error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
        });
      else if (error instanceof RequestError)
        json(response, error.status, { error: error.message });
      else if (error instanceof SyntaxError || error instanceof URIError)
        json(response, 400, { error: 'Invalid request.' });
      else {
        console.error('MacroMark request failed:', error);
        json(response, 500, {
          error: 'The server could not save or read your data. Your local copy is retained.',
        });
      }
    });
  });

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', 'http://localhost');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'same-origin');
    if (url.pathname === '/api/document') {
      response.setHeader('Cache-Control', 'no-store');
      if (request.method === 'GET') {
        const stored = await store.read();
        response.setHeader('ETag', stored.revision);
        json(response, 200, stored.document);
      } else if (request.method === 'PUT') {
        assertSameOrigin(request);
        if (request.headers['content-type']?.split(';')[0] !== 'application/json')
          throw new RequestError(415, 'Send a JSON document.');
        const revision = request.headers['if-match'];
        if (typeof revision !== 'string' || revision === '*')
          throw new RequestError(428, 'A document revision is required.');
        const stored = await store.write(
          await readJson(request),
          revision,
          request.headers['x-macromark-restore'] === 'true',
        );
        response.setHeader('ETag', stored.revision);
        json(response, 200, { saved: true });
      } else {
        response.setHeader('Allow', 'GET, PUT');
        json(response, 405, { error: 'Method not allowed.' });
      }
      return;
    }
    if (url.pathname.startsWith('/api/')) {
      json(response, 404, { error: 'Not found.' });
      return;
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405).end();
      return;
    }
    if (url.pathname === '/deployment.json') {
      response.setHeader('Cache-Control', 'no-store');
      json(response, 200, { storage: 'server' });
      return;
    }
    const path = resolve(
      root,
      `.${decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname)}`,
    );
    if (!path.startsWith(`${root}${sep}`)) throw new RequestError(404, 'Not found.');
    let file;
    try {
      file = await stat(path);
    } catch {
      throw new RequestError(404, 'Not found.');
    }
    if (!file.isFile()) throw new RequestError(404, 'Not found.');
    response.setHeader('Content-Type', contentTypes[extname(path)] ?? 'application/octet-stream');
    response.setHeader('Cache-Control', 'no-cache');
    response.setHeader('Content-Length', file.size);
    response.writeHead(200);
    if (request.method === 'HEAD') response.end();
    else
      createReadStream(path)
        .on('error', () => response.destroy())
        .pipe(response);
  }
}

function json(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(value));
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_BODY_BYTES) throw new RequestError(413, 'The backup exceeds the 10 MB limit.');
    chunks.push(buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function assertSameOrigin(request: IncomingMessage): void {
  if (request.headers['sec-fetch-site'] === 'cross-site')
    throw new RequestError(403, 'Use MacroMark from its own address.');
  const origin = request.headers.origin;
  if (origin !== undefined && new URL(origin).host !== request.headers.host)
    throw new RequestError(403, 'Use MacroMark from its own address.');
}

class RequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
