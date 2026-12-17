import CachedPal from '../CachedPal';
import CompletionSetting from '../CompletionSetting';
import GlobalSetting from '../GlobalSetting';
import SyncStatus from '../SyncStatus';
import UserLibrary from '../UserLibrary';
import {
  CURRENT_COMPLETION_SETTINGS_VERSION,
  defaultCompletionParams,
} from '../../../utils/completionSettingsVersions';

function makeModel<T extends object>(
  Ctor: {prototype: T},
  props: Record<string, any> = {},
): T {
  const instance = Object.create(Ctor.prototype);
  for (const [k, v] of Object.entries(props)) {
    Object.defineProperty(instance, k, {
      value: v,
      writable: true,
      configurable: true,
      enumerable: true,
    });
  }
  return instance as T;
}

describe('Non-chat WatermelonDB models', () => {
  describe('CachedPal', () => {
    it('parses categories, tags, modelSettings, and creatorInfo', () => {
      const pal = makeModel(CachedPal, {
        palshubId: 'hub-1',
        creatorId: 'c-1',
        creatorName: 'Ada',
        creatorAvatarUrl: 'https://example.com/a.png',
        categories: '["writing","coding"]',
        tags: '["offline","fast"]',
        modelSettings: '{"temperature":0.7}',
      });

      expect(CachedPal.table).toBe('cached_pals');
      expect(pal.categoriesArray).toEqual(['writing', 'coding']);
      expect(pal.tagsArray).toEqual(['offline', 'fast']);
      expect(pal.modelSettingsObject).toEqual({temperature: 0.7});
      expect(pal.creatorInfo).toEqual({
        id: 'c-1',
        name: 'Ada',
        avatar_url: 'https://example.com/a.png',
      });
    });

    it('falls back to empty values for empty or malformed JSON fields', () => {
      const empty = makeModel(CachedPal, {
        categories: '',
        tags: '',
        modelSettings: '',
      });
      expect(empty.categoriesArray).toEqual([]);
      expect(empty.tagsArray).toEqual([]);
      expect(empty.modelSettingsObject).toEqual({});

      const broken = makeModel(CachedPal, {
        categories: '{bad',
        tags: 'nope',
        modelSettings: '[',
      });
      expect(broken.categoriesArray).toEqual([]);
      expect(broken.tagsArray).toEqual([]);
      expect(broken.modelSettingsObject).toEqual({});
    });
  });

  describe('CompletionSetting', () => {
    it('parses current settings and migrates legacy settings', () => {
      const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});

      const current = makeModel(CompletionSetting, {
        sessionId: 's-1',
        settings: JSON.stringify({
          ...defaultCompletionParams,
          temperature: 0.4,
        }),
      });
      expect(CompletionSetting.table).toBe('completion_settings');
      expect(current.getSettings().temperature).toBe(0.4);
      expect(logSpy).not.toHaveBeenCalled();

      const legacy = makeModel(CompletionSetting, {
        sessionId: 's-2',
        settings: JSON.stringify({temperature: 0.9}),
      });
      const migrated = legacy.getSettings();
      expect(migrated.version).toBe(CURRENT_COMPLETION_SETTINGS_VERSION);
      expect(migrated.temperature).toBe(0.9);
      expect(logSpy).toHaveBeenCalled();

      logSpy.mockRestore();
    });

    it('returns migrated defaults when JSON is invalid and updates via setSettings', async () => {
      const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      const record: any = makeModel(CompletionSetting, {
        sessionId: 's-bad',
        settings: '{not json',
        update: jest.fn(async (mutator: (r: any) => void) => {
          mutator(record);
          return record;
        }),
      });

      const fallback = record.getSettings();
      expect(fallback.version).toBe(CURRENT_COMPLETION_SETTINGS_VERSION);
      expect(errSpy).toHaveBeenCalled();

      // Unversioned settings get migrated before persisting
      await record.setSettings({temperature: 0.6} as any);
      expect(JSON.parse(record.settings)).toMatchObject({
        version: CURRENT_COMPLETION_SETTINGS_VERSION,
        temperature: 0.6,
      });

      // Already versioned settings persist as given
      await record.setSettings({
        ...defaultCompletionParams,
        temperature: 0.2,
      });
      expect(JSON.parse(record.settings)).toMatchObject({
        version: CURRENT_COMPLETION_SETTINGS_VERSION,
        temperature: 0.2,
      });

      errSpy.mockRestore();
    });
  });

  describe('GlobalSetting', () => {
    it('parses generic JSON keys and migrates newChatCompletionSettings', () => {
      const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});

      const generic = makeModel(GlobalSetting, {
        key: 'customFlag',
        value: JSON.stringify({enabled: true}),
      });
      expect(GlobalSetting.table).toBe('global_settings');
      expect(generic.getValue<{enabled: boolean}>()).toEqual({enabled: true});

      const currentCompletion = makeModel(GlobalSetting, {
        key: 'newChatCompletionSettings',
        value: JSON.stringify({...defaultCompletionParams, temperature: 0.55}),
      });
      expect(currentCompletion.getValue<any>().temperature).toBe(0.55);
      expect(logSpy).not.toHaveBeenCalled();

      const legacyCompletion = makeModel(GlobalSetting, {
        key: 'newChatCompletionSettings',
        value: JSON.stringify({temperature: 0.8}),
      });
      const migrated = legacyCompletion.getValue<any>();
      expect(migrated.version).toBe(CURRENT_COMPLETION_SETTINGS_VERSION);
      expect(migrated.temperature).toBe(0.8);
      expect(logSpy).toHaveBeenCalled();

      logSpy.mockRestore();
    });

    it('falls back to migrated defaults on corrupt completion settings and saves via setValue', async () => {
      const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      const completionRecord: any = makeModel(GlobalSetting, {
        key: 'newChatCompletionSettings',
        value: '{corrupt',
        update: jest.fn(async (mutator: (r: any) => void) => {
          mutator(completionRecord);
          return completionRecord;
        }),
      });

      expect(completionRecord.getValue().version).toBe(
        CURRENT_COMPLETION_SETTINGS_VERSION,
      );
      expect(errSpy).toHaveBeenCalled();

      await completionRecord.setValue({temperature: 0.35});
      expect(JSON.parse(completionRecord.value)).toMatchObject({
        version: CURRENT_COMPLETION_SETTINGS_VERSION,
        temperature: 0.35,
      });

      await completionRecord.setValue({
        ...defaultCompletionParams,
        temperature: 0.45,
      });
      expect(JSON.parse(completionRecord.value)).toMatchObject({
        temperature: 0.45,
      });

      const otherRecord: any = makeModel(GlobalSetting, {
        key: 'theme',
        value: '"light"',
        update: jest.fn(async (mutator: (r: any) => void) => {
          mutator(otherRecord);
          return otherRecord;
        }),
      });
      await otherRecord.setValue('dark');
      expect(otherRecord.value).toBe('"dark"');

      errSpy.mockRestore();
    });

    it('migrates older versioned completion settings and guards null/non-object in setValue', async () => {
      const completionRecord: any = makeModel(GlobalSetting, {
        key: 'newChatCompletionSettings',
        value: '{}',
        update: jest.fn(async (mutator: (r: any) => void) => {
          mutator(completionRecord);
          return completionRecord;
        }),
      });

      await completionRecord.setValue({version: 3, n_predict: 1024});
      expect(JSON.parse(completionRecord.value)).toMatchObject({
        version: CURRENT_COMPLETION_SETTINGS_VERSION,
        n_predict: -1,
      });

      await completionRecord.setValue(null);
      expect(JSON.parse(completionRecord.value)).toMatchObject({
        version: CURRENT_COMPLETION_SETTINGS_VERSION,
      });

      await completionRecord.setValue(['bad']);
      expect(JSON.parse(completionRecord.value)).toMatchObject({
        version: CURRENT_COMPLETION_SETTINGS_VERSION,
      });
    });
  });

  describe('SyncStatus', () => {
    it('computes lastSyncDate, staleness, and status predicates', () => {
      const now = 1_700_000_000_000;
      const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(now);

      const fresh = makeModel(SyncStatus, {
        lastSync: now - 60_000,
        status: 'synced',
      });
      expect(SyncStatus.table).toBe('sync_status');
      expect(fresh.lastSyncDate).toEqual(new Date(now - 60_000));
      expect(fresh.isStale).toBe(false);
      expect(fresh.isSynced).toBe(true);
      expect(fresh.isPending).toBe(false);
      expect(fresh.hasError).toBe(false);

      const stalePending = makeModel(SyncStatus, {
        lastSync: now - 10 * 60_000,
        status: 'pending',
      });
      expect(stalePending.isStale).toBe(true);
      expect(stalePending.isPending).toBe(true);
      expect(stalePending.isSynced).toBe(false);

      const errored = makeModel(SyncStatus, {
        lastSync: now,
        status: 'error',
      });
      expect(errored.hasError).toBe(true);

      nowSpy.mockRestore();
    });
  });

  describe('UserLibrary', () => {
    it('converts purchasedAt timestamp to Date', () => {
      const ts = 1_700_123_456_000;
      const entry = makeModel(UserLibrary, {purchasedAt: ts});
      expect(UserLibrary.table).toBe('user_library');
      expect(entry.purchasedAtDate).toEqual(new Date(ts));
    });
  });
});
