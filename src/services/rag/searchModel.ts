import * as RNFS from '@dr.pogodin/react-native-fs';

import {urls} from '../../config/urls';
import type {Model} from '../../utils/types';
import {EMBEDDING_MODEL_CANDIDATES} from './embed';
import type {SearchModel} from './indexer';

const CANDIDATE = EMBEDDING_MODEL_CANDIDATES['multilingual-e5-small'];
const REPO = 'TwinSunsLLC/multilingual-e5-small-gguf';
const REVISION = 'b6cac9615d4ecce28d7f22539b7322d695fc2886';
const SHA256 =
  'e011debc1208e31bf7b6aebee2d9fc8bd2ca11694a77ed66ac9d0c9d0a877c93';
const BYTES = 132_439_008;

/**
 * The model that finds the parts of a document that fit a question. It can't
 * chat, so it is not in the model list: this is only what a download needs.
 */
export const searchModelFile = {
  id: `${REPO}/${CANDIDATE.recommendedFileName}`,
  name: CANDIDATE.label,
  filename: CANDIDATE.recommendedFileName,
  size: BYTES,
  downloadUrl: urls.modelDownloadFile(
    REPO,
    CANDIDATE.recommendedFileName,
    REVISION,
  ),
  hfModelFile: {
    rfilename: CANDIDATE.recommendedFileName,
    size: BYTES,
    lfs: {oid: SHA256, size: BYTES, pointerSize: 134},
    pinned: true,
  },
} as Model;

/** How many numbers a vector of it has. */
export const searchModelDimensions = CANDIDATE.dimensions;

/** Read it for each use: an app update can move the folder. */
export const getSearchModel = (): SearchModel => ({
  candidateId: CANDIDATE.id,
  modelPath: `${RNFS.DocumentDirectoryPath}/models/search/${CANDIDATE.recommendedFileName}`,
});

export const isSearchModelOnPhone = (): Promise<boolean> =>
  RNFS.exists(getSearchModel().modelPath);
