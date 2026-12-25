import NativeKeepAwake from '../specs/NativeKeepAwake';

let holders = 0;

const setNativeKeepAwake = (on: boolean) => {
  try {
    if (on) {
      NativeKeepAwake.activate();
    } else {
      NativeKeepAwake.deactivate();
    }
  } catch (error) {
    console.error(
      `Failed to ${on ? 'activate' : 'deactivate'} keep awake:`,
      error,
    );
  }
};

/**
 * Keeps the screen awake until the returned release is called. Holds are
 * counted: the screen may sleep only once every holder has released.
 * The release is idempotent.
 */
export const acquireKeepAwake = ({localAnswer = false} = {}): (() => void) => {
  // The generation lease guarantees only one local answer at a time.
  if (localAnswer) {
    setAnswering(true);
  }
  holders += 1;
  if (holders === 1) {
    setNativeKeepAwake(true);
  }
  let released = false;
  return () => {
    if (released) {
      return;
    }
    released = true;
    if (localAnswer) {
      setAnswering(false);
    }
    holders -= 1;
    if (holders === 0) {
      setNativeKeepAwake(false);
    }
  };
};

/** A foreground service is best effort. A denied start must never lose a send. */
function setAnswering(active: boolean) {
  try {
    NativeKeepAwake.setAnswering?.(active);
  } catch {
    console.warn('Background answer protection unavailable');
  }
}
