import {
  ASSISTANT_SCHEMA,
  ROLEPLAY_DEFAULT_TEMPLATE,
  ROLEPLAY_SCHEMA,
  VIDEO_SCHEMA,
  getDefaultTemplateForPalType,
  getSchemaForLegacyType,
  type LegacyPalType,
  type Pal,
} from '../../types/pal';
import {
  PalType,
  detectLegacyPalType,
  getLegacyPalTypeForUI,
  migrateLegacyPalToNew,
  type AssistantFormData,
  type LegacyPalData,
  type RoleplayFormData,
  type VideoPalFormData,
} from '../pal-migration';

const makePal = (overrides: Partial<Pal> = {}): Pal => ({
  type: 'local',
  id: 'pal-1',
  name: 'Test Pal',
  systemPrompt: 'System prompt',
  isSystemPromptChanged: false,
  useAIPrompt: false,
  parameters: {},
  parameterSchema: [],
  source: 'local',
  ...overrides,
});

describe('pal-migration', () => {
  describe('migrateLegacyPalToNew', () => {
    it('migrates a roleplay pal with all roleplay parameters and schema', () => {
      const legacy: RoleplayFormData = {
        id: 'rp-1',
        name: 'Storyteller',
        palType: PalType.ROLEPLAY,
        systemPrompt: 'You are a wizard.',
        originalSystemPrompt: 'Original prompt',
        isSystemPromptChanged: true,
        useAIPrompt: true,
        generatingPrompt: 'Make a wizard prompt',
        color: ['#112233', '#445566'],
        world: 'Middle Realm',
        location: 'Tower',
        aiRole: 'Wizard',
        userRole: 'Traveler',
        situation: 'A storm approaches',
        toneStyle: 'Mysterious',
      };

      const migrated = migrateLegacyPalToNew(legacy);

      expect(migrated).toMatchObject({
        type: 'local',
        id: 'rp-1',
        name: 'Storyteller',
        systemPrompt: 'You are a wizard.',
        originalSystemPrompt: 'Original prompt',
        isSystemPromptChanged: true,
        useAIPrompt: true,
        generatingPrompt: 'Make a wizard prompt',
        color: ['#112233', '#445566'],
        source: 'local',
        capabilities: {},
        parameters: {
          world: 'Middle Realm',
          location: 'Tower',
          aiRole: 'Wizard',
          userRole: 'Traveler',
          situation: 'A storm approaches',
          toneStyle: 'Mysterious',
        },
        parameterSchema: ROLEPLAY_SCHEMA,
      });
      expect(typeof migrated.created_at).toBe('string');
      expect(typeof migrated.updated_at).toBe('string');
    });

    it('migrates an assistant pal and generates an id when missing', () => {
      const legacy: AssistantFormData = {
        name: 'Helper',
        palType: PalType.ASSISTANT,
        systemPrompt: 'Be concise.',
        isSystemPromptChanged: false,
        useAIPrompt: false,
      };

      const migrated = migrateLegacyPalToNew(legacy);

      expect(migrated.id).toBeTruthy();
      expect(migrated.parameters).toEqual({});
      expect(migrated.parameterSchema).toEqual(ASSISTANT_SCHEMA);
      expect(migrated.capabilities).toEqual({});
    });

    it('migrates a video pal with stringified captureInterval and defaults to 3000', () => {
      const withInterval: VideoPalFormData = {
        id: 'vid-1',
        name: 'Lookie',
        palType: PalType.VIDEO,
        systemPrompt: 'Describe frames.',
        isSystemPromptChanged: false,
        useAIPrompt: false,
        captureInterval: 1500,
      };
      expect(migrateLegacyPalToNew(withInterval)).toMatchObject({
        id: 'vid-1',
        capabilities: {video: true},
        parameters: {captureInterval: '1500'},
        parameterSchema: VIDEO_SCHEMA,
      });

      const missingInterval = {
        ...withInterval,
        captureInterval: undefined as unknown as number,
      };
      expect(migrateLegacyPalToNew(missingInterval).parameters).toEqual({
        captureInterval: '3000',
      });
    });

    it('falls back to empty parameters and schema for an unknown palType', () => {
      const unknown = {
        id: 'u-1',
        name: 'Mystery',
        palType: 'custom' as unknown as PalType.ASSISTANT,
        systemPrompt: 'Hi',
        isSystemPromptChanged: false,
        useAIPrompt: false,
      } as LegacyPalData;

      const migrated = migrateLegacyPalToNew(unknown);

      expect(migrated.parameters).toEqual({});
      expect(migrated.parameterSchema).toEqual([]);
    });
  });

  describe('detectLegacyPalType and getLegacyPalTypeForUI', () => {
    it('prioritizes video capability over schema', () => {
      const pal = makePal({
        capabilities: {video: true},
        parameterSchema: ROLEPLAY_SCHEMA,
      });
      expect(detectLegacyPalType(pal)).toBe('video');
      expect(getLegacyPalTypeForUI(pal)).toBe('video');
    });

    it('matches roleplay, video, and assistant schemas when capabilities are absent', () => {
      expect(
        detectLegacyPalType(makePal({parameterSchema: ROLEPLAY_SCHEMA})),
      ).toBe('roleplay');
      expect(
        detectLegacyPalType(makePal({parameterSchema: VIDEO_SCHEMA})),
      ).toBe('video');
      expect(
        detectLegacyPalType(makePal({parameterSchema: ASSISTANT_SCHEMA})),
      ).toBe('assistant');
    });

    it('falls back to categories when parameterSchema is custom', () => {
      const customSchema = [
        {key: 'topic', type: 'text' as const, label: 'Topic', required: false},
      ];
      expect(
        detectLegacyPalType(
          makePal({
            parameterSchema: customSchema,
            categories: ['Creative Roleplay'],
          }),
        ),
      ).toBe('roleplay');
      expect(
        detectLegacyPalType(
          makePal({
            parameterSchema: customSchema,
            categories: ['Live Video'],
          }),
        ),
      ).toBe('video');
      expect(
        detectLegacyPalType(
          makePal({
            parameterSchema: customSchema,
            categories: ['Productivity'],
          }),
        ),
      ).toBe('assistant');
    });

    it('honors categories for empty parameterSchema and guards non-array parameterSchema', () => {
      expect(
        detectLegacyPalType(
          makePal({parameterSchema: [], categories: ['Roleplay']}),
        ),
      ).toBe('roleplay');
      expect(
        detectLegacyPalType(
          makePal({parameterSchema: [], categories: ['Video']}),
        ),
      ).toBe('video');
      expect(
        detectLegacyPalType(makePal({parameterSchema: undefined as any})),
      ).toBe('assistant');
    });

    it('rejects schemas of equal length with mismatched key or type', () => {
      const wrongKey = [
        {
          key: 'differentKey',
          type: 'text' as const,
          label: 'Other',
          required: true,
        },
      ];
      const wrongType = [
        {
          key: 'captureInterval',
          type: 'select' as const,
          label: 'Capture Interval',
          required: true,
        },
      ];
      expect(detectLegacyPalType(makePal({parameterSchema: wrongKey}))).toBe(
        'assistant',
      );
      expect(detectLegacyPalType(makePal({parameterSchema: wrongType}))).toBe(
        'assistant',
      );
    });
  });

  describe('types/pal legacy schema and template helpers', () => {
    it('returns matching schema for each legacy pal type and empty array for unknown', () => {
      expect(getSchemaForLegacyType('roleplay')).toBe(ROLEPLAY_SCHEMA);
      expect(getSchemaForLegacyType('assistant')).toBe(ASSISTANT_SCHEMA);
      expect(getSchemaForLegacyType('video')).toBe(VIDEO_SCHEMA);
      expect(
        getSchemaForLegacyType('other' as unknown as LegacyPalType),
      ).toEqual([]);
    });

    it('returns default template for roleplay and undefined for assistant, video, and unknown', () => {
      expect(getDefaultTemplateForPalType('roleplay')).toBe(
        ROLEPLAY_DEFAULT_TEMPLATE,
      );
      expect(getDefaultTemplateForPalType('assistant')).toBeUndefined();
      expect(getDefaultTemplateForPalType('video')).toBeUndefined();
      expect(
        getDefaultTemplateForPalType('other' as unknown as LegacyPalType),
      ).toBeUndefined();
    });
  });
});
