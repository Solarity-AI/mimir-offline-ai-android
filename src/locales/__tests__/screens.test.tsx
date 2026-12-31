import React from 'react';

import {act, render} from '../../../jest/test-utils';
import {AboutScreen} from '../../screens/AboutScreen';
import {SettingsScreen} from '../../screens/SettingsScreen';
import {SimpleDocuments} from '../../screens/Simple/Documents';
import {SimpleModels} from '../../screens/Simple/Models';
import {L10nContext} from '../../utils';
import {l10n, supportedLanguages} from '../index';

import type {AvailableLanguage} from '../index';

type Leaf = [path: string, value: unknown];

const leaves = (value: unknown, path = ''): Leaf[] =>
  typeof value === 'object' && value !== null
    ? Object.entries(value).flatMap(([key, inner]) =>
        leaves(inner, path ? `${path}.${key}` : key),
      )
    : [[path, value]];

const placeholders = (text: string) =>
  (text.match(/\{\{\w+\}\}/g) ?? []).sort().join();

const english = leaves(l10n.en) as [string, string][];

/** Every text and screen reader label in a rendered tree. */
const textsOf = (node: any): string[] => {
  if (typeof node === 'string') {
    return node.trim() ? [node] : [];
  }
  if (Array.isArray(node)) {
    return node.flatMap(textsOf);
  }
  if (!node) {
    return [];
  }
  const label = node.props.accessibilityLabel;
  return [...(label ? [String(label)] : []), ...textsOf(node.children)];
};

const show = async (Screen: React.ComponentType, lang: AvailableLanguage) => {
  // The language reaches the screens the way App.tsx passes it.
  const view = render(
    <L10nContext.Provider value={l10n[lang]}>
      <Screen />
    </L10nContext.Provider>,
    {withSafeArea: true, withNavigation: true, withBottomSheetProvider: true},
  );
  await act(async () => {});
  const texts = textsOf(view.toJSON());
  view.unmount();
  return texts;
};

it.each(supportedLanguages)(
  '%s has a usable text for every key of en.json',
  lang => {
    const texts = new Map(leaves(l10n[lang]));
    const broken = english.filter(([path, text]) => {
      const translated = texts.get(path);
      return (
        typeof translated !== 'string' ||
        (text.trim() !== '' && translated.trim() === '') ||
        placeholders(translated) !== placeholders(text)
      );
    });
    expect(broken.map(([path]) => path)).toEqual([]);
  },
);

describe.each<[string, React.ComponentType]>([
  ['Models', SimpleModels],
  ['Documents', SimpleDocuments],
  ['Settings (extended interface)', SettingsScreen],
  ['About (extended interface)', AboutScreen],
])('%s', (_name, Screen) => {
  it('shows as many texts in every language as in English', async () => {
    const inEnglish = await show(Screen, 'en');
    expect(inEnglish.length).toBeGreaterThan(3);
    for (const lang of supportedLanguages) {
      const texts = await show(Screen, lang);
      expect([lang, texts.length]).toEqual([lang, inEnglish.length]);
      expect(
        texts.filter(text => /undefined|\[object|\{\{|\}\}/.test(text)),
      ).toEqual([]);
    }
  });
});

it('shows the translation, not the English text', async () => {
  const inEnglish = await show(AboutScreen, 'en');
  for (const lang of supportedLanguages.filter(l => l !== 'en')) {
    expect(await show(AboutScreen, lang)).not.toEqual(inEnglish);
  }
});
