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
  libreKey: "",
  deeplKey: "",
  deeplEndpoint: "https://api-free.deepl.com/v2/translate"
};

const storage = globalThis.chrome?.storage?.sync || {
  async get() { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem("lingocord-settings") || "{}") }; },
  async set(value) { localStorage.setItem("lingocord-settings", JSON.stringify({ ...(await this.get()), ...value })); }
};
const secretStorage = globalThis.chrome?.storage?.local || storage;

let settings = { ...DEFAULTS };
let saveTimer;

document.addEventListener("DOMContentLoaded", init);

async function init() {
  settings = { ...DEFAULTS, ...(await storage.get(DEFAULTS)), ...(await secretStorage.get({ libreKey: "", deeplKey: "" })) };
  fillForm();
  document.querySelectorAll("input, select").forEach((control) => control.addEventListener("input", handleInput));
  document.getElementById("refreshButton").addEventListener("click", refreshCurrentPage);
  document.getElementById("resetButton").addEventListener("click", resetSettings);
  render();
}

async function refreshCurrentPage() {
  const button = document.getElementById("refreshButton");
  const status = document.getElementById("saveState");
  button.disabled = true;
  status.textContent = "刷新中";
  status.classList.add("saving");
  try {
    if (!globalThis.chrome?.tabs) throw new Error("tabs_unavailable");
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) throw new Error("discord_tab_missing");
    const response = await Promise.race([
      chrome.tabs.sendMessage(tab.id, { type: "REFRESH_TRANSLATIONS" }),
      new Promise((resolve, reject) => setTimeout(() => reject(new Error("refresh_timeout")), 5000))
    ]);
    if (!response?.ok) throw new Error(response?.error || "refresh_failed");
    status.textContent = "已重新翻译";
  } catch (error) {
    status.textContent = "请打开 Discord";
  } finally {
    status.classList.remove("saving");
    button.disabled = false;
    setTimeout(() => { status.textContent = "已保存"; }, 1800);
  }
}

function fillForm() {
  for (const [key, value] of Object.entries(settings)) {
    const element = document.getElementById(key);
    if (!element) continue;
    if (element.type === "checkbox") element.checked = Boolean(value);
    else element.value = value;
  }
  setRadio("displayMode", settings.displayMode);
  setRadio("backgroundStyle", settings.backgroundStyle);
}

function handleInput(event) {
  const input = event.target;
  if (input.type === "radio") settings[input.name] = input.value;
  else if (input.type === "checkbox") settings[input.id] = input.checked;
  else if (input.type === "range") settings[input.id] = Number(input.value);
  else settings[input.id] = input.value;

  if (input.id === "apiKey") {
    if (settings.engine === "libre") settings.libreKey = input.value;
    if (settings.engine === "deepl") settings.deeplKey = input.value;
    delete settings.apiKey;
  }
  if (input.id === "engine") loadEngineFields();
  render();
  queueSave();
}

function render() {
  document.body.classList.toggle("is-disabled", !settings.enabled);
  document.getElementById("statusText").textContent = settings.enabled ? "实时翻译已开启" : "实时翻译已暂停";
  document.getElementById("fontSizeValue").textContent = `${settings.fontSize} px`;
  document.getElementById("lineHeightValue").textContent = Number(settings.lineHeight).toFixed(1);
  const preview = document.getElementById("stylePreview");
  const fonts = { system: 'Inter, "Segoe UI", "Microsoft YaHei", sans-serif', sans: 'Arial, "Microsoft YaHei", sans-serif', serif: 'Georgia, "Songti SC", serif', mono: 'Consolas, "Microsoft YaHei", monospace' };
  preview.style.fontFamily = fonts[settings.fontFamily];
  preview.style.fontSize = `${settings.fontSize}px`;
  preview.style.lineHeight = settings.lineHeight;
  preview.style.color = settings.translationColor;
  preview.style.background = settings.backgroundStyle === "line" ? "transparent" : settings.translationBackground;
  preview.style.borderLeftColor = settings.backgroundStyle === "highlight" ? "#f1ba61" : "#6aa8ff";
  preview.style.borderTop = settings.backgroundStyle === "line" ? "1px solid #465061" : "0";
  loadEngineFields();
}

function loadEngineFields() {
  const box = document.getElementById("engineConfig");
  const key = document.getElementById("apiKey");
  const configurable = settings.engine === "libre" || settings.engine === "deepl";
  box.hidden = !configurable;
  if (!configurable) return;
  key.value = settings.engine === "libre" ? settings.libreKey : settings.deeplKey;
}

function queueSave() {
  const saveState = document.getElementById("saveState");
  saveState.textContent = "保存中";
  saveState.classList.add("saving");
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    const { libreKey, deeplKey, ...synced } = settings;
    await Promise.all([storage.set(synced), secretStorage.set({ libreKey, deeplKey })]);
    saveState.textContent = "已保存";
    saveState.classList.remove("saving");
  }, 180);
}

async function resetSettings() {
  settings = { ...DEFAULTS };
  fillForm();
  render();
  const { libreKey, deeplKey, ...synced } = settings;
  await Promise.all([storage.set(synced), secretStorage.set({ libreKey, deeplKey })]);
}

function setRadio(name, value) {
  const input = document.querySelector(`input[name="${name}"][value="${value}"]`);
  if (input) input.checked = true;
}
