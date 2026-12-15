import React from 'react';
import {
  render as baseRender,
  waitFor,
  act,
} from '../../../../../../jest/test-utils';
import {DetailsView} from '../DetailsView';
import {
  mockHFModel1,
  mockHFModel2,
} from '../../../../../../jest/fixtures/models';
import {
  formatNumber,
  timeAgo,
  probeRemoteMTPCapability,
  probeRemoteGGUFClassification,
  normalizeModelSiblings,
} from '../../../../../utils';
import type {MTPRemoteCapability} from '../../../../../utils/mtp';
import {l10n} from '../../../../../locales';

jest.mock('../../../../../utils', () => ({
  ...jest.requireActual('../../../../../utils'),
  probeRemoteMTPCapability: jest.fn().mockResolvedValue('not-capable'),
  probeRemoteGGUFClassification: jest.fn().mockResolvedValue(null),
}));

const mockProbe = probeRemoteMTPCapability as jest.MockedFunction<
  typeof probeRemoteMTPCapability
>;
const mockClassifyProbe = probeRemoteGGUFClassification as jest.MockedFunction<
  typeof probeRemoteGGUFClassification
>;

const render = (ui: React.ReactElement, options: any = {}) =>
  baseRender(ui, {withBottomSheetProvider: true, ...options});

describe('DetailsView', () => {
  beforeEach(() => {
    mockProbe.mockReset();
    mockProbe.mockResolvedValue('not-capable');
    mockClassifyProbe.mockReset();
    mockClassifyProbe.mockResolvedValue(null);
  });

  it('renders basic model information', () => {
    const {getByText} = render(<DetailsView hfModel={mockHFModel1} />);

    // Check author and model name are displayed
    expect(getByText(mockHFModel1.author)).toBeDefined();
    expect(getByText('hf-model-name-1')).toBeDefined();
  });

  it('renders model statistics', () => {
    const {getByText} = render(<DetailsView hfModel={mockHFModel1} />);

    // Check stats are displayed with correct formatting
    expect(
      getByText(timeAgo(mockHFModel1.lastModified, l10n.en, 'long')),
    ).toBeDefined();
    expect(getByText(formatNumber(mockHFModel1.downloads, 0))).toBeDefined();
    expect(getByText(formatNumber(mockHFModel1.likes, 0))).toBeDefined();
  });

  it('shows trending indicator for high trending score', () => {
    const {getByText} = render(
      <DetailsView hfModel={{...mockHFModel2, trendingScore: 21}} />,
    );

    // mockHFModel2 has trendingScore > 20
    expect(getByText('🔥')).toBeDefined();
  });

  it('renders model files section', () => {
    const {getByText, getByTestId} = render(
      <DetailsView hfModel={mockHFModel1} />,
    );

    expect(getByText('Available GGUF Files')).toBeDefined();
    // Check if file names are displayed using testIDs
    mockHFModel1.siblings.forEach(file => {
      expect(getByTestId(`model-file-card-${file.rfilename}`)).toBeDefined();
      expect(getByTestId(`model-file-name-${file.rfilename}`)).toBeDefined();
    });
  });

  describe('MTP capability badge', () => {
    it('shows the badge when the remote probe resolves capable', async () => {
      mockProbe.mockResolvedValue('capable');
      const {getByTestId} = render(<DetailsView hfModel={mockHFModel1} />);

      await waitFor(() => {
        expect(getByTestId('mtp-capability-badge')).toBeDefined();
      });
    });

    it('omits the badge when the remote probe resolves not capable', async () => {
      mockProbe.mockResolvedValue('not-capable');
      const {queryByTestId} = render(<DetailsView hfModel={mockHFModel1} />);

      // Let the probe settle, then assert the badge stayed absent.
      await act(async () => {
        await Promise.resolve();
      });
      expect(queryByTestId('mtp-capability-badge')).toBeNull();
    });

    it('does not act on a probe that resolves after unmount (cancelled flag)', async () => {
      // Hold the probe open, unmount, then resolve it capable. The cleanup's
      // cancelled flag must swallow the late result: no setState, no badge, no
      // crash. (react-test-renderer on React 18 no longer warns on a setState
      // against an unmounted component, so the regression-meaningful signal is
      // the toggle below.)
      let resolveProbe: (capability: MTPRemoteCapability) => void = () => {};
      mockProbe.mockReturnValue(
        new Promise<MTPRemoteCapability>(res => {
          resolveProbe = res;
        }),
      );

      const {unmount, toJSON} = render(<DetailsView hfModel={mockHFModel1} />);
      // Probe still pending → no badge yet.
      expect(JSON.stringify(toJSON())).not.toContain('mtp-capability-badge');

      unmount();
      await act(async () => {
        resolveProbe('capable');
        await Promise.resolve();
      });

      // After unmount the tree is gone and the late 'capable' result was dropped
      // by the cancelled flag rather than mounting a badge.
      expect(toJSON()).toBeNull();
    });

    it('drops a stale probe when the model switches while it is in flight', async () => {
      // Model A's probe is slow; the user switches to model B before it lands.
      // A's late 'capable' must not paint B's badge.
      let resolveA: (capability: MTPRemoteCapability) => void = () => {};
      mockProbe.mockReturnValueOnce(
        new Promise<MTPRemoteCapability>(res => {
          resolveA = res;
        }),
      );
      const {rerender, queryByTestId} = render(
        <DetailsView hfModel={mockHFModel1} />,
      );

      mockProbe.mockResolvedValueOnce('not-capable');
      rerender(<DetailsView hfModel={mockHFModel2} />);
      await act(async () => {
        await Promise.resolve();
      });

      await act(async () => {
        resolveA('capable');
        await Promise.resolve();
      });

      expect(queryByTestId('mtp-capability-badge')).toBeNull();
    });

    it('clears the previous badge while the new model probe is in flight', async () => {
      // Model A resolved capable BEFORE the switch; model B's probe is still
      // pending. B must not wear A's badge in the interim.
      mockProbe.mockResolvedValueOnce('capable');
      const {rerender, getByTestId, queryByTestId} = render(
        <DetailsView hfModel={mockHFModel1} />,
      );
      await waitFor(() => {
        expect(getByTestId('mtp-capability-badge')).toBeDefined();
      });

      mockProbe.mockReturnValueOnce(new Promise<MTPRemoteCapability>(() => {}));
      rerender(<DetailsView hfModel={mockHFModel2} />);

      expect(queryByTestId('mtp-capability-badge')).toBeNull();
    });

    it('re-mounting after a cancelled probe starts from no badge (no stale leak)', async () => {
      // A probe deferred past the first unmount must not bleed into the next
      // mount: the fresh instance owns its own cancelled flag and pending probe.
      let resolveFirst: (capability: MTPRemoteCapability) => void = () => {};
      mockProbe.mockReturnValueOnce(
        new Promise<MTPRemoteCapability>(res => {
          resolveFirst = res;
        }),
      );
      const first = render(<DetailsView hfModel={mockHFModel1} />);
      first.unmount();

      // Second mount: probe resolves not capable.
      mockProbe.mockResolvedValueOnce('not-capable');
      const {queryByTestId} = render(<DetailsView hfModel={mockHFModel1} />);

      // Resolve the first (now-cancelled) probe capable; it must not surface.
      await act(async () => {
        resolveFirst('capable');
        await Promise.resolve();
      });

      expect(queryByTestId('mtp-capability-badge')).toBeNull();
    });
  });

  describe('helper filtering, add-ons, split sizes, and fit-first ordering', () => {
    it('hides dflash, mtp, mmproj, imatrix, and engram helpers from chat files and shows them only as add-ons', async () => {
      const siblings = normalizeModelSiblings('unsloth/Qwen4-35B-A3B-GGUF', [
        {
          rfilename: 'MTP/dflash-Qwen4-35B-A3B-Q4_K_M.gguf',
          size: 240_360_000,
          canFitInStorage: true,
        },
        {
          rfilename: 'MTP/mtp-Qwen4-35B-A3B-Q4_K.gguf',
          size: 1_578_430_000,
          canFitInStorage: true,
        },
        {
          rfilename: 'mmproj-BF16.gguf',
          size: 902_820_000,
          canFitInStorage: true,
        },
        {
          rfilename: 'imatrix-Qwen4.gguf',
          size: 20_000_000,
          canFitInStorage: true,
        },
        {
          rfilename: 'engram/Qwen4-engram.gguf',
          size: 100_000_000,
          canFitInStorage: true,
        },
        {
          rfilename: 'UD-Q4_K_M/Qwen4-35B-A3B-UD-Q4_K_M-00001-of-00002.gguf',
          size: 23_664_000_000,
          canFitInStorage: true,
        },
        {
          rfilename: 'UD-Q4_K_M/Qwen4-35B-A3B-UD-Q4_K_M-00002-of-00002.gguf',
          size: 11_520_000_000,
          canFitInStorage: true,
        },
      ]).map(s => ({...s, canFitInStorage: true}));

      const qwen4Repo = {
        ...mockHFModel1,
        id: 'unsloth/Qwen4-35B-A3B-GGUF',
        author: 'unsloth',
        siblings,
      };

      const {queryByTestId, getByTestId} = render(
        <DetailsView hfModel={qwen4Repo} />,
      );

      // Helper files NEVER appear as standalone chat model cards.
      expect(
        queryByTestId('model-file-card-MTP/dflash-Qwen4-35B-A3B-Q4_K_M.gguf'),
      ).toBeNull();
      expect(
        queryByTestId('model-file-card-MTP/mtp-Qwen4-35B-A3B-Q4_K.gguf'),
      ).toBeNull();
      expect(queryByTestId('model-file-card-mmproj-BF16.gguf')).toBeNull();
      expect(queryByTestId('model-file-card-imatrix-Qwen4.gguf')).toBeNull();
      expect(
        queryByTestId('model-file-card-engram/Qwen4-engram.gguf'),
      ).toBeNull();

      // The split model appears as 1 grouped entry with summed size (23.66 + 11.52 = 35.18 GB + mmproj).
      expect(
        getByTestId(
          'model-file-card-UD-Q4_K_M/Qwen4-35B-A3B-UD-Q4_K_M-00001-of-00002.gguf',
        ),
      ).toBeDefined();

      // Helpers are shown only inside the Add-ons section.
      expect(getByTestId('repo-addons-section')).toBeDefined();
      expect(
        getByTestId('repo-addon-item-MTP/dflash-Qwen4-35B-A3B-Q4_K_M.gguf'),
      ).toBeDefined();
      expect(getByTestId('repo-addon-item-mmproj-BF16.gguf')).toBeDefined();
    });

    it('hides a generically named file when remote GGUF header probe proves it is a helper', async () => {
      mockClassifyProbe.mockResolvedValue({
        classification: {
          role: 'draft',
          source: 'metadata',
          reason: 'Speculative draft helper (arch=dflash)',
          isStandaloneChat: false,
        },
        metadata: {architecture: 'dflash', ggufRole: 'draft'},
      });

      const disguisedRepo = {
        ...mockHFModel1,
        id: 'test/disguised-helper-repo',
        siblings: [
          {
            rfilename: 'small-240m.gguf',
            size: 240_360_000,
            canFitInStorage: true,
          },
        ],
      };

      const {queryByTestId, getByTestId} = render(
        <DetailsView hfModel={disguisedRepo} />,
      );

      await waitFor(() => {
        expect(getByTestId('repo-addon-item-small-240m.gguf')).toBeDefined();
        expect(queryByTestId('model-file-card-small-240m.gguf')).toBeNull();
      });
    });
  });
});
