/**
 * T-228 r2: how the live client treats an API refusal. Exercised through the
 * real `@anthropic-ai/sdk` with an injected `fetch` (no socket, retries off),
 * so the error objects are the SDK's own (`APIError.generate`).
 *
 * - billing (`billing_error`, HTTP 402, or a 400 naming the Console spend
 *   limit / credit balance) → `budget_exhausted`, the same honest budget-out
 *   behaviour as Trav's own guard;
 * - transient (429, 5xx, 529 overloaded, no response) → `model_unavailable`,
 *   which the turn boundary answers with "try again";
 * - a refused key or model id (401, 403, 404) → `model_misconfigured`
 *   (T-228 r3), with status and kind only in `details`;
 * - anything else (a plain 400) → `invariant_violation`.
 * No message, body or key ends up in the error.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TravError } from '@trav/core';
import { describe, expect, it } from 'vitest';
import { testClock } from '../context/testkit.js';
import type { CompletionRequest } from './client.js';
import { createModelClient, readModelEnv } from './client.js';
import { classifyApiFailure, createSdkTransport } from './live.js';

const KEY = 'sk-test-NOT-A-REAL-KEY-live-errors-0001';
const clock = testClock('2026-12-13T10:00:00+00:00');

const req: CompletionRequest = {
  model: 'main',
  systemPromptId: 'group_chat_v1',
  system: 'you are trav',
  messages: [{ role: 'user', content: 'hi' }],
  tools: [],
};

function errorFetch(status: number, type: string | undefined, message: string): typeof fetch {
  return (() =>
    Promise.resolve(
      new Response(
        JSON.stringify(
          type === undefined
            ? { message }
            : { type: 'error', error: { type, message }, request_id: 'req_1' },
        ),
        { status, headers: { 'content-type': 'application/json', 'request-id': 'req_1' } },
      ),
    )) as unknown as typeof fetch;
}

async function failureOf(fetchImpl: typeof fetch): Promise<TravError> {
  const client = createModelClient({
    env: readModelEnv({
      TRAV_ANTHROPIC_API_KEY: KEY,
      TRAV_LIVE_BUDGET_USD: '45',
      TRAV_STATE_DIR: mkdtempSync(join(tmpdir(), 'trav-live-errors-')),
    }),
    clock,
    transport: createSdkTransport({ apiKey: KEY, fetch: fetchImpl, maxRetries: 0 }),
  });
  const e = await client.complete(req).catch((x: unknown) => x);
  expect(e).toBeInstanceOf(TravError);
  const err = e as TravError;
  expect(err.message).not.toContain(KEY);
  expect(JSON.stringify(err)).not.toContain(KEY);
  return err;
}

describe('T-228 r2: API refusals through the real SDK', () => {
  it('billing_error, HTTP 402 and a 400 naming the spend limit or credit balance are budget_exhausted', async () => {
    const cases: [number, string | undefined, string][] = [
      [402, 'billing_error', 'There is an issue with your billing.'],
      [400, 'billing_error', 'billing problem'],
      [402, undefined, 'payment required'],
      [
        400,
        'invalid_request_error',
        'You have reached your specified workspace API usage limits. You will regain access on 2027-01-01 at 00:00 UTC.',
      ],
      [
        400,
        'invalid_request_error',
        'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.',
      ],
    ];
    for (const [status, type, message] of cases) {
      const err = await failureOf(errorFetch(status, type, message));
      expect(err.code, `${String(status)} ${String(type)}`).toBe('budget_exhausted');
      // The API's own text is never carried in the error.
      expect(err.message).not.toContain(message);
      expect(err.message).toContain(String(status));
    }
  });

  it('429, 500, 529 overloaded and no response at all are model_unavailable (try again)', async () => {
    const cases: [number, string][] = [
      [429, 'rate_limit_error'],
      [500, 'api_error'],
      [529, 'overloaded_error'],
      [503, 'api_error'],
    ];
    for (const [status, type] of cases) {
      const err = await failureOf(errorFetch(status, type, 'busy'));
      expect(err.code, String(status)).toBe('model_unavailable');
    }
    const down = (() =>
      Promise.reject(new TypeError('fetch failed: ECONNREFUSED'))) as unknown as typeof fetch;
    expect((await failureOf(down)).code).toBe('model_unavailable');
  });

  it('T-228 r3: a bad or revoked key, a key without access, or a wrong model id is model_misconfigured', async () => {
    const cases: [number, string, string][] = [
      [401, 'authentication_error', 'invalid x-api-key'],
      [403, 'permission_error', 'not allowed for this key'],
      [404, 'not_found_error', 'model: claude-sonnet-9-9'],
    ];
    for (const [status, type, message] of cases) {
      const err = await failureOf(errorFetch(status, type, message));
      expect(err.code, String(status)).toBe('model_misconfigured');
      // Status and kind only: never the API's text (it can name the model id).
      expect(err.details).toEqual({ status, kind: 'config' });
      expect(err.message).not.toContain(message);
      expect(err.message).toContain(String(status));
    }
  });

  it('a plain bad request stays a generic failure, never budget-out or misconfigured', async () => {
    const err = await failureOf(errorFetch(400, 'invalid_request_error', 'max_tokens: too large'));
    expect(err.code).toBe('invariant_violation');
    expect(err.details).toBeUndefined();
  });

  it('classifyApiFailure on plain shapes (a transport that is not the SDK)', () => {
    expect(classifyApiFailure({ status: 402 })).toBe('billing');
    expect(classifyApiFailure({ status: 429 })).toBe('transient');
    expect(classifyApiFailure({ status: 529 })).toBe('transient');
    expect(classifyApiFailure({ status: 401 })).toBe('config');
    expect(classifyApiFailure({ status: 403 })).toBe('config');
    expect(classifyApiFailure({ status: 404 })).toBe('config');
    expect(classifyApiFailure({ type: 'authentication_error' })).toBe('config');
    expect(classifyApiFailure({ status: 400 })).toBe('other');
    expect(classifyApiFailure(new Error('boom'))).toBe('other');
    expect(classifyApiFailure(undefined)).toBe('other');
    // A 400 that only mentions a limit in passing about tokens is not billing.
    expect(
      classifyApiFailure({
        status: 400,
        error: { error: { type: 'invalid_request_error', message: 'prompt is too long' } },
      }),
    ).toBe('other');
  });
});
