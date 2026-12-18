/**
 * T-260: the morning message's one weather clause, placed on its first line
 * after the ☀️ ("morning after, day 3 ☀️ high 24°C, 10% chance of rain"; the
 * ideas-only header becomes "morning, day 2 ☀️ high 16°C, 80% chance of
 * rain. ideas for today:"), so the line count never grows. A first line with
 * no ☀️ gets it at its end. r2 #7: on a rainy day (60%+) the ☀️ goes and
 * the clause follows a middot; the clause carries its source. Undefined when
 * the result doesn't fit the message kind's limits: the morning goes out as
 * it was, never over the limit.
 */
import { safety } from '@trav/core';
import type { OutboundMessage } from '@trav/core';
import { lintKindFor } from '../render/lint.js';

const SUN = '☀️';

function fits(text: string, kind: safety.MessageKind): boolean {
  const lim = safety.KIND_LIMITS[kind];
  return text.split('\n').length <= lim.maxLines && [...text.trim()].length <= lim.maxChars;
}

export function withWeatherClause(
  message: OutboundMessage,
  clause: string,
  opts: { readonly rainy?: boolean } = {},
): OutboundMessage | undefined {
  const c = clause.trim();
  if (c.length === 0) return undefined;
  const lines = message.text.split('\n');
  const first = lines[0] ?? '';
  const at = first.indexOf(SUN);
  let head: string;
  if (at < 0) {
    head = `${first.trimEnd()} · ${c}`;
  } else {
    // r2 #7: no sun on a rainy day (60%+): the clause takes its place after a middot
    const before =
      opts.rainy === true ? `${first.slice(0, at).trimEnd()} ·` : first.slice(0, at + SUN.length);
    const after = first.slice(at + SUN.length).trim();
    head = after.length === 0 ? `${before} ${c}` : `${before} ${c}. ${after}`;
  }
  const text = [head, ...lines.slice(1)].join('\n');
  if (!fits(text, lintKindFor(message))) return undefined;
  // A card whose fallback is the text keeps them equal; any other card is left as it was.
  return message.card === undefined || message.card.fallbackText !== message.text
    ? { ...message, text }
    : ({ ...message, text, card: { ...message.card, fallbackText: text } } as OutboundMessage);
}
