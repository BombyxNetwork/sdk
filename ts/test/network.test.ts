import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BatchClient, BombyxError, EMBEDDING_ENDPOINT, EXTRACT_ARTICLE_ENDPOINT, RERANK_ENDPOINT, embeddingLine, extractArticleLine, rerankLine, Explorer, HttpError, MAX_AMOUNT, NodeRpc, RpcError, formatBomx, loaderId, parseBomx, programMetaId, type TipEvent,
} from "../src/index.js";
import { localNode, localNodeCookie, readCookie, rpcFromCookie } from "../src/node.js";
import { mock, type WsConn } from "./mock.js";

test("formatBomx / parseBomx", () => {
  const cases: [bigint, string][] = [
    [0n, "0"], [1n, "0.00000001"], [100_000_000n, "1"], [123_456_789n, "1.23456789"], [150_000_000n, "1.5"],
    [1_000_000_000n, "10"], [10_000_000n, "0.1"], [MAX_AMOUNT, "1000000000"], [MAX_AMOUNT - 1n, "999999999.99999999"],
  ];
  for (const [a, s] of cases) {
    assert.equal(formatBomx(a), s);
    assert.equal(parseBomx(s), a);
  }
  assert.equal(parseBomx("1.50000000"), 150_000_000n);
  for (const bad of [-1n, MAX_AMOUNT + 1n]) assert.throws(() => formatBomx(bad), BombyxError);
  for (const bad of ["", ".5", "1.", "01", "1.000000001", "-1", "1e3", " 1", "1000000000.00000001"]) assert.throws(() => parseBomx(bad), BombyxError, bad);
});

test("rpc: envelope, basic auth, typed methods, errors", async () => {
  const m = await mock((r) => {
    const req = r.json as { id: number; method: string; params: unknown };
    if (Array.isArray(r.json)) {
      if (r.json.length > 50) return { json: { jsonrpc: "2.0", id: null, error: { code: -32600, message: "batch too large" } } };
      return { json: [...r.json].reverse().map((c: { id: number; method: string }) =>
        c.method === "bad" ? { jsonrpc: "2.0", id: c.id, error: { code: -32601, message: "method not found" } } : { jsonrpc: "2.0", id: c.id, result: c.method }) };
    }
    if (req.method === "sendrawtx") return { json: { jsonrpc: "2.0", id: req.id, error: { code: -32001, message: "transaction rejected", data: "fee too low" } } };
    if (req.method === "getaddresstxs") return { json: { jsonrpc: "2.0", id: req.id, result: { txs: [], next: null, params: req.params } } };
    if (req.method === "nobody") return { status: 401, raw: "", headers: { "www-authenticate": 'Basic realm="bombyxd"' } };
    return { json: { jsonrpc: "2.0", id: req.id, result: { network: "bombyx-devnet", height: 7, params: req.params } } };
  });
  try {
    const rpc = new NodeRpc({ url: m.url + "/", user: "__cookie__", password: "ab" });
    const info = await rpc.getInfo();
    assert.equal(info.height, 7);
    const s = m.seen[0]!;
    assert.equal(s.method, "POST");
    assert.equal(s.headers["content-type"], "application/json");
    assert.equal(s.headers.authorization, `Basic ${Buffer.from("__cookie__:ab").toString("base64")}`);
    const env = s.json as { jsonrpc: string; id: number; method: string; params: unknown };
    assert.deepEqual([env.jsonrpc, env.method, env.params, typeof env.id], ["2.0", "getinfo", [], "number"]);

    assert.deepEqual(((await rpc.getBlock(5, 2)) as unknown as { params: unknown }).params, [5, 2]);
    assert.deepEqual(((await rpc.getAddressTxs("dbx1x", { limit: 10 })) as unknown as { params: unknown }).params, { address: "dbx1x", limit: 10 });
    assert.deepEqual(((await rpc.getUtxos("dbx1x")) as unknown as { params: unknown }).params, ["dbx1x"]);
    assert.deepEqual(((await rpc.getUtxos("dbx1x", { timed: true })) as unknown as { params: unknown }).params, ["dbx1x", true]);
    const id32 = "aa".repeat(32);
    assert.deepEqual(((await rpc.getMultipleAccounts([id32])) as unknown as { params: unknown }).params, [[id32]]);
    assert.deepEqual(
      ((await rpc.getProgramAccounts(id32, { prefix_hex: "50", data_size: 64, limit: 25 })) as unknown as { params: unknown }).params,
      { program: id32, prefix_hex: "50", data_size: 64, limit: 25 },
    );
    assert.deepEqual(
      ((await rpc.getLogs(id32, { from_height: 1, to_height: 20, topic: "swap", limit: 50 })) as unknown as { params: unknown }).params,
      { program: id32, from_height: 1, to_height: 20, topic: "swap", limit: 50 },
    );
    assert.deepEqual(((await rpc.getRecentPriorityFees()) as unknown as { params: unknown }).params, []);
    assert.deepEqual(((await rpc.getRecentPriorityFees([id32])) as unknown as { params: unknown }).params, [[id32]]);

    await assert.rejects(rpc.sendRawTx("00"), (e: unknown) => e instanceof RpcError && e.code === -32001 && e.data === "fee too low");
    await assert.rejects(rpc.call("nobody"), (e: unknown) => e instanceof HttpError && e.status === 401);

    const b = await rpc.batch([{ method: "a" }, { method: "bad" }, { method: "c", params: [1] }]);
    assert.deepEqual(b.map((x) => (x.ok ? x.result : x.error.code)), ["a", -32601, "c"]);
    const sent = m.seen.at(-1)!.json as { id: number; params: unknown }[];
    assert.equal(sent.length, 3);
    assert.equal(new Set(sent.map((x) => x.id)).size, 3);
    await assert.rejects(rpc.batch([]), RangeError);
    await assert.rejects(rpc.batch(Array.from({ length: 51 }, () => ({ method: "x" }))), RangeError);
  } finally {
    await m.close();
  }
});

test("rpc: cookie helper", () => {
  const d = mkdtempSync(join(tmpdir(), "bxsdk-"));
  const p = join(d, "node.cookie");
  writeFileSync(p, "__cookie__:" + "ab".repeat(32) + "\n");
  assert.deepEqual(readCookie(p), { user: "__cookie__", password: "ab".repeat(32) });
  assert.ok(rpcFromCookie("http://127.0.0.1:1/", p) instanceof NodeRpc);
  writeFileSync(p, "garbage");
  assert.throws(() => readCookie(p));
});

test("rpc: local node from the reel cookie", async () => {
  const saved = process.env.XDG_CACHE_HOME;
  const d = mkdtempSync(join(tmpdir(), "bxsdk-"));
  try {
    process.env.XDG_CACHE_HOME = d;
    assert.equal(localNodeCookie(), join(d, "bombyx", "reel", "rpc-18545.cookie"));
    assert.equal(localNodeCookie(19000), join(d, "bombyx", "reel", "rpc-19000.cookie"));
    assert.throws(() => localNode(19000), /reel node/);
    mkdirSync(join(d, "bombyx", "reel"), { recursive: true });
    writeFileSync(localNodeCookie(19000), "__cookie__:" + "cd".repeat(32) + "\n");
    let seen: { url: string; auth: string | null } | undefined;
    const fetch = (async (url: string, init: RequestInit) => {
      seen = { url, auth: new Headers(init.headers).get("authorization") };
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { height: 7 } }), { headers: { "content-type": "application/json" } });
    }) as unknown as typeof globalThis.fetch;
    assert.equal((await localNode(19000, fetch).call<{ height: number }>("getinfo", [])).height, 7);
    assert.match(seen!.url, /^http:\/\/127\.0\.0\.1:19000\/?$/);
    assert.equal(seen!.auth, "Basic " + Buffer.from("__cookie__:" + "cd".repeat(32)).toString("base64"));
    process.env.XDG_CACHE_HOME = "relative/dir";
    assert.ok(!localNodeCookie().startsWith("relative"));
  } finally {
    if (saved === undefined) delete process.env.XDG_CACHE_HOME; else process.env.XDG_CACHE_HOME = saved;
  }
});

test("rpc: websocket subscriptions", async () => {
  let conn: WsConn | null = null;
  let upgradeAuth: string | undefined;
  const unsubscribed: string[] = [];
  const m = await mock(() => ({ status: 405 }), (c, req) => {
    conn = c;
    upgradeAuth = req.headers.authorization;
    let sub = 0;
    c.onText = (t) => {
      const r = JSON.parse(t) as { id: number; method: string; params: unknown[] };
      if (r.method === "subscribe") {
        const id = String(++sub);
        if (r.params[0] === "newtip") c.send({ jsonrpc: "2.0", method: "subscription", params: { subscription: id, result: { id: "aa", height: 1, disconnected: 0 } } });
        c.send({ jsonrpc: "2.0", id: r.id, result: id });
        if (r.params[0] === "newtip") c.send({ jsonrpc: "2.0", method: "subscription", params: { subscription: id, result: { id: "bb", height: 2, disconnected: 1 } } });
        if (String(r.params[0]).startsWith("addr:")) c.send({ jsonrpc: "2.0", method: "subscription", params: { subscription: id, result: { txid: "cc", height: 3 } } });
        if (String(r.params[0]).startsWith("logs:")) c.send({ jsonrpc: "2.0", method: "subscription", params: { subscription: id, result: { height: 4, block: "dd", tx: 0, txid: "ee", program: "aa".repeat(32), data_hex: "01" } } });
        if (String(r.params[0]).startsWith("account:")) c.send({ jsonrpc: "2.0", method: "subscription", params: { subscription: id, result: { id: "aa".repeat(32), height: 4, account: null } } });
      } else if (r.method === "unsubscribe") {
        unsubscribed.push(String(r.params[0]));
        c.send({ jsonrpc: "2.0", id: r.id, result: true });
      } else if (r.method === "getinfo") {
        c.send({ jsonrpc: "2.0", id: r.id, result: { height: 2 } });
      } else c.send({ jsonrpc: "2.0", id: r.id, error: { code: -32601, message: "method not found" } });
    };
  });
  try {
    const rpc = new NodeRpc({ url: m.url + "/", user: "u", password: "p" });
    const ws = await rpc.socket();
    assert.equal(upgradeAuth, rpc.authorization);
    const tips = await ws.subscribeTips();
    const got: TipEvent[] = [];
    for await (const e of tips) {
      got.push(e);
      if (got.length === 2) break;
    }
    assert.deepEqual(got.map((e) => e.height), [1, 2]);
    assert.deepEqual(unsubscribed, ["1"]);
    assert.deepEqual(await ws.call("getinfo"), { height: 2 });
    await assert.rejects(ws.call("nope"), (e: unknown) => e instanceof RpcError && e.code === -32601);

    const addr = await ws.subscribeAddress("dbx1abc");
    const first: unknown[] = [];
    const done = addr.forEach((e) => { first.push(e); });
    await new Promise((r) => setTimeout(r, 20));
    conn!.close(1008);
    await done;
    assert.deepEqual(first, [{ txid: "cc", height: 3 }]);
    assert.equal((await ws.closed).code, 1008);
    await assert.rejects(ws.call("getinfo"));
    await ws.close();

    const ws2 = await rpc.socket();
    const logSub = await ws2.subscribeLogs("aa".repeat(32));
    const logFirst = await logSub[Symbol.asyncIterator]().next();
    assert.equal(logFirst.value?.height, 4);
    const accSub = await ws2.subscribeAccount("aa".repeat(32));
    const accFirst = await accSub[Symbol.asyncIterator]().next();
    assert.equal(accFirst.value?.height, 4);
    const s2 = await ws2.subscribeTxs();
    const it = s2[Symbol.asyncIterator]();
    const pending = it.next();
    await ws2.close();
    assert.deepEqual(await pending, { value: undefined, done: true });
  } finally {
    await m.close();
  }
});

test("explorer", async () => {
  const m = await mock((r) => {
    if (r.url.startsWith("/api/tx/")) return { status: 404, json: { error: "not found" } };
    if (r.url.startsWith("/api/address/bad")) return { status: 400, json: { error: "address is for another network" } };
    if (r.url.startsWith("/api/search")) return r.url.includes("q=nothing") ? { status: 404, json: { error: "no match" } } : { json: { kind: "block", key: "5" } };
    return { json: { url: r.url } };
  });
  try {
    const ex = new Explorer({ url: m.url + "/" });
    assert.deepEqual(await ex.blocks({ before: 10, limit: 5 }), { url: "/api/blocks?before=10&limit=5" } as unknown);
    assert.deepEqual(await ex.stats(), { url: "/api/stats" } as unknown);
    assert.deepEqual(await ex.block(3), { url: "/api/block/3" } as unknown);
    assert.equal(await ex.tx("aa".repeat(48)), null);
    await assert.rejects(ex.address("bad"), (e: unknown) => e instanceof HttpError && e.status === 400 && e.message.includes("another network"));
    assert.equal(await ex.search("nothing"), null);
    assert.deepEqual(await ex.search("5"), { kind: "block", key: "5" });
    assert.equal(m.seen.every((s) => s.method === "GET"), true);
  } finally {
    await m.close();
  }
});

test("client bridge", async () => {
  let polls = 0;
  const batch = (status: string) => ({ id: "batch_1", object: "batch", status, output_file_id: status === "completed" ? "file_out" : null, error_file_id: null });
  const m = await mock((r) => {
    if (r.headers.authorization !== "Bearer bx-key") return { status: 401, json: { error: { message: "invalid api key", type: "invalid_request_error", param: null, code: null } } };
    if (r.method === "POST" && r.url === "/v1/files") return { json: { id: "file_in", object: "file", ctype: r.headers["content-type"], body: r.body } };
    if (r.url === "/v1/batches" && r.method === "POST") return { json: { ...batch("validating"), req: r.json } };
    if (r.url === "/v1/batches/batch_1") return { json: batch(++polls < 3 ? "in_progress" : "completed") };
    if (r.url === "/v1/batches/batch_1/cancel") return { json: batch("cancelling") };
    if (r.url === "/v1/files/file_out/content") return { raw: '{"custom_id":"a"}\n' };
    if (r.url === "/v1/files/nope/content") return { status: 404, json: { error: { message: "no such file", type: "invalid_request_error", param: null, code: null } } };
    return { status: 404, json: { error: { message: `no such route ${r.url}`, type: "x", param: null, code: null } } };
  });
  try {
    const c = new BatchClient({ url: m.url, apiKey: "bx-key" });
    const f = (await c.uploadFile('{"custom_id":"a"}\n')) as unknown as { ctype: string; body: string };
    assert.match(f.ctype, /^multipart\/form-data; boundary=/);
    assert.match(f.body, /name="purpose"\r\n\r\nbatch/);
    assert.match(f.body, /filename="batch.jsonl"/);
    const b = (await c.createBatch({ inputFileId: "file_in", maxPrice: 150_000_000n, metadata: { tag: "x" } })) as unknown as { req: unknown };
    assert.deepEqual(b.req, { input_file_id: "file_in", endpoint: "/v1/chat/completions", completion_window: "24h", metadata: { tag: "x", max_price: "1.5" } });
    const posts = () => m.seen.filter((s) => s.method === "POST" && s.url === "/v1/batches");
    assert.equal(posts()[0]!.headers["idempotency-key"], undefined);
    await c.createBatch({ inputFileId: "file_in", idempotencyKey: "order-42/retry-safe" });
    assert.equal(posts()[1]!.headers["idempotency-key"], "order-42/retry-safe");
    assert.equal(posts()[1]!.headers.authorization, "Bearer bx-key");
    const done = await c.waitBatch("batch_1", { intervalMs: 1 });
    assert.equal(done.status, "completed");
    assert.equal(polls, 3);
    assert.deepEqual(await c.results(done), { output: '{"custom_id":"a"}\n', errors: null });
    assert.equal((await c.cancelBatch("batch_1")).status, "cancelling");
    await assert.rejects(c.fileContent("nope"), (e: unknown) => e instanceof HttpError && e.status === 404 && e.message.includes("no such file"));
    await assert.rejects(new BatchClient({ url: m.url, apiKey: "wrong" }).billing(), (e: unknown) => e instanceof HttpError && e.status === 401);
  } finally {
    await m.close();
  }
});

test("fetchAccount decodes with the registered IDL", async () => {
  const idlText = JSON.parse(readFileSync(new URL("idl.json", new URL("../../../bombyx/chain/vectors/", import.meta.url)), "utf8")).idl as string;
  const prog = "11".repeat(32);
  const meta = programMetaId(prog);
  const holder = "41" + "05".repeat(32) + "06".repeat(32) + "5802000000000000";
  const m = await mock((r) => {
    const req = r.json as { id: number; params: [string] };
    const id = req.params[0];
    const result = id === meta
      ? { id, owner: loaderId(), balance: "0", executable: false, data_hex: "00" + "00".repeat(32) + Buffer.from(idlText).toString("hex") }
      : id === "22".repeat(32) ? { id, owner: prog, balance: "1", executable: false, data_hex: holder } : null;
    return { json: { jsonrpc: "2.0", id: req.id, result } };
  });
  try {
    const rpc = new NodeRpc({ url: m.url + "/" });
    const a = await rpc.fetchAccount("22".repeat(32));
    assert.deepEqual(a?.state, { name: "TokenAccount", fields: [["mint", "05".repeat(32)], ["owner", "06".repeat(32)], ["amount", "600"]] });
    assert.equal(await rpc.fetchAccount("33".repeat(32)), null);
    assert.equal((await rpc.programIdl("44".repeat(32))), null);
  } finally {
    await m.close();
  }
});

test("extractArticleLine", () => {
  assert.equal(extractArticleLine({ customId: "p1", model: "webx-1", html: "<p>é</p>", url: "https://x.example/a", escalate: false }), '{"custom_id":"p1","method":"POST","url":"/v1/bombyx/tools/extract-article","body":{"model":"webx-1","html":"<p>é</p>","url":"https://x.example/a","escalate":false}}');
  assert.deepEqual(JSON.parse(extractArticleLine({ customId: "p2", model: "webx-1", html: "<p>x</p>" })).body, { model: "webx-1", html: "<p>x</p>" });
  assert.equal(JSON.parse(extractArticleLine({ customId: "p", model: "m", html: "h", url: "é".repeat(2048) })).url, EXTRACT_ARTICLE_ENDPOINT);
  for (const bad of [{ customId: "", model: "webx-1", html: "<p>x</p>" }, { customId: "p", model: "webx-1", html: "" }, { customId: "p", model: "webx-1", html: "h", url: "" }, { customId: "p", model: "webx-1", html: "h", url: "😀".repeat(2049) }])
    assert.throws(() => extractArticleLine(bad), BombyxError);
});

test("BatchClient chatCompletion JSON and SSE stream", async () => {
  const m = await mock((r) => {
    assert.equal(r.headers.authorization, "Bearer bx-scoped");
    assert.equal(r.url, "/v1/chat/completions");
    const req = r.json as { stream?: boolean; model?: string; bombyx?: Record<string, unknown> };
    if (req.model === "forbidden") return { status: 403, json: { error: { message: "key is not permitted for model forbidden" } } };
    if (req.model === "mid-err") {
      return {
        headers: { "content-type": "text/event-stream; charset=utf-8" },
        raw: 'data: {"id":"chatcmpl-e","object":"chat.completion.chunk","created":1,"model":"mid-err","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}\n\ndata: {"error":{"message":"provider timed out","type":"timeout"}}\n\ndata: [DONE]\n\n',
      };
    }
    if (!req.stream) {
      return {
        json: {
          id: "chatcmpl-1",
          object: "chat.completion",
          created: 1735450000,
          model: req.model,
          choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 },
          bombyx: { batch_id: "batch_1", order: "aa".repeat(48), seq: 1, metered_atoms: "1234" },
        },
      };
    }
    const sse = [
      ": keepalive\n\n",
      'data: {"id":"chatcmpl-2","object":"chat.completion.chunk","created":1735450001,"model":"qwen3.5-2b","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}\n\n',
      'data: {"id":"chatcmpl-2","object":"chat.completion.chunk","created":1735450001,"model":"qwen3.5-2b","choices":[{"index":0,"delta":{"content":"你"},"finish_reason":null}]}\n\n',
      'data: {"id":"chatcmpl-2","object":"chat.completion.chunk","created":1735450001,"model":"qwen3.5-2b","choices":[{"index":0,"delta":{"content":"好"},"finish_reason":null}]}\n\n',
      `data: {"id":"chatcmpl-2","object":"chat.completion.chunk","created":1735450001,"model":"qwen3.5-2b","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":2,"total_tokens":5},"bombyx":{"batch_id":"batch_2","order":"${"bb".repeat(48)}","seq":2,"metered_atoms":"500"}}\n\n`,
      "data: [DONE]\n\n",
    ].join("");
    return { headers: { "content-type": "text/event-stream; charset=utf-8" }, raw: sse };
  });
  try {
    const c = new BatchClient({ url: m.url, apiKey: "bx-scoped" });
    const res = await c.chatCompletion({
      model: "qwen3.5-2b",
      messages: [{ role: "user", content: "hi" }],
      maxTokens: 64,
      temperature: 0,
      bombyx: { plainShares: "forbid", maxPrice: 5_000_000n, timeoutSecs: 30 },
    });
    assert.equal(res.choices[0]!.message.content, "ok");
    assert.equal(res.bombyx?.metered_atoms, "1234");
    assert.deepEqual(m.seen[0]!.json, {
      model: "qwen3.5-2b",
      messages: [{ role: "user", content: "hi" }],
      stream: false,
      max_tokens: 64,
      temperature: 0,
      bombyx: { plain_shares: "forbid", max_price: "0.05", timeout_secs: 30 },
    });
    const deltas: string[] = [];
    let finish: string | null = null;
    let metered: string | undefined;
    for await (const chunk of c.chatCompletionStream({ model: "qwen3.5-2b", messages: [{ role: "user", content: "hi" }] })) {
      if (chunk.choices[0]?.delta.content) deltas.push(chunk.choices[0].delta.content);
      if (chunk.choices[0]?.finish_reason) finish = chunk.choices[0].finish_reason;
      if (chunk.bombyx) metered = chunk.bombyx.metered_atoms;
    }
    assert.equal(deltas.join(""), "你好");
    assert.equal(finish, "stop");
    assert.equal(metered, "500");
    await assert.rejects(
      async () => { for await (const _ of c.chatCompletionStream({ model: "forbidden", messages: [{ role: "user", content: "x" }] })) {} },
      (e: unknown) => e instanceof HttpError && e.status === 403 && e.message.includes("forbidden"),
    );
    await assert.rejects(
      async () => { for await (const _ of c.chatCompletionStream({ model: "mid-err", messages: [{ role: "user", content: "x" }] })) {} },
      (e: unknown) => e instanceof HttpError && e.status === 502 && e.message.includes("timed out"),
    );
  } finally {
    await m.close();
  }
});

test("BatchClient embeddings and rerank helpers & online endpoints", async () => {
  assert.equal(
    embeddingLine({ customId: "e1", model: "bmx-embed-1", input: ["a", "b"], encodingFormat: "int8" }),
    '{"custom_id":"e1","method":"POST","url":"/v1/embeddings","body":{"model":"bmx-embed-1","input":["a","b"],"encoding_format":"int8"}}',
  );
  assert.equal(
    rerankLine({ customId: "r1", model: "bmx-rerank-1", query: "q", documents: ["d1", "d2"], topN: 1 }),
    '{"custom_id":"r1","method":"POST","url":"/v1/rerank","body":{"model":"bmx-rerank-1","query":"q","documents":["d1","d2"],"top_n":1}}',
  );
  assert.throws(() => embeddingLine({ customId: "e", model: "m", input: [] }), BombyxError);
  assert.throws(() => rerankLine({ customId: "r", model: "m", query: "q", documents: ["d"], topN: 2 }), BombyxError);

  const m = await mock((r) => {
    if (r.url === EMBEDDING_ENDPOINT) {
      return { json: { object: "list", model: "bmx-embed-1", data: [{ object: "embedding", index: 0, embedding: [0.6, 0.8] }], bombyx: { batch_id: "b1", order: "aa".repeat(48), seq: 1, metered_atoms: "15" } } };
    }
    if (r.url === RERANK_ENDPOINT) {
      return { json: { object: "list", model: "bmx-rerank-1", results: [{ index: 1, relevance_score: 0.9 }], bombyx: { batch_id: "b2", order: "aa".repeat(48), seq: 2, metered_atoms: "44" } } };
    }
    return { status: 404, json: { error: { message: "nope" } } };
  });
  try {
    const c = new BatchClient({ url: m.url, apiKey: "bx-key" });
    const er = await c.embeddings({ model: "bmx-embed-1", input: "hi", bombyx: { plainShares: "forbid", maxPrice: 1_000_000n } });
    assert.deepEqual(er.data[0]!.embedding, [0.6, 0.8]);
    assert.deepEqual(m.seen[0]!.json, { model: "bmx-embed-1", input: "hi", bombyx: { plain_shares: "forbid", max_price: "0.01" } });
    const rr = await c.rerank({ model: "bmx-rerank-1", query: "q", documents: ["a", "b"], topN: 1 });
    assert.equal(rr.results[0]!.index, 1);
    assert.deepEqual(m.seen[1]!.json, { model: "bmx-rerank-1", query: "q", documents: ["a", "b"], top_n: 1 });
  } finally {
    await m.close();
  }
});
