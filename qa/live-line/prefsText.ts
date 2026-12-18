/** Does the prefs DM (and its unreachable notice) read as restricted to the minors screen? node --import tsx qa/live-line/prefsText.ts */
import { safety } from '../../packages/core/src/index.ts';
import { prefsAskText, DM_UNREACHABLE_TEXT } from '../../packages/agent/src/prefs/text.ts';
for (const t of [prefsAskText('tci fam'), DM_UNREACHABLE_TEXT]) {
  console.log(
    JSON.stringify(safety.detectContentTags(t)),
    safety.isRestrictedText(t),
    JSON.stringify(t.slice(0, 90)),
  );
}
