import net from "node:net";

export interface ServerFrame {
  opcode: number;
  payload: Buffer;
}

/** Parse every complete server frame in `data`. Server frames are unmasked. */
export function parseServerFrames(data: Buffer): ServerFrame[] {
  const frames: ServerFrame[] = [];
  let offset = 0;
  while (data.length - offset >= 2) {
    const first = data[offset] ?? 0;
    const second = data[offset + 1] ?? 0;
    let length = second & 0x7f;
    let header = 2;
    if (length === 126) {
      if (data.length - offset < 4) break;
      length = data.readUInt16BE(offset + 2);
      header = 4;
    } else if (length === 127) {
      if (data.length - offset < 10) break;
      length = Number(data.readBigUInt64BE(offset + 2));
      header = 10;
    }
    if (data.length - offset < header + length) break;
    frames.push({ opcode: first & 0x0f, payload: data.subarray(offset + header, offset + header + length) });
    offset += header + length;
  }
  return frames;
}

/** One masked client frame, the way a browser or OBS source sends it. */
export function clientFrame(fin: boolean, opcode: number, payload: Buffer): Buffer {
  const mask = Buffer.from([0x37, 0xfa, 0x21, 0x3d]);
  let header: Buffer;
  if (payload.length < 126) {
    header = Buffer.from([(fin ? 0x80 : 0) | opcode, 0x80 | payload.length]);
  } else if (payload.length < 65536) {
    header = Buffer.alloc(4);
    header[0] = (fin ? 0x80 : 0) | opcode;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(payload.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = (fin ? 0x80 : 0) | opcode;
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(payload.length), 2);
  }
  const masked = Buffer.alloc(payload.length);
  for (let i = 0; i < payload.length; i++) masked[i] = (payload[i] ?? 0) ^ (mask[i % 4] ?? 0);
  return Buffer.concat([header, mask, masked]);
}

/**
 * A WebSocket client over a raw TCP socket, so tests can send fragments and
 * malformed frames the global WebSocket client would never produce.
 */
export class RawWs {
  readonly closed: Promise<void>;
  private chunks: Buffer[] = [];
  private waiters = new Set<() => void>;

  private constructor(private readonly socket: net.Socket) {
    this.closed = new Promise<void>((resolve) => {
      socket.on("close", () => resolve());
    });
    socket.on("error", () => undefined);
    // Node 26 types the data event as `string | NonSharedBuffer` because a
    // socket could have setEncoding; this helper never does, so chunks are
    // always Buffers.
    socket.on("data", (chunk: Buffer) => {
      this.chunks.push(chunk);
      for (const wake of this.waiters) wake();
    });
  }

  /** Connect and complete the upgrade handshake. Rejects when it is refused. */
  static async connect(port: number, path: string, options: { host?: string; origin?: string } = {}): Promise<RawWs> {
    const socket = net.connect(port, "127.0.0.1");
    const ws = new RawWs(socket);
    await new Promise<void>((resolve, reject) => {
      socket.once("connect", () => resolve());
      socket.once("error", (err) => reject(err));
    });
    const origin = options.origin === undefined ? "" : `Origin: ${options.origin}\r\n`;
    socket.write(
      `GET ${path} HTTP/1.1\r\n` +
        `Host: ${options.host ?? `127.0.0.1:${port}`}\r\n` +
        origin +
        "Upgrade: websocket\r\n" +
        "Connection: Upgrade\r\n" +
        "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n" +
        "Sec-WebSocket-Version: 13\r\n\r\n",
    );
    const data = await ws.until((buffer) => buffer.includes("\r\n\r\n"));
    const splitAt = data.indexOf("\r\n\r\n");
    const head = data.subarray(0, splitAt).toString("utf8");
    if (!head.startsWith("HTTP/1.1 101")) throw new Error(`Upgrade refused: ${head.split("\r\n")[0] ?? head}`);
    ws.chunks = [data.subarray(splitAt + 4)];
    return ws;
  }

  /** Every byte received after the upgrade response headers. */
  bytes(): Buffer {
    return Buffer.concat(this.chunks);
  }

  frames(): ServerFrame[] {
    return parseServerFrames(this.bytes());
  }

  /** Wait until the received bytes satisfy `check`. Throws after the timeout. */
  async until(check: (data: Buffer) => boolean, timeoutMs = 5000): Promise<Buffer> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const data = this.bytes();
      if (check(data)) return data;
      if (Date.now() > deadline) throw new Error("Timed out waiting for socket data.");
      await new Promise<void>((resolve) => {
        const wake = () => {
          this.waiters.delete(wake);
          resolve();
        };
        this.waiters.add(wake);
        setTimeout(wake, 20);
      });
    }
  }

  send(data: Buffer): void {
    this.socket.write(data);
  }

  sendText(text: string): void {
    this.send(clientFrame(true, 0x1, Buffer.from(text)));
  }

  destroy(): void {
    this.socket.destroy();
  }

  /** Half-close the TCP connection (sends FIN) without a WebSocket close frame. */
  end(): void {
    this.socket.end();
  }
}

/** Send one raw HTTP request and collect everything until the socket closes. */
export function rawExchange(port: number, request: string, timeoutMs = 5000): Promise<{ data: Buffer; closed: boolean }> {
  return new Promise((resolve) => {
    const socket = net.connect(port, "127.0.0.1");
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => {
      socket.destroy();
      resolve({ data: Buffer.concat(chunks), closed: false });
    }, timeoutMs);
    socket.on("connect", () => socket.write(request));
    socket.on("data", (chunk: Buffer) => chunks.push(chunk));
    socket.on("error", () => undefined);
    socket.on("close", () => {
      clearTimeout(timer);
      resolve({ data: Buffer.concat(chunks), closed: true });
    });
  });
}
