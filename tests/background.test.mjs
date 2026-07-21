import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const source = await readFile(new URL("../background.js", import.meta.url), "utf8");
let fetchHandler = async () => { throw new Error("fetch mock missing"); };
const context = vm.createContext({
  URL,
  URLSearchParams,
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
