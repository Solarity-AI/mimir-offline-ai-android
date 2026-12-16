import {
  canFitInStorage,
  getVerifiedModelsForDevice,
  isTooLargeForDevice,
  isVerifiedModel,
  requiredStorageBytes,
  sizeClassForDevice,
  VERIFIED_MODELS,
} from '../recommendedModels';

jest.mock('../verifiedModels', () => ({
  VERIFIED_MODELS: [
    {
      sizeClass: 'small',
      sizeBytes: 8e8,
      hfRepo: 'org/test',
      hfFilename: 'file.gguf',
      sha256: 'abc',
    },
    {sizeClass: 'small', sizeBytes: 1.3e9},
    {sizeClass: 'medium', sizeBytes: 3.5e9},
    {sizeClass: 'large', sizeBytes: 5.9e9},
  ],
}));

it.each([
  [2.9, null],
  [3, 'small-light'],
  [4, 'small-light'],
  [5, 'small'],
  [6, 'small'],
  [7, 'medium'],
  [8, 'medium'],
  [10, 'large'],
  [12, 'large'],
  [NaN, null],
  [Infinity, null],
] as const)('classifies %s GB of memory', (gb, tier) =>
  expect(sizeClassForDevice(gb * 1e9)).toBe(tier),
);

it('recommends only sizes that fit while allowing other tiers to be inspected', () => {
  const pick = getVerifiedModelsForDevice;
  expect(pick(2e9, 9e9).models).toHaveLength(0);
  expect(pick(4e9, 9e9).models).toHaveLength(4);
  expect(pick(4e9, 9e9).recommendedClass).toBe('small');
  expect(isTooLargeForDevice(VERIFIED_MODELS[1], 4e9)).toBe(true);
  expect(pick(8e9, 9e9).recommendedClass).toBe('medium');
  expect(pick(12e9, 9e9).recommendedClass).toBe('large');
  expect(pick(12e9, 5e9).recommendedClass).toBe('medium');
  expect(pick(12e9, 0).recommendedClass).toBeNull();
  expect(pick(12e9).recommendedClass).toBeNull();
  expect(canFitInStorage(20, requiredStorageBytes(20))).toBe(true);
  expect(canFitInStorage(0, 5e9)).toBe(false);
});

it('requires the same repository, file and any supplied digest', () => {
  expect(isVerifiedModel('org/test', 'file.gguf', 'abc')).toBe(true);
  expect(isVerifiedModel('org/test', 'file.gguf', 'old')).toBe(false);
  expect(isVerifiedModel('other/test', 'file.gguf')).toBe(false);
  expect(isVerifiedModel('org/test', 'other.gguf')).toBe(false);
});
