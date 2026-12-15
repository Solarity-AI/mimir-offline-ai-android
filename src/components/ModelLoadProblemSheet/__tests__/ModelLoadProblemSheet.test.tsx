import React from 'react';
import Clipboard from '@react-native-clipboard/clipboard';
import {render as baseRender, fireEvent} from '../../../../jest/test-utils';

import {ModelLoadProblemSheet} from '../ModelLoadProblemSheet';
import {diagnoseModelLoadError} from '../../../utils/modelLoadErrors';
import type {ErrorState} from '../../../utils/errors';

const render = (ui: React.ReactElement, options: any = {}) =>
  baseRender(ui, {withBottomSheetProvider: true, ...options});

describe('ModelLoadProblemSheet (offline 6-answer problem report)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('shows the 6 answers, engine error toggle, copy button, zero PocketPal branding, and sends nothing over network', () => {
    const fetchSpy = jest.spyOn(globalThis, 'fetch' as any);
    const diagnosis = diagnoseModelLoadError({
      error: new Error('Failed to load model'),
      model: {
        name: 'mmproj-BF16',
        filename: 'mmproj-BF16.gguf',
        size: 902_820_000,
        ggufRole: 'projector',
      },
    });
    const error: ErrorState = {
      code: 'unknown',
      context: 'modelInit',
      message: diagnosis.plainMessage,
      recoverable: true,
      metadata: {
        modelId: 'unsloth/Qwen4-35B-A3B-GGUF/mmproj-BF16.gguf',
        modelName: 'mmproj-BF16',
        modelFilename: 'mmproj-BF16.gguf',
        modelSize: 902_820_000,
        diagnosis,
        rawError: 'Failed to load model',
        occurredAt: new Date(2026, 11, 14, 20, 43).toISOString(),
        contextParams: {
          n_ctx: 2048,
          n_batch: 512,
          n_threads: 6,
          n_gpu_layers: 0,
          devices: ['CPU'],
          use_mmap: false,
        },
      },
    };

    const {getByTestId, queryByText, getByText, toJSON} = render(
      <ModelLoadProblemSheet
        isVisible={true}
        onClose={jest.fn()}
        error={error}
        screen="Models"
      />,
    );

    // No PocketPal name and no Submit Report button anywhere.
    expect(JSON.stringify(toJSON())).not.toMatch(/PocketPal/i);
    expect(queryByText('Submit Report')).toBeNull();

    // Offline notice + plain summary + all 6 answers present.
    expect(getByTestId('offline-report-note')).toBeDefined();
    expect(getByTestId('plain-load-error-summary')).toBeDefined();
    expect(getByTestId('report-row-what')).toBeDefined();
    expect(getByTestId('report-row-how')).toBeDefined();
    expect(getByTestId('report-row-why')).toBeDefined();
    expect(getByTestId('report-row-where')).toBeDefined();
    expect(getByTestId('report-row-when')).toBeDefined();
    expect(getByTestId('report-row-who')).toBeDefined();

    // Engine error details hidden by default, revealed on tap.
    expect(queryByText('Failed to load model')).toBeNull();
    fireEvent.press(getByTestId('toggle-engine-error-details'));
    expect(getByTestId('engine-error-details')).toBeDefined();
    expect(getByText('Failed to load model')).toBeDefined();

    // Copy report copies the 6-answer Markdown to clipboard and never calls fetch.
    fireEvent.press(getByTestId('copy-problem-report'));
    expect(Clipboard.setString).toHaveBeenCalledTimes(1);
    const copied = (Clipboard.setString as jest.Mock).mock
      .calls[0][0] as string;
    expect(copied).toContain('| What |');
    expect(copied).toContain('| How |');
    expect(copied).toContain('| Why |');
    expect(copied).toContain('| Where |');
    expect(copied).toContain('| When |');
    expect(copied).toContain('| Who | loader |');
    expect(copied).toContain('mmproj-BF16.gguf');
    expect(copied).toContain('Failed to load model');
    expect(copied).not.toMatch(/PocketPal/i);
    expect(fetchSpy).not.toHaveBeenCalled();

    fetchSpy.mockRestore();
  });
});
