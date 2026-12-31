import type {Translations} from '../../locales/types';

type Copy = Translations['promptPresets'];

export const promptPresets = (copy: Copy) => [
  {id: 'summarize', label: copy.summarize, prompt: copy.summarizePrompt},
  {id: 'translate', label: copy.translate, prompt: copy.translatePrompt},
  {id: 'rewrite', label: copy.rewrite, prompt: copy.rewritePrompt},
];

/** Puts the preset above the text already typed, in place of another preset. */
export function applyPreset(copy: Copy, prompt: string, draft: string): string {
  const used = promptPresets(copy).find(preset =>
    draft.startsWith(preset.prompt),
  );
  const text = used ? draft.slice(used.prompt.length) : draft;
  return `${prompt}\n\n${text.trimStart()}`;
}
