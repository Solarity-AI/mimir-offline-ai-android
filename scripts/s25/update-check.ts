/** Read-only checks for an operator installing consecutive releases over USB. */
import {randomInt} from 'node:crypto';
import {nextTag, versionFor} from '../release/nightly.js';
import {identify} from './devices.ts';

const app = 'com.solarityai.mimir';
type Read = (...command: string[]) => string;

function installed(read: Read, tag: string) {
  const device = identify(
    name => read('shell', 'getprop', name),
    read('shell', 'cat', '/proc/meminfo'),
  );
  if (device.kind === 'emulator') {
    throw new Error('Use a physical test device.');
  }
  const setting = (key: string) =>
    read('shell', 'settings', 'get', 'global', key);
  if (setting('airplane_mode_on') !== '1' || setting('wifi_on') !== '0') {
    throw new Error('Enable airplane mode and turn off Wi-Fi.');
  }
  const dump = read('shell', 'dumpsys', 'package', app);
  const block =
    dump
      .split(/^\s*Package \[/m)
      .slice(1)
      .find(b => b.startsWith(app + ']')) ?? '';
  const field = (name: string) =>
    block.match(new RegExp('^\\s*' + name + '=(.+)$', 'm'))?.[1].trim();
  const expected = versionFor(tag);
  const flags = field('flags') ?? field('pkgFlags');
  if (
    field('versionName') !== expected.name ||
    field('versionCode')?.split(/\s/)[0] !== String(expected.code) ||
    !flags ||
    /\bDEBUGGABLE\b/.test(flags)
  ) {
    throw new Error('Check the installed Mimir release.');
  }
  const id = field('appId') ?? field('userId');
  const first = field('firstInstallTime');
  const updated = field('lastUpdateTime');
  const stamp = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/;
  if (
    !id ||
    !/^\d+$/.test(id) ||
    !first ||
    !updated ||
    !stamp.test(first) ||
    !stamp.test(updated)
  ) {
    throw new Error('Missing installation details.');
  }
  return {device: device.slug, id, first, updated};
}

function question(code: string) {
  return 'Reply only with ' + code;
}

function exchange(read: Read, codes: string[]) {
  // Allocate a terminal so uiautomator can stream the hierarchy without a file.
  const xml = read('shell', '-tt', 'uiautomator', 'dump', '/dev/tty');
  const end = xml.indexOf('</hierarchy>');
  if (end < 0 || !xml.slice(0, end).includes('<hierarchy')) {
    throw new Error('Incomplete screen capture.');
  }
  const nodes = [...xml.slice(0, end).matchAll(/<node\s[^>]*>/g)]
    .map(([tag]) =>
      Object.fromEntries(
        [...tag.matchAll(/ ([\w-]+)="([^"]*)"/g)].map(([, key, value]) => [
          key,
          value,
        ]),
      ),
    )
    .filter(node => node.package === app);
  const labels = nodes.map(node => node['content-desc'] ?? '');
  const prefix = 'Switch model, ';
  const models = labels.filter(label => label.startsWith(prefix));
  const model = models[0]?.slice(prefix.length).trim();
  if (
    models.length !== 1 ||
    !model ||
    model === 'Mimir' ||
    !labels.includes('Message input') ||
    !labels.includes('Send message') ||
    labels.includes('Stop response')
  ) {
    throw new Error('Open the chat and wait for the local model to finish.');
  }
  const texts = nodes
    .filter(node => node.class === 'android.widget.TextView')
    .map(node => node.text);
  let index = 0;
  for (const code of codes) {
    for (const text of [question(code), code]) {
      const found = texts.indexOf(text, index);
      if (found < 0) {
        throw new Error(
          'Expected questions and answers must be visible in order.',
        );
      }
      index = found + 1;
    }
  }
  return model;
}

export async function recordUpdate(
  tags: string[],
  ask: (instruction: string) => Promise<void>,
  command: Read,
) {
  const [from, to] = tags;
  if (
    tags.length !== 2 ||
    !tags.every(tag => /^v\d+\.\d+\.\d+$/.test(tag)) ||
    nextTag(from) !== to
  ) {
    throw new Error('Supply two consecutive patch tags.');
  }
  const read: Read = (...args) => {
    try {
      return command(...args).trim();
    } catch {
      throw new Error('Could not read the test device.');
    }
  };
  const original = installed(read, from);
  const send = (code: string) =>
    ask(
      `Send "${question(code)}". Wait for the exact answer, hide the keyboard and press Enter. `,
    );
  const saved = String(randomInt(100000, 1000000));
  await send(saved);
  const before = installed(read, from);
  const same = (current: typeof before) =>
    current.device === original.device &&
    current.id === original.id &&
    current.first === original.first;
  if (!same(before) || before.updated !== original.updated) {
    throw new Error('The original installation changed.');
  }
  const model = exchange(read, [saved]);
  await ask(
    `Install ${to} over ${from}, open the saved chat with the same model and press Enter. `,
  );
  const after = installed(read, to);
  if (
    !same(after) ||
    after.updated <= before.updated ||
    exchange(read, [saved]) !== model
  ) {
    throw new Error('Could not verify the update and restored model.');
  }
  let fresh = String(randomInt(100000, 1000000));
  while (fresh === saved) {
    fresh = String(randomInt(100000, 1000000));
  }
  await send(fresh);
  const final = installed(read, to);
  if (
    !same(final) ||
    final.updated !== after.updated ||
    exchange(read, [saved, fresh]) !== model
  ) {
    throw new Error('The installation or model changed during the last reply.');
  }
  return {
    from,
    to,
    device: original.device,
    sameInstall: true,
    savedExchange: true,
    sameModelLabel: true,
    freshAnswer: true,
    airplaneModeAndWifiOff: true,
  };
}
