import type {GenerationLease} from '../../store/generationLease';
import type {CompletionEngine} from '../../utils/completionTypes';

// 1 local engine serves the whole app. A new send always takes precedence,
// even after a screen remount. Never queue work behind a different engine.
let pending: ReturnType<typeof setTimeout> | undefined;
let running: GenerationLease | undefined;

export function cancelIdleChat() {
  clearTimeout(pending);
  pending = undefined;
  running?.abort();
}

export function afterAnswer(
  engine: CompletionEngine,
  acquire: () => GenerationLease | null,
  work: (lease: GenerationLease) => Promise<void>,
) {
  cancelIdleChat();
  pending = setTimeout(async () => {
    pending = undefined;
    const lease = acquire();
    if (!lease) {
      return;
    }
    running = lease;
    try {
      if (lease.engine === engine && !lease.signal.aborted) {
        await work(lease);
      }
    } catch {
      // Optional work. Leave the previous checkpoint intact and retry later.
    } finally {
      if (running === lease) {
        running = undefined;
      }
      lease.end();
    }
  }, 0);
}
