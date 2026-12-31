import {v4 as uuidv4} from 'uuid';

import {isAllowedChatImageUri} from './chatImageUri';
import {migrateCompletionSettings} from './completionSettingsVersions';
import {migrateContextInitParams} from './contextInitParamsVersions';
import type {CompletionParams} from './completionTypes';
import type {ImportedChatSession, ImportedMessage} from './importUtils';
import type {ChatTemplateConfig, ContextInitParams, Model} from './types';

export const MIMIR_BACKUP_FORMAT = 'mimir.backup';
export const MIMIR_BACKUP_VERSION = 1;

export interface ModelSettingsEntry {
  id: string;
  name?: string;
  chatTemplate?: ChatTemplateConfig;
  stopWords?: CompletionParams['stop'];
  completionSettings?: CompletionParams;
}

export interface MimirBackupBundle {
  format: typeof MIMIR_BACKUP_FORMAT;
  version: typeof MIMIR_BACKUP_VERSION;
  exportedAt: string;
  sessions: ImportedChatSession[];
  modelSettings: ModelSettingsEntry[];
  contextInitParams?: ContextInitParams;
  newChatCompletionSettings?: CompletionParams;
}

export interface BackupMergeInput {
  existingSessions: ImportedChatSession[];
  existingModels: ModelSettingsEntry[];
  incoming: MimirBackupBundle;
}

export interface BackupMergeResult {
  sessions: ImportedChatSession[];
  addedSessionIds: string[];
  updatedSessionIds: string[];
  modelSettings: ModelSettingsEntry[];
  updatedModelIds: string[];
  contextInitParams?: ContextInitParams;
  newChatCompletionSettings?: CompletionParams;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const isBackupBundle = (data: unknown): data is MimirBackupBundle =>
  isRecord(data) &&
  data.format === MIMIR_BACKUP_FORMAT &&
  data.version === MIMIR_BACKUP_VERSION;

export function extractModelSettings(
  models: Array<
    Pick<
      Model,
      'id' | 'name' | 'chatTemplate' | 'stopWords' | 'completionSettings'
    >
  >,
): ModelSettingsEntry[] {
  return models.map(model => ({
    id: model.id,
    name: model.name,
    chatTemplate: model.chatTemplate ? {...model.chatTemplate} : undefined,
    stopWords: Array.isArray(model.stopWords)
      ? [...model.stopWords]
      : undefined,
    completionSettings: model.completionSettings
      ? migrateCompletionSettings({...model.completionSettings})
      : undefined,
  }));
}

export function buildBackupBundle({
  sessions,
  models,
  contextInitParams,
  newChatCompletionSettings,
  exportedAt = new Date().toISOString(),
}: {
  sessions: ImportedChatSession[];
  models: Array<
    Pick<
      Model,
      'id' | 'name' | 'chatTemplate' | 'stopWords' | 'completionSettings'
    >
  >;
  contextInitParams?: ContextInitParams;
  newChatCompletionSettings?: CompletionParams;
  exportedAt?: string;
}): MimirBackupBundle {
  return {
    format: MIMIR_BACKUP_FORMAT,
    version: MIMIR_BACKUP_VERSION,
    exportedAt,
    sessions: sessions.map(session => ({
      ...session,
      messages: session.messages.map(message => ({...message})),
      completionSettings: migrateCompletionSettings(
        session.completionSettings ?? {},
      ),
    })),
    modelSettings: extractModelSettings(models),
    ...(contextInitParams
      ? {contextInitParams: migrateContextInitParams({...contextInitParams})}
      : {}),
    ...(newChatCompletionSettings
      ? {
          newChatCompletionSettings: migrateCompletionSettings({
            ...newChatCompletionSettings,
          }),
        }
      : {}),
  };
}

function validateModelSettingsEntry(entry: unknown): ModelSettingsEntry {
  if (
    !isRecord(entry) ||
    typeof entry.id !== 'string' ||
    entry.id.trim() === ''
  ) {
    throw new Error('Invalid backup: model settings entry is missing id');
  }
  const result: ModelSettingsEntry = {id: entry.id};
  if (typeof entry.name === 'string') {
    result.name = entry.name;
  }
  if (isRecord(entry.chatTemplate)) {
    result.chatTemplate = {
      ...(entry.chatTemplate as unknown as ChatTemplateConfig),
    };
  }
  if (
    Array.isArray(entry.stopWords) &&
    entry.stopWords.every(item => typeof item === 'string')
  ) {
    result.stopWords = [...entry.stopWords];
  }
  if (isRecord(entry.completionSettings)) {
    result.completionSettings = migrateCompletionSettings(
      entry.completionSettings as CompletionParams,
    );
  }
  return result;
}

function validateBackupSession(raw: unknown): ImportedChatSession {
  if (!isRecord(raw) || typeof raw.title !== 'string' || !raw.title) {
    throw new Error('Invalid backup: session is missing a valid title');
  }
  if (!Array.isArray(raw.messages)) {
    throw new Error('Invalid backup: session messages must be an array');
  }
  const messages: ImportedMessage[] = raw.messages.map((msg: unknown) => {
    if (!isRecord(msg) || typeof msg.author !== 'string' || !msg.author) {
      throw new Error('Invalid backup: message is missing author');
    }
    const metadata: Record<string, any> = isRecord(msg.metadata)
      ? {...msg.metadata}
      : {};
    if (metadata.imageUris !== undefined) {
      metadata.imageUris = Array.isArray(metadata.imageUris)
        ? metadata.imageUris.filter(isAllowedChatImageUri)
        : [];
    }
    return {
      id: typeof msg.id === 'string' && msg.id ? msg.id : uuidv4(),
      author: msg.author,
      text: typeof msg.text === 'string' ? msg.text : '',
      type: typeof msg.type === 'string' && msg.type ? msg.type : 'text',
      metadata,
      createdAt:
        typeof msg.createdAt === 'number' && Number.isFinite(msg.createdAt)
          ? msg.createdAt
          : Date.now(),
    };
  });
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : uuidv4(),
    title: raw.title,
    date:
      typeof raw.date === 'string' && raw.date
        ? raw.date
        : new Date().toISOString(),
    messages,
    completionSettings: migrateCompletionSettings(
      isRecord(raw.completionSettings)
        ? (raw.completionSettings as CompletionParams)
        : {},
    ),
    ...(typeof raw.activePalId === 'string'
      ? {activePalId: raw.activePalId}
      : {}),
    ...(typeof raw.systemPrompt === 'string' && raw.systemPrompt
      ? {systemPrompt: raw.systemPrompt}
      : {}),
  };
}

export function parseBackupBundle(raw: unknown): MimirBackupBundle {
  if (!isRecord(raw) || raw.format !== MIMIR_BACKUP_FORMAT) {
    throw new Error('Invalid backup: unsupported format');
  }
  if (raw.version !== MIMIR_BACKUP_VERSION) {
    throw new Error(`Invalid backup: unsupported version ${raw.version}`);
  }
  if (!Array.isArray(raw.sessions)) {
    throw new Error('Invalid backup: sessions must be an array');
  }
  if (!Array.isArray(raw.modelSettings)) {
    throw new Error('Invalid backup: modelSettings must be an array');
  }

  const sessions = raw.sessions.map(validateBackupSession);
  const modelSettings = raw.modelSettings.map(validateModelSettingsEntry);

  const bundle: MimirBackupBundle = {
    format: MIMIR_BACKUP_FORMAT,
    version: MIMIR_BACKUP_VERSION,
    exportedAt:
      typeof raw.exportedAt === 'string'
        ? raw.exportedAt
        : new Date().toISOString(),
    sessions,
    modelSettings,
  };

  if (isRecord(raw.contextInitParams)) {
    bundle.contextInitParams = migrateContextInitParams(
      raw.contextInitParams as unknown as ContextInitParams,
    );
  }
  if (isRecord(raw.newChatCompletionSettings)) {
    bundle.newChatCompletionSettings = migrateCompletionSettings(
      raw.newChatCompletionSettings as CompletionParams,
    );
  }

  return bundle;
}

function mergeMessagesById(
  existing: ImportedMessage[],
  incoming: ImportedMessage[],
): {messages: ImportedMessage[]; changed: boolean} {
  const byId = new Map<string, ImportedMessage>();
  const order: string[] = [];
  for (const msg of existing) {
    byId.set(msg.id, msg);
    order.push(msg.id);
  }
  let changed = false;
  for (const msg of incoming) {
    if (!byId.has(msg.id)) {
      byId.set(msg.id, msg);
      order.push(msg.id);
      changed = true;
    }
  }
  const messages = order.map(id => byId.get(id)!);
  if (changed) {
    messages.sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
  }
  return {messages, changed};
}

/**
 * Merges an imported backup bundle into existing local sessions and model
 * settings by id. Unknown ids are added; existing sessions gain any missing
 * messages by message id without duplicating the session; matched models keep
 * their identity while taking imported template, stop words and completion
 * settings.
 */
export function mergeBackupById({
  existingSessions,
  existingModels,
  incoming,
}: BackupMergeInput): BackupMergeResult {
  const sessionMap = new Map<string, ImportedChatSession>();
  const sessionOrder: string[] = [];
  for (const session of existingSessions) {
    sessionMap.set(session.id, session);
    sessionOrder.push(session.id);
  }

  const addedSessionIds: string[] = [];
  const updatedSessionIds: string[] = [];

  for (const incomingSession of incoming.sessions) {
    const current = sessionMap.get(incomingSession.id);
    if (!current) {
      sessionMap.set(incomingSession.id, incomingSession);
      sessionOrder.push(incomingSession.id);
      addedSessionIds.push(incomingSession.id);
      continue;
    }
    const mergedMsgs = mergeMessagesById(
      current.messages,
      incomingSession.messages,
    );
    const settingsChanged =
      JSON.stringify(current.completionSettings) !==
      JSON.stringify(incomingSession.completionSettings);
    const titleChanged = current.title !== incomingSession.title;
    const nextActivePalId = incomingSession.activePalId ?? current.activePalId;
    const activePalChanged = nextActivePalId !== current.activePalId;
    if (
      mergedMsgs.changed ||
      settingsChanged ||
      titleChanged ||
      activePalChanged
    ) {
      sessionMap.set(incomingSession.id, {
        ...current,
        title: incomingSession.title,
        date: incomingSession.date || current.date,
        messages: mergedMsgs.messages,
        completionSettings: incomingSession.completionSettings,
        activePalId: nextActivePalId,
      });
      updatedSessionIds.push(incomingSession.id);
    }
  }

  const modelMap = new Map<string, ModelSettingsEntry>();
  const modelOrder: string[] = [];
  for (const model of existingModels) {
    modelMap.set(model.id, model);
    modelOrder.push(model.id);
  }

  const updatedModelIds: string[] = [];
  for (const entry of incoming.modelSettings) {
    const current = modelMap.get(entry.id);
    if (!current) {
      modelMap.set(entry.id, entry);
      modelOrder.push(entry.id);
      updatedModelIds.push(entry.id);
      continue;
    }
    const merged: ModelSettingsEntry = {
      ...current,
      name: entry.name ?? current.name,
      chatTemplate: entry.chatTemplate ?? current.chatTemplate,
      stopWords: entry.stopWords ?? current.stopWords,
      completionSettings: entry.completionSettings
        ? {...current.completionSettings, ...entry.completionSettings}
        : current.completionSettings,
    };
    if (JSON.stringify(merged) !== JSON.stringify(current)) {
      modelMap.set(entry.id, merged);
      updatedModelIds.push(entry.id);
    }
  }

  return {
    sessions: sessionOrder.map(id => sessionMap.get(id)!),
    addedSessionIds,
    updatedSessionIds,
    modelSettings: modelOrder.map(id => modelMap.get(id)!),
    updatedModelIds,
    contextInitParams: incoming.contextInitParams,
    newChatCompletionSettings: incoming.newChatCompletionSettings,
  };
}
