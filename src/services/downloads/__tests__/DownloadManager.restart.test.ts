import {NativeEventEmitter, Platform} from 'react-native';

import {basicModel} from '../../../../jest/fixtures/models';
import native from '../../../specs/NativeDownloadModule';
import {SystemStopError} from '../../../utils/errors';
import {DownloadManager} from '../DownloadManager';

jest.mock('../../../specs/NativeDownloadModule', () => ({
  getActiveDownloads: jest.fn(),
  reattachDownloadObserver: jest.fn(),
  startDownload: jest.fn(),
  cancelDownload: jest.fn(),
  retryDownload: jest.fn(),
  resumeDownload: jest.fn(),
}));

jest.mock('../../../utils/androidPermission', () => ({
  ensureNotificationPermission: jest.fn().mockResolvedValue(undefined),
}));

const android = jest.mocked(native);
const saved = {
  id: 'saved-job',
  url: basicModel.downloadUrl!,
  destination: '/models/test-model-1.gguf',
  progress: 40,
  status: 'QUEUED',
};

describe('QA-163 Android download recovery after a restart', () => {
  const platform = Platform.OS;
  let manager: DownloadManager;
  const addListener = jest.fn();
  const onStart = jest.fn();
  const onProgress = jest.fn();
  const onComplete = jest.fn();
  const onError = jest.fn();
  const restore = () => manager.syncWithActiveDownloads([basicModel]);
  function emit(name: string, event: object) {
    const [, handle] = addListener.mock.calls.find(([key]) => key === name)!;
    handle({downloadId: saved.id, ...event});
  }
  beforeEach(() => {
    jest.clearAllMocks();
    Object.defineProperty(Platform, 'OS', {
      value: 'android',
      configurable: true,
    });
    (NativeEventEmitter as unknown as jest.Mock).mockReturnValue({
      addListener,
      removeAllListeners: jest.fn(),
    });
    android.getActiveDownloads.mockResolvedValue([saved]);
    android.reattachDownloadObserver.mockResolvedValue(true);
    manager = new DownloadManager();
    manager.setCallbacks({onStart, onProgress, onComplete, onError});
  });
  afterEach(() => {
    Object.defineProperty(Platform, 'OS', {
      value: platform,
      configurable: true,
    });
    expect(android.startDownload).not.toHaveBeenCalled();
    expect(android.retryDownload).not.toHaveBeenCalled();
    expect(android.resumeDownload).not.toHaveBeenCalled();
  });

  it('reconnects to the saved job in a fresh manager after the first observer failed', async () => {
    android.startDownload.mockResolvedValue({downloadId: saved.id});
    await manager.startDownload(basicModel, saved.destination);
    emit('onDownloadProgress', {
      bytesWritten: 40,
      totalBytes: 100,
      progress: 40,
    });
    expect(manager.getDownloadProgress(basicModel.id)).toBe(40);
    expect(android.startDownload).toHaveBeenCalledTimes(1);
    manager.cleanup();

    // Only the native row survives the old JS process.
    jest.clearAllMocks();
    manager = new DownloadManager();
    manager.setCallbacks({onProgress, onComplete});
    android.reattachDownloadObserver.mockRejectedValueOnce(
      new Error('not ready'),
    );
    await restore();
    expect(android.reattachDownloadObserver.mock.calls).toEqual([
      [saved.id],
      [saved.id],
    ]);
    expect(manager.getDownloadProgress(basicModel.id)).toBe(40);
    emit('onDownloadComplete', {filePath: saved.destination});
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(manager.activeJobs).toHaveLength(0);
  });

  it.each([
    [-2, 0],
    [105, 100],
    [NaN, 0],
  ])('bounds saved progress %s to %s', async (progress, bounded) => {
    android.getActiveDownloads.mockResolvedValue([{...saved, progress}]);
    await restore();
    expect(onProgress).toHaveBeenCalledWith(
      basicModel.id,
      expect.objectContaining({progress: bounded}),
    );
  });

  it.each(['QUEUED', 'RUNNING'])(
    'restores a %s transfer by its native ID and follows it to completion',
    async status => {
      android.getActiveDownloads.mockResolvedValue([{...saved, status}]);
      await restore();
      expect(android.reattachDownloadObserver).toHaveBeenCalledWith(saved.id);
      expect(onProgress).toHaveBeenCalledWith(
        basicModel.id,
        expect.objectContaining({
          progress: 40,
          bytesDownloaded: basicModel.size * 0.4,
        }),
      );
      emit('onDownloadProgress', {
        bytesWritten: 60,
        totalBytes: 100,
        progress: 60,
      });
      expect(manager.getDownloadProgress(basicModel.id)).toBe(60);
      emit('onDownloadComplete', {filePath: saved.destination});
      expect(onComplete).toHaveBeenCalledWith(basicModel.id);
      expect(manager.activeJobs).toHaveLength(0);
    },
  );
  it('recovers when the native list is unavailable on the first read', async () => {
    android.getActiveDownloads.mockRejectedValueOnce(new Error('not ready'));
    await restore();
    expect(android.reattachDownloadObserver).toHaveBeenCalledWith(saved.id);
    expect(manager.getDownloadProgress(basicModel.id)).toBe(40);
  });
  it('reconnects after one failed handoff without starting a second transfer', async () => {
    android.reattachDownloadObserver.mockRejectedValueOnce(
      new Error('not ready'),
    );
    await restore();
    expect(android.reattachDownloadObserver.mock.calls).toEqual([
      [saved.id],
      [saved.id],
    ]);
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
    emit('onDownloadComplete', {filePath: saved.destination});
    expect(onComplete).toHaveBeenCalledTimes(1);
  });
  it.each(['rejects', 'declines'])(
    'leaves the model available for Retry if Android repeatedly %s the handoff',
    async mode => {
      if (mode === 'rejects')
        android.reattachDownloadObserver.mockRejectedValue(
          new Error('unavailable'),
        );
      else android.reattachDownloadObserver.mockResolvedValue(false);
      await restore();
      expect(manager.isDownloading(basicModel.id)).toBe(false);
      expect(onError).toHaveBeenCalledWith(
        basicModel.id,
        expect.any(SystemStopError),
        40,
      );
      expect(android.reattachDownloadObserver).toHaveBeenCalledTimes(2);
    },
  );
  it('ignores a second snapshot after progress has moved on', async () => {
    await restore();
    emit('onDownloadProgress', {
      bytesWritten: 75,
      totalBytes: 100,
      progress: 75,
    });
    await restore();
    expect(manager.getDownloadProgress(basicModel.id)).toBe(75);
    expect(android.reattachDownloadObserver).toHaveBeenCalledTimes(1);
    expect(onStart).toHaveBeenCalledTimes(1);
  });
  it.each(['PAUSED', 'CANCELLED', 'COMPLETED'])(
    'does not present a %s row as active',
    async status => {
      android.getActiveDownloads.mockResolvedValue([{...saved, status}]);
      await restore();
      expect(manager.isDownloading(basicModel.id)).toBe(false);
      expect(android.reattachDownloadObserver).not.toHaveBeenCalled();
    },
  );
  it('receives an unreported user stop without restarting it', async () => {
    android.getActiveDownloads.mockResolvedValue([
      {...saved, status: 'FAILED'},
    ]);
    android.reattachDownloadObserver.mockImplementationOnce(async () => {
      emit('onDownloadFailed', {
        error: 'Download stopped by the user',
        progress: 40,
      });
      return true;
    });
    await restore();
    expect(onError).toHaveBeenCalledWith(basicModel.id, expect.any(Error), 40);
    expect(onError.mock.calls[0][1]).not.toBeInstanceOf(SystemStopError);
    expect(manager.activeJobs).toHaveLength(0);
  });
  it('does not reconnect after completion beats a late handoff failure', async () => {
    android.reattachDownloadObserver.mockImplementationOnce(async () => {
      emit('onDownloadComplete', {filePath: saved.destination});
      throw new Error('late failure');
    });
    await restore();
    expect(android.reattachDownloadObserver).toHaveBeenCalledTimes(1);
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
    expect(manager.activeJobs).toHaveLength(0);
  });

  it('keeps a later transfer moving when the first one cannot reconnect', async () => {
    const other = {
      ...basicModel,
      id: 'other',
      downloadUrl: 'https://huggingface.co/example/second.gguf',
    };
    android.getActiveDownloads.mockResolvedValue([
      saved,
      {
        ...saved,
        id: 'second-job',
        destination: '/models/second.gguf',
        url: other.downloadUrl,
      },
    ]);
    android.reattachDownloadObserver.mockImplementation(
      async id => id !== saved.id,
    );
    await manager.syncWithActiveDownloads([basicModel, other]);
    expect(manager.activeJobs.map(job => job.downloadId)).toEqual([
      'second-job',
    ]);
    expect(onError).toHaveBeenCalledTimes(1);
  });
  it('keeps an earlier snapshot from replacing a newer download ID', async () => {
    let release: (rows: (typeof saved)[]) => void;
    android.getActiveDownloads.mockReturnValueOnce(
      new Promise(resolve => {
        release = resolve;
      }),
    );
    const earlier = restore();
    android.getActiveDownloads.mockResolvedValueOnce([
      {...saved, id: 'new-job', progress: 75},
    ]);
    await restore();
    release!([saved]);
    await earlier;
    expect(manager.activeJobs.map(job => job.downloadId)).toEqual(['new-job']);
    expect(android.reattachDownloadObserver.mock.calls).toEqual([['new-job']]);
  });
  it('never reconnects a cancelled transfer after a late failure', async () => {
    android.reattachDownloadObserver.mockImplementationOnce(async () => {
      await manager.cancelDownload(basicModel.id);
      throw new Error('cancelled');
    });
    await restore();
    expect(android.cancelDownload).toHaveBeenCalledWith(saved.id);
    expect(android.reattachDownloadObserver).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
    expect(manager.activeJobs).toHaveLength(0);
  });
  it('leaves an unmatched transfer to the store which owns it', async () => {
    android.getActiveDownloads.mockResolvedValue([
      {...saved, url: 'https://huggingface.co/example/other.gguf'},
    ]);
    await restore();
    expect(android.reattachDownloadObserver).not.toHaveBeenCalled();
    expect(manager.activeJobs).toHaveLength(0);
  });
  it('does not block startup if Android cannot read its saved jobs', async () => {
    android.getActiveDownloads.mockRejectedValue(new Error('unavailable'));
    await restore();
    expect(android.getActiveDownloads).toHaveBeenCalledTimes(2);
    expect(manager.activeJobs).toHaveLength(0);
  });
});
