import DeviceInfo from 'react-native-device-info';

import {LOOKIE_DEFAULT_MODEL} from '../../store/builtinPalModels';
import {hasEnoughSpace} from '..';
import {
  RECOMMENDED_DEFAULT_MODELS,
  toRecommendedDownloadPair,
} from '../recommendedModels';
import type {Model} from '../types';

const small = RECOMMENDED_DEFAULT_MODELS[0];

it('never marks a default model as fitting before measuring free space', () => {
  expect(toRecommendedDownloadPair(small).modelFile.canFitInStorage).toBe(
    false,
  );
});

it('reserves the same 5% and 500 MiB as Android before starting a file', async () => {
  const model = {size: 1_000_000_001} as Model;
  const required = 1_050_000_002 + 500 * 1024 ** 2;
  jest
    .mocked(DeviceInfo.getFreeDiskStorage)
    .mockResolvedValueOnce(required - 1);
  await expect(hasEnoughSpace(model)).resolves.toBe(false);
  jest.mocked(DeviceInfo.getFreeDiskStorage).mockResolvedValueOnce(required);
  await expect(hasEnoughSpace(model)).resolves.toBe(true);
});

it('checks current space for the built-in vision model and its projector', async () => {
  expect(LOOKIE_DEFAULT_MODEL.hfModelFile?.canFitInStorage).toBeUndefined();
  const space = jest.mocked(DeviceInfo.getFreeDiskStorage);
  space
    .mockResolvedValueOnce(1_000_000_000)
    .mockResolvedValueOnce(2_000_000_000);
  await expect(hasEnoughSpace(LOOKIE_DEFAULT_MODEL)).resolves.toBe(false);
  await expect(hasEnoughSpace(LOOKIE_DEFAULT_MODEL)).resolves.toBe(true);
});
