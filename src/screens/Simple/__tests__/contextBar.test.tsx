import React from 'react';
import {StyleSheet} from 'react-native';
import {runInAction} from 'mobx';

import {render} from '../../../../jest/test-utils';
import {l10n} from '../../../locales';
import {modelStore} from '../../../store';
import {assistant} from '../../../utils/chat';
import type {MessageType} from '../../../utils/types';
import {ContextBar} from '../ContextBar';

const answer = (id: string, completionResult?: object): MessageType.Any => ({
  id,
  type: 'text',
  author: assistant,
  text: 'An answer',
  createdAt: 1,
  metadata: completionResult ? {completionResult} : {},
});
const show = (...messages: MessageType.Any[]) =>
  render(<ContextBar messages={messages} />);

const contextSize = modelStore.contextInitParams.n_ctx;
beforeEach(() => {
  runInAction(() => {
    modelStore.activeModelId = undefined;
    modelStore.contextInitParams.n_ctx = 2000;
  });
});
afterEach(() => {
  runInAction(() => {
    modelStore.contextInitParams.n_ctx = contextSize;
  });
});

it('shows the share of the window that the newest answer used', () => {
  const view = show(answer('new', {used: 500}), answer('old', {used: 1900}));
  expect(view.getByTestId('context-bar').props.accessibilityValue).toEqual({
    min: 0,
    max: 100,
    now: 25,
    text: '25% used',
  });
  expect(
    StyleSheet.flatten(view.getByTestId('context-bar-fill').props.style).width,
  ).toBe('25%');
  expect(view.queryByTestId('context-bar-hint')).toBeNull();
});

it('says from the mark on that older messages may be shortened', () => {
  expect(
    show(answer('a', {used: 1339})).queryByTestId('context-bar-hint'),
  ).toBeNull();
  expect(
    show(answer('a', {used: 1340})).getByText(l10n.en.contextBar.hint),
  ).toBeTruthy();
});

it('stops at 100 percent', () => {
  const bar = show(answer('a', {used: 5000})).getByTestId('context-bar');
  expect(bar.props.accessibilityValue.now).toBe(100);
});

it('keeps the last measured value while a newer answer has none', () => {
  const view = show(
    answer('writing'),
    answer('stopped', {contextFull: false}),
    answer('done', {used: 1000}),
  );
  expect(view.getByTestId('context-bar').props.accessibilityValue.now).toBe(50);
});

it.each([
  ['nothing was measured', answer('a')],
  ['a remote model answered', answer('a', {used: 500, isRemote: true})],
])('stays hidden when %s', (_, message) => {
  expect(show(message).queryByTestId('context-bar')).toBeNull();
});
