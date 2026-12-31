jest.unmock('../../store');
import {initLlama, loadLlamaModelInfo} from 'llama.rn';
import {runInAction} from 'mobx';
import {Alert, Platform} from 'react-native';
import DeviceInfo from 'react-native-device-info';
import {initWhisper} from 'whisper.rn';

import {createModel} from '../../../jest/fixtures/models';
import {ASR_TIERS, whisperAsrEngine} from '../../services/asr';
import {checkNow} from '../../services/memory';
import {budgetFor} from '../../services/memory/budget';
import {classify} from '../../services/memory/policy';
import NativeHardwareInfo from '../../specs/NativeHardwareInfo';
import {ttsRuntime} from '../../services/tts/runtime';
import type {Engine} from '../../services/tts/types';
import {isHighEndDevice} from '../../utils/deviceCapabilities';
import * as estimator from '../../utils/memoryEstimator';
import {Model, ModelOrigin} from '../../utils/types';
import {documentStore, modelStore, uiStore} from '..';

jest.mock('../../services/deviceRules/rules', () => ({
  fetchRules: jest.fn().mockResolvedValue(null),
}));
jest.mock('../../services/memory/budget', () => {
  const actual = jest.requireActual('../../services/memory/budget');
  return {...actual, budgetFor: jest.fn(actual.budgetFor)};
});
jest.mock('../../services/memory/policy', () => {
  const actual = jest.requireActual('../../services/memory/policy');
  return {...actual, classify: jest.fn(actual.classify)};
});
jest.mock('../../utils/deviceCapabilities', () => ({
  ...jest.requireActual('../../utils/deviceCapabilities'),
  isHighEndDevice: jest.fn().mockResolvedValue(true),
}));

const GB = 1e9;
const actualCheckNow = jest.requireActual('../../services/memory').checkNow;
const checkNowMock = checkNow as jest.Mock;
const alerts = () => uiStore.l10n.memory.alerts;

const local = (overrides: Partial<Model> = {}): Model =>
  createModel({
    id: 'author/repo/target.gguf',
    name: 'target',
    isDownloaded: true,
    isLocal: true,
    origin: ModelOrigin.LOCAL,
    fullPath: '/path/to/target.gguf',
    size: 2 * GB,
    ggufMetadata: {
      architecture: 'llama',
      n_layers: 1,
      n_embd: 1024,
      n_head: 1,
      n_head_kv: 1,
      n_vocab: 1,
      n_embd_head_k: 1,
      n_embd_head_v: 1,
      metadataVersion: estimator.GGUF_METADATA_VERSION,
    },
    ...overrides,
  }) as Model;

const kokoro: Engine = {
  id: 'kokoro',
  isInstalled: jest.fn().mockResolvedValue(true),
  getVoices: jest.fn().mockResolvedValue([]),
  loadInto: jest.fn().mockResolvedValue(undefined),
  play: jest.fn().mockResolvedValue(undefined),
  playStreaming: jest.fn(),
  stop: jest.fn().mockResolvedValue(undefined),
};

describe('load memory check', () => {
  let alertSpy: jest.SpyInstance;
  let errorSpy: jest.SpyInstance;
  let requirement: jest.SpyInstance;

  const answerAlert = (button: 0 | 1) =>
    alertSpy.mockImplementation((_title, _message, buttons) =>
      buttons?.[button]?.onPress?.(),
    );

  const load = async (model: Model) => {
    runInAction(() => {
      modelStore.models = [model];
    });
    return modelStore.initContext(model);
  };

  beforeEach(() => {
    ttsRuntime._resetForTests();
    checkNowMock.mockImplementation(actualCheckNow);
    alertSpy = jest.spyOn(Alert, 'alert').mockImplementation();
    errorSpy = jest.spyOn(console, 'error').mockImplementation();
    jest.spyOn(console, 'warn').mockImplementation();
    requirement = jest.spyOn(estimator, 'getModelMemoryRequirement');
    (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValue(8 * GB);
    (NativeHardwareInfo.getMemoryInfo as jest.Mock).mockResolvedValue({
      totalBytes: 8 * GB,
      availableBytes: 6.5 * GB,
      memAvailableBytes: 6.5 * GB,
      lowMemThresholdBytes: 256 * 1024 * 1024,
      lowMemory: false,
      processRssBytes: 150 * 1024 * 1024,
    });
    (NativeHardwareInfo.purgeNativeAllocator as jest.Mock).mockClear();
    (initLlama as jest.Mock).mockResolvedValue({
      release: jest.fn().mockResolvedValue(undefined),
      isMultimodalEnabled: jest.fn().mockResolvedValue(false),
    });
    runInAction(() => {
      modelStore.largestSuccessfulLoad = 3 * GB;
      modelStore.availableMemoryCeiling = 3 * GB;
    });
  });

  afterEach(async () => {
    await modelStore.releaseContext().catch(() => undefined);
    jest.restoreAllMocks();
    (budgetFor as jest.Mock).mockImplementation(
      jest.requireActual('../../services/memory/budget').budgetFor,
    );
    (classify as jest.Mock).mockImplementation(
      jest.requireActual('../../services/memory/policy').classify,
    );
    (isHighEndDevice as jest.Mock).mockResolvedValue(true);
    runInAction(() => {
      modelStore.models = [];
      modelStore.activeModelId = undefined;
    });
  });

  it('loads without an alert when the set fits', async () => {
    requirement.mockReturnValue(3 * GB);

    await load(local());

    expect(alertSpy).not.toHaveBeenCalled();
    expect(initLlama).toHaveBeenCalledTimes(1);
  });

  it('warns when the set is tight, and Cancel cancels the load', async () => {
    requirement.mockReturnValue(3 * GB + 1);
    answerAlert(0);

    await expect(load(local())).rejects.toThrow(
      'Model loading cancelled by user',
    );

    expect(alertSpy).toHaveBeenCalledWith(
      alerts().memoryWarningTitle,
      alerts().memoryWarningMessage,
      expect.any(Array),
    );
    expect(initLlama).not.toHaveBeenCalled();
  });

  it('counts a loaded TTS engine beside the model', async () => {
    requirement.mockReturnValue(3 * GB - 100_000_000);
    await ttsRuntime.acquire(kokoro, async () => undefined);
    answerAlert(1);

    await load(local());

    expect(alertSpy).toHaveBeenCalledWith(
      alerts().memoryWarningTitle,
      alerts().memoryWarningMessage,
      expect.any(Array),
    );
    expect(initLlama).toHaveBeenCalledTimes(1);
  });

  it('counts a loaded speech recognition model until it is released', async () => {
    requirement.mockReturnValue(3 * GB - ASR_TIERS.base.runtimeBytes + 1);
    (initWhisper as jest.Mock).mockResolvedValue({
      release: jest.fn().mockResolvedValue(undefined),
    });
    answerAlert(0);

    try {
      await whisperAsrEngine.preload('base');
      await expect(load(local())).rejects.toThrow(
        'Model loading cancelled by user',
      );
    } finally {
      await whisperAsrEngine.release();
    }
    expect(alertSpy).toHaveBeenCalledTimes(1);
    expect(alertSpy.mock.calls[0][0]).toBe(alerts().memoryWarningTitle);
    expect(initLlama).not.toHaveBeenCalled();

    await load(local());

    expect(alertSpy).toHaveBeenCalledTimes(1);
    expect(initLlama).toHaveBeenCalledTimes(1);
  });

  it('counts the document search model while it is loaded', async () => {
    requirement.mockReturnValue(3 * GB - 100_000_000);
    const searchModel = jest
      .spyOn(documentStore, 'loadedSearchModelBytes')
      .mockReturnValue(100_000_001);
    answerAlert(0);

    await expect(load(local())).rejects.toThrow(
      'Model loading cancelled by user',
    );
    expect(alertSpy).toHaveBeenCalledTimes(1);
    expect(alertSpy.mock.calls[0][0]).toBe(alerts().memoryWarningTitle);
    expect(initLlama).not.toHaveBeenCalled();

    searchModel.mockReturnValue(0);
    await load(local());

    expect(alertSpy).toHaveBeenCalledTimes(1);
    expect(initLlama).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      'the estimator throws',
      () =>
        requirement.mockImplementation(() => {
          throw new Error('estimator');
        }),
    ],
    [
      'the check rejects',
      () => checkNowMock.mockRejectedValue(new Error('check')),
    ],
    [
      'total memory is unreadable on a cold start',
      () => {
        requirement.mockReturnValue(GB);
        runInAction(() => {
          modelStore.largestSuccessfulLoad = undefined;
          modelStore.availableMemoryCeiling = undefined;
        });
        (DeviceInfo.getTotalMemory as jest.Mock).mockRejectedValue(
          new Error('read'),
        );
      },
    ],
  ])('loads with no memory alert when %s', async (_case, fail) => {
    fail();

    await load(local());

    expect(alertSpy).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledWith(
      'Memory check failed:',
      expect.any(Error),
    );
    expect(initLlama).toHaveBeenCalledTimes(1);
  });

  it('still shows the multimodal warning when the memory check fails', async () => {
    requirement.mockImplementation(() => {
      throw new Error('estimator');
    });
    (isHighEndDevice as jest.Mock).mockResolvedValue(false);
    answerAlert(1);
    const projector = createModel({
      id: 'author/repo/mmproj.gguf',
      isDownloaded: true,
      isLocal: true,
      origin: ModelOrigin.LOCAL,
      fullPath: '/path/to/mmproj.gguf',
    }) as Model;
    const model = local({
      supportsMultimodal: true,
      defaultProjectionModel: projector.id,
    });
    runInAction(() => {
      modelStore.models = [model, projector];
    });

    await modelStore.initContext(model);

    expect(alertSpy).toHaveBeenCalledWith(
      alerts().multimodalWarningTitle,
      alerts().multimodalWarningMessage,
      expect.any(Array),
    );
    expect(initLlama).toHaveBeenCalledTimes(1);
  });

  it('estimates the model with its projector and the estimate settings', async () => {
    requirement.mockReturnValue(GB);
    const projector = createModel({
      id: 'author/repo/mmproj.gguf',
      isDownloaded: true,
      isLocal: true,
      origin: ModelOrigin.LOCAL,
      fullPath: '/path/to/mmproj.gguf',
    }) as Model;
    const model = local({
      supportsMultimodal: true,
      defaultProjectionModel: projector.id,
    });
    (model.ggufMetadata as any).future_bytes = 123;
    const originalParams = modelStore.contextInitParams;
    runInAction(() => {
      modelStore.models = [model, projector];
      modelStore.contextInitParams = {
        ...originalParams,
        future_setting: 'on',
      } as typeof originalParams;
    });

    try {
      await modelStore.initContext(model);

      expect(requirement.mock.calls[0]).toEqual([
        model,
        projector,
        modelStore.memoryEstimateSettings,
        undefined,
      ]);
      expect(requirement.mock.calls[0][2]).toMatchObject({
        future_setting: 'on',
      });
      expect(requirement.mock.calls[0][0].ggufMetadata).toMatchObject({
        future_bytes: 123,
      });
    } finally {
      runInAction(() => {
        modelStore.contextInitParams = originalParams;
      });
    }
  });

  it('estimates the model with its paired draft', async () => {
    requirement.mockReturnValue(GB);
    const draft = local({
      id: 'author/repo/mtp-draft.gguf',
      name: 'mtp-draft',
      fullPath: '/path/to/mtp-draft.gguf',
      size: 0.1 * GB,
      ggufMetadata: {
        ...local().ggufMetadata!,
        nextn_predict_layers: 1,
      },
    });
    const model = local({defaultDraftModel: draft.id});
    const originalParams = modelStore.contextInitParams;
    runInAction(() => {
      modelStore.models = [model, draft];
      modelStore.contextInitParams = {
        ...originalParams,
        speculativeEnabled: true,
      };
    });

    try {
      await modelStore.initContext(model);

      expect(requirement.mock.calls[0][0]).toMatchObject({id: model.id});
      expect(requirement.mock.calls[0][3]).toMatchObject({id: draft.id});
      expect(initLlama).toHaveBeenCalledTimes(1);
    } finally {
      runInAction(() => {
        modelStore.contextInitParams = originalParams;
      });
    }
  });

  it('estimates the model with its refreshed metadata', async () => {
    requirement.mockReturnValue(GB);
    (loadLlamaModelInfo as jest.Mock).mockResolvedValue({
      'general.architecture': 'llama',
      'llama.block_count': '4',
      'llama.embedding_length': '2048',
      'llama.attention.head_count': '8',
    });
    const stale = local({
      ggufMetadata: {...local().ggufMetadata!, metadataVersion: 1},
    });
    runInAction(() => {
      modelStore.models = [stale];
    });

    await modelStore.initContext(modelStore.models[0]);

    expect(requirement.mock.calls[0][0].ggufMetadata).toMatchObject({
      n_layers: 4,
      metadataVersion: estimator.GGUF_METADATA_VERSION,
    });
  });

  it('follows the budget alone', async () => {
    requirement.mockReturnValue(100 * GB);
    (budgetFor as jest.Mock).mockReturnValue({
      kind: 'line',
      fitBytes: Infinity,
      totalBytes: 0,
    });

    await load(local());

    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('follows the policy alone', async () => {
    requirement.mockReturnValue(GB);
    (classify as jest.Mock).mockReturnValue('tight');
    answerAlert(1);

    await load(local());

    expect(alertSpy).toHaveBeenCalledWith(
      alerts().memoryWarningTitle,
      alerts().memoryWarningMessage,
      expect.any(Array),
    );
  });

  describe('memory plan', () => {
    // 32 layers x 8 KV heads x 128 dims: 128 KiB of f16 KV cache per token.
    const big = (overrides: Partial<Model> = {}) =>
      local({
        size: 4 * GB,
        ggufMetadata: {
          architecture: 'llama',
          n_layers: 32,
          n_embd: 4096,
          n_head: 32,
          n_head_kv: 8,
          n_vocab: 32000,
          n_embd_head_k: 128,
          n_embd_head_v: 128,
          metadataVersion: estimator.GGUF_METADATA_VERSION,
        },
        ...overrides,
      });

    const withParams = async (
      params: Partial<typeof modelStore.contextInitParams>,
      run: () => Promise<unknown>,
    ) => {
      const originalParams = modelStore.contextInitParams;
      runInAction(() => {
        modelStore.contextInitParams = {...originalParams, ...params};
      });
      try {
        await run();
      } finally {
        runInAction(() => {
          modelStore.contextInitParams = originalParams;
        });
      }
    };

    it('loads with a smaller context when the full one would not fit', async () => {
      requirement.mockReturnValue(GB);

      await withParams({n_ctx: 32768, n_batch: 32768}, async () => {
        await load(big());

        const params = (initLlama as jest.Mock).mock.calls[0][0];
        expect(params.n_ctx).toBeLessThan(32768);
        expect(params.n_ctx).toBeGreaterThanOrEqual(2048);
        expect(params.n_batch).toBeLessThanOrEqual(params.n_ctx);
        // The user's setting is not rewritten.
        expect(modelStore.contextInitParams.n_ctx).toBe(32768);
        // The existing check sees the planned context.
        expect(requirement.mock.calls[0][2].n_ctx).toBe(params.n_ctx);
      });
      expect(alertSpy).not.toHaveBeenCalled();
    });

    it('turns repack off on Android while keeping mmap when mmap and repack would double the weights', async () => {
      requirement.mockReturnValue(GB);
      const originalOS = Platform.OS;
      Object.defineProperty(Platform, 'OS', {
        value: 'android',
        configurable: true,
      });
      try {
        await withParams(
          {n_ctx: 4096, use_mmap: 'true', no_extra_bufts: false},
          async () => {
            await load(big());

            expect((initLlama as jest.Mock).mock.calls[0][0]).toMatchObject({
              n_ctx: 4096,
              use_mmap: true,
              no_extra_bufts: true,
              n_gpu_layers: 0,
            });
          },
        );
      } finally {
        Object.defineProperty(Platform, 'OS', {
          value: originalOS,
          configurable: true,
        });
      }
    });

    it('switches non-mmap repack Android loads to clean mmap when live available memory is tight', async () => {
      requirement.mockReturnValue(GB);
      // The model is larger than the free memory, so the user is asked first.
      answerAlert(1);
      const originalOS = Platform.OS;
      Object.defineProperty(Platform, 'OS', {
        value: 'android',
        configurable: true,
      });
      (NativeHardwareInfo.getMemoryInfo as jest.Mock).mockResolvedValue({
        totalBytes: 11.65 * GB,
        availableBytes: 4.0 * GB,
        memAvailableBytes: 4.0 * GB,
        lowMemThresholdBytes: 256 * 1024 * 1024,
        lowMemory: false,
        processRssBytes: 200 * 1024 * 1024,
      });
      try {
        await withParams(
          {n_ctx: 4096, use_mmap: 'false', no_extra_bufts: false},
          async () => {
            await load(big({size: 4.48 * GB}));

            expect((initLlama as jest.Mock).mock.calls[0][0]).toMatchObject({
              n_ctx: 4096,
              use_mmap: true,
              no_extra_bufts: true,
            });
          },
        );
      } finally {
        Object.defineProperty(Platform, 'OS', {
          value: originalOS,
          configurable: true,
        });
      }
    });

    it('purges native allocator on every model release and across 5 consecutive switches', async () => {
      requirement.mockReturnValue(GB);
      const releases: jest.Mock[] = [];
      (initLlama as jest.Mock).mockImplementation(async () => {
        const release = jest.fn().mockResolvedValue(undefined);
        releases.push(release);
        return {
          release,
          isMultimodalEnabled: jest.fn().mockResolvedValue(false),
        };
      });

      const small = local({id: 'm-small', name: 'small', size: 1.1 * GB});
      const medium = local({id: 'm-medium', name: 'medium', size: 2.0 * GB});
      const large = local({id: 'm-large', name: 'large', size: 3.0 * GB});
      runInAction(() => {
        modelStore.models = [small, medium, large];
      });

      const sequence = [small, medium, large, small, medium, large];
      for (const m of sequence) {
        await modelStore.initContext(m);
      }

      // Every previous context (5 switches) was released before loading the next.
      expect(releases).toHaveLength(6);
      for (let i = 0; i < 5; i++) {
        expect(releases[i]).toHaveBeenCalledTimes(1);
      }
      expect(releases[5]).not.toHaveBeenCalled();
      expect(NativeHardwareInfo.purgeNativeAllocator).toHaveBeenCalledTimes(5);
    });

    it('releases a load a newer request overtook and loads the newer model', async () => {
      requirement.mockReturnValue(GB);
      const releases: jest.Mock[] = [];
      let finishFirst: (() => void) | undefined;
      (initLlama as jest.Mock).mockImplementation(async () => {
        const release = jest.fn().mockResolvedValue(undefined);
        releases.push(release);
        if (releases.length === 1) {
          await new Promise<void>(resolve => {
            finishFirst = resolve;
          });
        }
        return {
          release,
          isMultimodalEnabled: jest.fn().mockResolvedValue(false),
        };
      });

      const first = local({id: 'm-first', name: 'first', size: 1.1 * GB});
      const second = local({id: 'm-second', name: 'second', size: 2.0 * GB});
      runInAction(() => {
        modelStore.models = [first, second];
      });

      const firstLoad = modelStore.initContext(first);
      while (!finishFirst) {
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      // The newer request arrives while the 1st model is still loading.
      const secondLoad = modelStore.initContext(second);
      finishFirst();
      await firstLoad;
      await secondLoad;

      // The overtaken model was released, never kept beside the newer one.
      expect(releases).toHaveLength(2);
      expect(releases[0]).toHaveBeenCalledTimes(1);
      expect(releases[1]).not.toHaveBeenCalled();
      expect(modelStore.activeModelId).toBe('m-second');
    });

    it('retries a failed release after partial initialization before a new load', async () => {
      requirement.mockReturnValue(GB);
      const release = jest
        .fn()
        .mockRejectedValueOnce(new Error('release failed'))
        .mockResolvedValue(undefined);
      (initLlama as jest.Mock).mockResolvedValueOnce({
        release,
        isMultimodalEnabled: jest.fn().mockResolvedValue(false),
      });
      jest
        .spyOn(
          modelStore as unknown as {updateModelStopTokens: () => Promise<void>},
          'updateModelStopTokens',
        )
        .mockRejectedValueOnce(new Error('bad metadata'));
      await expect(load(local())).rejects.toThrow();
      await load(local({id: 'next'}));
      expect(release).toHaveBeenCalledTimes(2);
      expect(release.mock.invocationCallOrder[1]).toBeLessThan(
        (initLlama as jest.Mock).mock.invocationCallOrder[1],
      );
    });

    it('blocks another allocation when native release fails', async () => {
      requirement.mockReturnValue(GB);
      const first = local({id: 'initial', size: GB});
      const second = local({id: 'next', size: GB});
      const release = jest
        .fn()
        .mockRejectedValueOnce(new Error('release failed'))
        .mockResolvedValue(undefined);
      (initLlama as jest.Mock).mockResolvedValueOnce({
        release,
        isMultimodalEnabled: jest.fn().mockResolvedValue(false),
      });
      runInAction(() => {
        modelStore.models = [first, second];
      });
      await modelStore.initContext(first);
      (initLlama as jest.Mock).mockClear();
      await expect(modelStore.initContext(second)).rejects.toThrow(
        /release|free/i,
      );
      expect(initLlama).not.toHaveBeenCalled();
      await modelStore.initContext(second);
      expect(release).toHaveBeenCalledTimes(2);
      expect(initLlama).toHaveBeenCalledTimes(1);
    });

    it('refuses an Android load without a usable live free-memory reading', async () => {
      requirement.mockReturnValue(GB);
      const savedOS = Platform.OS;
      Object.defineProperty(Platform, 'OS', {
        value: 'android',
        configurable: true,
      });
      try {
        (NativeHardwareInfo.getMemoryInfo as jest.Mock).mockResolvedValueOnce({
          totalBytes: 12 * GB,
        });
        (
          NativeHardwareInfo.getAvailableMemory as jest.Mock
        ).mockResolvedValueOnce(-1);
        await expect(load(local())).rejects.toThrow(/available memory/i);
        expect(initLlama).not.toHaveBeenCalled();
      } finally {
        Object.defineProperty(Platform, 'OS', {
          value: savedOS,
          configurable: true,
        });
      }
    });

    it('refuses a load if live available memory drops critically after releasing the previous model', async () => {
      requirement.mockReturnValue(GB);
      const first = local({id: 'm-1', name: 'first', size: 1.0 * GB});
      const second = local({id: 'm-2', name: 'second', size: 2.0 * GB});
      runInAction(() => {
        modelStore.models = [first, second];
      });

      await modelStore.initContext(first);
      (initLlama as jest.Mock).mockClear();

      // Phase 1 sees healthy RAM; Phase 2 (after release) sees critically low RAM.
      (NativeHardwareInfo.getMemoryInfo as jest.Mock)
        .mockResolvedValueOnce({
          totalBytes: 8 * GB,
          availableBytes: 5 * GB,
          memAvailableBytes: 5 * GB,
          lowMemThresholdBytes: 256 * 1024 * 1024,
          lowMemory: false,
          processRssBytes: 150 * 1024 * 1024,
        })
        .mockResolvedValueOnce({
          totalBytes: 8 * GB,
          availableBytes: 300 * 1024 * 1024,
          memAvailableBytes: 300 * 1024 * 1024,
          lowMemThresholdBytes: 256 * 1024 * 1024,
          lowMemory: true,
          processRssBytes: 150 * 1024 * 1024,
        });

      await expect(modelStore.initContext(second)).rejects.toThrow(
        /Model loading refused/,
      );
      expect(initLlama).not.toHaveBeenCalled();
      expect(modelStore.context).toBeUndefined();
    });

    it('keeps a memory-mapped model loaded when the next one cannot fit (#119)', async () => {
      // Clean mmap weights sit in page cache that available memory already
      // counts, so releasing them frees nothing: the refusal must come before
      // the working model is released, not after.
      requirement.mockImplementation((m: Model) => m.size * 1.1);
      answerAlert(1);
      const originalOS = Platform.OS;
      Object.defineProperty(Platform, 'OS', {
        value: 'android',
        configurable: true,
      });
      const memory = (availableBytes: number) => ({
        totalBytes: 11.65 * GB,
        availableBytes,
        memAvailableBytes: availableBytes,
        lowMemThresholdBytes: 256 * 1024 * 1024,
        lowMemory: false,
        processRssBytes: 200 * 1024 * 1024,
      });
      const release = jest.fn().mockResolvedValue(undefined);
      (initLlama as jest.Mock).mockResolvedValue({
        release,
        isMultimodalEnabled: jest.fn().mockResolvedValue(false),
      });
      const medium = big({id: 'm-medium', name: 'medium', size: 4.48 * GB});
      const large = big({id: 'm-large', name: 'large', size: 4.62 * GB});
      try {
        await withParams(
          {
            n_ctx: 4096,
            use_mmap: 'true',
            no_extra_bufts: true,
            n_gpu_layers: 0,
          },
          async () => {
            runInAction(() => {
              modelStore.models = [medium, large];
            });
            (NativeHardwareInfo.getMemoryInfo as jest.Mock).mockResolvedValue(
              memory(4 * GB),
            );
            await modelStore.initContext(medium);
            expect(modelStore.activeModelId).toBe('m-medium');
            (initLlama as jest.Mock).mockClear();

            // Other apps grew: 2 GB is free, the medium weights still mapped.
            (NativeHardwareInfo.getMemoryInfo as jest.Mock).mockResolvedValue(
              memory(2 * GB),
            );
            await expect(modelStore.initContext(large)).rejects.toThrow(
              /Model loading refused/,
            );

            expect(initLlama).not.toHaveBeenCalled();
            expect(release).not.toHaveBeenCalled();
            expect(modelStore.activeModelId).toBe('m-medium');
            expect(modelStore.context).toBeDefined();
          },
        );
      } finally {
        Object.defineProperty(Platform, 'OS', {
          value: originalOS,
          configurable: true,
        });
      }
    });

    it('keeps the settings as they are when the load fits', async () => {
      requirement.mockReturnValue(GB);

      await withParams({n_ctx: 4096}, async () => {
        await load(big());

        expect((initLlama as jest.Mock).mock.calls[0][0].n_ctx).toBe(4096);
      });
    });

    it('refuses a load that cannot fit and says why', async () => {
      requirement.mockReturnValue(GB);
      alertSpy.mockImplementation((_title, _message, buttons) =>
        buttons?.[0]?.onPress?.(),
      );

      await expect(load(big({size: 9 * GB}))).rejects.toThrow(
        /Model loading refused/,
      );

      expect(alertSpy).toHaveBeenCalledTimes(1);
      expect(alertSpy.mock.calls[0][0]).toBe(alerts().memoryWarningTitle);
      // The free memory the phone reports right now, not its total.
      expect(alertSpy.mock.calls[0][1]).toMatch(/only 6\.5 GB is available/);
      expect(alertSpy.mock.calls[0][2]).toHaveLength(1);
      expect(initLlama).not.toHaveBeenCalled();
      expect(modelStore.isContextLoading).toBe(false);
    });
  });

  describe('free memory right now', () => {
    const originalOS = Platform.OS;
    const phone = (freeBytes: number, lowMemory = false) =>
      (NativeHardwareInfo.getMemoryInfo as jest.Mock).mockResolvedValue({
        totalBytes: 12 * GB,
        availableBytes: freeBytes,
        memAvailableBytes: freeBytes,
        lowMemThresholdBytes: 256 * 1024 * 1024,
        lowMemory,
        processRssBytes: 150 * 1024 * 1024,
      });

    beforeEach(() => {
      Object.defineProperty(Platform, 'OS', {
        value: 'android',
        configurable: true,
      });
      requirement.mockReturnValue(GB);
    });

    afterEach(() => {
      Object.defineProperty(Platform, 'OS', {
        value: originalOS,
        configurable: true,
      });
    });

    it('asks before loading a model larger than the free memory, with both numbers', async () => {
      phone(3.5 * GB);
      answerAlert(0);

      await expect(load(local({size: 4 * GB}))).rejects.toThrow(
        'Model loading cancelled by user',
      );

      expect(alertSpy).toHaveBeenCalledTimes(1);
      const [title, message] = alertSpy.mock.calls[0];
      expect(title).toBe(alerts().memoryWarningTitle);
      const needed = Number(/needs about (\d+\.\d) GB/.exec(message)?.[1]);
      expect(needed).toBeGreaterThanOrEqual(4);
      expect(message).toContain('3.5 GB is free right now');
      expect(message).toContain(alerts().memoryWarningMessage);
      expect(initLlama).not.toHaveBeenCalled();
    });

    it('loads that model once the user continues', async () => {
      phone(3.5 * GB);
      answerAlert(1);

      await load(local({size: 4 * GB}));

      expect(alertSpy).toHaveBeenCalledTimes(1);
      expect(initLlama).toHaveBeenCalledTimes(1);
    });

    it('does not ask when the model is smaller than the free memory', async () => {
      phone(4.5 * GB);

      await load(local({size: 4 * GB}));

      expect(alertSpy).not.toHaveBeenCalled();
      expect(initLlama).toHaveBeenCalledTimes(1);
    });

    it('says how much is free when memory is critically low', async () => {
      phone(1.2 * GB, true);

      await expect(load(local())).rejects.toThrow(/Model loading refused/);

      expect(alertSpy).toHaveBeenCalledTimes(1);
      expect(alertSpy.mock.calls[0][1]).toContain('only 1.2 GB is free');
      expect(initLlama).not.toHaveBeenCalled();
    });
  });

  describe('prepareMetadataForCheck', () => {
    it('reads a missing header and returns the store record', async () => {
      (loadLlamaModelInfo as jest.Mock).mockResolvedValue({});
      const model = local({ggufMetadata: undefined});
      runInAction(() => {
        modelStore.models = [model];
      });

      const prepared = await modelStore.prepareMetadataForCheck({...model});

      expect(loadLlamaModelInfo).toHaveBeenCalledTimes(1);
      expect(prepared).toBe(modelStore.models[0]);
    });

    it('leaves a record with current metadata, or not downloaded, alone', async () => {
      const current = local();
      const notDownloaded = local({
        ggufMetadata: undefined,
        isDownloaded: false,
      });

      expect(await modelStore.prepareMetadataForCheck(current)).toBe(current);
      expect(await modelStore.prepareMetadataForCheck(notDownloaded)).toBe(
        notDownloaded,
      );
      expect(loadLlamaModelInfo).not.toHaveBeenCalled();
    });
  });
});
