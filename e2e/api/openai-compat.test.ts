#!/usr/bin/env npx tsx

/**
 * Proves that the official `openai` client works against Mimir's local API.
 * Uses Node's built-in test runner (no jest in e2e):
 *
 *   yarn test:openai-compat
 *
 * By default it runs against the app's connection code with a stub model. Set
 * MIMIR_API_BASE_URL and MIMIR_API_KEY to run it against a phone instead (see
 * README.md).
 */

import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';

import OpenAI from 'openai';
import type {ClientOptions} from 'openai';

import {
  LocalApiHarness,
  startLocalApiHarness,
  STUB_CHUNKS,
  STUB_EMBEDDING_MODEL_ID,
  STUB_EMBEDDING_TOKENS,
  STUB_MODEL_ID,
  STUB_USAGE,
  STUB_VECTOR,
} from './localApiHarness';

const phoneURL = process.env.MIMIR_API_BASE_URL;
const onPhone = Boolean(phoneURL);

let harness: LocalApiHarness | undefined;
let baseURL: string;
let apiKey: string;
let client: OpenAI;
let model: string;

// No retries: the client would otherwise hide a 429 or a 5xx.
const newClient = (options: ClientOptions = {}) =>
  new OpenAI({baseURL, apiKey, maxRetries: 0, ...options});

const chat = (extra: object = {}) => ({
  model,
  messages: [{role: 'user' as const, content: 'Reply with exactly: ok'}],
  max_tokens: 64,
  // Reasoning could spend a phone model's whole budget before any content.
  chat_template_kwargs: {enable_thinking: false},
  ...extra,
});

/** Runs a call that must fail and returns the client's typed error. */
async function apiError<T extends InstanceType<typeof OpenAI.APIError>>(
  call: PromiseLike<unknown>,
  type: new (...args: any[]) => T,
): Promise<T> {
  try {
    await call;
  } catch (error) {
    assert.ok(error instanceof type, `expected ${type.name}, got ${error}`);
    return error;
  }
  return assert.fail(`expected ${type.name}, but the call succeeded`);
}

before(async () => {
  if (phoneURL) {
    assert.ok(
      process.env.MIMIR_API_KEY,
      'MIMIR_API_BASE_URL needs MIMIR_API_KEY',
    );
    baseURL = phoneURL;
    apiKey = process.env.MIMIR_API_KEY;
  } else {
    harness = await startLocalApiHarness();
    ({baseURL, apiKey} = harness);
  }
  client = newClient();
  const loaded = (await client.models.list()).data[0];
  assert.ok(loaded, 'no model is loaded');
  model = loaded.id;
});

after(() => harness?.close());

test('lists the loaded model', async () => {
  const {data} = await client.models.list();

  assert.equal(data.length, 1);
  assert.equal(data[0].object, 'model');
  assert.ok(data[0].id);
  assert.ok(Number.isInteger(data[0].created));
  assert.ok(data[0].owned_by);
  if (!onPhone) {
    assert.equal(data[0].id, STUB_MODEL_ID);
  }
});

test('completes a chat without streaming', async () => {
  const completion = await client.chat.completions.create(chat());

  assert.ok(completion.id);
  assert.equal(completion.object, 'chat.completion');
  assert.equal(completion.model, model);
  const [choice] = completion.choices;
  assert.equal(choice.message.role, 'assistant');
  assert.ok(choice.message.content);
  assert.ok(['stop', 'length'].includes(choice.finish_reason));
  const {usage} = completion;
  assert.ok(usage);
  assert.equal(
    usage.total_tokens,
    usage.prompt_tokens + usage.completion_tokens,
  );
  if (!onPhone) {
    assert.equal(choice.message.content, STUB_CHUNKS.join(''));
    assert.equal(usage.prompt_tokens, STUB_USAGE.prompt);
    assert.equal(usage.completion_tokens, STUB_USAGE.completion);
  }
});

// The client asks for base64 by itself and decodes it. A phone can be without
// the search model.
test('embeds texts in order', {skip: onPhone}, async () => {
  const result = await client.embeddings.create({
    model: STUB_EMBEDDING_MODEL_ID,
    input: ['query: a', 'passage: b'],
  });

  assert.equal(result.model, STUB_EMBEDDING_MODEL_ID);
  assert.deepEqual(
    result.data.map(({index, embedding}) => ({index, embedding})),
    [0, 1].map(index => ({index, embedding: STUB_VECTOR})),
  );
  assert.equal(result.usage.total_tokens, 2 * STUB_EMBEDDING_TOKENS);
});

test('embeds a text as plain numbers', {skip: onPhone}, async () => {
  const {data} = await client.embeddings.create({
    model: STUB_EMBEDDING_MODEL_ID,
    input: 'query: a',
    encoding_format: 'float',
  });

  assert.deepEqual(data[0].embedding, STUB_VECTOR);
});

test('streams a chat and ends with a finish reason and usage', async () => {
  const stream = await client.chat.completions.create({
    ...chat(),
    stream: true,
    stream_options: {include_usage: true},
  });
  const chunks: OpenAI.Chat.Completions.ChatCompletionChunk[] = [];
  for await (const chunk of stream) {
    chunks.push(chunk);
  }

  assert.ok(chunks.every(chunk => chunk.object === 'chat.completion.chunk'));
  assert.equal(new Set(chunks.map(chunk => chunk.id)).size, 1);
  assert.equal(chunks[0].choices[0].delta.role, 'assistant');
  const deltas = chunks
    .map(chunk => chunk.choices[0]?.delta.content)
    .filter(Boolean);
  assert.ok(deltas.length > 0);
  const reasons = chunks
    .map(chunk => chunk.choices[0]?.finish_reason)
    .filter(Boolean);
  assert.equal(reasons.length, 1);
  assert.ok(['stop', 'length'].includes(reasons[0]!));
  const usage = chunks[chunks.length - 1].usage;
  assert.ok(usage);
  assert.equal(
    usage.total_tokens,
    usage.prompt_tokens + usage.completion_tokens,
  );
  if (!onPhone) {
    assert.deepEqual(deltas, STUB_CHUNKS);
    assert.equal(usage.completion_tokens, STUB_USAGE.completion);
  }
});

const badKeys: [string, ClientOptions][] = [
  ['a wrong', {apiKey: 'wrong-key'}],
  ['a missing', {defaultHeaders: {Authorization: null}}],
];
for (const [name, options] of badKeys) {
  test(`rejects ${name} API key with 401`, async () => {
    const error = await apiError(
      newClient(options).models.list(),
      OpenAI.AuthenticationError,
    );

    assert.equal(error.status, 401);
    assert.equal(error.type, 'authentication_error');
    assert.equal(error.code, 'invalid_api_key');
  });
}

const badRequests: [string, object, string][] = [
  ['empty messages', {messages: []}, 'invalid_request'],
  [
    'tools',
    {tools: [{type: 'function', function: {name: 'f', parameters: {}}}]},
    'unsupported_parameter',
  ],
  ['n: 2', {n: 2}, 'unsupported_parameter'],
  ['logprobs', {logprobs: true}, 'unsupported_parameter'],
];
for (const [name, extra, code] of badRequests) {
  test(`rejects ${name} with 400`, async () => {
    const error = await apiError(
      client.chat.completions.create(chat(extra)),
      OpenAI.BadRequestError,
    );

    assert.equal(error.status, 400);
    assert.equal(error.type, 'invalid_request_error');
    assert.equal(error.code, code);
  });
}

test('answers an unknown path with 404', async () => {
  const error = await apiError(client.get('/unknown'), OpenAI.NotFoundError);

  assert.equal(error.status, 404);
  assert.equal(error.code, 'not_found');
});

test('answers a wrong method with 405 and the allowed one', async () => {
  const error = await apiError(client.delete('/models'), OpenAI.APIError);

  assert.equal(error.status, 405);
  assert.equal(error.code, 'method_not_allowed');
  assert.equal(error.headers?.get('allow'), 'GET');
});

test(
  'refuses a web page with 403 while web apps are off',
  {skip: onPhone && 'depends on the phone\'s "Allow web apps" setting'},
  async () => {
    const error = await apiError(
      newClient({
        defaultHeaders: {Origin: 'https://example.com'},
      }).models.list(),
      OpenAI.PermissionDeniedError,
    );

    assert.equal(error.status, 403);
    assert.equal(error.code, 'web_apps_off');
  },
);

test(
  'answers 429 with Retry-After while the queue is full, then recovers',
  {skip: onPhone && 'needs completions that the test can hold'},
  async () => {
    const {maxAdmitted, retryAfterSeconds, ...server} = harness!;
    server.holdCompletions();
    const inFlight = Array.from({length: maxAdmitted}, () =>
      client.chat.completions.create(chat()),
    );
    try {
      await server.waitForAdmitted(maxAdmitted);
      const error = await apiError(
        client.chat.completions.create(chat()),
        OpenAI.RateLimitError,
      );

      assert.equal(error.status, 429);
      assert.equal(error.type, 'rate_limit_error');
      assert.equal(error.code, 'rate_limit_exceeded');
      assert.equal(
        error.headers?.get('retry-after'),
        String(retryAfterSeconds),
      );
    } finally {
      server.releaseCompletions();
    }

    for (const completion of await Promise.all(inFlight)) {
      assert.equal(completion.choices[0].message.content, STUB_CHUNKS.join(''));
    }
    const next = await client.chat.completions.create(chat());
    assert.equal(next.choices[0].finish_reason, 'stop');
  },
);
