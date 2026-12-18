/** T-261: live reference exchange rates (Frankfurter, ECB) and the rate cache. */
export {
  ECB_REFERENCE_SOURCE,
  LIVE_FX_SOURCES,
  REFERENCE_SOURCE,
  readCapped,
  FRANKFURTER_BASE_URL,
  FRANKFURTER_PROVIDER,
  FX_URL_INVALID,
  checkFxBaseUrl,
  FX_MAX_STALE_DAYS,
  FX_REFERENCE_TIME_ZONE,
  createFrankfurterFxRates,
  frankfurterUrl,
  parseFrankfurterRate,
} from './frankfurter.js';
export type { ParsedRate } from './frankfurter.js';
export { FX_BANDS_PER_EUR, checkPlausible, isCovered, plausibleBand } from './bands.js';
export type { Plausibility } from './bands.js';
export type { FrankfurterAsk, FrankfurterOptions, FxFetch } from './frankfurter.js';
export {
  FX_CACHE_NAMESPACE,
  FX_TRANSIENT_MISS_MS,
  fxRateCacheOver,
  memoryFxRateCache,
  readCacheEntry,
  withFxRateCache,
} from './cache.js';
export type { CachedFxOptions, FxRateCacheEntry, FxRateCacheStore } from './cache.js';
