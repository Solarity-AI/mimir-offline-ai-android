import {AppState} from 'react-native';
import {runInAction} from 'mobx';

import {modelStore} from '../../../store';
import {createModel} from '../../../../jest/fixtures/models';
import {LIBRARY_CATALOG} from '../../../utils/libraryCatalog';
import {ModelOrigin} from '../../../utils/types';
import {
  DEFAULT_PROOF_PROMPT,
  findProofModel,
  isImportablePath,
  localChatParams,
  parseProofRequest,
  progressCounter,
  runBackgroundProof,
} from '..';

const small = createModel({
  id: 'hf/LFM3-1.7B-Uncensored-AD-Q4_K_M.gguf',
  name: 'LFM3 1.7B Uncensored',
  filename: 'LFM3-1.7B-Uncensored-AD-Q4_K_M.gguf',
  isDownloaded: true,
  origin: ModelOrigin.HF,
});
const medium = createModel({
  id: 'hf/Qwen3.5-4B-Uncensored.Q8_0.gguf',
  name: 'Qwen3.5 4B Uncensored',
  filename: 'Qwen3.5-4B-Uncensored.Q8_0.gguf',
  isDownloaded: true,
  origin: ModelOrigin.HF,
});
const other4b = createModel({
  id: 'hf/DeepSeek-V4-Pro-Qwen3.5-4B.gguf',
  name: 'DeepSeek V4 Pro Qwen3.5 4B',
  filename: 'DeepSeek-V4-Pro-Qwen3.5-4B.gguf',
  isDownloaded: true,
  origin: ModelOrigin.HF,
});
const notDownloaded = createModel({
  id: 'hf/Ornith-1.5-9B-uncensored.Q6_K.gguf',
  name: 'Ornith 1.5 9B Uncensored',
  filename: 'Ornith-1.5-9B-uncensored.Q6_K.gguf',
  isDownloaded: false,
  origin: ModelOrigin.HF,
});

const proofLines = (spy: jest.SpyInstance) =>
  spy.mock.calls
    .map(call => String(call[0]))
    .filter(line => line.startsWith('[BackgroundProof] '))
    .map(line => JSON.parse(line.slice('[BackgroundProof] '.length)));

describe('parseProofRequest', () => {
  it('refuses a request without a model', () => {
    expect(parseProofRequest(undefined)).toBeNull();
    expect(parseProofRequest({model: '  '})).toBeNull();
  });

  it('defaults to 3 runs of the tides prompt and keeps runs within 0 to 10', () => {
    expect(parseProofRequest({model: 'LFM3'})).toEqual({
      models: ['LFM3'],
      runs: 3,
      prompt: DEFAULT_PROOF_PROMPT,
    });
    expect(parseProofRequest({model: 'LFM3', runs: 0})?.runs).toBe(0);
    expect(parseProofRequest({model: 'LFM3', runs: '0'})?.runs).toBe(0);
    expect(parseProofRequest({model: 'LFM3', runs: 50})?.runs).toBe(10);
    expect(parseProofRequest({model: 'LFM3', runs: ''})?.runs).toBe(3);
    expect(parseProofRequest({model: 'LFM3', runs: '   '})?.runs).toBe(3);
    expect(parseProofRequest({model: 'LFM3', runs: false})?.runs).toBe(3);
    expect(parseProofRequest({model: 'LFM3', runs: true})?.runs).toBe(3);
  });

  it('reads a comma list as models to load in order (a switch test)', () => {
    expect(
      parseProofRequest({model: 'LFM3, Qwen3.5 4B ,,LFM3'})?.models,
    ).toEqual(['LFM3', 'Qwen3.5 4B', 'LFM3']);
  });
});

describe('parseProofRequest threads (#124)', () => {
  it('reads an optional thread count of 1 to 16 and ignores anything else', () => {
    expect(parseProofRequest({model: 'LFM3'})?.threads).toBeUndefined();
    expect(parseProofRequest({model: 'LFM3', threads: 4})?.threads).toBe(4);
    expect(parseProofRequest({model: 'LFM3', threads: '4'})?.threads).toBe(4);
    expect(parseProofRequest({model: 'LFM3', threads: 64})?.threads).toBe(16);
    expect(parseProofRequest({model: 'LFM3', threads: 0})?.threads).toBe(
      undefined,
    );
    expect(parseProofRequest({model: 'LFM3', threads: 'x'})?.threads).toBe(
      undefined,
    );
    expect(parseProofRequest({model: 'LFM3', threads: ''})?.threads).toBe(
      undefined,
    );
    expect(parseProofRequest({model: 'LFM3', threads: true})?.threads).toBe(
      undefined,
    );
  });
});

describe('progressCounter (#124)', () => {
  it('reports tokens and characters so far once per interval', () => {
    let t = 0;
    const reports: Record<string, number>[] = [];
    const count = progressCounter(
      r => reports.push(r),
      10_000,
      () => t,
    );
    t = 4_000;
    count({content: 'Tides '});
    t = 9_000;
    count({reasoningContent: 'think'});
    expect(reports).toEqual([]);
    t = 10_000;
    count({content: 'Tides rise.', reasoningContent: 'think'});
    t = 15_000;
    count({content: 'Tides rise. And'});
    t = 21_000;
    count({content: 'Tides rise. And fall.'});
    expect(reports).toEqual([
      {tokens: 3, chars: 11, reasoning_chars: 5, ms: 10_000},
      {tokens: 5, chars: 21, reasoning_chars: 5, ms: 21_000},
    ]);
  });
});

describe('isImportablePath', () => {
  const dir = '/storage/emulated/0/Android/data/app/files';

  it('accepts only a .gguf directly inside the app files folder', () => {
    expect(isImportablePath(`${dir}/model.Q3_K_M.gguf`, dir)).toBe(true);
    expect(isImportablePath(`${dir}/sub/model.gguf`, dir)).toBe(false);
    expect(isImportablePath(`${dir}/model.bin`, dir)).toBe(false);
    expect(isImportablePath('/sdcard/Download/model.gguf', dir)).toBe(false);
    expect(isImportablePath(`${dir}/../x.gguf`, dir)).toBe(false);
    expect(isImportablePath(`${dir}/model.gguf`, undefined)).toBe(false);
  });
});

describe('findProofModel', () => {
  const models = [small, medium, other4b, notDownloaded];

  it('finds an exact id or file name first', () => {
    expect(findProofModel(models, medium.filename)).toBe(medium);
    expect(findProofModel(models, small.id)).toBe(small);
  });

  it('finds the only downloaded model that contains the needle', () => {
    expect(findProofModel(models, 'lfm3')).toBe(small);
    expect(findProofModel(models, 'Qwen3.5 4B Uncensored')).toBe(medium);
  });

  it('finds nothing for an ambiguous needle or a model that is not downloaded', () => {
    expect(findProofModel(models, 'Qwen3.5')).toBeUndefined();
    expect(findProofModel(models, 'Ornith')).toBeUndefined();
  });
});

describe('localChatParams', () => {
  it('sends 1 user message with no length limit, like a fresh local chat', () => {
    const params = localChatParams('Hello', small as any, 4096, 20);
    expect(params.messages).toEqual([{role: 'user', content: 'Hello'}]);
    expect(params.n_predict).toBe(-1);
    expect(params.reasoning_format).toBe('auto');
  });

  it("asks a catalog model with its maker's values, like a fresh local chat", () => {
    const entry = LIBRARY_CATALOG.find(m => m.sampler?.temperature === 0.1)!;
    const model = {...small, origin: 'hf', hash: entry.sha256} as any;
    expect(localChatParams('Hello', model, 4096, 20)).toMatchObject({
      temperature: 0.1,
      top_k: 50,
      penalty_repeat: 1.1,
    });
  });
});

describe('runBackgroundProof', () => {
  let logSpy: jest.SpyInstance;

  beforeEach(() => {
    logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.clearAllMocks();
    runInAction(() => {
      modelStore.models = [small, medium, other4b, notDownloaded] as any;
      modelStore.activeModelId = undefined;
      modelStore.context = undefined;
      modelStore.engine = undefined;
    });
  });

  afterEach(() => {
    logSpy.mockRestore();
  });

  it('refuses a needle that matches no single downloaded model and loads nothing', async () => {
    await runBackgroundProof({model: 'Qwen3.5'});

    expect(modelStore.selectModel).not.toHaveBeenCalled();
    const events = proofLines(logSpy).map(l => l.event);
    expect(events).toEqual(['start', 'library', 'refused', 'done']);
    // Auto-release is held off only for the run.
    expect(modelStore.disableAutoRelease).toHaveBeenCalledWith(
      'background-proof',
    );
    expect(modelStore.enableAutoRelease).toHaveBeenCalledWith(
      'background-proof',
    );
  });

  it('reports a load the memory check refuses and writes nothing', async () => {
    (modelStore.selectModel as jest.Mock).mockRejectedValueOnce(
      new Error('Model loading refused: needs 6.1 GB, 3.4 GB available'),
    );

    await runBackgroundProof({model: 'LFM3'});

    const refused = proofLines(logSpy).find(l => l.event === 'refused');
    expect(refused?.reason).toContain('Model loading refused');
    expect(modelStore.acquireGeneration).not.toHaveBeenCalled();
  });

  it('loads the model, writes each answer and logs its length, then frees the model in the background', async () => {
    const answer = 'Tides rise and fall. '.repeat(300);
    const completion = jest.fn(async () => ({
      text: answer,
      content: answer,
      reasoning_content: '',
      tokens_predicted: 1500,
      timings: {predicted_per_second: 12.5},
      stopped_eos: true,
      stopped_limit: 0,
      stopped_word: '',
    }));
    (modelStore.selectModel as jest.Mock).mockImplementationOnce(
      async (model: any) => {
        runInAction(() => {
          modelStore.activeModelId = model.id;
          modelStore.context = {
            id: 1,
            getFormattedChat: jest.fn().mockResolvedValue({prompt: 'p'}),
            tokenize: jest.fn().mockResolvedValue({tokens: [1, 2, 3]}),
          } as any;
          modelStore.engine = {
            completion,
            stopCompletion: jest.fn(),
          } as any;
        });
      },
    );
    Object.defineProperty(modelStore, 'isAutoReleaseEnabled', {
      configurable: true,
      get: () => true,
    });
    const appState = AppState.currentState;
    (AppState as any).currentState = 'background';

    try {
      await runBackgroundProof({model: 'LFM3', runs: 2});
    } finally {
      (AppState as any).currentState = appState;
      delete (modelStore as any).isAutoReleaseEnabled;
    }

    expect(modelStore.selectModel).toHaveBeenCalledWith(small);
    expect(completion).toHaveBeenCalledTimes(2);
    const runs = proofLines(logSpy).filter(l => l.event === 'run');
    expect(runs.map(r => r.run)).toEqual([1, 2]);
    expect(runs[0]).toMatchObject({
      chars: answer.length,
      tokens: 1500,
      tokens_per_second: 12.5,
      eos: true,
    });
    expect(modelStore.manualReleaseContext).toHaveBeenCalled();
  });

  it.each(['interrupted', 'replaced'])(
    'when %s, stops without counting a result or retrying on another model',
    async reason => {
      const completion = jest.fn(async () => {
        if (reason === 'replaced') {
          runInAction(() => {
            modelStore.activeModelId = medium.id;
            modelStore.lastUsedModelId = medium.id;
          });
        }
        return {
          content: 'answer',
          text: 'answer',
          interrupted: reason === 'interrupted',
        };
      });
      (modelStore.selectModel as jest.Mock).mockImplementationOnce(
        async (model: any) => {
          runInAction(() => {
            modelStore.activeModelId = model.id;
            modelStore.context = {id: 1} as any;
            modelStore.engine = {completion, stopCompletion: jest.fn()} as any;
          });
        },
      );
      await runBackgroundProof({model: 'LFM3', runs: 3});
      const events = proofLines(logSpy).map(l => l.event);
      expect(events).toContain('run_failed');
      expect(events).not.toContain('run');
      expect(completion).toHaveBeenCalledTimes(1);
      if (reason === 'replaced') {
        expect(modelStore.lastUsedModelId).toBe(medium.id);
        expect(modelStore.manualReleaseContext).not.toHaveBeenCalled();
      }
    },
  );

  it('loads with the asked thread count and drops the override afterwards (#124)', async () => {
    const seen: (number | undefined)[] = [];
    (modelStore.selectModel as jest.Mock).mockImplementationOnce(
      async (model: any) => {
        seen.push(modelStore.threadOverride);
        runInAction(() => {
          modelStore.activeModelId = model.id;
          modelStore.context = {id: 1} as any;
        });
      },
    );

    await runBackgroundProof({model: 'LFM3', runs: 0, threads: 4});

    expect(seen).toEqual([4]);
    expect(modelStore.threadOverride).toBeUndefined();
    const loaded = proofLines(logSpy).find(l => l.event === 'loaded');
    expect(loaded?.n_threads).toBe(4);
  });

  it('loads a comma list in order and keeps the model the app opens with', async () => {
    runInAction(() => {
      modelStore.lastUsedModelId = medium.id;
    });
    (modelStore.selectModel as jest.Mock).mockImplementation(
      async (model: any) => {
        runInAction(() => {
          modelStore.activeModelId = model.id;
          modelStore.lastUsedModelId = model.id;
          modelStore.context = {id: 1} as any;
        });
      },
    );

    await runBackgroundProof({
      model: 'LFM3,Qwen3.5 4B Uncensored,LFM3',
      runs: 0,
    });

    expect(
      (modelStore.selectModel as jest.Mock).mock.calls.map(c => c[0].id),
    ).toEqual([small.id, medium.id, small.id]);
    const loaded = proofLines(logSpy).filter(l => l.event === 'loaded');
    expect(loaded.map(l => l.previous)).toEqual([null, small.id, medium.id]);
    expect(modelStore.acquireGeneration).not.toHaveBeenCalled();
    expect(modelStore.lastUsedModelId).toBe(medium.id);
    (modelStore.selectModel as jest.Mock).mockReset();
  });

  it('awaits logWrites before returning when no model is named in the request', async () => {
    const RNFS = require('@dr.pogodin/react-native-fs');
    const origDir = RNFS.ExternalDirectoryPath;
    const origAppend = RNFS.appendFile;
    let finishAppend!: () => void;
    let resolved = false;
    RNFS.ExternalDirectoryPath = '/mock/external';
    RNFS.appendFile = jest.fn(
      () => new Promise<void>(resolve => (finishAppend = resolve)),
    );
    try {
      const run = runBackgroundProof({}).then(() => {
        resolved = true;
      });
      await Promise.resolve();
      await Promise.resolve();

      expect(RNFS.appendFile).toHaveBeenCalledTimes(1);
      expect(resolved).toBe(false);
      finishAppend();
      await run;
      expect(resolved).toBe(true);
    } finally {
      RNFS.ExternalDirectoryPath = origDir;
      RNFS.appendFile = origAppend;
    }
  });

  it('restores lastUsedModelId even if a second proof model fails to load after releasing', async () => {
    runInAction(() => {
      modelStore.lastUsedModelId = medium.id;
    });
    (modelStore.selectModel as jest.Mock)
      .mockImplementationOnce(async (model: any) => {
        runInAction(() => {
          modelStore.activeModelId = model.id;
          modelStore.lastUsedModelId = model.id;
          modelStore.context = {id: 1} as any;
        });
      })
      .mockImplementationOnce(async () => {
        runInAction(() => {
          modelStore.activeModelId = undefined;
          modelStore.context = undefined;
        });
        throw new Error('OOM');
      });

    await runBackgroundProof({
      model: 'LFM3,Qwen3.5 4B Uncensored',
      runs: 0,
    });

    expect(modelStore.lastUsedModelId).toBe(medium.id);
    (modelStore.selectModel as jest.Mock).mockReset();
  });
});
