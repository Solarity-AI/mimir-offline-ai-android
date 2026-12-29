import {
  buildBackupBundle,
  isBackupBundle,
  mergeBackupById,
  MIMIR_BACKUP_FORMAT,
  MIMIR_BACKUP_VERSION,
  parseBackupBundle,
} from '../backupBundle';
import {createDefaultContextInitParams} from '../contextInitParamsVersions';
import {defaultCompletionParams} from '../completionSettingsVersions';
import type {ImportedChatSession} from '../importUtils';

describe('backupBundle', () => {
  const sampleSession = (
    overrides: Partial<ImportedChatSession> = {},
  ): ImportedChatSession => ({
    id: 'session-1',
    title: 'Offline chat',
    date: '2026-12-14T18:00:00.000Z',
    messages: [
      {
        id: 'm1',
        author: 'user',
        text: 'Hello Mimir',
        type: 'text',
        createdAt: 1000,
      },
      {
        id: 'm2',
        author: 'assistant',
        text: 'Hi! Running offline.',
        type: 'text',
        createdAt: 2000,
      },
    ],
    completionSettings: {...defaultCompletionParams, temperature: 0.4},
    activePalId: 'pal-1',
    ...overrides,
  });

  const sampleModel = {
    id: 'qwen3-4b',
    name: 'Qwen 3 4B',
    chatTemplate: {
      name: 'qwen',
      addGenerationPrompt: true,
      bosToken: '',
      eosToken: '<|im_end|>',
      chatTemplate: '{{ messages }}',
      systemPrompt: 'Be concise.',
    },
    stopWords: ['<|im_end|>'],
    completionSettings: {...defaultCompletionParams, temperature: 0.35},
  };

  it('round-trips sessions and model settings through JSON without loss', () => {
    const contextInitParams = {
      ...createDefaultContextInitParams(),
      n_ctx: 4096,
      n_gpu_layers: 32,
    };
    const bundle = buildBackupBundle({
      sessions: [sampleSession()],
      models: [sampleModel],
      contextInitParams,
      newChatCompletionSettings: {...defaultCompletionParams, top_p: 0.85},
      exportedAt: '2026-12-14T20:00:00.000Z',
    });

    const serialized = JSON.stringify(bundle);
    const parsedRaw = JSON.parse(serialized);
    expect(isBackupBundle(parsedRaw)).toBe(true);

    const parsed = parseBackupBundle(parsedRaw);
    expect(parsed.format).toBe(MIMIR_BACKUP_FORMAT);
    expect(parsed.version).toBe(MIMIR_BACKUP_VERSION);
    expect(parsed.sessions).toHaveLength(1);
    expect(parsed.sessions[0].id).toBe('session-1');
    expect(parsed.sessions[0].messages).toHaveLength(2);
    expect(parsed.sessions[0].completionSettings.temperature).toBe(0.4);
    expect(parsed.modelSettings).toHaveLength(1);
    expect(parsed.modelSettings[0].id).toBe('qwen3-4b');
    expect(parsed.modelSettings[0].stopWords).toEqual(['<|im_end|>']);
    expect(parsed.modelSettings[0].completionSettings?.temperature).toBe(0.35);
    expect(parsed.contextInitParams?.n_ctx).toBe(4096);
    expect(parsed.newChatCompletionSettings?.top_p).toBe(0.85);
  });

  it('merges sessions and model settings by id without duplicating existing items', () => {
    const existingSession = sampleSession();
    const incomingBundle = parseBackupBundle(
      JSON.parse(
        JSON.stringify(
          buildBackupBundle({
            sessions: [
              // Same id with one additional message
              sampleSession({
                messages: [
                  ...existingSession.messages,
                  {
                    id: 'm3',
                    author: 'user',
                    text: 'Follow up',
                    type: 'text',
                    createdAt: 3000,
                  },
                ],
              }),
              // Brand new session id
              sampleSession({
                id: 'session-2',
                title: 'Second device chat',
                messages: [
                  {
                    id: 'm10',
                    author: 'user',
                    text: 'From tablet',
                    type: 'text',
                    createdAt: 4000,
                  },
                ],
              }),
            ],
            models: [
              {
                ...sampleModel,
                completionSettings: {
                  ...defaultCompletionParams,
                  temperature: 0.2,
                },
              },
            ],
          }),
        ),
      ),
    );

    const merged = mergeBackupById({
      existingSessions: [existingSession],
      existingModels: [
        sampleModel,
        {
          id: 'local-only-model',
          name: 'Local Only',
          stopWords: ['</s>'],
        },
      ],
      incoming: incomingBundle,
    });

    expect(merged.sessions).toHaveLength(2);
    expect(merged.addedSessionIds).toEqual(['session-2']);
    expect(merged.updatedSessionIds).toEqual(['session-1']);
    expect(merged.sessions[0].messages.map(m => m.id)).toEqual([
      'm1',
      'm2',
      'm3',
    ]);
    expect(merged.modelSettings).toHaveLength(2);
    expect(merged.updatedModelIds).toEqual(['qwen3-4b']);
    expect(
      merged.modelSettings.find(m => m.id === 'qwen3-4b')?.completionSettings
        ?.temperature,
    ).toBe(0.2);
    expect(
      merged.modelSettings.find(m => m.id === 'local-only-model')?.stopWords,
    ).toEqual(['</s>']);

    // Re-importing the exact same bundle is idempotent
    const secondPass = mergeBackupById({
      existingSessions: merged.sessions,
      existingModels: merged.modelSettings,
      incoming: incomingBundle,
    });
    expect(secondPass.addedSessionIds).toEqual([]);
    expect(secondPass.updatedSessionIds).toEqual([]);
    expect(secondPass.updatedModelIds).toEqual([]);
    expect(secondPass.sessions).toHaveLength(2);
  });

  it('rejects malformed or unsupported backup payloads', () => {
    expect(isBackupBundle({format: 'other', version: 1})).toBe(false);
    expect(() => parseBackupBundle({format: 'other', version: 1})).toThrow(
      'unsupported format',
    );
    expect(() =>
      parseBackupBundle({
        format: MIMIR_BACKUP_FORMAT,
        version: 99,
        sessions: [],
        modelSettings: [],
      }),
    ).toThrow('unsupported version');
    expect(() =>
      parseBackupBundle({
        format: MIMIR_BACKUP_FORMAT,
        version: MIMIR_BACKUP_VERSION,
        sessions: [],
        modelSettings: [{id: ''}],
      }),
    ).toThrow('missing id');
  });

  it.each([undefined, null, 'unreadable', {id: 'm1'}])(
    'rejects a damaged chat instead of importing an empty session for messages %p',
    messages => {
      const backup = {
        format: MIMIR_BACKUP_FORMAT,
        version: MIMIR_BACKUP_VERSION,
        sessions: [
          sampleSession(),
          {id: 'session-2', title: 'Another chat', messages},
        ],
        modelSettings: [],
      };
      expect(() =>
        parseBackupBundle(JSON.parse(JSON.stringify(backup))),
      ).toThrow('messages must be an array');
    },
  );

  it('keeps a deliberately empty chat alongside a populated chat', () => {
    const parsed = parseBackupBundle({
      format: MIMIR_BACKUP_FORMAT,
      version: MIMIR_BACKUP_VERSION,
      sessions: [sampleSession(), sampleSession({id: 'empty', messages: []})],
      modelSettings: [],
    });
    expect(parsed.sessions.map(session => session.messages.length)).toEqual([
      2, 0,
    ]);
  });

  it('sanitizes unsafe and non-array message imageUris in backup sessions', () => {
    const parsed = parseBackupBundle({
      format: MIMIR_BACKUP_FORMAT,
      version: MIMIR_BACKUP_VERSION,
      sessions: [
        {
          id: 's-img',
          title: 'Image Backup',
          date: '2026-12-14T18:00:00.000Z',
          messages: [
            {
              id: 'm-1',
              author: 'user',
              text: 'pic',
              type: 'text',
              metadata: {
                imageUris: ['/etc/hosts', 'file:///data/local/tmp/x'],
              },
              createdAt: 1000,
            },
            {
              id: 'm-2',
              author: 'user',
              text: 'bad shape',
              type: 'text',
              metadata: {
                imageUris: '/etc/hosts',
              },
              createdAt: 2000,
            },
          ],
        },
      ],
      modelSettings: [],
    });

    expect(parsed.sessions[0].messages[0].metadata?.imageUris).toEqual([]);
    expect(parsed.sessions[0].messages[1].metadata?.imageUris).toEqual([]);
  });

  it('replaces non-finite message createdAt timestamps with finite timestamps', () => {
    const parsed = parseBackupBundle({
      format: MIMIR_BACKUP_FORMAT,
      version: MIMIR_BACKUP_VERSION,
      sessions: [
        {
          id: 's-nan',
          title: 'Bad timestamps',
          date: '2026-12-14T18:00:00.000Z',
          messages: [
            {
              id: 'm-1',
              author: 'user',
              text: 'a',
              type: 'text',
              createdAt: Number.NaN,
            },
            {
              id: 'm-2',
              author: 'user',
              text: 'b',
              type: 'text',
              createdAt: Number.POSITIVE_INFINITY,
            },
          ],
        },
      ],
      modelSettings: [],
    });

    expect(Number.isFinite(parsed.sessions[0].messages[0].createdAt)).toBe(
      true,
    );
    expect(Number.isFinite(parsed.sessions[0].messages[1].createdAt)).toBe(
      true,
    );
  });

  it('updates a session when only activePalId changes during mergeBackupById', () => {
    const existing = sampleSession({activePalId: 'pal-1'});
    const incomingBundle = parseBackupBundle(
      JSON.parse(
        JSON.stringify(
          buildBackupBundle({
            sessions: [sampleSession({activePalId: 'pal-2'})],
            models: [],
          }),
        ),
      ),
    );

    const merged = mergeBackupById({
      existingSessions: [existing],
      existingModels: [],
      incoming: incomingBundle,
    });

    expect(merged.updatedSessionIds).toEqual(['session-1']);
    expect(merged.sessions[0].activePalId).toBe('pal-2');
  });
});
