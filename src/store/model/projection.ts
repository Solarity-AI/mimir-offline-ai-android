// The vision files (projection models) that belong to the models of the list.
// ModelStore holds the state and calls these functions with itself.

import {runInAction} from 'mobx';
import {downloadManager} from '../../services/downloads';
import {Model, ModelType} from '../../utils/types';

import type {ModelStore} from '../ModelStore';

/**
 * Delete projection models the heal orphaned. Runs every launch: an id
 * stays queued while its download is still in flight or its deletion
 * fails, so a kill or an unfinished mmproj download cannot strand the
 * file forever. An id whose projection model has downloaded dependents is
 * legitimately shared — dropped, never deleted.
 */
export async function drainPendingProjectionCleanup(store: ModelStore) {
  if (store.pendingProjectionCleanupIds.length === 0) {
    return;
  }
  const remaining: string[] = [];
  for (const id of store.pendingProjectionCleanupIds) {
    const projection = store.models.find(m => m.id === id);
    if (!projection || projection.modelType !== ModelType.PROJECTION) {
      continue;
    }
    if (store.getDownloadedLLMsUsingProjectionModel(id).length > 0) {
      continue;
    }
    if (downloadManager.isDownloading(id)) {
      remaining.push(id);
      continue;
    }
    if (!projection.isDownloaded) {
      continue;
    }
    try {
      await store.deleteModel(projection);
      if (store.models.find(m => m.id === id)?.isDownloaded) {
        remaining.push(id);
      }
    } catch (error) {
      console.warn('[ModelStore] orphaned projection cleanup failed:', error);
      remaining.push(id);
    }
  }
  runInAction(() => {
    store.pendingProjectionCleanupIds = remaining;
  });
}

/**
 * Get compatible projection models for a given LLM
 * @param modelId The ID of the LLM model
 * @returns Array of compatible projection models
 */
export function getCompatibleProjectionModels(
  store: ModelStore,
  modelId: string,
): Model[] {
  const model = store.models.find(m => m.id === modelId);
  if (!model || !model.supportsMultimodal) {
    return [];
  }

  // If the model has explicitly defined compatible projection models, use those
  if (
    model.compatibleProjectionModels &&
    model.compatibleProjectionModels.length > 0
  ) {
    return store.models.filter(
      m =>
        m.modelType === ModelType.PROJECTION &&
        model.compatibleProjectionModels?.includes(m.id),
    );
  }

  // Otherwise, try to find projection models from the same repository
  const modelIdParts = model.id.split('/');
  if (modelIdParts.length >= 2) {
    const author = modelIdParts[0];
    const repo = modelIdParts[1];

    return store.models.filter(
      m =>
        m.modelType === ModelType.PROJECTION &&
        m.id.startsWith(`${author}/${repo}/`),
    );
  }

  return [];
}

/**
 * Set default projection model for an LLM
 * @param modelId The ID of the LLM model
 * @param projectionModelId The ID of the projection model to set as default
 */
export function setDefaultProjectionModel(
  store: ModelStore,
  modelId: string,
  projectionModelId: string,
) {
  const model = store.models.find(m => m.id === modelId);
  if (model && model.supportsMultimodal) {
    runInAction(() => {
      model.defaultProjectionModel = projectionModelId;
    });
  }
}

/**
 * Get the default projection model for an LLM
 * @param modelId The ID of the LLM model
 * @returns The default projection model, or undefined if none is set
 */
export function getDefaultProjectionModel(
  store: ModelStore,
  modelId: string,
): Model | undefined {
  const model = store.models.find(m => m.id === modelId);
  if (!model || !model.supportsMultimodal || !model.defaultProjectionModel) {
    return undefined;
  }

  return store.models.find(m => m.id === model.defaultProjectionModel);
}

/**
 * Get all LLM models that use a specific projection model as their default
 * @param projectionModelId The ID of the projection model
 * @returns Array of LLM models that use this projection model as default
 */
export function getLLMsUsingProjectionModel(
  store: ModelStore,
  projectionModelId: string,
): Model[] {
  return store.models.filter(
    m =>
      m.supportsMultimodal &&
      m.defaultProjectionModel === projectionModelId &&
      m.modelType !== ModelType.PROJECTION,
  );
}

/**
 * Get all downloaded LLM models that use a specific projection model as their default
 * @param projectionModelId The ID of the projection model
 * @returns Array of downloaded LLM models that use this projection model as default
 */
export function getDownloadedLLMsUsingProjectionModel(
  store: ModelStore,
  projectionModelId: string,
): Model[] {
  return store
    .getLLMsUsingProjectionModel(projectionModelId)
    .filter(m => m.isDownloaded);
}

/**
 * Check if a vision model has its required projection model downloaded
 * @param model The vision model to check
 * @returns true if the model doesn't need a projection model or if it has one downloaded
 */
export function hasRequiredProjectionModel(
  store: ModelStore,
  model: Model,
): boolean {
  const status = store.getProjectionModelStatus(model);
  return status.isAvailable;
}

/**
 * Get detailed status of a vision model's projection model
 * @param model The vision model to check
 * @returns Object with availability status and detailed state information
 */
export function getProjectionModelStatus(
  store: ModelStore,
  model: Model,
): {
  isAvailable: boolean;
  state: 'not_needed' | 'downloaded' | 'downloading' | 'missing';
  projectionModel?: Model;
} {
  // Non-multimodal models don't need projection models
  if (!model.supportsMultimodal || !model.defaultProjectionModel) {
    return {
      isAvailable: true,
      state: 'not_needed',
    };
  }

  // Find the projection model
  const projectionModel = store.models.find(
    m => m.id === model.defaultProjectionModel,
  );

  if (!projectionModel) {
    return {
      isAvailable: false,
      state: 'missing',
    };
  }

  // Check if projection model is downloaded
  if (projectionModel.isDownloaded) {
    return {
      isAvailable: true,
      state: 'downloaded',
      projectionModel,
    };
  }

  // Check if projection model is currently downloading
  if (downloadManager.isDownloading(projectionModel.id)) {
    return {
      isAvailable: true, // Consider it available during download
      state: 'downloading',
      projectionModel,
    };
  }

  // Projection model exists but is not downloaded and not downloading
  return {
    isAvailable: false,
    state: 'missing',
    projectionModel,
  };
}

/**
 * Check if a projection model can be safely deleted
 * @param projectionModelId The ID of the projection model to check
 * @returns Object with canDelete flag and reason if deletion is blocked
 */
export function canDeleteProjectionModel(
  store: ModelStore,
  projectionModelId: string,
): {canDelete: boolean; reason?: string; dependentModels?: Model[]} {
  const projectionModel = store.models.find(m => m.id === projectionModelId);

  if (!projectionModel || projectionModel.modelType !== ModelType.PROJECTION) {
    return {
      canDelete: false,
      reason: 'Model not found or not a projection model',
    };
  }

  // Check if it's currently active - but also verify that we actually have a context
  // This prevents false positives when the context has been released but state hasn't updated
  if (store.activeProjectionModelId === projectionModelId) {
    // Double-check: if we don't have an active context, the projection model isn't really active
    if (!store.context) {
      console.log(
        'Projection model marked as active but no context exists, allowing deletion:',
        projectionModelId,
      );
    } else {
      return {
        canDelete: false,
        reason: 'Projection model is currently active',
      };
    }
  }

  // Get dependent models for warning purposes
  const dependentModels =
    store.getDownloadedLLMsUsingProjectionModel(projectionModelId);

  if (dependentModels.length > 0) {
    console.log(
      'Projection model is used by downloaded LLM models:',
      dependentModels.map(m => m.id),
    );

    // Return true to allow manual deletion with warning
    // Automatic cleanup will check dependencies separately
    return {
      canDelete: true,
      reason: 'Projection model is used by downloaded LLM models',
      dependentModels,
    };
  }

  return {canDelete: true, dependentModels};
}

/**
 * Automatically cleanup orphaned projection models
 * @param projectionModelId The ID of the projection model to check for cleanup
 */
export async function cleanupOrphanedProjectionModel(
  store: ModelStore,
  projectionModelId: string,
) {
  const projectionModel = store.models.find(m => m.id === projectionModelId);

  if (!projectionModel || projectionModel.modelType !== ModelType.PROJECTION) {
    return; // Not a projection model, nothing to cleanup
  }

  const downloading = downloadManager.isDownloading(projectionModelId);
  if (!projectionModel.isDownloaded && !downloading) {
    return; // Not downloaded, nothing to cleanup
  }

  // For automatic cleanup, check if there are any dependent models: on the
  // phone or on their way to it.
  const dependentModels = store
    .getLLMsUsingProjectionModel(projectionModelId)
    .filter(m => m.isDownloaded || downloadManager.isDownloading(m.id));

  if (dependentModels.length > 0) {
    console.log(
      'Skipping auto-cleanup of projection model - still used by downloaded LLMs:',
      dependentModels.map(m => m.id),
    );
    return;
  }

  if (downloading) {
    await store.cancelDownload(projectionModelId);
    return;
  }

  console.log('Auto-cleaning up orphaned projection model:', projectionModelId);
  try {
    await store.deleteModel(projectionModel);
  } catch (error) {
    console.error('Failed to auto-cleanup orphaned projection model:', error);
  }
}

/**
 * Automatically cleanup multiple orphaned projection models
 * @param projectionModelIds Array of projection model IDs to check for cleanup
 */
export async function cleanupOrphanedProjectionModels(
  store: ModelStore,
  projectionModelIds: string[],
) {
  console.log('Checking for orphaned projection models:', projectionModelIds);

  // Process each projection model for potential cleanup
  for (const projectionModelId of projectionModelIds) {
    await store.cleanupOrphanedProjectionModel(projectionModelId);
  }
}

/**
 * Set vision preference for a model
 * @param modelId The ID of the model
 * @param enabled Whether vision capabilities should be enabled
 */
export async function setModelVisionEnabled(
  store: ModelStore,
  modelId: string,
  enabled: boolean,
) {
  const model = store.models.find(m => m.id === modelId);
  if (!model || !model.supportsMultimodal) {
    return;
  }

  // Store the previous vision state to detect changes
  const previousVisionEnabled = store.getModelVisionPreference(model);

  runInAction(() => {
    model.visionEnabled = enabled;
  });

  // Check if this model is currently active and if vision state actually changed
  const isActiveModel = store.activeModelId === modelId;
  const visionStateChanged = previousVisionEnabled !== enabled;

  if (isActiveModel && visionStateChanged && store.context) {
    console.log(
      `Vision ${
        enabled ? 'enabled' : 'disabled'
      } for active model, reloading context`,
      {
        modelId,
        previousState: previousVisionEnabled,
        newState: enabled,
        isMultimodalActive: store.isMultimodalActive,
      },
    );

    try {
      // Reload the context with the new vision setting
      await store.initContext(model);
    } catch (error) {
      console.error(
        'Failed to reload context after vision state change:',
        error,
      );

      // Revert the vision setting if context reload failed
      runInAction(() => {
        model.visionEnabled = previousVisionEnabled;
      });

      // Re-throw the error so the UI can handle it appropriately
      throw error;
    }
  }
}

/**
 * Get vision preference for a model
 * @param model The model to check
 * @returns true if vision should be enabled (defaults to true for backward compatibility)
 */
export function getModelVisionPreference(
  store: ModelStore,
  model: Model,
): boolean {
  // For non-multimodal models, always return false
  if (!model.supportsMultimodal) {
    return false;
  }

  // Default to true for backward compatibility if not explicitly set
  return model.visionEnabled !== false;
}
