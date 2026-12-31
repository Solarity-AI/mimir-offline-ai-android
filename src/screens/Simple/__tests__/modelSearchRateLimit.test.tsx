import React from 'react';

import {fireEvent, render} from '../../../../jest/test-utils';
import {hfStore} from '../../../store';
import {ModelSearch} from '../ModelSearch';

const GENERAL = 'Could not reach these models. Try the search again.';
const LIMITED = 'Too many requests to Hugging Face.';

const searchWithError = (code: string) => {
  (hfStore as any).error = {code, message: LIMITED};
  const view = render(
    <ModelSearch onSelectRepo={jest.fn()} onQueryChange={jest.fn()} count="" />,
  );
  const input = view.getByLabelText('Search Hugging Face');
  fireEvent.changeText(input, 'gemma');
  fireEvent(input, 'submitEditing');
  return view;
};

describe('a failed model search', () => {
  afterEach(() => {
    (hfStore as any).error = '';
  });

  it('says that the hub limits requests', () => {
    const view = searchWithError('rateLimit');

    expect(view.getByText(LIMITED)).toBeTruthy();
    expect(view.queryByText(GENERAL)).toBeNull();
  });

  it('keeps the general text for another failure', () => {
    const view = searchWithError('network');

    expect(view.getByText(GENERAL)).toBeTruthy();
  });
});
