// Starting, cancelling, retrying and deleting model downloads.
// ModelStore holds the state and calls these functions with itself.

import {Alert} from 'react-native';
import * as RNFS from '@dr.pogodin/react-native-fs';
import {runInAction} from 'mobx';
import {uiStore, hfStore} from '..';
import {resolveDraftModelId} from '../draftResolution';
import {getMmprojFiles} from '../../utils';
import {projectorIdOf} from '../../utils/recommendedModels';
import {isModelFilePath} from '../../utils/pathGuard';
import {classifyGGUFModel} from '../../utils/ggufClassification';
import {
  downloadManager,
  DownloadCancelledError,
} from '../../services/downloads';
import {
  HuggingFaceModel,
  Model,
  ModelFile,
  ModelOrigin,
  ModelType,
} from '../../utils/types';
import {createErrorState} from '../../utils/errors';
import {t} from '../../locales';

import type {ModelStore} from '../ModelStore';

const isRegularFile = async (path: string): Promise<boolean> => {
  try {
    return (await RNFS.stat(path)).isFile();
  } catch {
    return false;
  }
};

/**
 * Private method to handle projection model download for vision models
 * @param model The vision model that needs its projection model downloaded
 */
export async function _downloadProjectionModelIfNeeded(
  store: ModelStore,
  model: Model,
) {
  // Only auto-download for vision models that aren't projection models themselves
  if (
    !model.supportsMultimodal ||
    !model.defaultProjectionModel ||
    model.modelType === ModelType.PROJECTION
  ) {
    return;
  }

  // Check if vision is enabled for this model (uses getModelVisionPreference for proper default handling)
  if (!store.getModelVisionPreference(model)) {
    console.log(
      'Vision disabled for model, skipping projection model download:',
      model.id,
    );
    return;
  }

  const projModelId = model.defaultProjectionModel;
  const projModel = store.models.find(m => m.id === projModelId);

  if (
    projModel &&
    !projModel.isDownloaded &&
    !downloadManager.isDownloading(projModelId)
  ) {
    console.log('Auto-downloading projection model for vision model:', {
      llm: model.id,
      projection: projModelId,
    });

    try {
      // Download the projection model
      await store.checkSpaceAndDownload(projModelId);
    } catch (error) {
      console.error('Failed to auto-download projection model:', error);
      // Don't re-throw - projection model download failure shouldn't fail the main model download
      // The user can manually download the projection model later if needed
    }
  }
}

export async function _downloadDraftModelIfNeeded(
  store: ModelStore,
  model: Model,
) {
  const draftModelId = resolveDraftModelId(
    model,
    store.contextInitParams.selectedDraftModelId,
  );
  if (
    !draftModelId ||
    model.modelType === ModelType.DRAFT ||
    !store.contextInitParams.speculativeEnabled
  ) {
    return;
  }

  const draftModel = store.models.find(m => m.id === draftModelId);

  if (
    draftModel &&
    !draftModel.isDownloaded &&
    !downloadManager.isDownloading(draftModelId)
  ) {
    console.log('Auto-downloading draft model for speculative target:', {
      target: model.id,
      draft: draftModelId,
    });

    try {
      await store.checkSpaceAndDownload(draftModelId);
    } catch (error) {
      console.error('Failed to auto-download draft model:', error);
      // Don't re-throw - draft download failure shouldn't fail the target download.
    }
  }
}

export async function checkSpaceAndDownload(
  store: ModelStore,
  modelId: string,
) {
  const model = store.models.find(m => m.id === modelId);
  if (!model) {
    // A pal or a vision model can name a model that has left the list.
    console.warn(
      '[ModelStore] Download skipped, model is not in the list:',
      modelId,
    );
    return;
  }
  // Nothing to fetch: the file is on the phone or was never downloadable.
  if (
    model.isDownloaded ||
    model.isLocal ||
    model.origin === ModelOrigin.LOCAL
  ) {
    return;
  }
  if (!model.downloadUrl) {
    console.warn(
      '[ModelStore] Download skipped, model has no download URL:',
      modelId,
    );
    return;
  }

  try {
    const destinationPath = await store.getModelFullPath(model);
    if (!isModelFilePath(destinationPath)) {
      throw new Error(`Invalid model download path: ${destinationPath}`);
    }
    const authToken = hfStore.shouldUseToken ? hfStore.hfToken : null;
    await downloadManager.startDownload(model, destinationPath, authToken);

    // For vision models, automatically download the projection model
    await store._downloadProjectionModelIfNeeded(model);
    await store._downloadDraftModelIfNeeded(model);
  } catch (err) {
    if (err instanceof DownloadCancelledError) {
      // User cancelled — not a failure. Don't surface an error and don't
      // chain the projection-model download for multimodal models.
      return;
    }

    console.error('Failed to start download:', err);

    // Create proper error state for the snackbar system
    const errorState = createErrorState(err, 'download', 'huggingface', {
      modelId,
    });

    runInAction(() => {
      store.downloadError = errorState;
    });

    // Re-throw so the caller knows the download failed
    throw err;
  }
}

export async function cancelDownload(store: ModelStore, modelId: string) {
  const model = store.models.find(m => m.id === modelId);
  const projectorId = model && projectorIdOf(model);
  if (model?.isDownloaded && projectorId) {
    // A finished chat file stays: only its projector can be on its way.
    await store.cancelDownload(projectorId);
    return;
  }
  await downloadManager.cancelDownload(modelId);
  if (model) {
    runInAction(() => {
      model.isDownloaded = false;
      model.progress = 0;
    });
  }
  if (projectorId) {
    await store.cleanupOrphanedProjectionModel(projectorId);
  }
  store.refreshDownloadStatuses();
}

export function getDownloadProgress(store: ModelStore, modelId: string) {
  return downloadManager.getDownloadProgress(modelId);
}

export async function deleteModel(store: ModelStore, model: Model) {
  // id should work as well, as long as we are differentiating between models by origin.
  const modelIndex = store.models.findIndex(
    m => m.id === model.id && m.origin === model.origin,
  );
  if (modelIndex === -1) {
    return;
  }
  const _model = store.models[modelIndex];

  // Special handling for projection models
  if (_model.modelType === ModelType.PROJECTION) {
    const canDeleteResult = store.canDeleteProjectionModel(_model.id);
    if (!canDeleteResult.canDelete) {
      throw new Error(
        canDeleteResult.reason || 'Cannot delete projection model',
      );
    }

    // Disable vision for dependent models when their projection model is deleted
    if (
      canDeleteResult.dependentModels &&
      canDeleteResult.dependentModels.length > 0
    ) {
      // Use Promise.allSettled to handle potential errors gracefully
      await Promise.allSettled(
        canDeleteResult.dependentModels.map(dependentModel =>
          store.setModelVisionEnabled(dependentModel.id, false),
        ),
      );
    }
  }

  // Store all projection model IDs that this LLM could use
  const projectionModelIds: string[] = [];
  if (_model.supportsMultimodal) {
    // Add the default projection model
    if (_model.defaultProjectionModel) {
      projectionModelIds.push(_model.defaultProjectionModel);
    }
    // Add all compatible projection models (in case user downloaded additional ones)
    if (_model.compatibleProjectionModels) {
      _model.compatibleProjectionModels.forEach(id => {
        if (!projectionModelIds.includes(id)) {
          projectionModelIds.push(id);
        }
      });
    }
  }

  const filePath = await store.getModelFullPath(_model);
  if (_model.isLocal || _model.origin === ModelOrigin.LOCAL) {
    // Local models are always removed from the list, when the file is deleted.

    // Check if we need to release context (if this model is currently active)
    const needsContextRelease = store.activeModelId === _model.id;

    // Remove model from list first
    runInAction(() => {
      store.models.splice(modelIndex, 1);
      store.forgetLoadStats(_model.id);
    });

    // Release context if needed - this will handle all state cleanup
    if (needsContextRelease) {
      await store.releaseContext(true); // Clear active model and all related state
    }

    if (isModelFilePath(filePath) && (await isRegularFile(filePath))) {
      try {
        await RNFS.unlink(filePath);
        await store.removeModelSidecar(filePath);
      } catch (err) {
        console.error('Failed to delete local model file:', err);
      }
    } else {
      console.warn('[ModelStore] Skipped deleting unexpected path:', filePath);
    }
  } else {
    // Non-local models are not removed from the list, when the file is deleted.
    console.log('deleting: ', filePath);

    try {
      if (isModelFilePath(filePath) && (await isRegularFile(filePath))) {
        await RNFS.unlink(filePath);
        await store.removeModelSidecar(filePath);

        // Check if we need to release context (if this model is currently active)
        const needsContextRelease = store.activeModelId === _model.id;

        // Update model state first
        runInAction(() => {
          _model.progress = 0;
          _model.isDownloaded = false; // Mark as not downloaded after successful deletion
          store.forgetLoadStats(_model.id);
        });

        // Release context if needed - this will handle all state cleanup
        if (needsContextRelease) {
          await store.releaseContext(true); // Clear active model and all related state
        }

        //console.log('models: ', this.models);
      } else {
        console.warn(
          '[ModelStore] Skipped deleting unexpected path:',
          filePath,
        );
      }
      store.refreshDownloadStatuses();
    } catch (err) {
      console.error('Failed to delete:', err);
    }
  }

  // After deleting an LLM, check if any of its projection models have become orphaned
  if (
    projectionModelIds.length > 0 &&
    _model.modelType !== ModelType.PROJECTION
  ) {
    await store.cleanupOrphanedProjectionModels(projectionModelIds);
  }

  if (store.contextInitParams.selectedDraftModelId === _model.id) {
    store.setSelectedDraftModel(undefined);
  }
}

export async function downloadHFModel(
  store: ModelStore,
  hfModel: HuggingFaceModel,
  modelFile: ModelFile,
  options?: {
    enableVision?: boolean;
    projectionModelId?: string; // User-selected projection model
    allowAddon?: boolean; // Internal: set true only when explicitly downloading an add-on
  },
) {
  try {
    const fileClassification = classifyGGUFModel({
      rfilename: modelFile.rfilename,
      ggufRole: modelFile.ggufRole,
      ggufMetadata: modelFile.ggufMetadata,
    });
    if (!options?.allowAddon && !fileClassification.isStandaloneChat) {
      throw new Error(
        `${modelFile.rfilename} is a helper add-on (${fileClassification.role}), not a standalone chat model.`,
      );
    }
    if (modelFile.splitParts && modelFile.splitParts.length > 1) {
      if (modelFile.isCompleteSplit === false) {
        throw new Error(
          `${modelFile.rfilename} is missing split parts and cannot be downloaded completely.`,
        );
      }
    }

    const newModel = await store.addHFModel(hfModel, modelFile, {
      enableVision: options?.enableVision,
    });
    if (!newModel) {
      throw new Error('Failed to add model to store');
    }

    // Set vision preference based on user choice
    if (newModel.supportsMultimodal && options?.enableVision !== undefined) {
      store.setModelVisionEnabled(newModel.id, options.enableVision);
      // runInAction(() => {
      //   newModel.visionEnabled = options.enableVision;
      // });
    }

    // Override default projection model with user selection if provided
    if (newModel.supportsMultimodal && options?.projectionModelId) {
      // Validate that selected projection model exists in repository
      const mmprojFiles = getMmprojFiles(hfModel.siblings || []);
      const selectedExists = mmprojFiles.some(
        file => `${hfModel.id}/${file.rfilename}` === options.projectionModelId,
      );

      if (selectedExists) {
        runInAction(() => {
          newModel.defaultProjectionModel = options.projectionModelId;
        });
      } else {
        console.warn(
          'Selected projection model not found in repository, using auto-determined default',
        );
      }
    }

    // Wait a bit to ensure the projection model is added to the store
    // This is needed because addHFModel adds mmproj models asynchronously
    await new Promise(resolve => setTimeout(resolve, 200));

    if (newModel.isDownloaded) {
      store._downloadProjectionModelIfNeeded(newModel);
    } else {
      // Use the centralized download method which handles mmproj automatically
      // The manager records an actionable error. Observe the rejection here
      // so a failed background download does not become an unhandled promise.
      store.checkSpaceAndDownload(newModel.id).catch(() => {});
    }

    // The error handling is now done in the downloadManager callbacks
  } catch (error) {
    // Only handle errors related to the initial setup before the download starts
    console.error('Failed to set up HF model download:', error);
    Alert.alert(
      uiStore.l10n.errors.downloadSetupFailedTitle,
      t(uiStore.l10n.errors.downloadSetupFailedMessage, {
        message: (error as Error).message,
      }),
    );
  }
}

export function retryDownload(store: ModelStore) {
  const modelId = store.downloadError?.metadata?.modelId;
  store.clearDownloadError();

  if (modelId) {
    // Find the model and retry download
    const model = store.models.find(m => m.id === modelId);
    if (model) {
      store.checkSpaceAndDownload(model.id);
    }
  }
}
