const DEFAULTS = {
  enabled: true,
  translateNav: true,
  forumTitleOnly: true,
  engine: "google",
  targetLanguage: "zh-CN",
  sourceLanguage: "auto",
  displayMode: "stacked",
  fontFamily: "system",
  fontSize: 14,
  lineHeight: 1.5,
  translationColor: "#d6e4ff",
  translationBackground: "#1f2a3d",
  backgroundStyle: "soft",
  libreEndpoint: "https://libretranslate.com/translate",
  deeplEndpoint: "https://api-free.deepl.com/v2/translate",
  myMemoryEmail: ""
};

const cache = new Map();

chrome.runtime.onInstalled.addListener(async () => {
  const current = await chrome.storage.sync.get(DEFAULTS);
  await chrome.storage.sync.set({ ...DEFAULTS, ...current });
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "CLEAR_TRANSLATION_CACHE") {
    cache.clear();
    sendResponse({ ok: true });
    return false;
  }
  if (message?.type === "TRANSLATE_BATCH") {
    translateBatch(message.items || [], message.settings || {}).then(sendResponse).catch((error) => {
      sendResponse({ error: error?.message || "translation_failed" });
    });
    return true;
  }
  if (message?.type === "GET_SETTINGS") {
    chrome.storage.sync.get(DEFAULTS).then(sendResponse);
    return true;
  }
  if (message?.type === "SET_SETTINGS") {
    chrome.storage.sync.set(message.settings || {}).then(() => sendResponse({ ok: true }));
    return true;
  }
});

async function translateBatch(items, incomingSettings) {
  const secrets = await chrome.storage.local.get({ libreKey: "", deeplKey: "" });
  const settings = { ...DEFAULTS, ...incomingSettings, ...secrets };
  const unique = [...new Map(items.filter((item) => item?.text?.trim()).map((item) => [item.id, item])).values()];
  const results = {};
  await mapWithConcurrency(unique, 4, async (item) => {
    const key = [settings.engine, settings.sourceLanguage, settings.targetLanguage, item.text].join("|");
    if (cache.has(key)) {
      results[item.id] = cache.get(key);
      return;
    }
    try {
      const translated = await translateText(item.text, settings);
      cache.set(key, translated);
      if (cache.size > 500) cache.delete(cache.keys().next().value);
      results[item.id] = translated;
    } catch (error) {
      results[item.id] = "";
    }
  });
  return { results };
}

async function mapWithConcurrency(items, limit, task) {
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const item = items[cursor++];
      await task(item);
    }
  });
  await Promise.all(workers);
}

async function translateText(text, settings) {
  if (settings.sourceLanguage !== "auto" && settings.sourceLanguage === settings.targetLanguage) return text;
  switch (settings.engine) {
    case "mymemory": return translateMyMemory(text, settings);
    case "libre": return translateLibre(text, settings);
    case "deepl": return translateDeepL(text, settings);
    case "google":
    default:
      try {
        return await translateGoogle(text, settings);
      } catch (error) {
        return translateMyMemory(text, settings);
      }
  }
}

async function translateGoogle(text, settings) {
  const source = settings.sourceLanguage === "auto" ? "auto" : settings.sourceLanguage;
  const url = new URL("https://translate.googleapis.com/translate_a/single");
  url.search = new URLSearchParams({ client: "gtx", sl: source, tl: settings.targetLanguage, dt: "t", q: text });
  const response = await fetchWithTimeout(url);
  if (!response.ok) throw new Error(`Google ${response.status}`);
  const payload = await response.json();
  return (payload?.[0] || []).map((part) => part?.[0] || "").join("").trim();
}

async function translateMyMemory(text, settings) {
  const translations = [];
  for (const chunk of splitMyMemoryText(text)) {
    const [, leading, query, trailing] = chunk.match(/^(\s*)([\s\S]*?)(\s*)$/);
    if (!query) {
      translations.push(chunk);
      continue;
    }
    const translated = await translateMyMemoryChunk(query, settings);
    translations.push(leading + translated + trailing);
  }
  return translations.join("");
}

function splitMyMemoryText(text) {
  const encoder = new TextEncoder();
  const chunks = [];
  let start = 0;
  while (start < text.length) {
    let end = start;
    let bytes = 0;
    for (const character of text.slice(start)) {
      const size = encoder.encode(character).length;
      if (bytes + size > 500) break;
      bytes += size;
      end += character.length;
    }
    if (end < text.length) {
      const boundary = text.slice(start, end).match(/^[\s\S]*\s/);
      if (boundary) end = start + boundary[0].length;
    }
    chunks.push(text.slice(start, end));
    start = end;
  }
  return chunks;
}

async function translateMyMemoryChunk(text, settings) {
  const langpair = `${settings.sourceLanguage === "auto" ? "autodetect" : settings.sourceLanguage}|${settings.targetLanguage}`;
  const url = new URL("https://api.mymemory.translated.net/get");
  url.searchParams.set("q", text);
  url.searchParams.set("langpair", langpair);
  if (settings.myMemoryEmail) url.searchParams.set("de", settings.myMemoryEmail);
  const response = await fetchWithTimeout(url);
  if (!response.ok) throw new Error(`MyMemory ${response.status}`);
  const payload = await response.json();
  if (Number(payload?.responseStatus) !== 200 || payload?.quotaFinished === true) {
    throw new Error(`MyMemory ${payload?.responseDetails || payload?.responseStatus || "invalid response"}`);
  }
  const translated = payload?.responseData?.translatedText;
  if (typeof translated !== "string" || !translated.trim()) throw new Error("MyMemory empty translation");
  return translated.trim();
}

async function translateLibre(text, settings) {
  const response = await fetchWithTimeout(settings.libreEndpoint || "https://libretranslate.com/translate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ q: text, source: settings.sourceLanguage === "auto" ? "auto" : libreLanguage(settings.sourceLanguage), target: libreLanguage(settings.targetLanguage), format: "text", api_key: settings.libreKey || undefined })
  });
  if (!response.ok) throw new Error(`LibreTranslate ${response.status}`);
  const payload = await response.json();
  return String(payload?.translatedText || "").trim();
}

async function translateDeepL(text, settings) {
  if (!settings.deeplKey) throw new Error("DeepL API key is missing");
  const response = await fetchWithTimeout(settings.deeplEndpoint || "https://api-free.deepl.com/v2/translate", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: `DeepL-Auth-Key ${settings.deeplKey}` },
    body: new URLSearchParams({ text, target_lang: deepLLanguage(settings.targetLanguage, true), ...(settings.sourceLanguage !== "auto" ? { source_lang: deepLLanguage(settings.sourceLanguage, false) } : {}) })
  });
  if (!response.ok) throw new Error(`DeepL ${response.status}`);
  const payload = await response.json();
  return String(payload?.translations?.[0]?.text || "").trim();
}

function deepLLanguage(language, target) {
  const normalized = String(language).toLowerCase();
  if (normalized === "zh-cn") return target ? "ZH-HANS" : "ZH";
  if (normalized === "zh-tw") return target ? "ZH-HANT" : "ZH";
  return normalized.split("-")[0].toUpperCase();
}

function libreLanguage(language) {
  const normalized = String(language).toLowerCase();
  if (normalized === "zh-cn" || normalized === "zh-tw") return "zh";
  return normalized.split("-")[0];
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}
