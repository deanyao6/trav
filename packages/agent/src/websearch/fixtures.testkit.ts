/**
 * T-233 test helpers: the recorded-shape web search responses in
 * `fixtures/websearch/responses.json`. Not exported from the package index.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Message } from '@anthropic-ai/sdk/resources/messages/messages';
import { repoRoot } from '../model/paths.js';

export type WebSearchFixtureName =
  'suggestion' | 'pause_first' | 'pause_second' | 'tool_error' | 'injection';

export const WS_FIXTURES = JSON.parse(
  readFileSync(join(repoRoot(), 'fixtures', 'websearch', 'responses.json'), 'utf8'),
) as Record<WebSearchFixtureName, Message>;
