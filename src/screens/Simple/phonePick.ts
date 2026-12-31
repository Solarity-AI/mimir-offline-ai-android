import type {DownloadMemory} from '../../hooks/useDownloadMemory';
import type {LibraryEntry} from '../../utils/libraryCatalog';
import {
  canFitInStorage,
  MAX_FILE_BYTES,
  sizeClassForDevice,
} from '../../utils/modelStorage';
import type {PreDownloadFitAssessment} from '../../utils/preDownloadFit';
import type {Model} from '../../utils/types';
import {isReady} from './library';

type Candidate = {
  model?: Model;
  tier: LibraryEntry['tier'];
  bytes: number;
  fit: PreDownloadFitAssessment;
  tooLarge: boolean;
};

const tiers = {small: 1, medium: 2, large: 3};

// Prefer a ready file, then a full context, then the largest suitable size
// class. Within that class prefer the smaller file to save space.
export function phonePick<T extends Candidate>(
  rows: readonly T[],
  memory?: DownloadMemory,
  free?: number | null,
): T | undefined {
  const band = sizeClassForDevice(memory?.deviceMemoryBytes);
  const available = memory?.availableBytes;
  if (
    !band ||
    memory?.lowMemory ||
    !available ||
    !Number.isFinite(available) ||
    available < 0
  ) {
    return undefined;
  }
  return rows
    .filter(
      ({fit, tooLarge, model, bytes}) =>
        !tooLarge &&
        fit.kind !== 'unknown' &&
        fit.canOneTapDownload &&
        fit.weightsBytes > 0 &&
        fit.weightsBytes <= MAX_FILE_BYTES[band] &&
        (model ? isReady(model) : canFitInStorage(bytes, free ?? undefined)),
    )
    .sort(
      (a, b) =>
        Number(!!b.model) - Number(!!a.model) ||
        a.fit.sortRank - b.fit.sortRank ||
        tiers[b.tier] - tiers[a.tier] ||
        a.bytes - b.bytes,
    )[0];
}
