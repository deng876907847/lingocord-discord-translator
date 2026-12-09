(function () {
  "use strict";

  const state = {
    settings: null,
    seen: new WeakMap(),
    pending: new Map(),
    flushingGeneration: null,
    generation: 0,
    timer: 0,
    booted: false
  };

  const MESSAGE_SELECTORS = [
    '[id^="message-content-"]',
    '[class*="messageContent"]',
    '[data-list-item-id^="chat-messages"] [class*="markup"]'
  ].join(",");

  const POST_TITLE_SELECTORS = [
    'a[href*="/threads/"] [class*="postTitle"]',
    'a[href*="/threads/"] [class*="title"]',
    '[class*="postTitleText"]',
    '[data-list-item-id^="forum-channel-list"] h3',
    '[class*="forumPost"] h3',
    'a[href*="/threads/"] h3',
    '[role="listitem"] a[href*="/threads/"] [role="heading"]'
  ].join(",");

  const NAV_SELECTORS = [
    '[data-list-item-id^="channels___"]',
    '[data-list-item-id^="guildsnav___"]',
    'nav a[aria-label]',
    '[role="treeitem"][aria-label]'
  ].join(",");

  const REPLY_PREVIEW_SELECTORS = [
    '[class*="repliedMessage"]',
    '[class*="replyReference"]',
    '[class*="referencedMessage"]',
    '[class*="messageReference"]'
  ].join(",");

  init();

  async function init() {
    document.querySelectorAll(".lingocord-translation").forEach((node) => node.remove());
    state.settings = await send({ type: "GET_SETTINGS" });
    applySettings();
    const observer = new MutationObserver(scheduleScan);
    observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["aria-label", "class"] });
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "sync") return;
      for (const [key, change] of Object.entries(changes)) state.settings[key] = change.newValue;
      applySettings();
      scan();
    });
    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
      if (message?.type !== "REFRESH_TRANSLATIONS") return false;
      refreshTranslations().then(() => sendResponse({ ok: true })).catch((error) => {
        sendResponse({ ok: false, error: error?.message || "refresh_failed" });
      });
      return true;
    });
    scan();
  }

  async function refreshTranslations() {
    state.generation += 1;
    clearTimeout(state.timer);
    state.pending.clear();
    state.flushingGeneration = null;
    state.seen = new WeakMap();
    document.querySelectorAll(".lingocord-translation, .lingocord-nav-translation, .lingocord-reply-translation").forEach((node) => node.remove());
    document.querySelectorAll(".lingocord-has-reply-translation").forEach((node) => node.classList.remove("lingocord-has-reply-translation"));
    await send({ type: "CLEAR_TRANSLATION_CACHE" });
    scan();
  }

  function scheduleScan() {
    clearTimeout(state.timer);
    state.timer = setTimeout(scan, 180);
  }

  function scan() {
    if (!state.settings?.enabled) return;
    document.querySelectorAll(MESSAGE_SELECTORS).forEach(queueMessage);
    document.querySelectorAll(REPLY_PREVIEW_SELECTORS).forEach(queueReplyPreview);
    document.querySelectorAll(POST_TITLE_SELECTORS).forEach(queuePostTitle);
    if (state.settings.translateNav) document.querySelectorAll(NAV_SELECTORS).forEach(queueNav);
    flushQueue();
  }

  function queueMessage(element) {
    if (!(element instanceof HTMLElement) || element.closest(".lingocord-translation")) return;
    if (isPostTitle(element)) return;
    if (isReplyPreview(element)) {
      removeTranslationFor(element, false);
      return;
    }
    if (state.settings.forumTitleOnly && isForumCardContent(element)) {
      removeTranslationFor(element);
      return;
    }
    const text = getOriginalText(element);
    if (!text || text.length < 2 || isLikelyCode(getTranslatableText(element))) {
      removeTranslationFor(element);
      return;
    }
    let record = state.seen.get(element);
    if (!record || record.text !== text || record.target !== state.settings.targetLanguage || record.engine !== state.settings.engine) {
      record = { text, target: state.settings.targetLanguage, engine: state.settings.engine, translation: null };
      state.seen.set(element, record);
      const id = element.dataset.lingocordId || assignId(element);
      const translation = getOrCreateTranslation(element, false);
      translation.dataset.text = text;
      translation.classList.add("is-loading");
      translation.innerHTML = '<span class="lingocord-label">译文</span>翻译中…';
      const signature = makeSignature(text);
      state.pending.set(`${id}:message`, { id, text, element, kind: "message", signature });
    }
  }

  function queueReplyPreview(container) {
    if (!(container instanceof HTMLElement)) return;
    if (container.parentElement?.closest(REPLY_PREVIEW_SELECTORS)) return;
    const textElement = container.querySelector(MESSAGE_SELECTORS) || container;
    const text = getOriginalText(textElement);
    if (!text || text.length < 2 || text.length > 500 || isLikelyCode(getTranslatableText(textElement))) return;
    let record = state.seen.get(container);
    if (!record || record.replyText !== text || record.target !== state.settings.targetLanguage || record.engine !== state.settings.engine) {
      record = { replyText: text, target: state.settings.targetLanguage, engine: state.settings.engine };
      state.seen.set(container, record);
      const id = container.dataset.lingocordId || assignId(container);
      const translation = getOrCreateReplyTranslation(container);
      translation.classList.add("is-loading");
      translation.textContent = "引用译文：翻译中…";
      const signature = makeSignature(text);
      state.pending.set(`${id}:reply`, { id, text, element: container, kind: "reply", signature });
    }
  }

  function queueNav(element) {
    if (!(element instanceof HTMLElement) || element.closest(".lingocord-nav-translation")) return;
    const text = getNavText(element);
    if (!text || text.length < 2 || text.length > 80 || isLikelyCode(text) || /^(#|@|\d)/.test(text)) return;
    let record = state.seen.get(element);
    if (!record || record.navText !== text || record.target !== state.settings.targetLanguage || record.engine !== state.settings.engine) {
      record = { navText: text, target: state.settings.targetLanguage, engine: state.settings.engine };
      state.seen.set(element, record);
      const id = element.dataset.lingocordId || assignId(element);
      const translation = getOrCreateTranslation(element, true);
      translation.textContent = "翻译中…";
      translation.classList.add("is-loading");
      const signature = makeSignature(text);
      state.pending.set(`${id}:nav`, { id, text, element, kind: "nav", signature });
    }
  }

  function queuePostTitle(element) {
    if (!(element instanceof HTMLElement) || element.closest(".lingocord-translation")) return;
    if (element.querySelector(POST_TITLE_SELECTORS)) return;
    const text = getOriginalText(element);
    if (!text || text.length < 2 || text.length > 240 || isLikelyCode(getTranslatableText(element))) return;
    let record = state.seen.get(element);
    if (!record || record.text !== text || record.target !== state.settings.targetLanguage || record.engine !== state.settings.engine) {
      record = { text, target: state.settings.targetLanguage, engine: state.settings.engine };
      state.seen.set(element, record);
      const id = element.dataset.lingocordId || assignId(element);
      const translation = getOrCreateTranslation(element, false);
      translation.dataset.kind = "post-title";
      translation.dataset.text = text;
      translation.classList.add("is-loading");
      translation.innerHTML = '<span class="lingocord-label">标题译文</span>翻译中…';
      const signature = makeSignature(text);
      state.pending.set(`${id}:post-title`, { id, text, element, kind: "post-title", signature });
    }
  }

  function isForumCardContent(element) {
    return Boolean(element.closest('a[href*="/threads/"], [data-list-item-id*="forum"], [class*="forumPost"], [class*="postContainer"]'));
  }

  function isReplyPreview(element) {
    return Boolean(element.closest('[class*="repliedMessage"], [class*="replyReference"], [class*="referencedMessage"], [class*="messageReference"]'));
  }

  function isPostTitle(element) {
    return element.matches(POST_TITLE_SELECTORS) || Boolean(element.closest(POST_TITLE_SELECTORS));
  }

  function removeTranslationFor(element, clearSeen = true) {
    const ownerId = element.dataset.lingocordId;
    if (!ownerId) return;
    element.parentElement?.querySelector(`:scope > .lingocord-translation[data-lingocord-owner="${ownerId}"]`)?.remove();
    if (clearSeen) state.seen.delete(element);
  }

  function flushQueue() {
    if (state.flushingGeneration === state.generation || !state.pending.size) return;
    state.flushingGeneration = state.generation;
    const entries = [...state.pending.entries()].slice(0, 4);
    entries.forEach(([key]) => state.pending.delete(key));
    const items = entries.map(([, item]) => item);
    const generation = state.generation;
    const partsByItem = items.map((item) => item.kind === "nav"
      ? [{ text: item.text, code: false }]
      : getTranslationParts(item.kind === "reply" ? item.element.querySelector(MESSAGE_SELECTORS) || item.element : item.element));
    const payloadItems = items.flatMap((item, index) => partsByItem[index].flatMap((part, partIndex) =>
      !part.code && part.text.trim() ? [{ id: `${item.id}:${partIndex}`, text: part.text.trim() }] : []));
    sendWithTimeout({ type: "TRANSLATE_BATCH", items: payloadItems, settings: state.settings }).then(({ results = {} } = {}) => {
      items.forEach((item, index) => {
        if (generation !== state.generation) return;
        const parts = partsByItem[index];
        const failed = parts.some((part, partIndex) => !part.code && part.text.trim() && !String(results[`${item.id}:${partIndex}`] || "").trim());
        const translatedParts = failed ? [] : parts.map((part, partIndex) => {
          if (part.code || !part.text.trim()) return part;
          const [, leading, , trailing] = part.text.match(/^(\s*)([\s\S]*?)(\s*)$/);
          return { ...part, text: leading + String(results[`${item.id}:${partIndex}`]).trim() + trailing };
        });
        const result = translatedParts.map((part) => part.text).join("");
        const translatedHtml = translatedParts.map((part) => {
          const escaped = escapeHtml(part.text);
          if (!part.code) return escaped;
          return part.block ? `<pre class="lingocord-code"><code>${escaped}</code></pre>` : `<code class="lingocord-code">${escaped}</code>`;
        }).join("");
        const currentText = item.kind === "nav"
          ? getNavText(item.element)
          : item.kind === "reply"
            ? getReplyText(item.element)
            : getOriginalText(item.element);
        if (item.kind === "message" && state.settings.forumTitleOnly && isForumCardContent(item.element)) {
          removeTranslationFor(item.element);
          return;
        }
        if (!item.element.isConnected || item.signature !== makeSignature(item.text) || currentText !== item.text) return;
        const target = item.kind === "reply"
          ? getOrCreateReplyTranslation(item.element)
          : getOrCreateTranslation(item.element, item.kind === "nav");
        if (!result) {
          target.classList.remove("is-loading");
          target.classList.add("is-error");
          target.textContent = item.kind === "nav" ? "翻译失败" : item.kind === "reply" ? "引用译文：翻译失败" : "翻译失败 · 请检查引擎设置";
          return;
        }
        target.classList.remove("is-loading", "is-error");
        if (item.kind === "nav") target.textContent = result;
        else if (item.kind === "reply") target.innerHTML = `引用译文：${translatedHtml}`;
        else {
          const label = item.kind === "post-title" ? "标题译文" : "译文";
          target.innerHTML = `<span class="lingocord-label">${label} · ${escapeHtml(engineLabel(state.settings.engine))}</span>${translatedHtml}`;
        }
      });
    }).catch(() => {
      if (generation !== state.generation) return;
      items.forEach((item) => {
        if (!item.element.isConnected) return;
        const target = item.kind === "reply" ? getOrCreateReplyTranslation(item.element) : getOrCreateTranslation(item.element, item.kind === "nav");
        target?.classList.remove("is-loading");
        target?.classList.add("is-error");
        if (item.kind === "reply") target.textContent = "引用译文：请求超时";
        else if (item.kind === "nav") target.textContent = "翻译失败";
        else target.textContent = "翻译请求超时，请稍后重试";
      });
    }).finally(() => {
      if (state.flushingGeneration === generation) state.flushingGeneration = null;
      if (state.pending.size) setTimeout(flushQueue, 200);
    });
  }

  function getOriginalText(element) {
    const parts = getTranslationParts(element);
    if (!parts.some((part) => !part.code && part.text.trim())) return "";
    return parts.map((part) => part.text).join("").trim();
  }

  function getTranslatableText(element) {
    return getTranslationParts(element).filter((part) => !part.code).map((part) => part.text).join(" ").trim();
  }

  function getTranslationParts(element) {
    if (element.closest("pre, code")) return [];
    const parts = [];
    function appendText(text) {
      const previous = parts[parts.length - 1];
      if (previous && !previous.code) previous.text += text;
      else parts.push({ text, code: false });
    }
    function visit(node) {
      if (node.nodeType === Node.TEXT_NODE) {
        appendText(node.textContent || "");
        return;
      }
      if (!(node instanceof HTMLElement)) return;
      if (node.matches(".lingocord-translation, .lingocord-nav-translation, .lingocord-reply-translation, [aria-hidden='true'], [role='tooltip'], [class*='edited'], [class*='timestamp'], time, img, video, button")) return;
      if (node.matches("br")) {
        appendText(" ");
        return;
      }
      if (node.matches("pre, code")) {
        parts.push({ text: node.textContent || "", code: true, block: node.matches("pre") });
        return;
      }
      node.childNodes.forEach(visit);
    }
    visit(element);
    parts.forEach((part) => { if (!part.code) part.text = part.text.replace(/\s+/g, " "); });
    return parts;
  }

  function getReplyText(container) {
    return getOriginalText(container.querySelector(MESSAGE_SELECTORS) || container);
  }

  function getOrCreateReplyTranslation(container) {
    let target = container.querySelector(":scope > .lingocord-reply-translation");
    if (!target) {
      target = document.createElement("span");
      target.className = "lingocord-reply-translation";
      container.appendChild(target);
    }
    container.classList.add("lingocord-has-reply-translation");
    return target;
  }

  function getOrCreateTranslation(element, nav) {
    if (nav) {
      let target = element.querySelector(":scope > .lingocord-nav-translation");
      if (!target) {
        target = document.createElement("span");
        target.className = "lingocord-nav-translation";
        element.appendChild(target);
      }
      return target;
    }

    const ownerId = element.dataset.lingocordId || assignId(element);
    let target = element.parentElement?.querySelector(`:scope > .lingocord-translation[data-lingocord-owner="${ownerId}"]`);
    if (!target) {
      target = document.createElement("div");
      target.className = "lingocord-translation";
      target.dataset.lingocordOwner = ownerId;
    }
    target.dataset.style = state.settings.backgroundStyle;
    if (target.previousElementSibling !== element) element.insertAdjacentElement("afterend", target);
    return target;
  }

  function applySettings() {
    const root = document.documentElement;
    const fonts = { system: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif', sans: 'Inter, "Helvetica Neue", Arial, sans-serif', serif: 'Georgia, "Times New Roman", serif', mono: 'ui-monospace, SFMono-Regular, Menlo, monospace' };
    root.style.setProperty("--lingocord-font", fonts[state.settings?.fontFamily] || fonts.system);
    root.style.setProperty("--lingocord-size", `${Number(state.settings?.fontSize || 14)}px`);
    root.style.setProperty("--lingocord-line", String(state.settings?.lineHeight || 1.5));
    root.style.setProperty("--lingocord-color", state.settings?.translationColor || "#d6e4ff");
    root.style.setProperty("--lingocord-bg", state.settings?.translationBackground || "#1f2a3d");
    root.classList.toggle("lingocord-disabled", !state.settings?.enabled);
    root.classList.toggle("lingocord-nav-off", !state.settings?.translateNav);
    document.body?.classList.toggle("lingocord-compact", state.settings?.displayMode === "compact");
    document.querySelectorAll(".lingocord-translation").forEach((node) => { node.dataset.style = state.settings?.backgroundStyle || "soft"; });
  }

  function visibleLabel(element) { return [...element.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE).map((node) => node.textContent).join(" "); }
  function getNavText(element) { return (element.getAttribute("aria-label") || visibleLabel(element)).trim(); }
  function assignId(element) { const id = `lc-${Math.random().toString(36).slice(2)}`; element.dataset.lingocordId = id; return id; }
  function isLikelyCode(text) { return text.startsWith("http") || (text.includes("{") && text.includes("}")) || text.includes("discord.gg/"); }
  function engineLabel(engine) { return ({ google: "Google", mymemory: "MyMemory", libre: "LibreTranslate", deepl: "DeepL" })[engine] || engine; }
  function makeSignature(text) { return [state.settings.engine, state.settings.sourceLanguage, state.settings.targetLanguage, state.settings.forumTitleOnly, text].join("|"); }
  function escapeHtml(value) { return value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" })[char]); }
  function send(message) { return chrome.runtime.sendMessage(message); }
  function sendWithTimeout(message, timeoutMs = 12000) {
    return Promise.race([
      send(message),
      new Promise((resolve, reject) => setTimeout(() => reject(new Error("runtime_timeout")), timeoutMs))
    ]);
  }
})();
