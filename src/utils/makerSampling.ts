import {catalogEntryOf} from './catalogMatch';
import {defaultCompletionParams} from './completionSettingsVersions';
import type {CompletionParams} from './completionTypes';
import {finiteNumber} from './finite';
import type {ModelSampler} from './modelKinds';
import type {SamplerParam, Samplers} from './samplerParams';
import {type Model, ModelOrigin} from './types';

type MakerParam = Exclude<keyof ModelSampler, 'source'>;

/** The catalog's name of each value, and the app's name for the same control. */
export const MAKER_PARAMS = {
  temperature: 'temperature',
  top_p: 'top_p',
  top_k: 'top_k',
  min_p: 'min_p',
  repeat_penalty: 'penalty_repeat',
  presence_penalty: 'penalty_present',
} as const satisfies Record<MakerParam, SamplerParam>;

/** Under the app's names. An entry marked "default" holds no maker's value. */
export function makerSamplers(sampler: ModelSampler | undefined): Samplers {
  const values: Samplers = {};
  if (!sampler || sampler.source === 'default') {
    return values;
  }
  for (const name of Object.keys(MAKER_PARAMS) as MakerParam[]) {
    const value = finiteNumber(sampler[name]);
    if (value !== undefined) {
      values[MAKER_PARAMS[name]] = value;
    }
  }
  return values;
}

/**
 * What the maker recommends for the catalog model that answers. A model from a
 * server and a file the user imported have none, whatever their name is.
 */
function makerSamplersOf(model: Model | undefined): Samplers {
  if (
    !model ||
    model.origin === ModelOrigin.REMOTE ||
    model.origin === ModelOrigin.LOCAL
  ) {
    return {};
  }
  return makerSamplers(catalogEntryOf(model)?.sampler);
}

/**
 * The maker's values that apply to these settings. Settings are saved as
 * complete objects, so a value equal to the app default is a copy nobody
 * chose; any other value was set by the user, the assistant or an older app
 * version, and stays.
 */
export function makerValuesInUse(
  settings: CompletionParams,
  model: Model | undefined,
): Samplers {
  const values = makerSamplersOf(model);
  for (const param of Object.keys(values) as SamplerParam[]) {
    const current = settings[param];
    if (current != null && current !== defaultCompletionParams[param]) {
      delete values[param];
    }
  }
  return values;
}

/**
 * The settings 1 answer is made with. Apply it to a request, never to settings
 * that are saved: the next model of the chat has a maker of its own.
 */
export const withMakerSampling = (
  settings: CompletionParams,
  model: Model | undefined,
): CompletionParams => ({...settings, ...makerValuesInUse(settings, model)});
