import {recordUpdate} from '../update-check';

const pkg = 'com.solarityai.mimir';
const args = ['v0.1.17', 'v0.1.18'];

function screen(codes: string[]) {
  const pair = (code: string) =>
    `<node package="${pkg}" class="android.widget.TextView" text="Reply only with ${code}"/>` +
    `<node package="${pkg}" class="android.widget.TextView" text="${code}"/>`;
  return `<hierarchy><node package="${pkg}" content-desc="Switch model, Private model"/>
    ${codes.map(pair).join('')}
    <node package="${pkg}" class="android.widget.EditText" content-desc="Message input"/>
    <node package="${pkg}" content-desc="Send message"/></hierarchy>
    UI hierchary dumped to: /dev/tty`;
}

function fixture() {
  const calls: string[][] = [];
  const codes: string[] = [];
  let step = 0;
  const ask = async (instruction: string) => {
    step++;
    const match = instruction.match(/Reply only with (\d{6})/);
    if (match) {
      codes.push(match[1]);
    }
  };
  const read = (...command: string[]) => {
    calls.push(command);
    const patch = step < 2 ? 17 : 18;
    const responses: Record<string, string> = {
      'shell getprop ro.product.manufacturer': 'google',
      'shell getprop ro.product.model': 'Pixel 10',
      'shell getprop ro.kernel.qemu': '',
      'shell getprop ro.boot.qemu': '',
      'shell cat /proc/meminfo': 'MemTotal: 8388608 kB',
      'shell settings get global airplane_mode_on': '1',
      'shell settings get global wifi_on': '0',
      [`shell dumpsys package ${pkg}`]: `Packages:
  Package [${pkg}] (abcd):
    appId=10171
    versionCode=1${patch + 60} minSdk=24
    versionName=0.1.${patch}
    flags=[ HAS_CODE ALLOW_CLEAR_USER_DATA ]
    lastUpdateTime=2026-01-${patch} 13:05:02
    User 0: installed=true
      firstInstallTime=2026-01-17 13:05:02`,
      'shell -tt uiautomator dump /dev/tty': screen(codes),
    };
    const key = command.join(' ');
    if (!(key in responses)) {
      throw new Error('Unexpected command');
    }
    return responses[key];
  };
  return {calls, codes, ask, read};
}

it('checks the restored chat before requesting a fresh answer and saves only a summary', async () => {
  const device = fixture();
  const report = await recordUpdate(args, device.ask, device.read);
  expect(report).toEqual({
    from: args[0],
    to: args[1],
    device: 'pixel-10',
    sameInstall: true,
    savedExchange: true,
    sameModelLabel: true,
    freshAnswer: true,
    airplaneModeAndWifiOff: true,
  });
  expect(new Set(device.codes).size).toBe(2);
  expect(device.calls.filter(c => c.includes('uiautomator'))).toHaveLength(3);
});

it.each([
  [],
  ['bad', args[1]],
  args.slice().reverse(),
  [args[0], 'v0.1.19'],
  [...args, 'extra'],
])(
  'rejects invalid release arguments %j before reading the phone',
  async (...tags) => {
    const device = fixture();
    await expect(recordUpdate(tags, device.ask, device.read)).rejects.toThrow();
    expect(device.calls).toEqual([]);
  },
);

it.each([
  ['a personal device', 'Pixel 10', 'Other phone'],
  ['Wi-Fi enabled', '0', '1'],
  ['airplane mode off', '1', '0'],
  ['a different package', 'Package [' + pkg + ']', 'Package [' + pkg + '.e2e]'],
  ['a debug build', 'HAS_CODE', 'HAS_CODE DEBUGGABLE'],
  ['the wrong version name', 'versionName=0.1.17', 'versionName=0.1.170'],
  ['the wrong version code', 'versionCode=177', 'versionCode=1770'],
  ['missing install time', 'firstInstallTime', 'unavailable'],
])('stops before reading the screen for %s', async (_, before, after) => {
  const {ask, read, calls} = fixture();
  await expect(
    recordUpdate(args, ask, (...c) => {
      const value = read(...c);
      return before.length === 1 && value !== before
        ? value
        : value.replace(before, after);
    }),
  ).rejects.toThrow();
  expect(calls.some(c => c.includes('uiautomator'))).toBe(false);
});

it('refuses an emulator before screen capture', async () => {
  const {ask, read, calls} = fixture();
  await expect(
    recordUpdate(args, ask, (...c) =>
      c.includes('ro.kernel.qemu') ? '1' : read(...c),
    ),
  ).rejects.toThrow();
  expect(calls.some(c => c.includes('uiautomator'))).toBe(false);
});

it.each([
  ['a new install', 'firstInstallTime=2026', 'firstInstallTime=2027'],
  ['a new app ID', 'appId=10171', 'userId=10173'],
  [
    'unchanged update time',
    'lastUpdateTime=2026-01-18',
    'lastUpdateTime=2026-01-17',
  ],
  ['the old release', 'versionCode=178', 'versionCode=177'],
  ['a different model', 'Private model', 'Another model'],
  ['an inactive model', 'Private model', 'Mimir'],
  ['a missing saved question', 'Reply only with', 'Other text'],
  ['a draft answer', /TextView" text="\d+/, 'EditText" text="draft'],
  ['a busy model', 'Send message', 'Stop response'],
  ['a different screen', 'Message input', 'Search'],
  ['a foreign window', /package="com.solarityai.mimir"/g, 'package="other"'],
  ['a truncated dump', '</hierarchy>', ''],
] as const)('stops at the restored chat for %s', async (_, before, after) => {
  const device = fixture();
  let updated = false;
  await expect(
    recordUpdate(
      args,
      async instruction => {
        updated = device.codes.length === 1;
        await device.ask(instruction);
      },
      (...c) => {
        const value = device.read(...c);
        return updated ? value.replace(before, after) : value;
      },
    ),
  ).rejects.toThrow();
  expect(device.codes).toHaveLength(1);
});

it.each(['old', 'fresh', 'order'])(
  'requires both exchanges in sequence (%s)',
  async missing => {
    const {read, ask, codes} = fixture();
    await expect(
      recordUpdate(args, ask, (...c) => {
        if (c.includes('uiautomator') && codes.length === 2) {
          return screen(
            missing === 'order'
              ? [...codes].reverse()
              : [codes[missing === 'old' ? 1 : 0]],
          );
        }
        return read(...c);
      }),
    ).rejects.toThrow();
    expect(codes).toHaveLength(2);
  },
);

it('keeps raw device errors out of the failure report', async () => {
  const {ask} = fixture();
  await expect(
    recordUpdate(args, ask, () => {
      throw new Error('private test device value');
    }),
  ).rejects.toThrow(/^Could not read the test device\.$/);
});
