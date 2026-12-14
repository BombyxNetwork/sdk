import { createServer, type IncomingMessage, type Server } from "node:http";
import { createHash } from "node:crypto";
import type { Duplex } from "node:stream";
import type { AddressInfo } from "node:net";

export interface Seen { method: string; url: string; headers: IncomingMessage["headers"]; body: string; json: unknown }
export interface Reply { status?: number; json?: unknown; raw?: string | Uint8Array; headers?: Record<string, string> }
export type Handler = (r: Seen) => Reply | Promise<Reply>;

export interface Mock { url: string; seen: Seen[]; server: Server; close(): Promise<void> }

export async function mock(handler: Handler, onUpgrade?: (sock: WsConn, req: IncomingMessage) => void): Promise<Mock> {
  const seen: Seen[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", async () => {
      const body = Buffer.concat(chunks).toString("utf8");
      let json: unknown = null;
      try {
        json = body ? JSON.parse(body) : null;
      } catch {}
      const s: Seen = { method: req.method ?? "", url: req.url ?? "", headers: req.headers, body, json };
      seen.push(s);
      const r = await handler(s);
      const data = r.raw ?? (r.json === undefined ? "" : JSON.stringify(r.json));
      res.writeHead(r.status ?? 200, { "content-type": r.raw ? "application/octet-stream" : "application/json", ...r.headers });
      res.end(data);
    });
  });
  if (onUpgrade) {
    server.on("upgrade", (req: IncomingMessage, socket: Duplex) => {
      const key = req.headers["sec-websocket-key"] as string;
      const accept = createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
      onUpgrade(new WsConn(socket), req);
    });
  }
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    seen,
    server,
    close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }),
  };
}

export class WsConn {
  private buf = Buffer.alloc(0);
  onText: (s: string) => void = () => {};
  closed = false;
  constructor(readonly socket: Duplex) {
    socket.on("data", (d: Buffer) => {
      this.buf = Buffer.concat([this.buf, d]);
      this.drain();
    });
    socket.on("error", () => {});
  }
  private drain(): void {
    for (;;) {
      if (this.buf.length < 2) return;
      const op = this.buf[0]! & 0x0f;
      let len = this.buf[1]! & 0x7f;
      let at = 2;
      if (len === 126) { len = this.buf.readUInt16BE(2); at = 4; }
      else if (len === 127) { len = Number(this.buf.readBigUInt64BE(2)); at = 10; }
      if (this.buf.length < at + 4 + len) return;
      const mask = this.buf.subarray(at, at + 4);
      const data = Buffer.from(this.buf.subarray(at + 4, at + 4 + len));
      for (let i = 0; i < data.length; i++) data[i]! ^= mask[i % 4]!;
      this.buf = this.buf.subarray(at + 4 + len);
      if (op === 1) this.onText(data.toString("utf8"));
      else if (op === 8) { this.close(1000); return; }
    }
  }
  private frame(op: number, payload: Buffer): void {
    const head = payload.length < 126 ? Buffer.from([0x80 | op, payload.length])
      : Buffer.concat([Buffer.from([0x80 | op, 126]), Buffer.from([payload.length >> 8, payload.length & 255])]);
    this.socket.write(Buffer.concat([head, payload]));
  }
  send(v: unknown): void {
    if (!this.closed) this.frame(1, Buffer.from(JSON.stringify(v)));
  }
  close(code: number): void {
    if (this.closed) return;
    this.closed = true;
    this.frame(8, Buffer.from([code >> 8, code & 255]));
    this.socket.end();
  }
}
