import {sizeClassForDevice} from '../../../src/utils/recommendedModels';
import {identify, runsCard} from '../devices';

const GiB = 1024 ** 3;
const read = (props: Record<string, string>, bytes = 11 * GiB) =>
  identify(
    name => props[name] ?? '',
    `MemTotal:       ${bytes / 1024} kB\nMemFree:  1 kB`,
  );
const physical = (model: string, maker: string, bytes?: number) =>
  read({'ro.product.model': model, 'ro.product.manufacturer': maker}, bytes);

it.each([
  ['Pixel 10', 'Google', 'pixel-10', 'phone'],
  ['SM-A155F', 'samsung', 'galaxy-a15', 'phone'],
  ['SM-A156U1', 'samsung', 'galaxy-a15', 'phone'],
  ['SM-X940', 'samsung', 'galaxy-tab-sm-x940', 'tablet'],
  ['SM-X940N', 'samsung', 'galaxy-tab-sm-x940', 'tablet'],
])('accepts the test device %s', (model, maker, slug, kind) => {
  expect(physical(model, maker)).toEqual({kind, slug, ramBytes: 11 * GiB});
});

it.each([
  ['SM-S938U1', 'samsung'],
  ['SM-S931B', 'samsung'],
  ['Pixel 10 Pro', 'Google'],
  ['Pixel 10a', 'Google'],
  ['Pixel 9', 'Google'],
  ['SM-A165F', 'samsung'],
  ['SM-X930', 'samsung'],
  ['XSM-A155F', 'samsung'],
  ['Pixel 10', 'other'],
  ['', ''],
])('refuses every other physical device: "%s" by "%s"', (model, maker) => {
  expect(() => physical(model, maker)).toThrow('Unsupported test device');
});

it('names the 2 emulator sizes and refuses any other', () => {
  for (const flag of ['ro.kernel.qemu', 'ro.boot.qemu']) {
    expect(read({[flag]: '1'}, 5.8 * GiB)).toMatchObject({
      kind: 'emulator',
      slug: 'emulator-6gb',
    });
    expect(read({[flag]: '1'}, 7.8 * GiB).slug).toBe('emulator-8gb');
    expect(() => read({[flag]: '1'}, 11.8 * GiB)).toThrow('memory cap');
  }
});

it('refuses a test device that reports no memory', () => {
  const props = (name: string) =>
    name === 'ro.product.model' ? 'Pixel 10' : 'Google';
  expect(() => identify(props, '')).toThrow('Missing device memory');
  expect(() => identify(props, 'MemTotal: 0 kB')).toThrow(
    'Missing device memory',
  );
});

it.each([
  [3e9, []],
  [5e9 - 1, []],
  [5e9, ['small']],
  [7e9 - 1, ['small']],
  [7e9, ['small', 'medium']],
  [10e9 - 1, ['small', 'medium']],
  [10e9, ['small', 'medium', 'large']],
])('gives %d bytes of memory the cards %j, like the app', (bytes, cards) => {
  const all = ['small', 'medium', 'large'] as const;
  expect(all.filter(card => runsCard(bytes, card))).toEqual(cards);
  const own = sizeClassForDevice(bytes);
  expect(cards[cards.length - 1]).toBe(own === 'small-light' ? undefined : own);
});
