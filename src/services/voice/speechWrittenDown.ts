import {when} from 'mobx';

import {asrStore} from '../../store';
import type {GenerationLease} from '../../store/generationLease';

/**
 * Waits until whisper has written down the speech it works on.
 * Call it with the lease held: the next segment then waits for this answer.
 */
export async function speechWrittenDown({
  signal,
}: Pick<GenerationLease, 'signal'>): Promise<void> {
  if (signal.aborted || !asrStore.decodingOnCpu) {
    return;
  }
  // Rejects only when the lease is aborted, which the caller checks.
  await when(() => !asrStore.decodingOnCpu, {signal}).catch(() => {});
}
