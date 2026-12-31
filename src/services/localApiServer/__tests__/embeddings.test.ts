import * as RNFS from '@dr.pogodin/react-native-fs';

import {FakeSocket} from '../../../../__mocks__/external/react-native-tcp-socket';
import {documentIndexer, TextTooLongError} from '../../rag';
import {EmbeddingMemoryError} from '../../rag/embed';
import {getSearchModel} from '../../rag/searchModel';
import {ConnectionContext, handleConnection} from '../connection';

jest.mock('buffer', () => jest.requireActual('buffer/'));

const KEY = 'secret';
const VECTOR = Float32Array.from([0.5, -0.25, 0]);

const flush = () => new Promise(resolve => setImmediate(resolve));

const start = (body: unknown, {method = 'POST', key = KEY} = {}) => {
  const ctx: ConnectionContext = {
    openConnections: new Set(),
    webAppsEnabled: false,
    getApiKey: () => KEY,
    getServedModelId: () => undefined,
    listenerStartedAt: 1700000000,
    admit: jest.fn(() => true),
    release: jest.fn(),
  };
  const socket = new FakeSocket();
  handleConnection(socket, ctx);
  const text = JSON.stringify(body);
  socket.receive(
    `${method} /v1/embeddings HTTP/1.1\r\nauthorization: Bearer ${key}\r\n` +
      `content-length: ${Buffer.byteLength(text)}\r\n\r\n${text}`,
  );
  return {ctx, socket};
};

const post = async (body: unknown, options?: Parameters<typeof start>[1]) => {
  const {ctx, socket} = start(body, options);
  await flush();
  const text = socket.output;
  return {
    ctx,
    status: Number(text.split(' ')[1]),
    json: JSON.parse(text.slice(text.indexOf('\r\n\r\n') + 4)),
  };
};

describe('POST /v1/embeddings (#728)', () => {
  let embedTexts: jest.SpyInstance;

  beforeEach(() => {
    jest.mocked(RNFS.exists).mockResolvedValue(true);
    embedTexts = jest
      .spyOn(documentIndexer, 'embedTexts')
      .mockImplementation(async texts =>
        texts.map(() => ({vector: VECTOR, tokenCount: 4})),
      );
  });

  afterEach(() => jest.restoreAllMocks());

  it('answers with 1 vector per text, in order, without a chat model', async () => {
    const {ctx, status, json} = await post({
      model: 'any',
      input: ['query: a', 'passage: b'],
    });

    expect(status).toBe(200);
    expect(json).toEqual({
      object: 'list',
      data: [
        {object: 'embedding', index: 0, embedding: [0.5, -0.25, 0]},
        {object: 'embedding', index: 1, embedding: [0.5, -0.25, 0]},
      ],
      model: 'multilingual-e5-small',
      usage: {prompt_tokens: 8, total_tokens: 8},
    });
    expect(embedTexts).toHaveBeenCalledWith(
      ['query: a', 'passage: b'],
      getSearchModel(),
      expect.anything(),
    );
    expect(ctx.admit).toHaveBeenCalledTimes(1);
    expect(ctx.release).toHaveBeenCalledTimes(1);
  });

  it('sends base64 of little-endian float32 when asked', async () => {
    const {json} = await post({input: 'a', encoding_format: 'base64'});
    // 0.5 = 0x3f000000, -0.25 = 0xbe800000
    expect(json.data).toEqual([
      {
        object: 'embedding',
        index: 0,
        embedding: Buffer.from([
          0, 0, 0, 0x3f, 0, 0, 0x80, 0xbe, 0, 0, 0, 0,
        ]).toString('base64'),
      },
    ]);
  });

  it.each([
    ['no input', {}, 'invalid_request'],
    ['no texts', {input: []}, 'invalid_request'],
    ['an empty text', {input: ['a', ' ']}, 'invalid_request'],
    ['too many texts', {input: Array(2049).fill('a')}, 'invalid_request'],
    ['tokens', {input: [1, 2]}, 'unsupported_parameter'],
    ['lists of tokens', {input: [[1, 2]]}, 'unsupported_parameter'],
    ['other lengths', {input: 'a', dimensions: 128}, 'unsupported_parameter'],
    ['other formats', {input: 'a', encoding_format: 'x'}, 'invalid_request'],
    ['no object', [], 'invalid_request'],
  ])('refuses %s with 400', async (_name, body, code) => {
    const {status, json} = await post(body);
    expect(status).toBe(400);
    expect(json.error.code).toBe(code);
    expect(embedTexts).not.toHaveBeenCalled();
  });

  it('accepts the length the model has', async () => {
    expect((await post({input: 'a', dimensions: 384})).status).toBe(200);
  });

  it('says that the search model is not on the phone', async () => {
    jest.mocked(RNFS.exists).mockResolvedValue(false);
    const {status, json} = await post({input: 'a'});
    expect(status).toBe(503);
    expect(json.error.code).toBe('no_embedding_model');
    expect(embedTexts).not.toHaveBeenCalled();
  });

  it.each([
    [new TextTooLongError(1), 400, 'input_too_long'],
    [
      new EmbeddingMemoryError('full', {kind: 'unknown'} as any),
      503,
      'not_enough_memory',
    ],
    [new Error('broken'), 500, 'internal_error'],
  ])('answers %s', async (error, expected, code) => {
    embedTexts.mockRejectedValue(error);
    const {ctx, status, json} = await post({input: ['a', 'b']});
    expect(status).toBe(expected);
    expect(json.error.code).toBe(code);
    expect(ctx.release).toHaveBeenCalledTimes(1);
  });

  it('stops when the client is gone', async () => {
    let signal: AbortSignal | undefined;
    let finish!: (value: null) => void;
    embedTexts.mockImplementation((_texts, _model, given) => {
      signal = given;
      return new Promise(resolve => {
        finish = resolve;
      });
    });
    const {ctx, socket} = start({input: 'a'});
    await flush();
    expect(signal?.aborted).toBe(false);
    ctx.openConnections.forEach(connection => connection.destroy());
    expect(signal?.aborted).toBe(true);
    finish(null);
    await flush();
    expect(socket.output).toBe('');
    expect(ctx.release).toHaveBeenCalledTimes(1);
  });

  it('needs the key and the right method', async () => {
    expect((await post({input: 'a'}, {key: 'wrong'})).status).toBe(401);
    expect((await post({input: 'a'}, {method: 'PUT'})).status).toBe(405);
    expect(embedTexts).not.toHaveBeenCalled();
  });
});
