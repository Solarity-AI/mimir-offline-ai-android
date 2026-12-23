// Reachable only in an E2E bundle, through the shell-only foreground service.
// Checks 1 catalog entry on the device: its pinned files, the load and 1 text
// reply. Writes measurements only. The host decides what passes.
import rules from '../../e2e/fixtures/catalog-check.json';
import {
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

// The chat file and, for an entry that takes more than text, its projector.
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
    const {hfRepo, hfFilename, size, sha256} = projector;
    files.push({hfModelId: hfRepo, filename: hfFilename, size, sha256});
  }
  return {id: pin.id, files};
}

export async function runCatalogCheck(config: CatalogCheckConfig) {
  const replies: object[] = [];
  await runProof(
    config,
    {replies},
    () => pinnedFiles(config),
    async (ctx, save) => {
      const row = await reply(ctx, rules.text);
      replies.push({kind: 'text', ...row});
      await save();
      requireFinished(row);
    },
  );
}

export const runHeadless = (runId: string) => runNamed(runId, runCatalogCheck);
