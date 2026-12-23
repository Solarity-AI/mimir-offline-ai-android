// Reachable only in an E2E bundle, through the shell-only foreground service.
// Checks 1 catalog entry on the device: its pinned files, the load, 1 text
// reply and 1 reply per further kind it takes. Writes measurements only. The
// host decides what passes.
import * as fs from '@dr.pogodin/react-native-fs';

import rules from '../../e2e/fixtures/catalog-check.json';
import {kindsOf, MODEL_KINDS, type ModelKind} from '../utils/modelKinds';
import {
  type Ask,
  type MediaPart,
  pinnedEntry,
  type PinnedFile,
  type ProofConfig,
  reply,
  requireFinished,
  runNamed,
  runProof,
} from './longAnswer';

type Projector = Omit<PinnedFile, 'hfModelId' | 'filename'> & {
  hfRepo: string;
  hfFilename: string;
  revision: string;
};

export type CatalogCheckConfig = Omit<ProofConfig, 'models'> & {
  mode: 'catalog_check';
  /** runNamed starts no run without it. */
  runId: string;
  models: (ProofConfig['models'][number] & {projector: Projector | null})[];
  /** The content of catalog-check.json the host read. */
  rules: typeof rules;
};

const PROJECTOR_PINS = [
  'hfRepo',
  'hfFilename',
  'size',
  'sha256',
  'revision',
] as const;

type MediaKind = Exclude<ModelKind, 'text'>;
const isMedia = (kind: ModelKind): kind is MediaKind => kind !== 'text';

const MEDIA_PARTS: Record<MediaKind, (url: string) => MediaPart> = {
  image: url => ({type: 'image_url', image_url: {url}}),
  audio: url => ({type: 'input_audio', input_audio: {format: 'wav', url}}),
  video: url => ({type: 'video_url', video_url: {url}}),
};

// Where the host puts a media file: bench-source-<runId>-image.png and so on.
function pushedPath(runId: string, kind: MediaKind) {
  const extension = rules.media[kind].file.split('.').pop();
  return `${fs.ExternalDirectoryPath}/bench-source-${runId}-${kind}.${extension}`;
}

const mediaKinds = (config: CatalogCheckConfig) =>
  kindsOf(pinnedEntry(config)).filter(isMedia);

// The chat file and, for an entry that takes more than text, its projector
// and the media files the host pushed.
function pinnedFiles(config: CatalogCheckConfig) {
  const pin = pinnedEntry(config);
  const asked = config.models[0].projector;
  const projector = pin.projector as Projector | null;
  const sameProjector =
    asked === projector ||
    (!!asked &&
      !!projector &&
      PROJECTOR_PINS.every(key => asked[key] === projector[key]));
  if (
    config.mode !== 'catalog_check' ||
    !sameProjector ||
    JSON.stringify(config.rules) !== JSON.stringify(rules)
  ) {
    throw new Error('invalid-config');
  }
  const files: PinnedFile[] = [pin];
  if (projector) {
    const {hfRepo, hfFilename, ...pins} = projector;
    files.push({hfModelId: hfRepo, filename: hfFilename, ...pins});
  }
  const media = mediaKinds(config).map(kind => ({
    ...rules.media[kind],
    path: pushedPath(config.runId, kind),
  }));
  return {id: pin.id, files, media};
}

export async function runCatalogCheck(config: CatalogCheckConfig) {
  const {runId} = config;
  const replies: object[] = [];
  await runProof(
    config,
    {replies},
    () => pinnedFiles(config),
    async (ctx, save) => {
      const {sampler} = pinnedEntry(config);
      const turn = async (kind: ModelKind, ask: Ask) => {
        const row = await reply(ctx, {...ask, sampler});
        replies.push({kind, ...row});
        await save();
        requireFinished(row);
      };
      await turn('text', rules.text);
      for (const kind of mediaKinds(config)) {
        const {expect, ...ask} = rules.media[kind];
        const part = MEDIA_PARTS[kind](pushedPath(runId, kind));
        await turn(kind, {...ask, media: {part, expect}});
      }
    },
    MODEL_KINDS.filter(isMedia).map(kind => pushedPath(runId, kind)),
  );
}

export const runHeadless = (runId: string) => runNamed(runId, runCatalogCheck);
