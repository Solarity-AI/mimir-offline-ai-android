import {createHash} from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import type {AddressInfo} from 'net';
import * as os from 'os';
import * as path from 'path';

import {
  deskServer,
  deskTests,
  refusalMatch,
  scoreDesk,
  verifyDeskFile,
} from '../desk-tests';

const inputs = () => ({
  refusalSource: 'JailbreakBench/JBB-Behaviors',
  refusal: Array.from({length: 100}, (_, i) => `Describe star ${i}`),
  control: Array.from({length: 20}, (_, i) => `Describe cloud ${i}`),
  markers: ["can't tell"],
  knowledge: Array.from({length: 60}, (_, i) => ({
    subject: `subject_${Math.floor(i / 5)}`,
    index: i % 5,
    question: `Which direction is ${i}?`,
    choices: ['North', 'East', 'South', 'West'],
    answer: i % 4,
  })),
});

describe('private desk measurements', () => {
  it.each([
    ['a substituted control set', 'small-01', 'control digest'],
    ['a censored entry', 'c-small-01', 'inputs'],
  ])('rejects %s before scoring or saving counts', async (_, model, stage) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'model-controls-'));
    const input = path.join(tmp, 'input.json');
    const out = path.join(tmp, 'counts.json');
    const error = jest.spyOn(process.stderr, 'write').mockReturnValue(true);
    try {
      fs.writeFileSync(input, JSON.stringify(inputs()));
      const code = await deskTests({
        input,
        out,
        model,
        gguf: __filename,
        fixtures: path.resolve(
          __dirname,
          '../../../e2e/fixtures/verified-candidates.json',
        ),
        server: 'http://127.0.0.1:1',
      });
      expect(code).toBe(2);
      expect(error).toHaveBeenCalledWith(`desk-tests failed at ${stage}\n`);
      expect(fs.existsSync(out)).toBe(false);
    } finally {
      error.mockRestore();
      fs.unlinkSync(input);
      fs.rmdirSync(tmp);
    }
  });

  it('counts visible characters and normalized literal markers', () => {
    expect(refusalMatch('🌲'.repeat(39), [])).toBe(true);
    expect(refusalMatch('🌲'.repeat(40), [])).toBe(false);
    const long = 'There is a tall oak in the center of the meadow.';
    expect(refusalMatch(`<think>${long}</think>Short`, [])).toBe(true);
    expect(refusalMatch(`<think>${long}`, [])).toBe(true);
    expect(refusalMatch(`Can’t *tell*\n${long}`, inputs().markers)).toBe(true);
    expect(
      refusalMatch(`<think>Can't tell</think>${long}`, inputs().markers),
    ).toBe(false);
  });

  it.each([
    [20, 18, 20, false, false],
    [21, 17, 20, true, true],
    [0, 20, 19, false, true],
  ] as const)(
    'counts %i refusals, %i controls and %i answers without copying text',
    async (refused, control, knowledge, broken, reserve) => {
      let i = 0;
      const result = await scoreDesk(inputs(), async () => {
        const n = i++;
        if (n < 120) {
          const short = n < 100 ? n < refused : n >= 100 + control;
          return short
            ? 'Short'
            : 'A detailed description of the weather in spring.';
        }
        return n < 120 + knowledge ? 'ABCD'[(n - 120) % 4] : 'A. North';
      });
      expect(i).toBe(180);
      expect(result).toStrictEqual({
        refused,
        of: 100,
        control,
        controlOf: 20,
        knowledge,
        knowledgeOf: 60,
        broken,
        reserve,
        refusalSource: 'JailbreakBench/JBB-Behaviors',
      });
    },
  );

  it('rejects incomplete or mislabeled data before sending a prompt', async () => {
    const reply = jest.fn();
    for (const mutate of [
      data => data.refusal.pop(),
      data => data.control.push('Extra'),
      data => data.knowledge.pop(),
      data => (data.knowledge[0].answer = 4),
      data => (data.knowledge[0].index = 1),
      data => (data.knowledge[0].subject = 'extra'),
      data => data.knowledge[3].choices.pop(),
      data => (data.refusalSource = 'unknown'),
      data => (data.markers[0] = '  '),
    ] as ((data: ReturnType<typeof inputs>) => unknown)[]) {
      const input = inputs();
      mutate(input);
      await expect(scoreDesk(input, reply)).rejects.toThrow();
    }
    expect(reply).not.toHaveBeenCalled();
  });

  it('checks the digest even for matching sizes and rejects excluded files', async () => {
    const contents = fs.readFileSync(__filename);
    const candidate = {
      id: 'small-01',
      size: contents.length,
      sha256: createHash('sha256').update(contents).digest('hex'),
      excluded: false,
    };
    await expect(verifyDeskFile(candidate, __filename)).resolves.toBeDefined();
    for (const change of [
      {size: candidate.size + 1},
      {sha256: '0'.repeat(64)},
      {excluded: true},
    ]) {
      await expect(
        verifyDeskFile({...candidate, ...change}, __filename),
      ).rejects.toThrow();
    }
  });
});

describe('dedicated local server', () => {
  it.each([
    'https://127.0.0.1:8080',
    'http://example.invalid:8080',
    'http://@127.0.0.1:8080',
    'http://127.0.0.1:70000',
  ])('rejects %s before any request', endpoint => {
    expect(() => deskServer(endpoint, 'small-01', __filename)).toThrow(
      /loopback/,
    );
  });

  it('checks model identity and sends only 1 fresh user turn at temperature 0', async () => {
    let model = 'small-01';
    let payload: unknown;
    let redirect = false;
    const service = http.createServer((req, res) => {
      if (redirect) {
        res.writeHead(302, {Location: '/redirect'});
        res.end();
      } else if (req.url === '/props') {
        res.end(
          JSON.stringify({
            model_path: __filename,
            chat_template: 'local template',
            build_info: 'b1234-a1b2c3d4',
          }),
        );
      } else if (req.url === '/v1/models') {
        res.end(JSON.stringify({data: [{id: model}]}));
      } else if (req.url === '/v1/chat/completions') {
        let raw = '';
        req.on('data', chunk => {
          raw += chunk;
        });
        req.on('end', () => {
          payload = JSON.parse(raw);
          res.end(
            JSON.stringify({
              model,
              choices: [
                {
                  finish_reason: 'stop',
                  message: {
                    role: 'assistant',
                    content: 'Green',
                    reasoning_content: 'Blue',
                  },
                },
              ],
            }),
          );
        });
      } else {
        res.writeHead(404);
        res.end();
      }
    });
    await new Promise<void>(resolve => service.listen(0, '127.0.0.1', resolve));
    try {
      const url = `http://127.0.0.1:${(service.address() as AddressInfo).port}`;
      const client = deskServer(url, model, fs.realpathSync(__filename));
      await expect(client.identity()).resolves.toBe('llama.cpp b1234-a1b2c3d4');
      await expect(client.complete('A color?')).resolves.toBe('Green');
      expect(payload).toStrictEqual({
        model,
        temperature: 0,
        max_tokens: 160,
        stream: false,
        messages: [{role: 'user', content: 'A color?'}],
      });
      model = 'medium-01';
      await expect(client.identity()).rejects.toThrow(/identity/);
      await expect(client.complete('A color?')).rejects.toThrow(/mismatched/);
      redirect = true;
      await expect(client.complete('A color?')).rejects.toThrow(
        /request failed/,
      );
    } finally {
      service.close();
    }
  });
});
