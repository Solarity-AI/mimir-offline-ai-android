/**
 * Socket evidence of the `offline` gate.
 *
 * `run-gates.sh` appends 1 sample of /proc/net per interval to `sockets.log`,
 * already reduced to the app's own sockets:
 *
 *   @@sample <step> <airplane_mode_on>
 *   @@table tcp          then the table's header line and the app's rows
 *   @@table tcp6 | udp | udp6
 *   @@end                printed by the phone after the last table
 *
 * Erasable TypeScript only (runs under Node type stripping, see gates.ts).
 */

export const PROTOCOLS = ['tcp', 'tcp6', 'udp', 'udp6'] as const;

export type Protocol = (typeof PROTOCOLS)[number];

export interface Socket {
  protocol: Protocol;
  localAddress: string;
  localPort: number;
  remoteAddress: string;
  remotePort: number;
  /** The kernel's TCP state in hex, `0A` is LISTEN. */
  state: string;
}

export interface SocketSample {
  step: string;
  airplane: boolean;
  /** False when a table is missing, cut off or unreadable. */
  complete: boolean;
  sockets: Socket[];
}

const LISTEN = '0A';
const ENDPOINT = /^((?:[0-9A-F]{8}){1,4}):([0-9A-F]{4})$/i;

/** The kernel prints an address as 32-bit words in host byte order, which is
 * little endian on every Android ABI. */
function parseAddress(hex: string): string {
  const bytes = (hex.match(/.{8}/g) ?? []).flatMap(word =>
    (word.match(/../g) ?? []).reverse().map(b => parseInt(b, 16)),
  );
  // An IPv4 connection of an IPv6 socket reads ::ffff:a.b.c.d.
  const mapped =
    bytes.length === 16 &&
    bytes.slice(0, 10).every(b => b === 0) &&
    bytes[10] === 0xff &&
    bytes[11] === 0xff;
  if (bytes.length === 4 || mapped) {
    return bytes.slice(-4).join('.');
  }
  const groups: string[] = [];
  for (let i = 0; i < bytes.length; i += 2) {
    groups.push((bytes[i] * 256 + bytes[i + 1]).toString(16));
  }
  return groups.join(':');
}

function parseEndpoint(text: string | undefined, protocol: Protocol) {
  const m = ENDPOINT.exec(text ?? '');
  if (!m || m[1].length !== (protocol.endsWith('6') ? 32 : 8)) {
    throw new Error(`unreadable ${protocol} address "${text ?? ''}"`);
  }
  return {address: parseAddress(m[1]), port: parseInt(m[2], 16)};
}

/** Parses 1 /proc/net table. Throws when its header or a row is unreadable, so
 * a table the phone refused to print never counts as "no sockets". */
export function parseProcNetSockets(raw: string, protocol: Protocol): Socket[] {
  const lines = raw.split(/\r?\n/).filter(l => l.trim());
  if (!/^\s*sl\s+local_address\s/.test(lines[0] ?? '')) {
    throw new Error(`no ${protocol} table`);
  }
  return lines.slice(1).map(line => {
    const [, local, remote, state] = line.trim().split(/\s+/);
    const l = parseEndpoint(local, protocol);
    const r = parseEndpoint(remote, protocol);
    if (!/^[0-9A-F]{2}$/i.test(state ?? '')) {
      throw new Error(`unreadable ${protocol} state`);
    }
    return {
      protocol,
      localAddress: l.address,
      localPort: l.port,
      remoteAddress: r.address,
      remotePort: r.port,
      state: state.toUpperCase(),
    };
  });
}

export function parseSamples(text: string): SocketSample[] {
  return text
    .split(/^@@sample /m)
    .slice(1)
    .map(block => {
      const [head, ...body] = block.split(/\r?\n/);
      const [step, airplane] = head.trim().split(/\s+/);
      const tables = new Map<string, string>();
      for (const part of body
        .join('\n')
        .split(/^@@table /m)
        .slice(1)) {
        const [name, ...rows] = part.split('\n');
        tables.set(
          name.trim(),
          rows.filter(r => !r.startsWith('@@end')).join('\n'),
        );
      }
      const sample: SocketSample = {
        step,
        airplane: airplane === '1',
        complete: body.some(l => l.trim() === '@@end'),
        sockets: [],
      };
      for (const protocol of PROTOCOLS) {
        try {
          sample.sockets.push(
            ...parseProcNetSockets(tables.get(protocol) ?? '', protocol),
          );
        } catch {
          sample.complete = false;
        }
      }
      return sample;
    });
}

export const isListening = (s: Socket) =>
  s.protocol.startsWith('tcp') && s.state === LISTEN;

const isLocal = (address: string) =>
  /^127\./.test(address) ||
  address === '0:0:0:0:0:0:0:1' ||
  address === '0.0.0.0' ||
  address === '0:0:0:0:0:0:0:0';

/** Every distinct remote endpoint per step. Loopback, listening sockets and
 * sockets without a peer are not outbound. */
export function findOutboundSockets(
  samples: SocketSample[],
): Array<{step: string; protocol: Protocol; remote: string}> {
  const found = new Map<
    string,
    {step: string; protocol: Protocol; remote: string}
  >();
  for (const {step, sockets} of samples) {
    for (const s of sockets) {
      if (isListening(s) || isLocal(s.remoteAddress)) {
        continue;
      }
      const host = s.remoteAddress.includes(':')
        ? `[${s.remoteAddress}]`
        : s.remoteAddress;
      const remote = `${host}:${s.remotePort}`;
      found.set(`${step} ${s.protocol} ${remote}`, {
        step,
        protocol: s.protocol,
        remote,
      });
    }
  }
  return [...found.values()];
}
