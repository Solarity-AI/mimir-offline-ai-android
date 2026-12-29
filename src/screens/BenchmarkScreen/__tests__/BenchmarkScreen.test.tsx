import React from 'react';

import {cloneDeep} from 'lodash';
import {LlamaContext} from 'llama.rn';

import {act, fireEvent, render, waitFor} from '../../../../jest/test-utils';
import {
  mockResult,
  mockSubmittedResult,
} from '../../../../jest/fixtures/benchmark';

import {BenchmarkScreen} from '../BenchmarkScreen';

import {asrStore, benchmarkStore, modelStore} from '../../../store';
import {l10n} from '../../../locales';
import {mockLlamaContextParams} from '../../../../jest/fixtures/models';

describe('BenchmarkScreen', () => {
  const originalEngine = modelStore.engine;

  afterAll(() => {
    modelStore.engine = originalEngine;
  });

  beforeEach(() => {
    benchmarkStore.results = [
      cloneDeep(mockResult),
      cloneDeep(mockSubmittedResult),
    ];
    jest.clearAllMocks();

    // Reset modelStore state to avoid cross-test leakage
    modelStore.isContextLoading = false;
    modelStore.loadingModel = undefined;
    modelStore.activeModelId = undefined;
    modelStore.context = undefined;
    // The real store sets the engine together with the context.
    modelStore.engine = {stopCompletion: jest.fn()} as any;
    (modelStore as any).resetGenerationSlot();

    // Ensure initContext has a resolved default implementation
    (modelStore.initContext as jest.Mock).mockReset?.();
    (modelStore.initContext as jest.Mock).mockResolvedValue(Promise.resolve());
  });

  describe('Model Initialization', () => {
    it('should show loading indicator during model initialization', async () => {
      const initPromise = new Promise(resolve => setTimeout(resolve, 100));
      (modelStore.initContext as jest.Mock).mockReturnValue(initPromise);
      modelStore.isContextLoading = true;
      modelStore.loadingModel = modelStore.models[0];

      const {getByTestId} = render(<BenchmarkScreen />);

      // Verify loading indicator is shown
      expect(getByTestId('loading-indicator-model-init')).toBeDefined();

      // Wait for initialization to complete
      await initPromise;
    });

    it('should hide loading indicator after model initialization completes', async () => {
      // Loading context
      modelStore.isContextLoading = true;
      modelStore.loadingModel = modelStore.models[0];

      const {getByTestId, queryByTestId} = render(<BenchmarkScreen />);
      expect(getByTestId('loading-indicator-model-init')).toBeDefined();

      // Complete loading
      await act(async () => {
        modelStore.isContextLoading = false;
        modelStore.loadingModel = undefined;
      });

      // Verify loading indicator is removed
      await waitFor(
        () => {
          expect(queryByTestId('loading-indicator-model-init')).toBeNull();
        },
        {timeout: 5000},
      );
    });

    it('should show model selector with available models', () => {
      const {getByText} = render(<BenchmarkScreen />);

      // Open model selector
      fireEvent.press(getByText('Select Model'));

      // Verify available models are shown
      modelStore.availableModels.forEach(model => {
        expect(getByText(model.name)).toBeDefined();
      });
    });

    it('should show placeholder when no models are available', () => {
      const originalModels = modelStore.models;
      modelStore.models = [];

      const {getByText} = render(<BenchmarkScreen />);

      // Open model selector
      fireEvent.press(getByText('Select Model'));

      // Verify placeholder is shown
      expect(getByText('No models downloaded')).toBeDefined();

      // Restore
      modelStore.models = originalModels;
    });

    it('should initialize model when selected', async () => {
      const {getByText} = render(<BenchmarkScreen />);
      const modelToSelect = modelStore.availableModels[0];

      // Open model selector and select a model
      fireEvent.press(getByText('Select Model'));
      fireEvent.press(getByText(modelToSelect.name));

      // Verify selectModel was called
      expect(modelStore.selectModel).toHaveBeenCalledWith(modelToSelect);
    });
  });

  describe('Benchmark Execution', () => {
    it('should show benchmark loading indicator during execution', async () => {
      modelStore.activeModelId = modelStore.models[0].id;
      modelStore.context = new LlamaContext(mockLlamaContextParams);

      const {getByText, getByTestId} = render(<BenchmarkScreen />);

      // Start benchmark
      fireEvent.press(getByTestId('start-test-button'));

      expect(getByTestId('loading-indicator-benchmark')).toBeDefined();
      expect(getByText('Please keep this screen open.')).toBeDefined();
    });

    it('should disable start button during benchmark execution', async () => {
      modelStore.activeModelId = modelStore.models[0].id;
      modelStore.context = new LlamaContext(mockLlamaContextParams);
      const {getByTestId} = render(<BenchmarkScreen />);
      const startButton = getByTestId('start-test-button');

      // Start benchmark
      fireEvent.press(startButton);

      console.log(startButton.props.accessibilityState.disabled);
      await waitFor(() => {
        expect(startButton.props.accessibilityState.disabled).toBe(true);
      });
    });

    it('records the result when bench resolves', async () => {
      modelStore.activeModelId = modelStore.models[0].id;
      const context = new LlamaContext(mockLlamaContextParams);
      (context.bench as jest.Mock).mockResolvedValue({
        speedPp: 100,
        speedTg: 10,
      });
      modelStore.context = context;
      const {getByTestId} = render(<BenchmarkScreen />);

      fireEvent.press(getByTestId('start-test-button'));

      await waitFor(() => {
        expect(benchmarkStore.addResult).toHaveBeenCalledWith(
          expect.objectContaining({ppAvg: 100, tgAvg: 10}),
        );
      });
    });

    describe('when bench rejects', () => {
      let consoleError: jest.SpyInstance;

      beforeEach(() => {
        consoleError = jest
          .spyOn(console, 'error')
          .mockImplementation(() => {});
        modelStore.activeModelId = modelStore.models[0].id;
      });

      afterEach(() => {
        consoleError.mockRestore();
      });

      it('shows an error, records nothing and re-enables start when bench rejects', async () => {
        const context = new LlamaContext(mockLlamaContextParams);
        const busy = new Error('Context is busy');
        (context.bench as jest.Mock).mockRejectedValue(busy);
        modelStore.context = context;
        const {getByTestId} = render(<BenchmarkScreen />);
        const startButton = getByTestId('start-test-button');

        fireEvent.press(startButton);

        await waitFor(() => {
          expect(getByTestId('benchmark-run-error')).toHaveTextContent(
            l10n.en.benchmark.messages.testFailed,
          );
        });
        expect(startButton.props.accessibilityState.disabled).toBe(false);
        expect(consoleError).toHaveBeenCalledWith('Benchmark error:', busy);
        expect(benchmarkStore.addResult).not.toHaveBeenCalled();
      });

      it('clears the error when the next run succeeds', async () => {
        const context = new LlamaContext(mockLlamaContextParams);
        (context.bench as jest.Mock).mockRejectedValue(
          new Error('Context is busy'),
        );
        modelStore.context = context;
        const {getByTestId, queryByTestId} = render(<BenchmarkScreen />);

        fireEvent.press(getByTestId('start-test-button'));
        await waitFor(() => {
          expect(getByTestId('benchmark-run-error')).toBeTruthy();
        });

        (context.bench as jest.Mock).mockResolvedValue({
          speedPp: 100,
          speedTg: 10,
        });
        fireEvent.press(getByTestId('start-test-button'));

        await waitFor(() => {
          expect(benchmarkStore.addResult).toHaveBeenCalled();
        });
        expect(queryByTestId('benchmark-run-error')).toBeNull();
      });

      it('hides the error as soon as the next run starts', async () => {
        const context = new LlamaContext(mockLlamaContextParams);
        (context.bench as jest.Mock).mockRejectedValue(
          new Error('Context is busy'),
        );
        modelStore.context = context;
        const {getByTestId, queryByTestId} = render(<BenchmarkScreen />);

        fireEvent.press(getByTestId('start-test-button'));
        await waitFor(() => {
          expect(getByTestId('benchmark-run-error')).toBeTruthy();
        });

        let rejectNext: (reason: unknown) => void = () => {};
        (context.bench as jest.Mock).mockReturnValue(
          new Promise((_resolve, reject) => {
            rejectNext = reject;
          }),
        );
        fireEvent.press(getByTestId('start-test-button'));

        await waitFor(() => {
          expect(
            getByTestId('start-test-button').props.accessibilityState.disabled,
          ).toBe(true);
        });
        expect(queryByTestId('benchmark-run-error')).toBeNull();

        await act(async () => {
          rejectNext(new Error('Context is busy'));
        });
        await waitFor(() => {
          expect(getByTestId('benchmark-run-error')).toBeTruthy();
        });
      });

      it('shows the error when bench rejects with a non-Error value', async () => {
        const context = new LlamaContext(mockLlamaContextParams);
        (context.bench as jest.Mock).mockRejectedValue('busy');
        modelStore.context = context;
        const {getByTestId} = render(<BenchmarkScreen />);

        fireEvent.press(getByTestId('start-test-button'));

        await waitFor(() => {
          expect(getByTestId('benchmark-run-error')).toHaveTextContent(
            l10n.en.benchmark.messages.testFailed,
          );
        });
        expect(benchmarkStore.addResult).not.toHaveBeenCalled();
        expect(consoleError).not.toHaveBeenCalled();
      });
    });
  });

  describe('taking turns on the model', () => {
    const measured = {speedPp: 100, speedTg: 10};
    let bench: jest.Mock;
    let settle: () => void;
    let consoleError: jest.SpyInstance;

    beforeEach(() => {
      settle = () => {};
      consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
      const context = new LlamaContext(mockLlamaContextParams);
      context.gpu = false;
      bench = context.bench as jest.Mock;
      bench.mockReset().mockResolvedValue(measured);
      modelStore.activeModelId = modelStore.models[0].id;
      modelStore.context = context;
    });

    // A test that failed halfway leaves no run, and no timer, behind.
    afterEach(async () => {
      await act(async () => settle());
      consoleError.mockRestore();
    });

    it('shows the expected time without calling the benchmark uninterruptible', () => {
      const view = render(<BenchmarkScreen />);
      expect(
        view.queryByText(l10n.en.benchmark.messages.testWarning),
      ).toBeNull();
      expect(
        view.getByText(
          '2–5 ' +
            l10n.en.common.minutes +
            ' · ' +
            l10n.en.benchmark.messages.keepScreenOpen,
        ),
      ).toBeTruthy();
      expect(view.queryByTestId('cancel-test-button')).toBeNull();
    });

    it.each(['finishes', 'returns zero', 'rejects', 'stop fails'])(
      'cancels once and waits for the benchmark when it %s',
      async outcome => {
        const stop = jest.mocked(modelStore.context!.stopCompletion);
        if (outcome === 'stop fails')
          stop.mockRejectedValueOnce(new Error('busy'));
        bench.mockReturnValueOnce(
          new Promise((resolve, reject) => {
            settle = () =>
              outcome === 'rejects'
                ? reject(new Error('cancelled'))
                : resolve(
                    outcome === 'returns zero'
                      ? {speedPp: 0, speedTg: 0}
                      : measured,
                  );
          }),
        );
        const view = render(<BenchmarkScreen />);
        const start = () =>
          fireEvent.press(view.getByTestId('start-test-button'));
        await act(async () => {
          start();
        });
        expect(bench).toHaveBeenCalledTimes(1);
        await act(async () => {
          fireEvent.press(view.getByTestId('cancel-test-button'));
        });
        expect(stop).toHaveBeenCalledTimes(1);
        expect(
          view.getByText(l10n.en.components.pendingIndicator.stopping),
        ).toBeTruthy();
        expect(view.getByTestId('cancel-test-button')).toBeDisabled();
        fireEvent.press(view.getByTestId('cancel-test-button'));
        expect(stop).toHaveBeenCalledTimes(1);
        expect(modelStore.tryAcquireGeneration()).toBeNull();
        expect(benchmarkStore.addResult).not.toHaveBeenCalled();
        await act(async () => settle());
        expect(modelStore.isGenerationBusy).toBe(false);
        expect(view.queryByTestId('cancel-test-button')).toBeNull();
        expect(view.queryByTestId('benchmark-run-error')).toBeNull();
        expect(benchmarkStore.addResult).not.toHaveBeenCalled();
        await act(async () => {
          start();
        });
        expect(benchmarkStore.addResult).toHaveBeenCalledTimes(1);
      },
    );

    it('stops a running benchmark on model release and discards partial speeds', async () => {
      const context = modelStore.context!;
      bench.mockReturnValueOnce(
        new Promise(resolve => {
          settle = () => resolve(measured);
        }),
      );
      const view = render(<BenchmarkScreen />);
      await act(async () => {
        fireEvent.press(view.getByTestId('start-test-button'));
      });
      await act(async () => {
        modelStore.abortActiveGeneration();
      });
      expect(context.stopCompletion).toHaveBeenCalledTimes(1);
      expect(modelStore.isGenerationBusy).toBe(true);
      await act(async () => {
        settle();
      });
      expect(modelStore.isGenerationBusy).toBe(false);
      expect(benchmarkStore.addResult).not.toHaveBeenCalled();
      expect(view.getByTestId('benchmark-run-error')).toBeTruthy();
    });

    it.each([
      ['empty benchmark', {}, false],
      ['no completed runs', {speedPp: 0, speedTg: 0}, false],
      ['missing prompt speed', {speedTg: 10}, false],
      ['missing generation speed', {speedPp: 100}, false],
      ['not a number', {speedPp: Number.NaN, speedTg: 10}, false],
      ['infinite speed', {speedPp: 100, speedTg: Infinity}, false],
      ['negative speed', {speedPp: -50, speedTg: 10}, false],
      ['zero decode speed', {speedPp: 100, speedTg: 0}, false],
      ['small positive speeds', {speedPp: 0.12, speedTg: 0.01}, true],
      ['normal speeds', measured, true],
    ] as const)(
      'handles %s and permits another benchmark',
      async (_, response, save) => {
        bench.mockResolvedValueOnce(response);
        const view = render(<BenchmarkScreen />);
        const start = () =>
          fireEvent.press(view.getByTestId('start-test-button'));
        await act(async () => {
          start();
        });
        expect(bench).toHaveBeenCalledTimes(1);
        expect(
          view.getByTestId('start-test-button').props.accessibilityState
            .disabled,
        ).toBe(false);
        expect(asrStore.chatBusyOnCpu).toBe(false);
        expect(Boolean(view.queryByTestId('benchmark-run-error'))).toBe(!save);
        expect(benchmarkStore.addResult).toHaveBeenCalledTimes(save ? 1 : 0);
        await act(async () => {
          start();
        });
        expect(bench).toHaveBeenCalledTimes(2);
        expect(view.queryByTestId('benchmark-run-error')).toBeNull();
        expect(benchmarkStore.addResult).toHaveBeenLastCalledWith(
          expect.objectContaining({ppAvg: 100, tgAvg: 10}),
        );
        expect(benchmarkStore.addResult).toHaveBeenCalledTimes(save ? 2 : 1);
      },
    );

    it.each(['ends', 'fails'])(
      'makes a server request and dictation wait until the test %s',
      async outcome => {
        bench.mockReturnValue(
          new Promise((resolve, reject) => {
            settle = () =>
              outcome === 'ends'
                ? resolve(measured)
                : reject(new Error('bench failed'));
          }),
        );
        const {getByTestId} = render(<BenchmarkScreen />);
        await act(async () => {
          fireEvent.press(getByTestId('start-test-button'));
        });
        expect(bench).toHaveBeenCalledTimes(1);
        expect(asrStore.chatBusyOnCpu).toBe(true);

        const granted = jest.fn();
        const request = modelStore.acquireGeneration().then(lease => {
          granted();
          lease?.end();
        });
        await act(async () => {});
        expect(granted).not.toHaveBeenCalled();

        await act(async () => {
          settle();
          await request;
        });
        expect(granted).toHaveBeenCalledTimes(1);
        expect(asrStore.chatBusyOnCpu).toBe(false);
      },
    );

    it('does not start during an answer, and says to wait', async () => {
      const answer = modelStore.tryAcquireGeneration()!;
      const {getByTestId, queryByTestId} = render(<BenchmarkScreen />);

      await act(async () => {
        fireEvent.press(getByTestId('start-test-button'));
      });
      expect(bench).not.toHaveBeenCalled();
      expect(answer.signal.aborted).toBe(false);
      expect(getByTestId('benchmark-run-error')).toHaveTextContent(
        l10n.en.benchmark.messages.testFailed,
      );

      answer.end();
      await act(async () => {
        fireEvent.press(getByTestId('start-test-button'));
      });
      expect(bench).toHaveBeenCalledTimes(1);
      expect(queryByTestId('benchmark-run-error')).toBeNull();
    });

    describe('while speech is written down', () => {
      let finishDecode: () => Promise<void>;

      beforeEach(() => {
        let written!: () => void;
        const decode = asrStore.trackDecode(
          () => new Promise<void>(resolve => (written = resolve)),
        );
        finishDecode = async () => {
          written();
          await decode;
        };
      });

      afterEach(() => finishDecode());

      it('cancels the wait without stopping dictation or starting the benchmark', async () => {
        const view = render(<BenchmarkScreen />);
        await act(async () => {
          fireEvent.press(view.getByTestId('start-test-button'));
        });
        expect(bench).not.toHaveBeenCalled();
        await act(async () => {
          fireEvent.press(view.getByTestId('cancel-test-button'));
        });
        expect(modelStore.isGenerationBusy).toBe(false);
        expect(asrStore.decodingOnCpu).toBe(true);
        expect(modelStore.context!.stopCompletion).not.toHaveBeenCalled();
        expect(view.queryByTestId('benchmark-run-error')).toBeNull();
        await act(finishDecode);
        expect(bench).not.toHaveBeenCalled();
        expect(benchmarkStore.addResult).not.toHaveBeenCalled();
      });

      it('starts only when the speech is written down', async () => {
        const {getByTestId} = render(<BenchmarkScreen />);
        await act(async () => {
          fireEvent.press(getByTestId('start-test-button'));
        });
        expect(getByTestId('loading-indicator-benchmark')).toBeTruthy();
        expect(bench).not.toHaveBeenCalled();

        await act(finishDecode);
        await waitFor(() =>
          expect(benchmarkStore.addResult).toHaveBeenCalledTimes(1),
        );
        expect(modelStore.isGenerationBusy).toBe(false);
      });

      it('does not start when the model is released during the wait', async () => {
        const {getByTestId} = render(<BenchmarkScreen />);
        await act(async () => {
          fireEvent.press(getByTestId('start-test-button'));
        });
        await act(async () => {
          modelStore.abortActiveGeneration();
        });
        expect(modelStore.isGenerationBusy).toBe(false);
        expect(getByTestId('benchmark-run-error')).toBeTruthy();

        await act(finishDecode);
        expect(bench).not.toHaveBeenCalled();
      });
    });
  });

  describe('Memory Usage Tracking', () => {
    beforeAll(() => {});

    it('should display memory usage in results', async () => {
      const result = {
        ...mockResult,
        peakMemoryUsage: {
          total: 8 * 1000 * 1000 * 1000,
          used: 4 * 1000 * 1000 * 1000,
          percentage: 50,
        },
      };
      benchmarkStore.results = [result];

      const {getByText} = render(<BenchmarkScreen />);

      // Verify memory usage display
      expect(getByText('Peak Memory')).toBeDefined();
      expect(getByText('50.0%')).toBeDefined();
      expect(getByText('4 GB / 8 GB')).toBeDefined();
    });
  });

  describe('Advanced Settings', () => {
    it('should apply preset configurations correctly', async () => {
      modelStore.activeModelId = modelStore.models[0].id;
      modelStore.context = new LlamaContext(mockLlamaContextParams);

      const {getByText, getByTestId} = render(<BenchmarkScreen />);

      // Open advanced settings
      fireEvent.press(getByTestId('advanced-settings-button'));
      await waitFor(() =>
        expect(getByTestId('advanced-settings-dialog')).toBeDefined(),
      );

      // Select Fast preset
      fireEvent.press(getByText('Fast'));

      // Verify preset values
      await waitFor(() => {
        const ppSlider = getByTestId('pp-slider');
        const tgSlider = getByTestId('tg-slider');
        expect(ppSlider.props.value).toBe(1);
        expect([0, undefined]).toContain(tgSlider.props.value); // slider could be undefined if it is zero or minimum value?
      });
    });
  });

  describe('Device Info Integration', () => {
    it('renders device info card', () => {
      const {getByText} = render(<BenchmarkScreen />);
      expect(getByText('Device Information')).toBeDefined();
    });
  });

  describe('Result Management', () => {
    it('renders benchmark results when available', async () => {
      benchmarkStore.results = [mockResult];
      const {getByText} = render(<BenchmarkScreen />);

      await waitFor(() => {
        expect(getByText('Test Results')).toBeDefined();
        expect(getByText(mockResult.modelName)).toBeDefined();
      });
    });

    it('should delete individual result', async () => {
      // Add results to store
      benchmarkStore.results = [mockResult, mockSubmittedResult];

      const {getAllByTestId, getAllByText} = render(<BenchmarkScreen />);

      // Delete first result
      const deleteButtons = getAllByTestId('delete-result-button');
      fireEvent.press(deleteButtons[0]);

      // Confirm deletion (dialog button is the last "Delete" text on screen)
      const allDeleteTexts = getAllByText('Delete');
      fireEvent.press(allDeleteTexts[allDeleteTexts.length - 1]);

      // Verify deletion
      expect(benchmarkStore.removeResult).toHaveBeenCalledWith(
        mockResult.timestamp,
      );
    });

    it('should cancel result deletion', async () => {
      // Add results to store
      benchmarkStore.results = [mockResult];

      const {getAllByTestId, getByText} = render(<BenchmarkScreen />);

      // Attempt to delete result
      const deleteButtons = getAllByTestId('delete-result-button');
      fireEvent.press(deleteButtons[0]);

      // Cancel deletion
      fireEvent.press(getByText('Cancel'));

      // Verify result was not deleted
      expect(benchmarkStore.removeResult).not.toHaveBeenCalled();
    });

    it('allows clearing all results after confirmation', async () => {
      benchmarkStore.results = [mockResult];
      const {getByTestId} = render(<BenchmarkScreen />);

      // Click clear all button
      const clearButton = getByTestId('clear-all-button');
      fireEvent.press(clearButton);

      // Confirm in the dialog
      const confirmButton = getByTestId('clear-all-dialog-confirm-button');
      fireEvent.press(confirmButton);

      expect(benchmarkStore.results.length).toBe(0);
    });

    it('should clear all results', async () => {
      // Add results to store
      benchmarkStore.results = [mockResult, mockSubmittedResult];

      const {getByTestId} = render(<BenchmarkScreen />);

      // Clear all results
      const clearAllButton = getByTestId('clear-all-button');
      fireEvent.press(clearAllButton);

      // Confirm clear all
      const confirmButton = getByTestId('clear-all-dialog-confirm-button');
      fireEvent.press(confirmButton);

      // Verify all results were cleared
      expect(benchmarkStore.clearResults).toHaveBeenCalled();
    });

    it('keeps results if clear all is cancelled', async () => {
      benchmarkStore.results = [mockResult];
      const {getByTestId} = render(<BenchmarkScreen />);

      // Click clear all button
      const clearButton = getByTestId('clear-all-button');
      fireEvent.press(clearButton);

      // Cancel in the dialog
      const cancelButton = getByTestId('clear-all-dialog-cancel-button');
      fireEvent.press(cancelButton);

      expect(benchmarkStore.results.length).toBe(1);
    });
  });
});
