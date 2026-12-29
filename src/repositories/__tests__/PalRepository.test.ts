import * as RNFS from '@dr.pogodin/react-native-fs';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {Q} from '@nozbe/watermelondb';

const mockFind = jest.fn();
const mockFetch = jest.fn();
const mockQuery = jest.fn((..._args: unknown[]) => ({fetch: mockFetch}));
const mockCreate = jest.fn();
const mockPrepareCreate = jest.fn();
const mockBatch = jest.fn();
const mockWrite = jest.fn((callback: () => Promise<unknown>) => callback());

jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(),
  setItem: jest.fn(),
  removeItem: jest.fn(),
}));

jest.mock('../../database', () => ({
  database: {
    write: (callback: () => Promise<unknown>) => mockWrite(callback),
    batch: (records: unknown[]) => mockBatch(records),
    collections: {
      get: () => ({
        find: (id: string) => mockFind(id),
        query: (...args: unknown[]) => mockQuery(...args),
        create: (mutator: (record: any) => void) => mockCreate(mutator),
        prepareCreate: (mutator: (record: any) => void) =>
          mockPrepareCreate(mutator),
      }),
    },
  },
}));

import {palRepository} from '../PalRepository';
import {PalType} from '../../utils/pal-migration';
import {
  CURRENT_COMPLETION_SETTINGS_VERSION,
  defaultCompletionParams,
} from '../../utils/completionSettingsVersions';

const makeRecord = (overrides: Record<string, unknown> = {}) => {
  const record: Record<string, unknown> & {
    update: jest.Mock;
    destroyPermanently: jest.Mock;
    toPal: jest.Mock;
  } = {
    id: 'local-1',
    description: 'Tells stories',
    originalSystemPrompt: 'You are {{hero}}.',
    pact: '{"talents":[{"name":"web_search","necessity":"required"}]}',
    greeting: '{"text":"Hello"}',
    defaultModel: '{"id":"a/m1"}',
    generationSettings: '{"temperature":0.5}',
    update: jest.fn(async (mutator: (r: any) => void) => {
      mutator(record);
      return record;
    }),
    destroyPermanently: jest.fn(async () => undefined),
    toPal: jest.fn(() => ({
      type: 'local',
      id: (record.id as string) || 'local-1',
      name: (record.name as string) || 'Pal',
      systemPrompt: (record.systemPrompt as string) || '',
      isSystemPromptChanged: false,
      useAIPrompt: false,
      parameters: {},
      parameterSchema: [],
      source: (record.source as 'local' | 'palshub') || 'local',
      capabilities: (record.capabilitiesObj as Record<string, boolean>) || {},
    })),
    ...overrides,
  };
  return record;
};

describe('PalRepository', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockQuery.mockImplementation(() => ({fetch: mockFetch}));
    mockFetch.mockResolvedValue([]);
    mockWrite.mockImplementation((callback: () => Promise<unknown>) =>
      callback(),
    );
  });

  describe('checkAndMigrateFromJSON', () => {
    it('returns false immediately when migration flag already exists', async () => {
      const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
      (RNFS.exists as jest.Mock).mockResolvedValueOnce(true);

      const migrated = await palRepository.checkAndMigrateFromJSON();

      expect(migrated).toBe(false);
      expect(AsyncStorage.getItem).not.toHaveBeenCalled();
      logSpy.mockRestore();
    });

    it('writes flag and returns false when AsyncStorage has no legacy PalStore data', async () => {
      (RNFS.exists as jest.Mock).mockResolvedValueOnce(false);
      (AsyncStorage.getItem as jest.Mock).mockResolvedValueOnce(null);

      const migrated = await palRepository.checkAndMigrateFromJSON();

      expect(migrated).toBe(false);
      expect(RNFS.writeFile).toHaveBeenCalledWith(
        expect.stringContaining('pal-db-migration-complete.flag'),
        'true',
      );
    });

    it('writes flag and returns false when legacy PalStore has an empty pals array', async () => {
      const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
      (RNFS.exists as jest.Mock).mockResolvedValueOnce(false);
      (AsyncStorage.getItem as jest.Mock).mockResolvedValueOnce(
        JSON.stringify({pals: []}),
      );

      const migrated = await palRepository.checkAndMigrateFromJSON();

      expect(migrated).toBe(false);
      expect(mockWrite).not.toHaveBeenCalled();
      expect(RNFS.writeFile).toHaveBeenCalled();
      logSpy.mockRestore();
    });

    it('migrates legacy pals into WatermelonDB, writes flag, and clears AsyncStorage', async () => {
      const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
      (RNFS.exists as jest.Mock).mockResolvedValueOnce(false);
      (AsyncStorage.getItem as jest.Mock).mockResolvedValueOnce(
        JSON.stringify({
          pals: [
            {
              id: 'old-1',
              name: 'Legacy Helper',
              palType: PalType.ASSISTANT,
              systemPrompt: 'Help me',
              isSystemPromptChanged: false,
              useAIPrompt: false,
            },
          ],
        }),
      );
      mockPrepareCreate.mockImplementation((mutator: (r: any) => void) => {
        const rec: any = {};
        mutator(rec);
        return rec;
      });

      const migrated = await palRepository.checkAndMigrateFromJSON();

      expect(migrated).toBe(true);
      // The pal and the marker, in 1 commit.
      expect(mockBatch).toHaveBeenCalledTimes(1);
      const [createdRecords] = mockBatch.mock.calls[0];
      expect(createdRecords).toHaveLength(2);
      expect(createdRecords[0]).toMatchObject({
        name: 'Legacy Helper',
        systemPrompt: 'Help me',
        source: 'local',
      });
      expect(RNFS.writeFile).toHaveBeenCalled();
      expect(AsyncStorage.removeItem).toHaveBeenCalledWith('PalStore');
      logSpy.mockRestore();
    });

    it('catches invalid JSON errors and returns false', async () => {
      const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
      (RNFS.exists as jest.Mock).mockResolvedValueOnce(false);
      (AsyncStorage.getItem as jest.Mock).mockResolvedValueOnce(
        '{invalid json',
      );

      expect(await palRepository.checkAndMigrateFromJSON()).toBe(false);
      expect(errSpy).toHaveBeenCalled();

      errSpy.mockRestore();
      logSpy.mockRestore();
    });
  });

  describe('CRUD and query methods', () => {
    it('getAllPals returns mapped pals and returns [] on error', async () => {
      const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      const rec = makeRecord({id: 'p1', name: 'Alpha'});
      mockFetch.mockResolvedValueOnce([rec]);

      const pals = await palRepository.getAllPals();
      expect(pals).toHaveLength(1);
      expect(pals[0].name).toBe('Alpha');

      mockFetch.mockRejectedValueOnce(new Error('db down'));
      expect(await palRepository.getAllPals()).toEqual([]);
      expect(errSpy).toHaveBeenCalled();
      errSpy.mockRestore();
    });

    it('distinguishes a failed startup read from an empty database', async () => {
      const error = new Error('read failed');
      mockFetch.mockRejectedValueOnce(error);
      await expect(palRepository.getAllPals({throwOnError: true})).rejects.toBe(
        error,
      );
      mockFetch.mockResolvedValueOnce([]);
      await expect(
        palRepository.getAllPals({throwOnError: true}),
      ).resolves.toEqual([]);
    });

    it('getPalByPalshubId returns matching pal or null', async () => {
      const rec = makeRecord({id: 'p2', name: 'Hub Pal', source: 'palshub'});
      mockFetch.mockResolvedValueOnce([rec]);

      const found = await palRepository.getPalByPalshubId('hub-42');
      expect(Q.where).toHaveBeenCalledWith('palshub_id', 'hub-42');
      expect(found?.name).toBe('Hub Pal');

      mockFetch.mockResolvedValueOnce([]);
      expect(await palRepository.getPalByPalshubId('missing')).toBeNull();
    });

    it('getPalById returns mapped pal or null on error', async () => {
      const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      const rec = makeRecord({id: 'p3', name: 'Found'});
      mockFind.mockResolvedValueOnce(rec);
      expect((await palRepository.getPalById('p3'))?.name).toBe('Found');

      mockFind.mockRejectedValueOnce(new Error('not found'));
      expect(await palRepository.getPalById('missing')).toBeNull();
      errSpy.mockRestore();
    });

    it('createPal persists all fields and rethrows on failure', async () => {
      const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      let savedRecord: any;
      mockCreate.mockImplementationOnce(async (mutator: (r: any) => void) => {
        savedRecord = makeRecord();
        mutator(savedRecord);
        return savedRecord;
      });

      const created = await palRepository.createPal({
        type: 'local',
        name: 'Builder',
        description: 'Writes code',
        thumbnail_url: 'https://example.com/t.png',
        systemPrompt: 'Code well',
        originalSystemPrompt: 'Code well',
        isSystemPromptChanged: false,
        useAIPrompt: false,
        color: ['#111111', '#222222'],
        capabilities: {code: true},
        parameters: {lang: 'ts'},
        parameterSchema: [],
        source: 'local',
        categories: ['dev'],
        tags: ['ts'],
        completionSettings: {...defaultCompletionParams, temperature: 0.3},
        pact: {talents: [{name: 'calculate', necessity: 'optional'}]},
        greeting: {text: 'Ready'},
      });

      expect(created.name).toBe('Builder');
      expect(savedRecord.color).toBe('["#111111","#222222"]');
      expect(savedRecord.capabilities).toBe('{"code":true}');
      expect(savedRecord.categories).toBe('["dev"]');
      expect(savedRecord.tags).toBe('["ts"]');
      expect(savedRecord.generationSettings).toContain('"temperature":0.3');

      mockCreate.mockRejectedValueOnce(new Error('insert failed'));
      await expect(
        palRepository.createPal({
          type: 'local',
          name: 'Fail',
          systemPrompt: '',
          isSystemPromptChanged: false,
          useAIPrompt: false,
          parameters: {},
          parameterSchema: [],
          source: 'local',
        }),
      ).rejects.toThrow('insert failed');
      errSpy.mockRestore();
    });

    it('updatePal writes clear values, leaves untouched fields, updates all optional fields, and returns null on error', async () => {
      const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      const record = makeRecord();
      mockFind.mockResolvedValueOnce(record);

      await palRepository.updatePal('local-1', {
        pact: {talents: []},
        description: '',
        originalSystemPrompt: '',
        greeting: null,
        defaultModel: null,
        rawPalshubGenerationSettings: null,
      });

      expect(mockFind).toHaveBeenCalledWith('local-1');
      expect(record).toMatchObject({
        pact: '{"talents":[]}',
        description: '',
        originalSystemPrompt: '',
      });
      expect(record).toHaveProperty('greeting', undefined);
      expect(record).toHaveProperty('defaultModel', undefined);
      expect(record).toHaveProperty('generationSettings', undefined);

      const record2 = makeRecord();
      mockFind.mockResolvedValueOnce(record2);
      await palRepository.updatePal('local-1', {
        name: 'Renamed',
        thumbnail_url: 'https://example.com/new.png',
        systemPrompt: 'Updated',
        isSystemPromptChanged: true,
        useAIPrompt: true,
        promptGenerationModel: {id: 'pm-1'} as any,
        generatingPrompt: 'Prompt',
        color: ['#aaaaaa', '#bbbbbb'],
        capabilities: {video: true},
        parameters: {k: 'v'},
        parameterSchema: [],
        source: 'palshub',
        palshub_id: 'hub-9',
        creator_info: {id: 'c1', name: 'Creator'},
        categories: ['cat1'],
        tags: ['tag1'],
        rating: 4.5,
        review_count: 10,
        protection_level: 'public',
        price_cents: 0,
        is_owned: true,
        completionSettings: {...defaultCompletionParams, temperature: 0.6},
      });
      expect(record2).toMatchObject({
        name: 'Renamed',
        thumbnailUrl: 'https://example.com/new.png',
        systemPrompt: 'Updated',
        isSystemPromptChanged: true,
        useAIPrompt: true,
        generatingPrompt: 'Prompt',
        source: 'palshub',
        palshubId: 'hub-9',
        rating: 4.5,
        reviewCount: 10,
        protectionLevel: 'public',
        priceCents: 0,
        isOwned: true,
      });

      const untouched = makeRecord();
      mockFind.mockResolvedValueOnce(untouched);
      await palRepository.updatePal('local-1', {name: 'OnlyName'});
      expect(untouched).toMatchObject({
        name: 'OnlyName',
        greeting: '{"text":"Hello"}',
        defaultModel: '{"id":"a/m1"}',
        generationSettings: '{"temperature":0.5}',
      });

      mockFind.mockRejectedValueOnce(new Error('update failed'));
      expect(await palRepository.updatePal('missing', {name: 'X'})).toBeNull();
      errSpy.mockRestore();
    });

    it('deletePal destroys permanently and returns false on error', async () => {
      const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      const rec = makeRecord();
      mockFind.mockResolvedValueOnce(rec);

      expect(await palRepository.deletePal('local-1')).toBe(true);
      expect(rec.destroyPermanently).toHaveBeenCalledTimes(1);

      mockFind.mockRejectedValueOnce(new Error('not found'));
      expect(await palRepository.deletePal('missing')).toBe(false);
      errSpy.mockRestore();
    });

    it('getLocalPals, getPalsHubPals, and getVideoPals filter and handle errors', async () => {
      const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      const localRec = makeRecord({id: 'l1', source: 'local'});
      const hubRec = makeRecord({id: 'h1', source: 'palshub'});
      const videoRec = makeRecord({
        id: 'v1',
        capabilitiesObj: {video: true},
      });

      mockFetch.mockResolvedValueOnce([localRec]);
      expect(await palRepository.getLocalPals()).toHaveLength(1);
      expect(Q.where).toHaveBeenCalledWith('source', 'local');

      mockFetch.mockRejectedValueOnce(new Error('fail'));
      expect(await palRepository.getLocalPals()).toEqual([]);

      mockFetch.mockResolvedValueOnce([hubRec]);
      expect(await palRepository.getPalsHubPals()).toHaveLength(1);
      expect(Q.where).toHaveBeenCalledWith('source', 'palshub');

      mockFetch.mockRejectedValueOnce(new Error('fail'));
      expect(await palRepository.getPalsHubPals()).toEqual([]);

      mockFetch.mockResolvedValueOnce([localRec, videoRec]);
      const videoPals = await palRepository.getVideoPals();
      expect(videoPals.map(p => p.id)).toEqual(['v1']);

      const getAllSpy = jest
        .spyOn(palRepository, 'getAllPals')
        .mockRejectedValueOnce(new Error('video query fail'));
      expect(await palRepository.getVideoPals()).toEqual([]);
      getAllSpy.mockRestore();

      errSpy.mockRestore();
    });
  });

  describe('resetMigration', () => {
    it('unlinks flag when present and destroys all local_pals records', async () => {
      const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
      const rec1 = makeRecord({id: 'r1'});
      const rec2 = makeRecord({id: 'r2'});
      (RNFS.exists as jest.Mock).mockResolvedValueOnce(true);
      mockFetch.mockResolvedValueOnce([rec1, rec2]);

      await palRepository.resetMigration();

      expect(RNFS.unlink).toHaveBeenCalled();
      expect(rec1.destroyPermanently).toHaveBeenCalledTimes(1);
      expect(rec2.destroyPermanently).toHaveBeenCalledTimes(1);
      logSpy.mockRestore();
    });

    it('skips unlink when flag does not exist and rethrows on database failure', async () => {
      const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
      const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      (RNFS.exists as jest.Mock).mockResolvedValueOnce(false);
      mockFetch.mockResolvedValueOnce([]);

      await palRepository.resetMigration();
      expect(RNFS.unlink).not.toHaveBeenCalled();

      (RNFS.exists as jest.Mock).mockRejectedValueOnce(new Error('fs error'));
      await expect(palRepository.resetMigration()).rejects.toThrow('fs error');
      logSpy.mockRestore();
      errSpy.mockRestore();
    });
  });

  describe('completion settings helpers', () => {
    it('getPalCompletionSettings returns migrated settings, undefined when absent, and undefined on error', async () => {
      const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      const withSettings = makeRecord({
        completionSettingsObject: {temperature: 0.77},
      });
      mockFind.mockResolvedValueOnce(withSettings);

      const migrated = await palRepository.getPalCompletionSettings('local-1');
      expect(migrated?.version).toBe(CURRENT_COMPLETION_SETTINGS_VERSION);
      expect(migrated?.temperature).toBe(0.77);

      const withoutSettings = makeRecord({
        completionSettingsObject: undefined,
      });
      mockFind.mockResolvedValueOnce(withoutSettings);
      expect(
        await palRepository.getPalCompletionSettings('local-1'),
      ).toBeUndefined();

      mockFind.mockRejectedValueOnce(new Error('missing'));
      expect(
        await palRepository.getPalCompletionSettings('missing'),
      ).toBeUndefined();
      errSpy.mockRestore();
    });

    it('updatePalCompletionSettings migrates and saves settings, and rethrows on failure', async () => {
      const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      const rec = makeRecord();
      mockFind.mockResolvedValueOnce(rec);

      await palRepository.updatePalCompletionSettings('local-1', {
        ...defaultCompletionParams,
        temperature: 0.42,
      });
      expect(JSON.parse(rec.generationSettings as string)).toMatchObject({
        version: CURRENT_COMPLETION_SETTINGS_VERSION,
        temperature: 0.42,
      });

      mockFind.mockRejectedValueOnce(new Error('write err'));
      await expect(
        palRepository.updatePalCompletionSettings(
          'missing',
          defaultCompletionParams,
        ),
      ).rejects.toThrow('write err');
      errSpy.mockRestore();
    });

    it('clearPalCompletionSettings clears generationSettings and rethrows on failure', async () => {
      const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      const rec = makeRecord();
      mockFind.mockResolvedValueOnce(rec);

      await palRepository.clearPalCompletionSettings('local-1');
      expect(rec.generationSettings).toBeUndefined();

      mockFind.mockRejectedValueOnce(new Error('clear err'));
      await expect(
        palRepository.clearPalCompletionSettings('missing'),
      ).rejects.toThrow('clear err');
      errSpy.mockRestore();
    });
  });
});
