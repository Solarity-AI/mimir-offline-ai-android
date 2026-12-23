/** The devices a model check may use, and the cards each one can hold. */
// Plain Node runs this file, so it imports the marks from a module without
// app imports. recommendedModels.ts exports the same ones for the app.
import {
  RAM_12GB_THRESHOLD_BYTES,
  RAM_6GB_THRESHOLD_BYTES,
  RAM_8GB_THRESHOLD_BYTES,
} from '../../src/utils/modelStorage.ts';

export type Device = {
  kind: 'phone' | 'tablet' | 'emulator';
  slug: string;
  ramBytes: number;
};

// Matched on the exact model code. Every other physical device is refused: it
// may be a personal one.
export const TEST_DEVICES = [
  {
    kind: 'phone',
    slug: 'pixel-10',
    name: 'Pixel 10',
    maker: 'google',
    model: /^Pixel 10$/,
  },
  {
    kind: 'phone',
    slug: 'galaxy-a15',
    name: 'Galaxy A15',
    maker: 'samsung',
    model: /^SM-A15[56][A-Z0-9]*$/,
  },
  {
    kind: 'tablet',
    slug: 'galaxy-tab-sm-x940',
    name: 'Samsung tablet SM-X940',
    maker: 'samsung',
    model: /^SM-X940[A-Z0-9]*$/,
  },
] as const;

/** Reported memory a device needs before the models of a card run on it. */
const MEMORY_MARKS = {
  small: RAM_6GB_THRESHOLD_BYTES,
  medium: RAM_8GB_THRESHOLD_BYTES,
  large: RAM_12GB_THRESHOLD_BYTES,
};

export const runsCard = (ramBytes: number, card: keyof typeof MEMORY_MARKS) =>
  ramBytes >= MEMORY_MARKS[card];

export function identify(prop: (name: string) => string, mem: string): Device {
  const ramBytes = Number(mem.match(/MemTotal:\s*(\d+)/)?.[1]) * 1024;
  if (!(ramBytes > 0)) {
    throw new Error('Missing device memory');
  }
  if (prop('ro.kernel.qemu') === '1' || prop('ro.boot.qemu') === '1') {
    const gb = Math.ceil(ramBytes / 1024 ** 3);
    if (gb === 6 || gb === 8) {
      return {kind: 'emulator', slug: 'emulator-' + gb + 'gb', ramBytes};
    }
  } else {
    const model = prop('ro.product.model');
    const maker = prop('ro.product.manufacturer').toLowerCase();
    const found = TEST_DEVICES.find(
      d => d.maker === maker && d.model.test(model),
    );
    if (found) {
      return {kind: found.kind, slug: found.slug, ramBytes};
    }
  }
  throw new Error('Unsupported test device or memory cap');
}
