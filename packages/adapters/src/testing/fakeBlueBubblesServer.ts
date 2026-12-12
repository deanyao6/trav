/**
 * A fake BlueBubbles server on a real 127.0.0.1 socket (T-229), for tests of
 * the live wire path: Trav's live transport and downloader talk to it over
 * HTTP exactly as they would to the server on the relay Mac.
 *
 * - `POST /api/v1/message/{text,attachment,react}`: decoded the way the
 *   server's router would (JSON, or multipart via undici's own parser) and
 *   answered by the mock relay's mirror of the REST API (`createMockRelay`).
 * - `GET /api/v1/attachment/<guid>/download`: the bytes registered with
 *   `attachment(guid, …)`; a `width` query serves the `resized` bytes when
 *   given (the server's resize), a `location` answers 302 instead.
 * - `GET /api/v1/server/info`: a canned reply.
 *
 * Every request must carry exactly one `?password=`. Binds 127.0.0.1 only,
 * port 0. Nothing here reaches beyond the loopback interface.
 */
import type { IncomingMessage, Server } from 'node:http';
import { createServer } from 'node:http';
import { BLUEBUBBLES_MOCK_SERVER_URL } from '../channel/relay/vendors/bluebubbles.js';
import type { RelayHttpRequest } from '../channel/relay/types.js';
import type { MockRelay } from '../mock/relay/index.js';

export interface FakeAttachment {
  readonly bytes: Uint8Array;
  readonly contentType?: string;
  /** Served instead when the request asks for a `width`. */
  readonly resized?: Uint8Array;
  /** Answer `302 Location: <location>` instead of the bytes. */
  readonly location?: string;
  /** Answer with this status (and no bytes). */
  readonly status?: number;
  /**
   * Not ready yet: the first `times` downloads answer `status` (default 404),
   * as a real server can while Messages finishes a transfer.
   */
  readonly notReady?: { readonly times: number; readonly status?: number };
  /** Answer 400 to a request that asks for a `width` (a server without resizing). */
  readonly refusesWidth?: boolean;
}

export interface FakeBlueBubblesHit {
  readonly method: string;
  readonly path: string;
  /** Query parameter names (values are never kept: one of them is the password). */
  readonly params: readonly string[];
  readonly passwordOk: boolean;
  readonly contentType: string;
}

export interface FakeBlueBubblesServer {
  readonly origin: string;
  readonly server: Server;
  attachment(guid: string, file: FakeAttachment): void;
  hits(): readonly FakeBlueBubblesHit[];
  close(): Promise<void>;
}

export interface FakeBlueBubblesServerOptions {
  readonly password: string;
  /** The mirror that answers sends; its `serverUrl` (default the mock origin) is what requests are rewritten to. */
  readonly mock?: MockRelay;
  readonly mockServerUrl?: string;
  readonly serverInfo?: unknown;
}

function readAll(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

export async function startFakeBlueBubblesServer(
  options: FakeBlueBubblesServerOptions,
): Promise<FakeBlueBubblesServer> {
  const files = new Map<string, FakeAttachment>();
  const downloads = new Map<string, number>();
  const hits: FakeBlueBubblesHit[] = [];
  const mockOrigin = new URL(options.mockServerUrl ?? BLUEBUBBLES_MOCK_SERVER_URL).origin;
  const server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const passwords = url.searchParams.getAll('password');
      const passwordOk = passwords.length === 1 && passwords[0] === options.password;
      const contentType = req.headers['content-type'] ?? '';
      hits.push({
        method: req.method ?? '',
        path: url.pathname,
        params: [...url.searchParams.keys()],
        passwordOk,
        contentType,
      });
      const json = (status: number, body: unknown): void => {
        res.statusCode = status;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(body));
      };
      if (!passwordOk) return json(401, { status: 401, message: 'Unauthorized' });
      const download = /^\/api\/v1\/attachment\/([^/]+)\/download$/.exec(url.pathname);
      if (req.method === 'GET' && download) {
        const guid = decodeURIComponent(download[1]!);
        const file = files.get(guid);
        if (!file) return json(404, { status: 404, message: 'Attachment does not exist' });
        const tries = (downloads.get(guid) ?? 0) + 1;
        downloads.set(guid, tries);
        if (file.notReady !== undefined && tries <= file.notReady.times) {
          const status = file.notReady.status ?? 404;
          return json(status, { status, message: 'Attachment does not exist' });
        }
        if (file.refusesWidth === true && url.searchParams.has('width')) {
          return json(400, { status: 400, message: 'Bad request' });
        }
        if (file.location !== undefined) {
          res.statusCode = 302;
          res.setHeader('location', file.location);
          return res.end();
        }
        if (file.status !== undefined) return json(file.status, { status: file.status });
        const bytes =
          url.searchParams.has('width') && file.resized !== undefined ? file.resized : file.bytes;
        res.statusCode = 200;
        res.setHeader('content-type', file.contentType ?? 'image/jpeg');
        return res.end(Buffer.from(bytes));
      }
      if (req.method === 'GET' && url.pathname === '/api/v1/server/info') {
        return json(200, {
          status: 200,
          message: 'Successfully fetched server info',
          data: options.serverInfo ?? { server_version: '1.9.9', private_api: false },
        });
      }
      if (req.method !== 'POST' || options.mock === undefined) {
        return json(404, { status: 404, message: 'unknown endpoint' });
      }
      const raw = await readAll(req);
      const forwardUrl = `${mockOrigin}${url.pathname}${url.search}`;
      let request: RelayHttpRequest;
      if (contentType.startsWith('multipart/form-data')) {
        const form = await new Request('http://127.0.0.1/', {
          method: 'POST',
          headers: { 'content-type': contentType },
          body: new Uint8Array(raw),
        }).formData();
        const fields: Record<string, string> = {};
        const uploads: { field: string; fileName: string; mimeType: string; base64: string }[] = [];
        for (const [k, v] of form.entries()) {
          if (typeof v === 'string') fields[k] = v;
          else
            uploads.push({
              field: k,
              fileName: v.name,
              mimeType: v.type,
              base64: Buffer.from(await v.arrayBuffer()).toString('base64'),
            });
        }
        request = {
          method: 'POST',
          url: forwardUrl,
          headers: {},
          form: { fields, files: uploads },
        };
      } else {
        let body: unknown;
        try {
          body = JSON.parse(raw.toString('utf8'));
        } catch {
          return json(400, { status: 400, message: 'bad json' });
        }
        request = {
          method: 'POST',
          url: forwardUrl,
          headers: { 'content-type': contentType },
          body,
        };
      }
      const out = await options.mock.transport(request);
      res.statusCode = out.status;
      for (const [k, v] of Object.entries(out.headers ?? {})) res.setHeader(k, v);
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(out.body ?? null));
    })().catch(() => {
      res.statusCode = 500;
      res.end();
    });
  });
  const port = await new Promise<number>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve(typeof addr === 'object' && addr !== null ? addr.port : 0);
    });
  });
  return {
    origin: `http://127.0.0.1:${String(port)}`,
    server,
    attachment: (guid, file) => {
      files.set(guid, file);
    },
    hits: () => [...hits],
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
