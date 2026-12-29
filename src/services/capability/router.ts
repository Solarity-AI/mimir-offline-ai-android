// A caller opts in only for automatic selection on a calibrated device.
// This plans a new load. It never creates or retains a second context.
import {isValidGGUFMetadata, planLoad} from '../../utils/memoryEstimator';
import type {PromptRouting} from './types';

function hasCrossover(
  routing?: PromptRouting,
): routing is PromptRouting & {crossoverPromptTokens: number} {
  const threshold = routing?.crossoverPromptTokens;
  return (
    threshold !== undefined && Number.isSafeInteger(threshold) && threshold > 0
  );
}

export function promptPreference(routing?: PromptRouting) {
  if (!hasCrossover(routing)) return undefined;
  return Number.isSafeInteger(routing.promptTokens) &&
    routing.promptTokens >= routing.crossoverPromptTokens
    ? 'opencl'
    : 'cpu';
}

/** Undefined keeps the original ladder. The automatic OpenCL choice still
 * has to pass all the ladder's device, probe and quarantine checks. */
export function routePrompt(
  routing: PromptRouting | undefined,
  layers: number,
) {
  const preference = promptPreference(routing);
  if (!routing || preference !== 'opencl') return preference;
  const {promptTokens, residentBytes, memory} = routing;
  if (
    !Number.isSafeInteger(layers) ||
    layers <= 0 ||
    !memory?.metadata ||
    !isValidGGUFMetadata(memory.metadata) ||
    !Number.isSafeInteger(memory.nCtx) ||
    promptTokens >= memory.nCtx ||
    !Number.isSafeInteger(residentBytes) ||
    residentBytes < 0 ||
    !Number.isFinite(memory.budgetBytes) ||
    !Number.isFinite(memory.availableBytes) ||
    !Number.isSafeInteger(memory.weightsBytes) ||
    memory.weightsBytes <= 0
  )
    return 'cpu';

  // Live available memory already excludes the old context. Subtract it
  // only from the total budget. Never silently shrink a calibrated load.
  const verdict = planLoad({
    ...memory,
    budgetBytes: memory.budgetBytes - residentBytes,
    backend: 'gpu',
    nGpuLayers: layers,
    flashAttn: 'off',
  });
  return verdict.kind === 'admit' ? 'opencl' : 'cpu';
}
