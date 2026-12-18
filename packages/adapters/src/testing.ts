/**
 * `@trav/adapters/testing`: test utilities only, kept out of the package's
 * main entry so nothing in production code can import a test server by
 * accident (T-229 r2).
 *
 * - `startFakeBlueBubblesServer`: a fake BlueBubbles server on a real
 *   127.0.0.1 socket, for tests of the live wire path (downloads, uploads,
 *   AppleScript sends).
 */
export { startFakeBlueBubblesServer } from './testing/fakeBlueBubblesServer.js';
export type {
  FakeAttachment,
  FakeBlueBubblesHit,
  FakeBlueBubblesServer,
  FakeBlueBubblesServerOptions,
} from './testing/fakeBlueBubblesServer.js';
// T-261: recorded Frankfurter answers for the live FX adapter (never the network).
export {
  createRecordedFrankfurter,
  recordedFrankfurterResponses,
} from './testing/recordedFrankfurter.js';
export type { RecordedFrankfurter } from './testing/recordedFrankfurter.js';
