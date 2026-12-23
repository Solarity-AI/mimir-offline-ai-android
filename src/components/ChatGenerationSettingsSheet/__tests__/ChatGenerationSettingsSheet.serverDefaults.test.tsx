import React from 'react';
import {runInAction} from 'mobx';

import {render} from '../../../../jest/test-utils';
import {chatSessionStore, modelStore, serverStore} from '../../../store';
import {defaultCompletionParams} from '../../../utils/completionSettingsVersions';
import {LIBRARY_CATALOG} from '../../../utils/libraryCatalog';
import {ModelOrigin} from '../../../utils/types';
import type {ServerType} from '../../../utils/serverTypes';
import {ChatGenerationSettingsSheet} from '../ChatGenerationSettingsSheet';

const MODEL_ID = 'srv-1/remote-model';
const URL = 'http://localhost:8080';

const startSession = (serverType: ServerType) => {
  runInAction(() => {
    modelStore.models = [
      ...modelStore.models,
      {
        id: MODEL_ID,
        origin: ModelOrigin.REMOTE,
        serverId: 'srv-1',
        remoteModelId: 'remote-model',
      } as any,
    ];
    modelStore.activeModelId = MODEL_ID;
    modelStore.activeRemoteBinding = {
      modelId: MODEL_ID,
      serverId: 'srv-1',
      remoteModelId: 'remote-model',
      url: URL,
      serverType,
    };
    serverStore.remoteCaps = {
      [MODEL_ID]: {samplerDefaults: {top_k: 20}, probedUrl: URL},
    };
  });
};

describe("ChatGenerationSettingsSheet and the maker's values", () => {
  const models = modelStore.models;
  const preset = chatSessionStore.newChatCompletionSettings;
  const session = chatSessionStore.activeSessionId;

  afterEach(() => {
    runInAction(() => {
      modelStore.models = models;
      modelStore.activeModelId = undefined;
      chatSessionStore.newChatCompletionSettings = preset;
      chatSessionStore.activeSessionId = session;
    });
  });

  const captions = async (origin: ModelOrigin, change: object = {}) => {
    const entry = LIBRARY_CATALOG.find(m => m.sampler?.temperature === 0.1)!;
    runInAction(() => {
      modelStore.models = [
        {...models[0], id: entry.id, origin, hash: entry.sha256} as any,
      ];
      modelStore.activeModelId = entry.id;
      chatSessionStore.activeSessionId = null;
      chatSessionStore.newChatCompletionSettings = {
        ...defaultCompletionParams,
        ...change,
      };
    });
    const {findByTestId, queryAllByTestId} = render(
      <ChatGenerationSettingsSheet isVisible onClose={jest.fn()} />,
    );
    await findByTestId('temperature-slider');
    return queryAllByTestId(/-maker-value$/).map(row => row.props.children);
  };

  it('names the values the answer is made with under the app defaults', async () => {
    expect(await captions(ModelOrigin.HF)).toEqual([
      "Using the model maker's value: 0.1",
      "Using the model maker's value: 50",
      "Using the model maker's value: 1.1",
    ]);
  });

  it('says nothing under a value the user chose', async () => {
    expect(await captions(ModelOrigin.HF, {temperature: 0.3})).toEqual([
      "Using the model maker's value: 50",
      "Using the model maker's value: 1.1",
    ]);
  });

  it('says nothing for a model the user imported', async () => {
    expect(await captions(ModelOrigin.LOCAL)).toEqual([]);
  });
});

describe('ChatGenerationSettingsSheet server defaults', () => {
  const models = modelStore.models;

  afterEach(() => {
    runInAction(() => {
      modelStore.models = models;
      modelStore.activeModelId = undefined;
      modelStore.activeRemoteBinding = undefined;
      serverStore.remoteCaps = {};
    });
  });

  it('shows a llama.cpp server its own defaults', () => {
    startSession('llama.cpp');
    const {getByTestId} = render(
      <ChatGenerationSettingsSheet isVisible onClose={jest.fn()} />,
    );

    expect(getByTestId('top_k-server-default')).toBeTruthy();
  });

  it.each<ServerType>(['OpenAI', 'Ollama', 'LM Studio', 'vLLM', 'unknown'])(
    'shows a %s session no server-default row',
    serverType => {
      startSession(serverType);
      const {queryAllByTestId, getByTestId} = render(
        <ChatGenerationSettingsSheet isVisible onClose={jest.fn()} />,
      );

      expect(getByTestId('top_k-slider')).toBeTruthy();
      expect(queryAllByTestId(/server-default/)).toHaveLength(0);
    },
  );
});
