import * as RNFS from '@dr.pogodin/react-native-fs';
import {makeAutoObservable, observable, runInAction} from 'mobx';
import {NativeEventEmitter, Platform} from 'react-native';

import {
  DownloadEventCallbacks,
  DownloadJob,
  DownloadMap,
  DownloadProgress,
} from './types';

import {Model} from '../../utils/types';
import {
  MODEL_SIZE_TOLERANCE,
  formatBytes,
  hasEnoughSpace,
  hfUserAgent,
} from '../../utils';
import {ensureNotificationPermission} from '../../utils/androidPermission';
import {excludeModelsFromBackup} from '../../utils/backupExclusion';
import {NetworkError, SystemStopError} from '../../utils/errors';
import {hfRequestUrl, hfTokenFor, isOfficialHfUrl} from '../../config/urls';
import {uiStore} from '../../store';
import {t} from '../../locales';
import NativeDownloadModule from '../../specs/NativeDownloadModule';
import type {
  DownloadConfig,
  DownloadResponse,
} from '../../specs/NativeDownloadModule';

const TAG = 'DownloadManager';

/**
 * Signals a user-cancelled download (vs. a genuine failure) so callers can
 * suppress it: no error surface, no follow-on work.
 */
export class DownloadCancelledError extends Error {
  constructor(public readonly modelId: string) {
    super(`Download cancelled for ${modelId}`);
    this.name = 'DownloadCancelledError';
  }
}

/**
 * Native holds the URL it was asked for: the stored one or its form on the
 * configured base. A download started before the base changed still matches
 * by the file's path under its base.
 */
export const isSameDownload = (nativeUrl: string, storedUrl: string) => {
  if (nativeUrl === storedUrl || nativeUrl === hfRequestUrl(storedUrl)) {
    return true;
  }
  if (!isOfficialHfUrl(storedUrl)) {
    return false;
  }
  const filePath = new URL(storedUrl).pathname;
  return filePath.length > 1 && nativeUrl.split(/[?#]/)[0].endsWith(filePath);
};

const ENGINE_NOT_MODEL_ERRORS = [
  'Downloaded data is not the model',
  'Downloaded file size does not match the expected size',
  'Downloaded file does not match its SHA-256 checksum',
];

const ENGINE_NO_SPACE_ERROR =
  /^Not enough free space for the download: needs (\d+) MB, (\d+) MB free$/;

const LEGACY_STOPPED_ERROR = 'Download stopped';
// DownloadEngine.USER_STOPPED_ERROR: the user stopped the download from the
// system UI, so it waits for them to resume it.
const USER_STOPPED_ERROR = 'Download stopped by the user';

const androidDownloadError = (engineError: string): Error => {
  if (ENGINE_NOT_MODEL_ERRORS.includes(engineError)) {
    return new NetworkError(uiStore.l10n.errors.downloadNotTheModel);
  }
  if (engineError === USER_STOPPED_ERROR) {
    return new Error(uiStore.l10n.errors.downloadStoppedByUser);
  }
  const noSpace = ENGINE_NO_SPACE_ERROR.exec(engineError);
  if (noSpace) {
    const neededMb = Number(noSpace[1]);
    const freeMb = Number(noSpace[2]);
    return new Error(
      t(uiStore.l10n.errors.downloadNotEnoughSpace, {
        requiredMb: Math.max(neededMb - freeMb, 1),
        freeMb,
      }),
    );
  }
  if (engineError === LEGACY_STOPPED_ERROR) {
    return new SystemStopError(uiStore.l10n.errors.downloadStoppedBySystem);
  }
  return new Error(engineError);
};

const GGUF_MAGIC_BASE64 = 'R0dVRg==';

const SHA256_HEX = /^[0-9a-f]{64}$/;

/**
 * The model file's SHA-256 when Hugging Face listed it: `lfs.oid` is the LFS
 * SHA-256 (the top-level `oid` is a git SHA-1, never used). Undefined when unknown.
 */
export const expectedModelSha256 = (model: Model): string | undefined => {
  const oid = model.hfModelFile?.lfs?.oid
    ?.trim()
    .toLowerCase()
    .replace(/^sha256:/, '');
  return oid && SHA256_HEX.test(oid) ? oid : undefined;
};

const isHtmlResponse = (headers: Record<string, string> | undefined) => {
  const contentType = Object.entries(headers ?? {}).find(
    ([name]) => name.toLowerCase() === 'content-type',
  )?.[1];
  return contentType?.split(';')[0].trim().toLowerCase() === 'text/html';
};

const isFinishedModelFile = async (
  model: Model,
  path: string,
  bytesWritten: number | undefined,
): Promise<boolean> => {
  const expectedSize = model.hfModelFile?.lfs?.size || model.size;
  if (
    expectedSize > 0 &&
    Math.abs((bytesWritten ?? 0) - expectedSize) / expectedSize >
      MODEL_SIZE_TOLERANCE
  ) {
    console.error(
      `${TAG}: Finished size ${bytesWritten} differs from ${expectedSize} for ID: ${model.id}`,
    );
    return false;
  }
  if (!path.toLowerCase().endsWith('.gguf')) {
    return true;
  }
  const head = await RNFS.read(path, 4, 0, 'base64').catch(() => null);
  return head === GGUF_MAGIC_BASE64;
};

export class DownloadManager {
  private downloadJobs: DownloadMap;
  private callbacks: DownloadEventCallbacks = {};
  private ownCallbacks = new Map<string, DownloadEventCallbacks>();
  private eventEmitter: NativeEventEmitter<{
    onDownloadProgress: [
      {
        downloadId: string;
        bytesWritten: number;
        totalBytes: number;
        progress: number;
      },
    ];
    onDownloadComplete: [{downloadId: string; filePath: string}];
    onDownloadFailed: [{downloadId: string; error: string; progress?: number}];
  }> | null = null;
  private cancelledModelIds = new Set<string>();
  private startingModelIds = new Set<string>();
  /** Cancelled while starting, before a job existed to cancel. */
  private cancelledBeforeStartIds = new Set<string>();
  private startingAndroidCount = 0;
  private pendingAndroidEvents = new Map<
    string,
    | {type: 'complete'; filePath: string}
    | {type: 'failed'; error: string; progress?: number}
  >();

  constructor() {
    console.log(`${TAG}: Initializing DownloadManager`);
    this.downloadJobs = observable.map(new Map());
    makeAutoObservable(this);

    if (Platform.OS === 'android') {
      this.setupAndroidEventListener();
    }
  }

  private setupAndroidEventListener() {
    if (NativeDownloadModule) {
      console.log(`${TAG}: Setting up Android event listeners`);
      this.eventEmitter = new NativeEventEmitter(NativeDownloadModule as any);

      this.eventEmitter.addListener('onDownloadProgress', event => {
        // console.log(
        //   `${TAG}: Progress event received for ID ${event.downloadId}:`,
        //   {
        //     bytesWritten: event.bytesWritten,
        //     totalBytes: event.totalBytes,
        //     progress: event.progress,
        //   },
        // );

        // Find the job by download ID
        const job = Array.from(this.downloadJobs.values()).find(
          _job => _job.downloadId === event.downloadId,
        );

        if (!job) {
          console.warn(
            `${TAG}: No job found for download ID: ${event.downloadId}. This may indicate the job was completed or cancelled.`,
          );
          return;
        }

        // Calculate speed
        const currentTime = Date.now();
        const timeDiff = (currentTime - job.lastUpdateTime) / 1000 || 1;
        const bytesDiff = event.bytesWritten - job.lastBytesWritten;
        const speedBps = bytesDiff / timeDiff;
        const speedMBps = (speedBps / (1024 * 1024)).toFixed(2);

        // Calculate ETA
        const hasTotal = event.totalBytes > 0;
        const remainingBytes = hasTotal
          ? Math.max(0, event.totalBytes - event.bytesWritten)
          : 0;
        const etaSeconds =
          hasTotal && speedBps > 0 ? remainingBytes / speedBps : 0;
        const etaMinutes = Math.ceil(etaSeconds / 60);
        const l10nData = uiStore.l10n;
        const etaText =
          etaSeconds >= 60
            ? `${etaMinutes} ${l10nData.common.minutes}`
            : `${Math.ceil(etaSeconds)} ${l10nData.common.seconds}`;

        const progress: DownloadProgress = {
          bytesDownloaded: event.bytesWritten,
          bytesTotal: event.totalBytes,
          progress: event.progress,
          speed: `${formatBytes(event.bytesWritten)} (${speedMBps} MB/s)`,
          eta: etaText,
          rawSpeed: speedBps,
          rawEta: etaSeconds,
        };

        // console.log(
        //   `${TAG}: Updating progress for model ${job.model.id}:`,
        //   progress,
        // );

        // Update job state
        runInAction(() => {
          job.state.progress = progress;
          job.lastBytesWritten = event.bytesWritten;
          job.lastUpdateTime = currentTime;
        });

        this.callbacksOf(job.model.id).onProgress?.(job.model.id, progress);
      });

      this.eventEmitter.addListener('onDownloadComplete', event => {
        console.log(`${TAG}: Download completed for ID: ${event.downloadId}`);
        // Find the job by download ID
        const job = Array.from(this.downloadJobs.values()).find(
          _job => _job.downloadId === event.downloadId,
        );

        if (job) {
          this.handleAndroidComplete(job);
        } else if (this.startingAndroidCount > 0) {
          this.pendingAndroidEvents.set(event.downloadId, {
            type: 'complete',
            filePath: event.filePath,
          });
        } else {
          console.warn(
            `${TAG}: Completion event received for non-existent job: ${event.downloadId}`,
          );
        }
      });

      this.eventEmitter.addListener('onDownloadFailed', event => {
        console.error(
          `${TAG}: (js) Download failed for ID: ${event.downloadId}`,
          event.error,
        );
        // Find the job by download ID
        const job = Array.from(this.downloadJobs.values()).find(
          _job => _job.downloadId === event.downloadId,
        );

        if (job) {
          this.handleAndroidFailed(job, event);
        } else if (this.startingAndroidCount > 0) {
          this.pendingAndroidEvents.set(event.downloadId, {
            type: 'failed',
            error: event.error,
            progress: event.progress,
          });
        } else {
          console.warn(
            `${TAG}: Failure event received for non-existent job: ${event.downloadId}`,
          );
        }
      });
    } else {
      console.error(`${TAG}: DownloadModule is not available`);
    }
  }

  private handleAndroidComplete(job: DownloadJob) {
    // Set final state before removing
    runInAction(() => {
      job.state.isDownloading = false;
      job.state.progress = {
        bytesDownloaded: job.state.progress?.bytesTotal || 0,
        bytesTotal: job.state.progress?.bytesTotal || 0,
        progress: 100,
        speed: '0 B/s',
        eta: '0 sec',
        rawSpeed: 0,
        rawEta: 0,
      };
    });
    // Ensure callback is called before removing the job
    this.callbacksOf(job.model.id).onComplete?.(job.model.id);
    runInAction(() => {
      this.downloadJobs.delete(job.model.id);
    });
    console.log(`${TAG}: Removed completed job: ${job.model.id}`);
  }

  private handleAndroidFailed(
    job: DownloadJob,
    event: {downloadId: string; error: string; progress?: number},
  ) {
    const error = androidDownloadError(event.error);
    runInAction(() => {
      job.state.error = error;
      job.state.isDownloading = false;
    });
    // Ensure callback is called before removing the job
    this.callbacksOf(job.model.id).onError?.(
      job.model.id,
      error,
      event.progress ?? 0,
    );
    runInAction(() => {
      this.downloadJobs.delete(job.model.id);
    });
    console.log(`${TAG}: Removed failed job: ${job.model.id}`);
  }

  private calculateEta(
    bytesDownloaded: number,
    totalBytes: number,
    speedBps: number,
  ): string {
    const l10nData = uiStore.l10n;
    if (speedBps <= 0) {
      return l10nData.common.calculating;
    }

    const remainingBytes = totalBytes - bytesDownloaded;
    const etaSeconds = remainingBytes / speedBps;
    const etaMinutes = Math.ceil(etaSeconds / 60);

    const eta =
      etaSeconds >= 60
        ? `${etaMinutes} ${l10nData.common.minutes}`
        : `${Math.ceil(etaSeconds)} ${l10nData.common.seconds}`;
    console.log(`${TAG}: Calculated ETA:`, {
      remainingBytes,
      speedBps,
      eta,
    });
    return eta;
  }

  setCallbacks(callbacks: DownloadEventCallbacks) {
    console.log(`${TAG}: Setting callbacks`);
    this.callbacks = callbacks;
  }

  /**
   * For a file that is not in the model list, like the search model: its events
   * go here and not to the callbacks of that list.
   */
  setCallbacksFor(modelId: string, callbacks: DownloadEventCallbacks) {
    this.ownCallbacks.set(modelId, callbacks);
  }

  private callbacksOf(modelId: string): DownloadEventCallbacks {
    return this.ownCallbacks.get(modelId) ?? this.callbacks;
  }

  isDownloading(modelId: string): boolean {
    return this.downloadJobs.has(modelId) || this.startingModelIds.has(modelId);
  }

  /** Reactive read of the in-flight download jobs. UI surfaces depend on this. */
  get activeJobs(): DownloadJob[] {
    return Array.from(this.downloadJobs.values()).filter(
      j => j.state.isDownloading,
    );
  }

  getDownloadProgress(modelId: string): number {
    const progress =
      this.downloadJobs.get(modelId)?.state.progress?.progress || 0;
    console.log(`${TAG}: Getting progress for model ${modelId}:`, progress);
    return progress;
  }

  async startDownload(
    model: Model,
    destinationPath: string,
    authToken?: string | null,
  ): Promise<void> {
    console.log(`${TAG}: Starting download for model:`, {
      modelId: model.id,
      destination: destinationPath,
      url: model.downloadUrl,
    });

    if (this.isDownloading(model.id)) {
      console.log(`${TAG}: Download already in progress for model:`, model.id);
      return;
    }

    if (!model.downloadUrl) {
      console.error(`${TAG}: Model has no download URL`);
      throw new Error('Model has no download URL');
    }

    this.startingModelIds.add(model.id);
    try {
      // The stored URL keeps huggingface.co; the request goes to the configured
      // base (a mirror when one is set). The HF auth token never leaves
      // huggingface.co, so a mirror request carries none.
      const requestUrl = hfRequestUrl(model.downloadUrl);
      const effectiveAuthToken = hfTokenFor(requestUrl, authToken);

      const isEnoughSpace = await hasEnoughSpace(model);
      if (!isEnoughSpace) {
        console.error(`${TAG}: Not enough storage space for model:`, {
          modelId: model.id,
          size: model.size,
        });
        throw new Error('Not enough storage space to download the model');
      }

      const dirPath = destinationPath.substring(
        0,
        destinationPath.lastIndexOf('/'),
      );
      try {
        console.log(`${TAG}: Creating directory:`, dirPath);
        await RNFS.mkdir(dirPath);
      } catch (err) {
        console.error(`${TAG}: Failed to create directory:`, err);
        throw err;
      }

      await excludeModelsFromBackup();
      this.throwIfCancelledBeforeStart(model.id);

      if (Platform.OS === 'ios') {
        await this.startIOSDownload(
          model,
          requestUrl,
          destinationPath,
          effectiveAuthToken,
        );
      } else {
        await this.startAndroidDownload(
          model,
          requestUrl,
          destinationPath,
          effectiveAuthToken,
        );
      }
    } finally {
      this.startingModelIds.delete(model.id);
      this.cancelledBeforeStartIds.delete(model.id);
    }
  }

  private throwIfCancelledBeforeStart(modelId: string) {
    if (this.cancelledBeforeStartIds.delete(modelId)) {
      console.log(`${TAG}: Download cancelled while starting: ${modelId}`);
      throw new DownloadCancelledError(modelId);
    }
  }

  private async startIOSDownload(
    model: Model,
    requestUrl: string,
    destinationPath: string,
    authToken?: string | null,
  ): Promise<void> {
    try {
      const downloadJob: DownloadJob = {
        model,
        state: {
          isDownloading: true,
          progress: null,
          error: null,
        },
        destination: destinationPath,
        lastBytesWritten: 0,
        lastUpdateTime: Date.now(),
      };

      runInAction(() => {
        this.downloadJobs.set(model.id, downloadJob);
      });
      this.startingModelIds.delete(model.id);
      this.callbacksOf(model.id).onStart?.(model.id);

      let notTheModel = false;
      // Create the download task
      const downloadResult = RNFS.downloadFile({
        fromUrl: requestUrl,
        toFile: destinationPath,
        background: uiStore.iOSBackgroundDownloading,
        discretionary: false,
        progressInterval: 800,
        headers: {
          'User-Agent': hfUserAgent(),
          ...(authToken ? {Authorization: `Bearer ${authToken}`} : {}),
        },
        begin: res => {
          console.log(`${TAG}: Download started for ID: ${model.id}`, {
            statusCode: res.statusCode,
            contentLength: res.contentLength,
            headers: res.headers,
            jobId: downloadResult.jobId,
          });
          if (res.statusCode === 200 && isHtmlResponse(res.headers)) {
            notTheModel = true;
            RNFS.stopDownload(res.jobId);
          }

          // Initialize progress
          const progress: DownloadProgress = {
            bytesDownloaded: 0,
            bytesTotal: res.contentLength,
            progress: 0,
            speed: '0 B/s',
            eta: uiStore.l10n.common.calculating,
            rawSpeed: 0,
            rawEta: 0,
          };

          runInAction(() => {
            downloadJob.state.progress = progress;
          });
          this.callbacksOf(model.id).onProgress?.(model.id, progress);
        },
        progress: res => {
          if (!this.downloadJobs.has(model.id)) {
            return;
          }

          const job = this.downloadJobs.get(model.id)!;
          const currentTime = Date.now();
          const timeDiff = (currentTime - job.lastUpdateTime) / 1000 || 1;
          const bytesDiff = res.bytesWritten - job.lastBytesWritten;
          const speedBps = bytesDiff / timeDiff;
          const speedMBps = (speedBps / (1024 * 1024)).toFixed(2);

          const hasTotal = res.contentLength > 0;
          const remainingBytes = hasTotal
            ? Math.max(0, res.contentLength - res.bytesWritten)
            : 0;
          const etaSeconds =
            hasTotal && speedBps > 0 ? remainingBytes / speedBps : 0;
          const etaMinutes = Math.ceil(etaSeconds / 60);
          const l10nData = uiStore.l10n;
          const etaText =
            etaSeconds >= 60
              ? `${etaMinutes} ${l10nData.common.minutes}`
              : `${Math.ceil(etaSeconds)} ${l10nData.common.seconds}`;
          const progressPercent = hasTotal
            ? Math.min(
                100,
                Math.max(0, (res.bytesWritten / res.contentLength) * 100),
              )
            : 0;

          const progress: DownloadProgress = {
            bytesDownloaded: res.bytesWritten,
            bytesTotal: res.contentLength,
            progress: progressPercent,
            speed: `${formatBytes(res.bytesWritten)} (${speedMBps} MB/s)`,
            eta: etaText,
            rawSpeed: speedBps,
            rawEta: etaSeconds,
          };

          runInAction(() => {
            job.state.progress = progress;
            job.lastBytesWritten = res.bytesWritten;
            job.lastUpdateTime = currentTime;
          });

          this.callbacksOf(model.id).onProgress?.(model.id, progress);
        },
      });

      // Store the jobId immediately for cancellation
      downloadJob.jobId = downloadResult.jobId;
      console.log(
        `${TAG}: Created download with jobId: ${downloadResult.jobId}`,
      );

      // Add job to map after setting jobId
      runInAction(() => {
        this.downloadJobs.set(model.id, downloadJob);
      });

      // Wait for the download to complete
      const result = await downloadResult.promise.catch((error: unknown) => {
        if (notTheModel) {
          return null;
        }
        throw error;
      });

      if (
        !result ||
        notTheModel ||
        (result.statusCode === 200 &&
          !(await isFinishedModelFile(
            model,
            destinationPath,
            result.bytesWritten,
          )))
      ) {
        await RNFS.unlink(destinationPath).catch(() => {});
        throw new NetworkError(uiStore.l10n.errors.downloadNotTheModel);
      }

      if (result.statusCode === 200) {
        console.log(
          `${TAG}: Download completed successfully for ID: ${model.id}`,
        );
        this.callbacksOf(model.id).onComplete?.(model.id);
        runInAction(() => {
          this.downloadJobs.delete(model.id);
        });
        // Cancel may race with a download that already completed; clear any
        // stale marker so it can't suppress a later genuine failure.
        this.cancelledModelIds.delete(model.id);
      } else {
        console.error(
          `${TAG}: Download failed with status: ${result.statusCode} for ID: ${model.id}`,
        );
        throw new Error(`Download failed with status: ${result.statusCode}`);
      }
    } catch (error) {
      // RNFS.stopDownload aborts the task, rejecting this promise. A user
      // cancel is not a failure — surface it as a distinct cancellation.
      if (this.cancelledModelIds.delete(model.id)) {
        console.log(`${TAG}: Download cancelled by user for ID: ${model.id}`);
        runInAction(() => {
          this.downloadJobs.delete(model.id);
        });
        throw new DownloadCancelledError(model.id);
      }

      console.error(`${TAG}: Download failed for ID: ${model.id}:`, error);
      // A failed transfer (a non-200 status, a network error mid-way) must not
      // leave its partial file behind, like the "not the model" path and Cancel.
      await RNFS.unlink(destinationPath).catch(() => {});
      runInAction(() => {
        const job = this.downloadJobs.get(model.id);
        if (job) {
          job.state.error =
            error instanceof Error ? error : new Error(String(error));
          job.state.isDownloading = false;
        }
        this.downloadJobs.delete(model.id);
      });
      this.callbacksOf(model.id).onError?.(
        model.id,
        error instanceof Error ? error : new Error(String(error)),
      );
      throw error;
    }
  }

  private async startAndroidDownload(
    model: Model,
    requestUrl: string,
    destinationPath: string,
    authToken?: string | null,
  ): Promise<void> {
    try {
      console.log(`${TAG}: Starting Android download for model:`, {
        modelId: model.id,
        destination: destinationPath,
      });

      const downloadJob: DownloadJob = {
        model,
        state: {
          isDownloading: true,
          progress: null,
          error: null,
        },
        destination: destinationPath,
        lastBytesWritten: 0,
        lastUpdateTime: Date.now(),
      };

      // Start the download first to get the download ID
      const sha256 = expectedModelSha256(model);
      const config: DownloadConfig = {
        destination: destinationPath,
        networkType: 'ANY',
        priority: 1,
        progressInterval: 1000,
        ...(authToken ? {authToken} : {}),
        ...(sha256 ? {sha256} : {}),
        ...(sha256 && model.hfModelFile?.pinned ? {pinned: true} : {}),
      };
      await ensureNotificationPermission();
      this.throwIfCancelledBeforeStart(model.id);
      this.startingAndroidCount++;
      let response: DownloadResponse;
      try {
        response = await NativeDownloadModule.startDownload(requestUrl, config);

        // Store the download ID
        downloadJob.downloadId = response.downloadId;
        console.log(`${TAG}: Download started with ID: ${response.downloadId}`);

        // Add job to map after getting download ID
        runInAction(() => {
          this.downloadJobs.set(model.id, downloadJob);
        });
        this.startingModelIds.delete(model.id);
        if (this.cancelledBeforeStartIds.has(model.id)) {
          // Cancelled while the native start was pending: stop it now that
          // there is a download id to cancel.
          this.cancelledBeforeStartIds.delete(model.id);
          await this.cancelDownload(model.id);
          throw new DownloadCancelledError(model.id);
        }
        this.callbacksOf(model.id).onStart?.(model.id);

        const earlyEvent = this.pendingAndroidEvents.get(response.downloadId);
        if (earlyEvent) {
          this.pendingAndroidEvents.delete(response.downloadId);
          if (earlyEvent.type === 'complete') {
            this.handleAndroidComplete(downloadJob);
          } else {
            this.handleAndroidFailed(downloadJob, {
              downloadId: response.downloadId,
              error: earlyEvent.error,
              progress: earlyEvent.progress,
            });
          }
        }
      } finally {
        this.startingAndroidCount = Math.max(0, this.startingAndroidCount - 1);
        if (this.startingAndroidCount === 0) {
          this.pendingAndroidEvents.clear();
        }
      }
    } catch (error) {
      if (error instanceof DownloadCancelledError) {
        throw error;
      }
      console.error(`${TAG}: Failed to start Android download:`, {
        modelId: model.id,
        error: error instanceof Error ? error.message : String(error),
      });

      runInAction(() => {
        const job = this.downloadJobs.get(model.id);
        if (job) {
          job.state.error =
            error instanceof Error ? error : new Error(String(error));
          job.state.isDownloading = false;
        }
        this.downloadJobs.delete(model.id);
      });
      this.callbacksOf(model.id).onError?.(
        model.id,
        error instanceof Error ? error : new Error(String(error)),
      );
      throw error;
    }
  }

  async cancelDownload(modelId: string): Promise<void> {
    console.log(`${TAG}: Attempting to cancel download:`, modelId);
    const job = this.downloadJobs.get(modelId);
    if (job) {
      // Mark as user-cancelled so the iOS download promise rejection is
      // recognised as a cancel, not surfaced as a "Download Failed" error.
      this.cancelledModelIds.add(modelId);
      try {
        if (Platform.OS === 'ios') {
          console.log(
            `${TAG}: Cancelling iOS download for ID: ${modelId}, jobId: ${job.jobId}`,
          );
          if (job.jobId) {
            RNFS.stopDownload(job.jobId); // job.jobId is now correctly typed as number
          }
        } else if (
          Platform.OS === 'android' &&
          NativeDownloadModule &&
          job.downloadId
        ) {
          console.log(`${TAG}: Cancelling Android download:`, modelId);
          await NativeDownloadModule.cancelDownload(job.downloadId);
          // Android cancel emits no failure event, so nothing consumes the
          // cancelled-id marker — clear it here to avoid leaking entries.
          this.cancelledModelIds.delete(modelId);
          if (!this.downloadJobs.has(modelId)) {
            return; // It was complete before the cancel arrived: the file stays.
          }
        }

        // Clean up the partial download file
        const destinationPath = job.destination;
        if (destinationPath) {
          console.log(
            `${TAG}: Cleaning up partial download file:`,
            destinationPath,
          );
          try {
            const exists = await RNFS.exists(destinationPath);
            if (exists) {
              await RNFS.unlink(destinationPath);
              console.log(
                `${TAG}: Successfully deleted partial download file:`,
                destinationPath,
              );
            }
          } catch (fileError) {
            if ((fileError as any)?.code !== 'ENOENT') {
              console.error(`${TAG}: Error deleting partial download file:`, {
                path: destinationPath,
                error:
                  fileError instanceof Error
                    ? fileError.message
                    : String(fileError),
              });
            }
          }
        }

        // Update state and remove job
        runInAction(() => {
          job.state.isDownloading = false;
          this.downloadJobs.delete(modelId);
        });
        console.log(`${TAG}: Removed cancelled job:`, modelId);
      } catch (err) {
        console.error(`${TAG}: Error cancelling download:`, {
          modelId,
          error: err instanceof Error ? err.message : String(err),
        });
        this.cancelledModelIds.delete(modelId);
      }
    } else if (this.startingModelIds.has(modelId)) {
      // No job yet: the start checks this marker before and after the native
      // start, so the download stops instead of running on after Cancel.
      this.cancelledBeforeStartIds.add(modelId);
    } else {
      console.warn(`${TAG}: No download job found to cancel:`, modelId);
    }
  }

  cleanup() {
    console.log(`${TAG}: Cleaning up download manager`);
    if (Platform.OS === 'android' && this.eventEmitter) {
      console.log(`${TAG}: Removing Android event listeners`);
      this.eventEmitter.removeAllListeners('onDownloadProgress');
      this.eventEmitter.removeAllListeners('onDownloadComplete');
      this.eventEmitter.removeAllListeners('onDownloadFailed');
    }
    this.downloadJobs.clear();
    this.cancelledModelIds.clear();
    this.startingModelIds.clear();
    this.cancelledBeforeStartIds.clear();
    this.startingAndroidCount = 0;
    this.pendingAndroidEvents.clear();
    console.log(`${TAG}: Download jobs cleared`);
  }

  // Android reattaches the saved row and schedules it only if it has no
  // runner. Starting a new download here would discard that distinction.
  private async reconnectAndroidDownload(modelId: string) {
    const job = this.downloadJobs.get(modelId);
    if (!job?.downloadId) return;
    const current = () =>
      this.downloadJobs.get(modelId) === job &&
      !this.cancelledModelIds.has(modelId);

    // The native bridge can briefly be unavailable during startup.
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!current()) return;
      try {
        const attached = await NativeDownloadModule.reattachDownloadObserver(
          job.downloadId,
        );
        if (attached !== false) return;
      } catch {
        // Completion or cancellation can arrive while the observer connects.
      }
    }

    if (!current()) return;
    // Keep the partial file and allow Retry instead of leaving a stuck job.
    runInAction(() => {
      this.downloadJobs.delete(modelId);
    });
    this.callbacksOf(modelId).onError?.(
      modelId,
      new SystemStopError(uiStore.l10n.errors.downloadStoppedBySystem),
      job.state.progress?.progress,
    );
  }

  /**
   * Synchronizes the downloadJobs map with active downloads in the native layer.
   * This should be called after the model store is initialized.
   */
  syncWithActiveDownloads = async (models: Model[]): Promise<void> => {
    if (Platform.OS !== 'android' || !NativeDownloadModule) {
      return;
    }

    try {
      console.log(`${TAG}: Syncing download jobs with native layer`);

      const activeDownloads =
        await NativeDownloadModule.getActiveDownloads().catch(() =>
          NativeDownloadModule.getActiveDownloads(),
        );
      console.log(
        `${TAG}: Found ${activeDownloads.length} active downloads in native layer`,
      );

      if (activeDownloads.length === 0) {
        return;
      }

      // For each active download, find the corresponding model and create a download job
      for (const download of activeDownloads) {
        const model = models.find(
          m => !!m.downloadUrl && isSameDownload(download.url, m.downloadUrl),
        );

        if (!model) {
          console.warn(
            `${TAG}: Could not find model for download: ${download.destination}`,
          );
          continue;
        }

        // A failed row can have a pending error to deliver. Reattaching
        // observes that error without retrying a user stop.
        if (
          this.isDownloading(model.id) ||
          (download.status &&
            !['QUEUED', 'RUNNING', 'FAILED'].includes(download.status))
        ) {
          continue;
        }

        const saved = Number(download.progress);
        const progress = Number.isFinite(saved)
          ? Math.max(0, Math.min(100, saved))
          : 0;

        // Calculate bytes from model size and progress
        const totalBytes = model.size || 0;
        const bytesWritten = Math.floor((totalBytes * progress) / 100);

        // Create a download job for this model
        const downloadJob: DownloadJob = {
          model,
          downloadId: download.id,
          state: {
            isDownloading: true,
            progress: {
              bytesDownloaded: bytesWritten,
              bytesTotal: totalBytes,
              progress: progress,
              speed: '0 B/s',
              eta: uiStore.l10n.common.calculating,
              rawSpeed: 0,
              rawEta: 0,
            },
            error: null,
          },
          destination: download.destination,
          lastBytesWritten: bytesWritten,
          lastUpdateTime: Date.now(),
        };

        // Add to downloadJobs map
        runInAction(() => {
          this.downloadJobs.set(model.id, downloadJob);
        });
        console.log(
          `${TAG}: Restored download job for model: ${model.id}, progress: ${progress}%`,
        );

        const callbacks = this.callbacksOf(model.id);
        callbacks.onStart?.(model.id);
        if (downloadJob.state.progress) {
          callbacks.onProgress?.(model.id, downloadJob.state.progress);
        }
        await this.reconnectAndroidDownload(model.id);
      }
    } catch (error) {
      console.error(`${TAG}: Error syncing download jobs:`, error);
    }
  };
}
