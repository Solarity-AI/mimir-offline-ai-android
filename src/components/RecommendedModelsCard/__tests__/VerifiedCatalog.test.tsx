import React from 'react';
import {Alert} from 'react-native';
import {fireEvent, render} from '../../../../jest/test-utils';
import {modelStore} from '../../../store';
import {
  RECOMMENDED_DEFAULT_MODELS,
  type VerifiedModelEntry,
} from '../../../utils/recommendedModels';
import {VerifiedCatalog} from '../VerifiedCatalog';

const models: VerifiedModelEntry[] = RECOMMENDED_DEFAULT_MODELS.map((m, i) => ({
  ...m,
  id: 'test-' + i,
  sizeClass: m.tier,
  displayName: 'Test ' + m.tierLabel,
  baseModel: 'Test base',
  baseReleased: '2026-01-01',
  license: 'MIT',
  redistribution: 'allowed',
  method: 'Test method',
  uncensoredBy: 'Test maker',
  refused: 4,
  refusedOf: 100,
  knowledge: 42,
  knowledgeOf: 60,
  checkedOn: [{emulatorRamGb: 8}],
  verifiedOn: [
    {
      device: 'Test phone',
      date: '2026-01-02',
      tokensPerSecond: 5,
      peakRssMb: 900,
    },
  ],
}));

const catalog = (recommended: 'medium' | 'small', ram: number, free = 8e9) => (
  <VerifiedCatalog {...{models, recommended, ram, free}} />
);

it('opens the recommended class, searches, sorts, and discloses measurements', () => {
  const view = render(catalog('medium', 8e9));
  expect(view.getByText('Best size for this phone')).toBeTruthy();
  expect(view.getByText('Test Medium')).toBeTruthy();
  expect(view.getByText('1 of 3')).toBeTruthy();
  expect(view.queryByText('Refused 4 of 100 test questions')).toBeNull();
  fireEvent.press(view.getByText('Test Medium'));
  expect(view.getByText('Refused 4 of 100 test questions')).toBeTruthy();
  expect(view.getByText('Answered 42 of 60 knowledge questions')).toBeTruthy();
  expect(view.getByText('Checked on an emulator with 8 GB')).toBeTruthy();
  fireEvent.press(view.getByText('Sort by Speed'));
  expect(view.getByText('Sort by File size')).toBeTruthy();
  fireEvent.changeText(
    view.getByLabelText('Search verified models'),
    'unknown',
  );
  expect(view.getByText('0 of 3')).toBeTruthy();
});

it('requires confirmation for a larger class and disables an unaffordable download', () => {
  const ask = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const view = render(catalog('small', 6e9));
  fireEvent.press(view.getByText('Large · 1'));
  expect(view.getByText('Too large for this phone')).toBeTruthy();
  fireEvent.press(view.getByText(/^Download .* free$/));
  expect(ask).toHaveBeenCalledWith(
    'Too large for this phone',
    expect.any(String),
    expect.any(Array),
  );
  expect(modelStore.downloadHFModel).not.toHaveBeenCalled();
  ask.mockRestore();
  view.rerender(catalog('small', 6e9, 1e9));
  const refused = view.getByText(/^Not enough storage/);
  fireEvent.press(refused);
  expect(modelStore.downloadHFModel).not.toHaveBeenCalled();
});
