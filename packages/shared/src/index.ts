export type {
  CompareBucket,
  CompareResult,
  MatchedPair,
  MatchMode,
  Platform,
  Playlist,
  Song,
} from './types.js';

export {
  KEY_SEPARATOR,
  STRICT_DURATION_TOLERANCE_SECONDS,
  makeKey,
  normalizeArtist,
  normalizeArtists,
  normalizeTitle,
} from './normalize.js';

export { compare } from './matcher.js';
