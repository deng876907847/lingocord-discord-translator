import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const source = await readFile(new URL("../background.js", import.meta.url), "utf8");
let fetchHandler = async () => { throw new Error("fetch mock missing"); };
const context = vm.createContext({
  URL,
  URLSearchParams,
  TextEncoder,
  AbortController,
  setTimeout,
  clearTimeout,
  fetch: (...args) => fetchHandler(...args),
  chrome: {
    runtime: { onInstalled: { addListener() {} }, onMessage: { addListener() {} } },
    storage: {
      sync: { async get(defaults) { return defaults; }, async set() {} },
      local: { async get(defaults) { return defaults; } }
    }
  }
});
vm.runInContext(source, context);
const translateText = vm.runInContext("translateText", context);
const translateBatch = vm.runInContext("translateBatch", context);

test("Google adapter joins translated response segments", async () => {
  fetchHandler = async (url) => {
    assert.equal(url.searchParams.get("sl"), "auto");
    assert.equal(url.searchParams.get("tl"), "zh-CN");
    return { ok: true, async json() { return [[['你好', 'Hello'], ['世界', 'world']]]; } };
  };
  const result = await translateText("Hello world", { engine: "google", sourceLanguage: "auto", targetLanguage: "zh-CN" });
  assert.equal(result, "你好世界");
});

test("DeepL adapter maps Chinese variants and sends the key in a header", async () => {
  fetchHandler = async (_url, options) => {
    assert.equal(options.headers.Authorization, "DeepL-Auth-Key local-key");
    assert.equal(options.body.get("target_lang"), "ZH-HANT");
    assert.equal(options.body.get("source_lang"), "EN");
    return { ok: true, async json() { return { translations: [{ text: "你好" }] }; } };
  };
  const result = await translateText("Hello", {
    engine: "deepl",
    sourceLanguage: "en",
    targetLanguage: "zh-TW",
    deeplKey: "local-key",
    deeplEndpoint: "https://api-free.deepl.com/v2/translate"
  });
  assert.equal(result, "你好");
});

test("Batch translation caches identical requests", async () => {
  let calls = 0;
  fetchHandler = async () => {
    calls += 1;
    return { ok: true, async json() { return [[['缓存结果']]]; } };
  };
  const settings = { engine: "google", sourceLanguage: "auto", targetLanguage: "zh-CN" };
  const first = await translateBatch([{ id: "one", text: "Cache me" }], settings);
  const second = await translateBatch([{ id: "two", text: "Cache me" }], settings);
  assert.equal(first.results.one, "缓存结果");
  assert.equal(second.results.two, "缓存结果");
  assert.equal(calls, 1);
});

test("LibreTranslate maps regional Chinese codes to zh", async () => {
  fetchHandler = async (_url, options) => {
    const body = JSON.parse(options.body);
    assert.equal(body.source, "en");
    assert.equal(body.target, "zh");
    return { ok: true, async json() { return { translatedText: "你好" }; } };
  };
  const result = await translateText("Hello", { engine: "libre", sourceLanguage: "en", targetLanguage: "zh-CN" });
  assert.equal(result, "你好");
});

test("MyMemory respects the exact UTF-8 byte boundary", async () => {
  for (const length of [500, 501]) {
    const queries = [];
    fetchHandler = async (url) => {
      const query = url.searchParams.get("q");
      queries.push(query);
      assert.ok(Buffer.byteLength(query, "utf8") <= 500);
      return { ok: true, async json() { return { responseStatus: 200, responseData: { translatedText: query } }; } };
    };
    const input = "a".repeat(length);
    const result = await translateText(input, { engine: "mymemory", sourceLanguage: "en", targetLanguage: "zh-CN" });
    assert.equal(result, input);
    assert.deepEqual(queries.map((query) => query.length), length === 500 ? [500] : [500, 1]);
  }
});

test("MyMemory preserves Unicode and paragraph boundaries", async () => {
  const input = "Hello world. ".repeat(45) + "\n\n" + "中文😀".repeat(100);
  const queries = [];
  fetchHandler = async (url) => {
    const query = url.searchParams.get("q");
    queries.push(query);
    assert.ok(Buffer.byteLength(query, "utf8") <= 500);
    assert.ok(!query.includes("\uFFFD"));
    return { ok: true, async json() { return { responseStatus: "200", responseData: { translatedText: query } }; } };
  };
  const result = await translateText(input, { engine: "mymemory", sourceLanguage: "en", targetLanguage: "zh-CN" });
  assert.equal(result, input);
  assert.ok(queries.length > 2);
  assert.equal(queries[0], "Hello world. ".repeat(38) + "Hello");
});

test("Google fallback splits long MyMemory requests in order", async () => {
  const requests = [];
  fetchHandler = async (url) => {
    requests.push(url.hostname);
    if (url.hostname === "translate.googleapis.com") throw new Error("Google unavailable");
    assert.ok(Buffer.byteLength(url.searchParams.get("q"), "utf8") <= 500);
    return { ok: true, async json() { return { responseStatus: 200, responseData: { translatedText: requests.length === 2 ? "第一段" : "第二段" } }; } };
  };
  const result = await translateText("a".repeat(500) + "b", { engine: "google", sourceLanguage: "auto", targetLanguage: "zh-CN" });
  assert.equal(result, "第一段第二段");
  assert.deepEqual(requests, ["translate.googleapis.com", "api.mymemory.translated.net", "api.mymemory.translated.net"]);
});

test("MyMemory rejects business errors quota failures and empty responses", async () => {
  for (const payload of [
    { responseStatus: 403, responseDetails: "QUERY LENGTH LIMIT EXCEEDED", responseData: { translatedText: "QUERY LENGTH LIMIT EXCEEDED" } },
    { responseStatus: 200, quotaFinished: true, responseData: { translatedText: "DAILY LIMIT REACHED" } },
    { responseStatus: 200, responseData: { translatedText: " " } },
    { responseData: { translatedText: "Invalid response" } }
  ]) {
    fetchHandler = async () => ({ ok: true, async json() { return payload; } });
    await assert.rejects(() => translateText("Hello", { engine: "mymemory", sourceLanguage: "en", targetLanguage: "zh-CN" }), /MyMemory/);
  }
});

test("MyMemory failures are not cached and can be retried", async () => {
  let calls = 0;
  fetchHandler = async () => {
    calls += 1;
    return { ok: true, async json() { return calls === 1
      ? { responseStatus: 429, responseData: { translatedText: "LIMIT EXCEEDED" } }
      : { responseStatus: 200, responseData: { translatedText: "重试成功" } }; } };
  };
  const settings = { engine: "mymemory", sourceLanguage: "en", targetLanguage: "zh-CN" };
  const first = await translateBatch([{ id: "failure", text: "Retry translation" }], settings);
  const second = await translateBatch([{ id: "retry", text: "Retry translation" }], settings);
  assert.equal(first.results.failure, "");
  assert.equal(second.results.retry, "重试成功");
  assert.equal(calls, 2);
});

test("MyMemory rejects a failed later chunk without returning partial text", async () => {
  let calls = 0;
  fetchHandler = async () => {
    calls += 1;
    return { ok: true, async json() { return calls === 1
      ? { responseStatus: 200, responseData: { translatedText: "部分译文" } }
      : { responseStatus: 403, responseData: { translatedText: "LIMIT EXCEEDED" } }; } };
  };
  await assert.rejects(() => translateText("z".repeat(501), { engine: "mymemory", sourceLanguage: "en", targetLanguage: "zh-CN" }), /MyMemory/);
  assert.equal(calls, 2);
});
