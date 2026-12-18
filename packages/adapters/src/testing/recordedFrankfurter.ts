/**
 * T-261 test seam: a `fetch` for the live FX adapter that replays the
 * recorded Frankfurter answers in `fixtures/fx/frankfurter/recorded.json` and
 * never touches the network. A request it has no recording for answers 599
 * (so the adapter sees a failed fetch), and every request is counted, so a
 * test can prove the cache asked once. `fail()` makes every later request
 * throw, like a network that is down.
 */
import type { FxFetch } from '../fx/frankfurter.js';
import { loadFixture } from '../mock/fixtures.js';

interface Recorded {
  readonly name: string;
  readonly path: string;
  readonly status: number;
  readonly body: string;
}

export interface RecordedFrankfurter {
  readonly fetch: FxFetch;
  /** Every URL asked, in order. */
  readonly requests: () => readonly string[];
  /** From now on every request throws (a network that is down). */
  readonly fail: (down?: boolean) => void;
}

export function recordedFrankfurterResponses(): readonly Recorded[] {
  const raw = loadFixture(['fx', 'frankfurter'], 'recorded') as { responses: Recorded[] };
  return raw.responses;
}

export function createRecordedFrankfurter(
  extra: readonly { readonly path: string; readonly status: number; readonly body: string }[] = [],
): RecordedFrankfurter {
  const byPath = new Map<string, { status: number; body: string }>();
  for (const r of recordedFrankfurterResponses()) byPath.set(r.path, r);
  for (const r of extra) byPath.set(r.path, r);
  const asked: string[] = [];
  let down = false;
  const fetch: FxFetch = (url) => {
    asked.push(url);
    if (down) return Promise.reject(new Error('network down (recorded fake)'));
    const u = new URL(url);
    const hit =
      u.host === 'api.frankfurter.dev' ? byPath.get(`${u.pathname}${u.search}`) : undefined;
    const status = hit?.status ?? 599;
    const body = hit?.body ?? '';
    return Promise.resolve({
      ok: status >= 200 && status < 300,
      status,
      text: () => Promise.resolve(body),
    });
  };
  return {
    fetch,
    requests: () => [...asked],
    fail: (d = true) => {
      down = d;
    },
  };
}
