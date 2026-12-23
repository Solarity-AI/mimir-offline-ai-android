/**
 * Utility functions for HuggingFace model processing.
 * Centralizes siblings processing, split-GGUF grouping, filtering, and
 * normalization logic.
 */

import {urls} from '../config';
import type {HuggingFaceModel, ModelFile, ModelFileDetails} from './types';

// Regex pattern for detecting sharded GGUF files (case-insensitive)
const RE_GGUF_SHARD_FILE =
  /^(?<prefix>.*?)-(?<shard>\d{5})-of-(?<total>\d{5})\.gguf$/i;

export interface ParsedSplitGGUF {
  prefix: string;
  shard: number;
  total: number;
  groupKey: string;
}

/**
 * Parses a split GGUF filename like `UD-Q4_K_M/Model-UD-Q4_K_M-00001-of-00002.gguf`.
 * Returns null for single-file GGUFs.
 */
export function parseSplitGGUFFilename(
  filename: string,
): ParsedSplitGGUF | null {
  const match = RE_GGUF_SHARD_FILE.exec(filename);
  if (!match?.groups) {
    return null;
  }
  const shard = Number.parseInt(match.groups.shard, 10);
  const total = Number.parseInt(match.groups.total, 10);
  if (
    !Number.isFinite(shard) ||
    !Number.isFinite(total) ||
    total < 2 ||
    shard < 1 ||
    shard > total
  ) {
    return null;
  }
  const prefix = match.groups.prefix;
  return {
    prefix,
    shard,
    total,
    groupKey: `${prefix.toLowerCase()}::${total}`,
  };
}

const knownPartSize = (part: ModelFile): number | undefined => {
  const size = part.lfs?.size ?? part.size;
  return typeof size === 'number' && size > 0 ? size : undefined;
};

/**
 * Computes the effective byte size of a ModelFile (summing all split parts when
 * present, preferring `lfs.size` over `size` for each part). When a part's size
 * is unknown this is the sum of the known parts, a lower bound: use
 * `isModelFileSizeComplete` before treating it as the real size.
 */
export function getModelFileTotalSize(file: ModelFile): number | undefined {
  if (file.splitParts && file.splitParts.length > 0) {
    const total = file.splitParts.reduce(
      (sum, part) => sum + (knownPartSize(part) ?? 0),
      0,
    );
    return total > 0 ? total : undefined;
  }
  return knownPartSize(file);
}

/**
 * A size for memory warnings that does not undercount a split with parts of
 * unknown size: each unknown part counts as the largest known part (shards
 * share 1 maximum size, only the last is smaller). The real total when every
 * size is known. Undefined when no estimate is safe: no size is known, or only
 * the last part's, which can be far smaller than the parts before it.
 */
export function estimateModelFileSize(file: ModelFile): number | undefined {
  const total = getModelFileTotalSize(file);
  if (total === undefined || isModelFileSizeComplete(file)) {
    return total;
  }
  const parts = file.splitParts ?? [];
  const fullPartKnown = parts.some(part => {
    const split = parseSplitGGUFFilename(part.rfilename);
    return (
      knownPartSize(part) !== undefined &&
      split !== null &&
      split.shard < split.total
    );
  });
  if (!fullPartKnown) {
    return undefined;
  }
  const known = parts.map(knownPartSize);
  const largest = Math.max(...known.map(size => size ?? 0));
  const unknown = known.filter(size => size === undefined).length;
  return total + unknown * largest;
}

/** True when every byte of the file (every split part) has a known size. */
export function isModelFileSizeComplete(file: ModelFile): boolean {
  if (file.splitParts && file.splitParts.length > 0) {
    return file.splitParts.every(part => knownPartSize(part) !== undefined);
  }
  return knownPartSize(file) !== undefined;
}

/**
 * Filters out non-GGUF and sharded GGUF files from model siblings.
 * Kept for callers that strictly want single-file GGUFs.
 */
export function filterValidGGUFFiles(siblings: any[]): any[] {
  return (
    siblings?.filter(sibling => {
      const filename = sibling.rfilename?.toLowerCase() || '';
      return filename.endsWith('.gguf') && !RE_GGUF_SHARD_FILE.test(filename);
    }) || []
  );
}

/**
 * Filters to all `.gguf` files (single-file and split shards alike).
 */
export function filterGGUFFiles(siblings: any[]): any[] {
  return (
    siblings?.filter(sibling => {
      const filename = sibling.rfilename?.toLowerCase() || '';
      return filename.endsWith('.gguf');
    }) || []
  );
}

/**
 * Adds proper download URLs to model files based on modelId.
 */
export function addModelFileDownloadUrls(
  modelId: string,
  siblings: any[],
): ModelFile[] {
  return siblings.map(sibling => ({
    ...sibling,
    url: sibling.url || urls.modelDownloadFile(modelId, sibling.rfilename),
  }));
}

/**
 * Groups split GGUF shards (`*-00001-of-0000N.gguf` .. `*-0000N-of-0000N.gguf`)
 * into a single logical `ModelFile` entry whose `size` is the sum of all parts.
 * Single-file GGUFs pass through unchanged in their original order.
 */
export function groupSplitGGUFFiles(siblings: ModelFile[]): ModelFile[] {
  const result: ModelFile[] = [];
  const groups = new Map<
    string,
    {
      index: number;
      prefix: string;
      total: number;
      parts: Array<{shard: number; file: ModelFile}>;
    }
  >();

  for (const file of siblings) {
    const parsed = parseSplitGGUFFilename(file.rfilename || '');
    if (!parsed) {
      result.push(file);
      continue;
    }
    let group = groups.get(parsed.groupKey);
    if (!group) {
      group = {
        index: result.length,
        prefix: parsed.prefix,
        total: parsed.total,
        parts: [],
      };
      groups.set(parsed.groupKey, group);
      // Placeholder replaced once all parts are collected
      result.push(file);
    }
    group.parts.push({shard: parsed.shard, file});
  }

  for (const group of groups.values()) {
    group.parts.sort((a, b) => a.shard - b.shard);
    const orderedParts = group.parts.map(p => p.file);
    const primary = orderedParts[0];
    const hasPart1 = group.parts[0]?.shard === 1;
    const uniqueShards = new Set(group.parts.map(p => p.shard));
    const isCompleteSplit = hasPart1 && uniqueShards.size === group.total;
    const summedSize = getModelFileTotalSize({
      ...primary,
      splitParts: orderedParts,
    });

    result[group.index] = {
      ...primary,
      size: summedSize,
      displayName: `${group.prefix}.gguf`,
      splitParts: orderedParts,
      splitCount: group.total,
      isCompleteSplit,
    };
  }

  return result;
}

/**
 * Normalizes model siblings array to ensure consistent format:
 * keeps all GGUF files, adds download URLs, and groups split GGUF shards into
 * single logical entries with summed total sizes.
 */
export function normalizeModelSiblings(
  modelId: string,
  siblings: any[],
): ModelFile[] {
  const ggufSiblings = filterGGUFFiles(siblings);
  const withUrls = addModelFileDownloadUrls(modelId, ggufSiblings);
  return groupSplitGGUFFiles(withUrls);
}

/**
 * Merges `/tree/main?recursive=true` file details (exact sizes, OIDs, LFS info)
 * into normalized siblings — updating every part of a grouped split model and
 * recalculating its real total size (all parts summed).
 */
export function mergeFileDetailsIntoSiblings(
  modelId: string,
  siblings: ModelFile[],
  fileDetails: ModelFileDetails[],
): ModelFile[] {
  const detailsByPath = new Map<string, ModelFileDetails>();
  for (const detail of fileDetails) {
    detailsByPath.set(detail.path, detail);
  }

  // If the tree API returned GGUF files not yet in siblings (e.g. inside
  // subdirectories), include them cleanly through the same normalizer.
  const flatFiles: ModelFile[] = [];
  const seenPaths = new Set<string>();

  for (const sibling of siblings) {
    if (sibling.splitParts && sibling.splitParts.length > 0) {
      for (const part of sibling.splitParts) {
        seenPaths.add(part.rfilename);
        const detail = detailsByPath.get(part.rfilename);
        flatFiles.push(
          detail
            ? {
                ...part,
                size: detail.lfs?.size ?? detail.size,
                oid: detail.oid,
                lfs: detail.lfs,
              }
            : {...part},
        );
      }
    } else {
      seenPaths.add(sibling.rfilename);
      const detail = detailsByPath.get(sibling.rfilename);
      flatFiles.push(
        detail
          ? {
              ...sibling,
              size: detail.lfs?.size ?? detail.size,
              oid: detail.oid,
              lfs: detail.lfs,
            }
          : {...sibling},
      );
    }
  }

  for (const detail of fileDetails) {
    if (
      detail.path?.toLowerCase().endsWith('.gguf') &&
      !seenPaths.has(detail.path)
    ) {
      seenPaths.add(detail.path);
      flatFiles.push({
        rfilename: detail.path,
        size: detail.lfs?.size ?? detail.size,
        oid: detail.oid,
        lfs: detail.lfs,
        url: urls.modelDownloadFile(modelId, detail.path),
      });
    }
  }

  return normalizeModelSiblings(modelId, flatFiles);
}

/**
 * Processes HuggingFace search results to ensure consistent format.
 */
export function processHFSearchResults(
  models: HuggingFaceModel[],
): HuggingFaceModel[] {
  return models.map(model => ({
    ...model,
    url: urls.modelWebPage(model.id),
    siblings: normalizeModelSiblings(model.id, model.siblings || []),
  }));
}

/**
 * Creates normalized siblings array from file details (used in PalStore / hfResolve).
 */
export function createSiblingsFromFileDetails(
  modelId: string,
  fileDetails: any[],
): ModelFile[] {
  const siblings = fileDetails.map(file => ({
    rfilename: file.path,
    size: file.lfs?.size ?? file.size,
    oid: file.oid,
    lfs: file.lfs,
  }));

  return normalizeModelSiblings(modelId, siblings);
}

/**
 * Checks if a filename represents a sharded GGUF file.
 */
export function isShardedGGUFFile(filename: string): boolean {
  return RE_GGUF_SHARD_FILE.test(filename);
}

/**
 * Checks if a filename is a valid single-file GGUF (not sharded).
 */
export function isValidGGUFFile(filename: string): boolean {
  const lowerFilename = filename.toLowerCase();
  return lowerFilename.endsWith('.gguf') && !isShardedGGUFFile(filename);
}
