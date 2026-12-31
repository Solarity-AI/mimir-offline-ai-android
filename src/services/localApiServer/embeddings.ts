import {Buffer} from 'buffer';

import {
  documentIndexer,
  EmbeddingMemoryError,
  TextTooLongError,
  type EmbeddedText,
} from '../rag';
import {
  getSearchModel,
  isSearchModelOnPhone,
  searchModelDimensions,
} from '../rag/searchModel';

import type {ResponseChannel} from './chatCompletion';
import {writeError, writeJson} from './http';
import {validateEmbeddingsRequest, WireError} from './wire';

const NO_MODEL: WireError = {
  status: 503,
  message:
    'The search model is not on the phone. Download it in Mimir, Local API server.',
  type: 'server_error',
  code: 'no_embedding_model',
};

function toWireError(error: unknown): WireError {
  if (error instanceof TextTooLongError) {
    return {
      status: 400,
      message: `input ${error.index} is too long for the search model`,
      type: 'invalid_request_error',
      code: 'input_too_long',
    };
  }
  if (error instanceof EmbeddingMemoryError) {
    return {
      status: 503,
      message: 'Not enough free memory for the search model',
      type: 'server_error',
      code: 'not_enough_memory',
    };
  }
  return {
    status: 500,
    message: error instanceof Error ? error.message : 'Embedding failed',
    type: 'server_error',
    code: 'internal_error',
  };
}

function toBase64(vector: Float32Array): string {
  const bytes = Buffer.alloc(vector.length * 4);
  vector.forEach((value, index) => bytes.writeFloatLE(value, index * 4));
  return bytes.toString('base64');
}

function toEmbeddings(
  embedded: EmbeddedText[],
  model: string,
  base64: boolean,
) {
  const tokens = embedded.reduce((sum, {tokenCount}) => sum + tokenCount, 0);
  return {
    object: 'list',
    data: embedded.map(({vector}, index) => ({
      object: 'embedding',
      index,
      embedding: base64 ? toBase64(vector) : Array.from(vector),
    })),
    model,
    usage: {prompt_tokens: tokens, total_tokens: tokens},
  };
}

/** Answers with the vectors of texts. Needs no chat model and no lease. */
export async function serveEmbeddings(
  body: unknown,
  channel: ResponseChannel,
): Promise<void> {
  const checked = validateEmbeddingsRequest(body, searchModelDimensions);
  if (!checked.ok) {
    writeError(channel, checked.error.status, checked.error);
    return;
  }
  const {texts, base64} = checked.request;

  const controller = new AbortController();
  const unsubscribeClose = channel.onClose(() => controller.abort());
  try {
    if (!(await isSearchModelOnPhone())) {
      writeError(channel, NO_MODEL.status, NO_MODEL);
      return;
    }
    const model = getSearchModel();
    const embedded = await documentIndexer.embedTexts(
      texts,
      model,
      controller.signal,
    );
    // Null: the client is gone.
    if (embedded) {
      writeJson(
        channel,
        200,
        toEmbeddings(embedded, model.candidateId, base64),
      );
    }
  } catch (error) {
    const failure = toWireError(error);
    writeError(channel, failure.status, failure);
  } finally {
    unsubscribeClose();
  }
}
