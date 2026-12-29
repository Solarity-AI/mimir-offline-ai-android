import {planMigration, summarizeScan} from '../plan';

describe('modelFolder plan', () => {
  describe('planMigration', () => {
    it('keeps only idle downloaded models with distinct private and visible paths', () => {
      const items = planMigration([
        {
          modelId: 'm1',
          isDownloaded: true,
          busy: false,
          privatePath: '/priv/a.gguf',
          visiblePath: '/vis/a.gguf',
        },
        {
          modelId: 'm2-busy',
          isDownloaded: true,
          busy: true,
          privatePath: '/priv/b.gguf',
          visiblePath: '/vis/b.gguf',
        },
        {
          modelId: 'm3-not-downloaded',
          isDownloaded: false,
          busy: false,
          privatePath: '/priv/c.gguf',
          visiblePath: '/vis/c.gguf',
        },
        {
          modelId: 'm4-already-visible',
          isDownloaded: true,
          busy: false,
          privatePath: '/vis/d.gguf',
          visiblePath: '/vis/d.gguf',
        },
        {
          modelId: 'm5-duplicate-source',
          isDownloaded: true,
          busy: false,
          privatePath: '/priv/a.gguf',
          visiblePath: '/vis/a2.gguf',
        },
        {
          modelId: 'm6-missing-paths',
          isDownloaded: true,
          busy: false,
          privatePath: undefined,
          visiblePath: '/vis/f.gguf',
        },
      ]);

      expect(items).toEqual([
        {source: '/priv/a.gguf', destination: '/vis/a.gguf'},
      ]);
    });
  });

  describe('summarizeScan', () => {
    it('separates new valid models from known ones and flags invalid files', () => {
      const summary = summarizeScan(
        [
          {path: '/vis/known.gguf', size: 1000, status: 'ok'},
          {path: '/vis/new-b.gguf', size: 2000, status: 'ok'},
          {
            path: '/vis/broken.gguf',
            size: 500,
            status: 'hash-mismatch',
            error: 'bad sha',
          },
          {path: '/vis/partial.gguf', size: 100, status: 'not-model'},
        ],
        [
          {path: '/vis/new-a.gguf', size: 3000, status: 'imported'},
          {path: '/vis/known.gguf', size: 1000, status: 'exists'},
        ],
        ['/vis/known.gguf'],
      );

      expect(summary).toEqual({
        toRegister: ['/vis/new-a.gguf', '/vis/new-b.gguf'],
        flagged: [
          {
            path: '/vis/broken.gguf',
            name: 'broken.gguf',
            status: 'hash-mismatch',
            error: 'bad sha',
          },
          {
            path: '/vis/partial.gguf',
            name: 'partial.gguf',
            status: 'not-model',
            error: undefined,
          },
        ],
        totalBytes: 6000,
        modelCount: 3,
      });
    });

    it('deduplicates a file present in both imported and scanned results', () => {
      const summary = summarizeScan(
        [{path: '/vis/a.gguf', size: 4096, status: 'ok'}],
        [{path: '/vis/a.gguf', size: 4096, status: 'imported'}],
        [],
      );

      expect(summary.modelCount).toBe(1);
      expect(summary.totalBytes).toBe(4096);
      expect(summary.toRegister).toEqual(['/vis/a.gguf']);
      expect(summary.flagged).toEqual([]);
    });

    it.each(['unreadable', 'not-model', 'size-mismatch', 'hash-mismatch'])(
      'QA-153 rejects an imported file when the scan reports %s',
      status => {
        const path = '/vis/copied.gguf';
        const other = {path: '/vis/other.gguf', size: 303, status: 'ok'};
        const summary = summarizeScan(
          [{path, size: 101, status, error: 'scan failed'}, other],
          [{path, size: 101, status: 'imported'}],
          [],
        );

        expect(summary).toEqual({
          toRegister: [other.path],
          flagged: [{path, name: 'copied.gguf', status, error: 'scan failed'}],
          modelCount: 1,
          totalBytes: other.size,
        });
      },
    );

    it('flags a known file when a scan invalidates its import', () => {
      const path = '/vis/known.gguf';
      const summary = summarizeScan(
        [{path, size: 128, status: 'size-mismatch'}],
        [{path, size: 256, status: 'imported'}],
        [path],
      );

      expect(summary.toRegister).toEqual([]);
      expect(summary.flagged).toEqual([
        {path, name: 'known.gguf', status: 'size-mismatch'},
      ]);
      expect(summary.modelCount).toBe(0);
      expect(summary.totalBytes).toBe(0);
    });

    it('clears a prior failure if a later entry succeeds and keeps failure if not', () => {
      const summary = summarizeScan(
        [{path: '/vis/a.gguf', size: 1024, status: 'ok'}],
        [
          {
            path: '/vis/a.gguf',
            size: 1024,
            status: 'failed',
            error: 'transient',
          },
        ],
        [],
      );
      expect(summary.flagged).toEqual([]);
      expect(summary.modelCount).toBe(1);
    });
  });
});
