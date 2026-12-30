import {Model} from '@nozbe/watermelondb';
import {field, text} from '@nozbe/watermelondb/decorators';
import {AgentStep, MessageType, User} from '../../utils/types';

const isObject = (value: unknown): value is Record<string, any> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const optionalText = (value: unknown) =>
  value === undefined || typeof value === 'string';
const validStep = (step: unknown) =>
  isObject(step) &&
  // Imports can store null for absent fields alongside valid answer text.
  // A row containing only nulls has no recoverable step.
  (Object.keys(step).length === 0 ||
    Object.values(step).some(value => value !== null)) &&
  optionalText(step.content ?? undefined) &&
  optionalText(step.reasoningContent ?? undefined) &&
  (step.toolCalls == null ||
    (Array.isArray(step.toolCalls) && step.toolCalls.every(isObject)));

/**
 * Damaged data must not take the rest of the chat with it: the row keeps its
 * own columns and is marked, so the chat can say that a part is gone.
 */
function readMetadata(json: string): Record<string, any> {
  try {
    const parsed: unknown = JSON.parse(json || '{}');
    if (isObject(parsed)) {
      const {steps, completionResult, sources} = parsed;
      if (steps != null && !(Array.isArray(steps) && steps.every(validStep))) {
        parsed.steps = Array.isArray(steps) ? steps.filter(validStep) : [];
        parsed.damaged = true;
      }
      if (
        completionResult != null &&
        (!isObject(completionResult) ||
          !optionalText(completionResult.content) ||
          !optionalText(completionResult.reasoning_content))
      ) {
        delete parsed.completionResult;
        parsed.damaged = true;
      }
      if (
        sources != null &&
        !(Array.isArray(sources) && sources.every(isObject))
      ) {
        delete parsed.sources;
        parsed.damaged = true;
      }
      return parsed;
    }
  } catch {
    // Not JSON: marked below.
  }
  return {damaged: true};
}

type MessageColumns = Pick<
  Message,
  'id' | 'author' | 'text' | 'type' | 'createdAt' | 'metadata'
>;

/** For rows that were read without a record, as in a search. */
export function messageFromColumns(row: MessageColumns): MessageType.Any {
  const rawMetadata = readMetadata(row.metadata);

  const author: User = {
    id: row.author,
    ...(rawMetadata.authorData || {}),
  };

  if (row.type === 'text') {
    return {
      id: row.id,
      type: 'text',
      text: row.text || '',
      author,
      createdAt: row.createdAt,
      metadata: rawMetadata,
      // Extract imageUris from metadata if present
      imageUris: rawMetadata.imageUris,
    } as MessageType.Text;
  }

  if (row.type === 'assistant_turn') {
    // Lift metadata.steps to the top-level `steps` field for the
    // in-memory type. The persisted metadata keeps `steps` (the DB is
    // the source of truth for crash recovery), but the in-memory
    // metadata strips it so consumers reading `message.metadata.steps`
    // get `undefined` — they must use `message.steps`. The
    // persistence layer (ChatSessionRepository) is the sole writer of
    // `metadata.steps` on the way back to disk.
    const {steps: liftedSteps, ...metadataWithoutSteps} = rawMetadata;
    const steps: AgentStep[] = Array.isArray(liftedSteps) ? liftedSteps : [];
    return {
      id: row.id,
      type: 'assistant_turn',
      author,
      createdAt: row.createdAt,
      steps,
      metadata: metadataWithoutSteps,
    } as MessageType.AssistantTurn;
  }

  return {
    id: row.id,
    type: row.type as any,
    author,
    createdAt: row.createdAt,
    metadata: rawMetadata,
  } as any;
}

export default class Message extends Model {
  static table = 'messages';

  static associations = {
    chat_sessions: {type: 'belongs_to' as const, key: 'session_id'},
  };

  @text('session_id') sessionId!: string;
  @text('author') author!: string;
  @text('text') text?: string;
  @text('type') type!: string;
  @field('created_at') createdAt!: number;
  @field('metadata') metadata!: string;
  @field('position') position!: number;

  toMessageObject(): MessageType.Any {
    return messageFromColumns(this);
  }
}
