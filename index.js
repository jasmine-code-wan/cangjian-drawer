// ============================================================================
// 藏笺 · 取书窗（SillyTavern / TauriTavern 伴生扩展）
// 角色/世界书/提示词只读安全取入 · 原生 User 人设面板原地增强与藏笺双向互通
// ============================================================================

import {
  getMetaStore,
  saveMetaStore,
  toggleCollapsedSeries,
  isSeriesCollapsed,
  buildAllPersonaItems,
  selectPersonaPreservingBindings,
} from './persona-core.js';
import {
  initPersonaPanelEnhancer,
  pullSingleCangjianPersonaToTavern,
  schedulePersonaPanelRender,
} from './persona-panel.js';
import { createCleanerController } from './cleaner.js';

const STORAGE_KEY = 'cangjian_drawer_prefs_v1';
const MOBILE_BREAKPOINT = 768;

const FORMAT_OPTIONS = [
  ['raw', '原稿'],
  ['yaml_md', 'YAML+MD'],
  ['yaml', '纯 YAML'],
  ['md', 'Markdown'],
];

function isMobileViewport() {
  return window.innerWidth < MOBILE_BREAKPOINT;
}

function loadPrefs() {
  const defaults = {
    baseUrl: '',
    token: '',
    theme: 'light',
    showFab: true,
    enableCleaner: false,
    cleanerProtectFav: true,
    personaFormat: 'raw',
    wbSortModes: {}, // { [wbId]: 'custom' | 'priority' }
    fabPosDesktop: null, // { side: 'right'|'left', topRatio: 0..1 }
    fabPosMobile: null,
    winPosDesktop: null, // { left, top }
  };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return defaults;
    return {
      ...defaults,
      baseUrl: typeof parsed.baseUrl === 'string' ? parsed.baseUrl : '',
      token: typeof parsed.token === 'string' ? parsed.token : '',
      theme: parsed.theme === 'dark' ? 'dark' : 'light',
      showFab: parsed.showFab !== false,
      enableCleaner: parsed.enableCleaner === true,
      cleanerProtectFav: parsed.cleanerProtectFav !== false,
      personaFormat: FORMAT_OPTIONS.some(([k]) => k === parsed.personaFormat) ? parsed.personaFormat : 'raw',
      wbSortModes:
        parsed.wbSortModes && typeof parsed.wbSortModes === 'object' && !Array.isArray(parsed.wbSortModes)
          ? parsed.wbSortModes
          : {},
      fabPosDesktop: parsed.fabPosDesktop && typeof parsed.fabPosDesktop === 'object' ? parsed.fabPosDesktop : null,
      fabPosMobile: parsed.fabPosMobile && typeof parsed.fabPosMobile === 'object' ? parsed.fabPosMobile : null,
      winPosDesktop: parsed.winPosDesktop && typeof parsed.winPosDesktop === 'object' ? parsed.winPosDesktop : null,
    };
  } catch (_) {
    return defaults;
  }
}

const prefs = loadPrefs();

function savePrefs() {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch (_) {}
}

function normalizeBaseUrl(raw) {
  const s = String(raw || '').trim().replace(/\/+$/, '');
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) return `http://${s}`;
  return s;
}

function sanitizeFileName(name, fallback = 'cangjian-item') {
  const cleaned = String(name || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_')
    .trim();
  return cleaned || fallback;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function copyTextSafe(text) {
  const value = String(text ?? '');
  if (!value) return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch (_) {}
  const ta = document.createElement('textarea');
  ta.value = value;
  ta.setAttribute('readonly', '');
  ta.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0;pointer-events:none;';
  document.body.appendChild(ta);
  const prevRange = document.getSelection?.()?.rangeCount ? document.getSelection().getRangeAt(0) : null;
  ta.focus();
  ta.select();
  ta.setSelectionRange(0, value.length);
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch (_) {
    ok = false;
  }
  ta.remove();
  if (prevRange) {
    try {
      const sel = document.getSelection();
      sel.removeAllRanges();
      sel.addRange(prevRange);
    } catch (_) {}
  }
  return ok;
}

function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 15000);
}

// ============================================================================
// 状态容器
// ============================================================================
const state = {
  open: false,
  connOpen: false,
  tab: 'cards', // 'cards' | 'worldbooks' | 'prompts' | 'personas'
  loading: false,
  errorMsg: '',
  loadedOnce: false,

  searchByTab: { cards: '', worldbooks: '', prompts: '', personas: '' },
  favOnlyByTab: { cards: false, worldbooks: false, prompts: false, personas: false },
  tagByTab: { cards: 'all', worldbooks: 'all', prompts: 'all', personas: 'all' },

  cards: [],
  worldbooks: [],
  worldbookDetails: new Map(), // id -> detail
  prompts: [],
  personas: [],

  expandedWbIds: new Set(),
  expandedWbEntries: new Set(), // `${wbId}:${uid}`
  expandedPromptIds: new Set(),
  expandedPersonaIds: new Set(),

  busyIds: new Set(),
  fallbackCardFiles: new Map(), // cardId -> { blob, filename }
  localCharMap: new Map(), // normalizedName -> { chid, avatar, name }
  localAvatarMap: new Map(), // avatar -> { chid, avatar, name }
};

// 鉴权缩略图内存缓存（避免令牌拼入图片地址）
const thumbCache = new Map(); // thumbPath -> objectUrl
const thumbPending = new Map(); // thumbPath -> Promise<string|null>
const thumbQueue = [];
let thumbActiveCount = 0;
let thumbObserver = null;

function clearThumbCache() {
  for (const url of thumbCache.values()) {
    try {
      URL.revokeObjectURL(url);
    } catch (_) {}
  }
  thumbCache.clear();
  thumbPending.clear();
  thumbQueue.length = 0;
}

function pumpThumbQueue() {
  while (thumbActiveCount < 4 && thumbQueue.length > 0) {
    const job = thumbQueue.shift();
    thumbActiveCount += 1;
    job().finally(() => {
      thumbActiveCount -= 1;
      pumpThumbQueue();
    });
  }
}

async function downscaleCoverBlob(blob, maxWidth = 160) {
  if (typeof document === 'undefined' || !blob) return blob;
  try {
    if (typeof createImageBitmap === 'function') {
      const bmp = await createImageBitmap(blob);
      if (bmp.width <= maxWidth) {
        bmp.close?.();
        return blob;
      }
      const scale = maxWidth / bmp.width;
      const w = Math.max(1, Math.round(bmp.width * scale));
      const h = Math.max(1, Math.round(bmp.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(bmp, 0, 0, w, h);
      bmp.close?.();
      const small = await new Promise((r) => canvas.toBlob(r, 'image/webp', 0.86));
      return small || blob;
    }
  } catch (_) {}
  return blob;
}

function fetchThumbObjectUrl(cacheKey, { thumbPath = '', pngCardId = '', localAvatar = '' } = {}) {
  if (!cacheKey) return Promise.resolve(null);
  if (thumbCache.has(cacheKey)) return Promise.resolve(thumbCache.get(cacheKey));
  if (thumbPending.has(cacheKey)) return thumbPending.get(cacheKey);

  const base = normalizeBaseUrl(prefs.baseUrl);
  const token = prefs.token.trim();
  if ((!base || !token) && !localAvatar) return Promise.resolve(null);

  const p = new Promise((resolve) => {
    thumbQueue.push(async () => {
      try {
        // 1. 首选藏笺缩略图接口
        if (thumbPath && base && token) {
          try {
            const sep = thumbPath.includes('?') ? '&' : '?';
            const res = await fetch(`${base}${thumbPath}${sep}w=480`, {
              method: 'GET',
              headers: { Authorization: `Bearer ${token}` },
            });
            if (res.ok) {
              const blob = await res.blob();
              if (blob && blob.size > 0) {
                const objUrl = URL.createObjectURL(blob);
                thumbCache.set(cacheKey, objUrl);
                resolve(objUrl);
                return;
              }
            }
          } catch (_) {}
        }

        // 2. 次选：若该角色已在当前酒馆，复用酒馆现成头像缩略图（零额外带宽）
        if (localAvatar) {
          try {
            const localRes = await fetch(`/thumbnail?type=avatar&file=${encodeURIComponent(localAvatar)}`, {
              credentials: 'same-origin',
            });
            if (localRes.ok && (localRes.headers.get('content-type') || '').startsWith('image/')) {
              const blob = await localRes.blob();
              if (blob && blob.size > 0) {
                const objUrl = URL.createObjectURL(blob);
                thumbCache.set(cacheKey, objUrl);
                resolve(objUrl);
                return;
              }
            }
          } catch (_) {}
        }

        // 3. 兜底：若藏笺服务端未安装 sharp（/files/thumbs 返回 404），拉取 PNG 原卡并在前端缩略缓存
        if (pngCardId && base && token) {
          try {
            const fileRes = await fetch(`${base}/api/v1/tavern/drawer/cards/${encodeURIComponent(pngCardId)}/file`, {
              method: 'GET',
              headers: { Authorization: `Bearer ${token}` },
            });
            const ct = (fileRes.headers.get('content-type') || '').toLowerCase();
            if (fileRes.ok && ct.startsWith('image/')) {
              const rawBlob = await fileRes.blob();
              if (rawBlob && rawBlob.size > 0) {
                const smallBlob = await downscaleCoverBlob(rawBlob, 160);
                const objUrl = URL.createObjectURL(smallBlob);
                thumbCache.set(cacheKey, objUrl);
                resolve(objUrl);
                return;
              }
            }
          } catch (_) {}
        }

        resolve(null);
      } finally {
        thumbPending.delete(cacheKey);
      }
    });
    pumpThumbQueue();
  });

  thumbPending.set(cacheKey, p);
  return p;
}

// ============================================================================
// 藏笺只读请求客户端
// ============================================================================
async function drawerFetchRaw(pathname, { baseUrl, token } = {}) {
  const base = normalizeBaseUrl(baseUrl ?? prefs.baseUrl);
  const tok = String(token ?? prefs.token).trim();
  if (!base) throw new Error('请先填写藏笺连接地址');
  if (!tok) throw new Error('请先填写取书窗口令');

  let res;
  try {
    res = await fetch(`${base}${pathname}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${tok}`,
      },
    });
  } catch (_) {
    throw new Error('未能连上藏笺，请确认藏笺已启动且地址可达');
  }

  if (!res.ok) {
    let msg = '';
    try {
      const json = await res.json();
      msg = json?.error?.message || '';
    } catch (_) {}
    if (res.status === 401) throw new Error(msg || '取书窗口令无效或已被撤销');
    if (res.status === 403) throw new Error(msg || '访问被拒绝，请核对连接地址与口令');
    if (res.status === 404) throw new Error(msg || '未找到该藏品（可能已移入回收站或当前藏笺版本需更新）');
    throw new Error(msg || `藏笺返回异常（状态 ${res.status}）`);
  }
  return res;
}

async function drawerGetJson(pathname, creds) {
  const res = await drawerFetchRaw(pathname, creds);
  const body = await res.json();
  if (!body || body.ok !== true) {
    throw new Error(body?.error?.message || '读取藏笺数据未成功');
  }
  return body;
}

async function drawerPostJson(pathname, payload = {}, { baseUrl, token } = {}) {
  const base = normalizeBaseUrl(baseUrl ?? prefs.baseUrl);
  const tok = String(token ?? prefs.token).trim();
  if (!base) throw new Error('请先填写藏笺连接地址');
  if (!tok) throw new Error('请先填写取书窗口令');

  let res;
  try {
    res = await fetch(`${base}${pathname}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tok}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
  } catch (_) {
    throw new Error('未能连上藏笺，请确认藏笺已启动且地址可达');
  }

  let body = null;
  try {
    body = await res.json();
  } catch (_) {}

  if (!res.ok || !body || body.ok !== true) {
    const msg = body?.error?.message || '';
    if (res.status === 401) throw new Error(msg || '取书窗口令无效或已被撤销');
    if (res.status === 403) throw new Error(msg || '访问被拒绝，请确认口令允许同步人设');
    if (res.status === 404) {
      throw new Error(msg || '当前藏笺本体尚未开启人设收入通道，待藏笺本体升级后即可一键收入藏笺');
    }
    throw new Error(msg || `藏笺同步未成功（状态 ${res.status}）`);
  }
  return body;
}

async function fetchAllDrawerCards() {
  const all = [];
  let page = 1;
  const pageSize = 100;
  while (page <= 30) {
    const res = await drawerGetJson(`/api/v1/tavern/drawer/cards?page=${page}&pageSize=${pageSize}`);
    const batch = Array.isArray(res.data) ? res.data : [];
    all.push(...batch);
    const total = Number(res.meta?.total ?? batch.length);
    if (!batch.length || all.length >= total) break;
    page += 1;
  }
  return all;
}

// ============================================================================
// 酒馆（SillyTavern / TauriTavern）宿主桥接（只取不删、只读比对）
// ============================================================================
function getStContext() {
  try {
    return window.SillyTavern?.getContext?.() || null;
  } catch (_) {
    return null;
  }
}

async function getStRequestHeaders({ multipart = false } = {}) {
  const ctx = getStContext();
  let headers = {};
  try {
    const raw = ctx?.getRequestHeaders?.() || window.getRequestHeaders?.();
    if (raw && typeof raw === 'object') headers = { ...raw };
  } catch (_) {}

  const hasCsrf = Object.keys(headers).some((k) => k.toLowerCase() === 'x-csrf-token');
  if (!hasCsrf) {
    for (const ep of ['/csrf-token', '/api/csrf-token']) {
      try {
        const r = await fetch(ep, { credentials: 'same-origin' });
        if (r.ok) {
          const data = await r.json();
          if (data?.token) {
            headers['X-CSRF-Token'] = data.token;
            break;
          }
        }
      } catch (_) {}
    }
  }

  if (multipart) {
    for (const k of Object.keys(headers)) {
      if (k.toLowerCase() === 'content-type') delete headers[k];
    }
  }
  return headers;
}

async function syncLocalTavernCharacters({ forceReload = false } = {}) {
  const ctx = getStContext();
  if (forceReload) {
    try {
      const fn = ctx?.getCharacters || window.getCharacters;
      if (typeof fn === 'function') await fn();
    } catch (_) {}
  }

  let chars = ctx?.characters || window.characters;
  if (!Array.isArray(chars) || (!chars.length && forceReload)) {
    try {
      const headers = await getStRequestHeaders();
      if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) {
        headers['Content-Type'] = 'application/json';
      }
      const r = await fetch('/api/characters/all', {
        method: 'POST',
        credentials: 'same-origin',
        headers,
        body: '{}',
      });
      if (r.ok) {
        const list = await r.json();
        if (Array.isArray(list)) chars = list;
      }
    } catch (_) {}
  }

  state.localCharMap.clear();
  state.localAvatarMap.clear();
  if (Array.isArray(chars)) {
    chars.forEach((ch, idx) => {
      if (!ch || typeof ch !== 'object') return;
      const entry = {
        chid: idx,
        avatar: String(ch.avatar || ''),
        name: String(ch.name || ''),
      };
      if (entry.avatar) state.localAvatarMap.set(entry.avatar, entry);
      const norm = entry.name.trim().toLowerCase();
      if (norm && !state.localCharMap.has(norm)) state.localCharMap.set(norm, entry);
    });
  }
}

function findLocalTavernMatch(card) {
  if (card.remoteAvatar && state.localAvatarMap.has(card.remoteAvatar)) {
    return state.localAvatarMap.get(card.remoteAvatar);
  }
  const norm = String(card.name || '').trim().toLowerCase();
  if (norm && state.localCharMap.has(norm)) {
    return state.localCharMap.get(norm);
  }
  return null;
}

async function switchToTavernCharacter(match) {
  if (!match) return false;
  const ctx = getStContext();
  const list = ctx?.characters || window.characters;
  let chid = match.chid;
  if (Array.isArray(list)) {
    const byAvatar = match.avatar ? list.findIndex((c) => c?.avatar === match.avatar) : -1;
    if (byAvatar >= 0) chid = byAvatar;
    else {
      const byName = list.findIndex((c) => String(c?.name || '').trim().toLowerCase() === match.name.trim().toLowerCase());
      if (byName >= 0) chid = byName;
    }
  }

  const selectFn = ctx?.selectCharacterById || window.selectCharacterById;
  if (typeof selectFn === 'function' && chid >= 0) {
    await selectFn(String(chid));
    return true;
  }

  const domItem =
    (match.avatar && document.querySelector(`.character_select[file_name="${CSS.escape(match.avatar)}"]`)) ||
    document.querySelector(`.character_select[chid="${CSS.escape(String(chid))}"]`);
  if (domItem) {
    domItem.click();
    return true;
  }
  return false;
}

async function importCardFileToTavern(blob, ext, cardName) {
  const safeName = `${sanitizeFileName(cardName, 'character')}.${ext}`;
  const mime = ext === 'json' ? 'application/json' : 'image/png';
  const file = new File([blob], safeName, { type: mime });

  // 首选：调用当前酒馆原生角色导入接口
  try {
    const form = new FormData();
    form.append('file_type', ext);
    form.append('avatar', file, safeName);
    const headers = await getStRequestHeaders({ multipart: true });
    const res = await fetch('/api/characters/import', {
      method: 'POST',
      credentials: 'same-origin',
      headers,
      body: form,
    });
    if (res.ok) {
      await syncLocalTavernCharacters({ forceReload: true });
      return { ok: true, filename: safeName };
    }
  } catch (_) {}

  // 次选：若特定客户端封装了隐藏文件选择器，则派发原生文件事件
  const fileInput = document.getElementById('character_import_file');
  if (fileInput && typeof DataTransfer !== 'undefined') {
    try {
      const dt = new DataTransfer();
      dt.items.add(file);
      fileInput.files = dt.files;
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 700));
      await syncLocalTavernCharacters({ forceReload: true });
      if (state.localCharMap.has(String(cardName || '').trim().toLowerCase())) {
        return { ok: true, filename: safeName };
      }
    } catch (_) {}
  }

  return { ok: false, filename: safeName };
}

function pickSafeWorldbookImportName(rawName) {
  const baseName = sanitizeFileName(rawName, '藏笺世界书');
  const ctx = getStContext();
  const existing = new Set(
    (Array.isArray(ctx?.worldNames) ? ctx.worldNames : Array.isArray(window.world_names) ? window.world_names : []).map((x) =>
      String(x || '').trim().toLowerCase()
    )
  );
  if (!existing.has(baseName.toLowerCase())) return baseName;
  let candidate = `${baseName}（藏笺）`;
  let n = 2;
  while (existing.has(candidate.toLowerCase())) {
    candidate = `${baseName}（藏笺 ${n}）`;
    n += 1;
  }
  return candidate;
}

async function importWorldbookToTavern(wbName, exportData) {
  const targetName = pickSafeWorldbookImportName(wbName);
  const payloadObj = exportData && typeof exportData === 'object' ? { ...exportData, name: targetName } : { name: targetName, entries: {} };
  const jsonText = JSON.stringify(payloadObj, null, 2);
  const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
  const filename = `${targetName}.json`;
  const file = new File([blob], filename, { type: 'application/json' });

  try {
    const form = new FormData();
    form.append('avatar', file, filename);
    const headers = await getStRequestHeaders({ multipart: true });
    const res = await fetch('/api/worldinfo/import', {
      method: 'POST',
      credentials: 'same-origin',
      headers,
      body: form,
    });
    if (res.ok) {
      try {
        await window.updateWorldInfoList?.();
      } catch (_) {}
      return { ok: true, importedName: targetName, blob, filename };
    }
  } catch (_) {}

  const fileInput = document.getElementById('world_import_file');
  if (fileInput && typeof DataTransfer !== 'undefined') {
    try {
      const dt = new DataTransfer();
      dt.items.add(file);
      fileInput.files = dt.files;
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 500));
      try {
        await window.updateWorldInfoList?.();
      } catch (_) {}
      return { ok: true, importedName: targetName, blob, filename };
    } catch (_) {}
  }

  return { ok: false, importedName: targetName, blob, filename };
}

function fillTavernChatInput(text) {
  const content = String(text ?? '');
  if (!content) return false;
  const box =
    document.getElementById('send_textarea') ||
    document.querySelector('textarea#send_textarea, #send_form textarea');
  if (!box) return false;
  const current = String(box.value || '');
  box.value = current.trim() ? `${current.replace(/\s*$/, '')}\n${content}` : content;
  box.dispatchEvent(new Event('input', { bubbles: true }));
  box.dispatchEvent(new Event('change', { bubbles: true }));
  try {
    box.focus();
  } catch (_) {}
  return true;
}

// ============================================================================
// 界面节点构建与渲染
// ============================================================================
let rootEl = null;
let panelEl = null;
let connEl = null;
let tabsEl = null;
let searchInputEl = null;
let searchClearEl = null;
let chipsEl = null;
let fmtBarEl = null;
let bodyEl = null;
let fabEl = null;
let toastEl = null;
let toastTimer = null;
let isComposingSearch = false;
let cleanerCtrl = null;

function ensureCleanerCtrl() {
  if (cleanerCtrl) return cleanerCtrl;
  cleanerCtrl = createCleanerController({
    getPrefs: () => prefs,
    savePrefs,
    onToggleTheme: () => {
      prefs.theme = prefs.theme === 'light' ? 'dark' : 'light';
      savePrefs();
      applyThemeAttr();
    },
    onDisableCleanerAndClose: () => {
      prefs.enableCleaner = false;
      savePrefs();
      syncSettingsInputs();
      showToast('已关闭并隐藏「酒馆瘦身清理」入口');
    },
    onTavernMutated: async () => {
      await syncLocalTavernCharacters({ forceReload: true });
      if (state.open) renderBody();
    },
    getStContext,
    getStRequestHeaders,
  });
  return cleanerCtrl;
}

function showToast(msg) {
  if (!toastEl) return;
  toastEl.textContent = msg;
  toastEl.dataset.cjTheme = prefs.theme;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    if (toastEl) toastEl.hidden = true;
  }, 2400);
}

function applyThemeAttr() {
  if (rootEl) rootEl.dataset.cjTheme = prefs.theme;
  if (fabEl) fabEl.dataset.cjTheme = prefs.theme;
  if (toastEl) toastEl.dataset.cjTheme = prefs.theme;
  const themeBtn = rootEl?.querySelector('[data-cj-act="toggle-theme"]');
  if (themeBtn) themeBtn.textContent = prefs.theme === 'light' ? '夜' : '日';
  cleanerCtrl?.applyTheme();
}

function syncSettingsInputs() {
  // 同步酒馆扩展面板与窗内快捷连接栏
  const urlInputs = [document.getElementById('cj-drawer-ext-url'), document.getElementById('cj-drawer-conn-url')];
  const tokInputs = [document.getElementById('cj-drawer-ext-token'), document.getElementById('cj-drawer-conn-token')];
  const fabChecks = [document.getElementById('cj-drawer-ext-show-fab'), document.getElementById('cj-drawer-conn-fab')];
  const cleanerChecks = [
    document.getElementById('cj-drawer-ext-enable-cleaner'),
    document.getElementById('cj-drawer-conn-cleaner'),
  ];
  urlInputs.forEach((el) => {
    if (el && el.value !== prefs.baseUrl) el.value = prefs.baseUrl;
  });
  tokInputs.forEach((el) => {
    if (el && el.value !== prefs.token) el.value = prefs.token;
  });
  fabChecks.forEach((el) => {
    if (el) el.checked = prefs.showFab;
  });
  cleanerChecks.forEach((el) => {
    if (el) el.checked = Boolean(prefs.enableCleaner);
  });
  const headCleanerBtn = rootEl?.querySelector('[data-cj-act="open-cleaner"]');
  if (headCleanerBtn) headCleanerBtn.hidden = !prefs.enableCleaner;
  const connCleanerOpenBtn = document.getElementById('cj-drawer-conn-open-cleaner');
  if (connCleanerOpenBtn) connCleanerOpenBtn.hidden = !prefs.enableCleaner;
  const extCleanerOpenBtn = document.getElementById('cj-drawer-ext-open-cleaner');
  if (extCleanerOpenBtn) extCleanerOpenBtn.hidden = !prefs.enableCleaner;

  const enhanceChk = document.getElementById('cj-drawer-ext-enhance-persona');
  if (enhanceChk) {
    enhanceChk.checked = getMetaStore().ui.enhancedEnabled !== false;
  }
  updateFabVisibilityAndPosition();
}

async function refreshLibraryData({ silent = false } = {}) {
  if (!prefs.baseUrl.trim() || !prefs.token.trim()) {
    state.connOpen = true;
    state.errorMsg = '请先填写藏笺连接地址与取书窗口令';
    renderAll();
    return;
  }

  state.loading = true;
  state.errorMsg = '';
  if (!silent) renderBody();

  try {
    const [cards, wbRes, prmRes, perRes] = await Promise.all([
      fetchAllDrawerCards(),
      drawerGetJson('/api/v1/tavern/drawer/worldbooks'),
      drawerGetJson('/api/v1/tavern/drawer/prompts'),
      drawerGetJson('/api/v1/tavern/drawer/personas'),
      syncLocalTavernCharacters({ forceReload: false }),
    ]);

    state.cards = cards;
    state.worldbooks = Array.isArray(wbRes.data) ? wbRes.data : [];
    state.prompts = Array.isArray(prmRes.data) ? prmRes.data : [];
    state.personas = Array.isArray(perRes.data) ? perRes.data : [];
    if (silent) {
      const validWbIds = new Set(state.worldbooks.map((w) => w.id));
      for (const id of Array.from(state.worldbookDetails.keys())) {
        if (!validWbIds.has(id)) state.worldbookDetails.delete(id);
      }
    } else {
      state.worldbookDetails.clear();
    }
    state.loadedOnce = true;
    state.errorMsg = '';
  } catch (err) {
    state.errorMsg = err.message || '连接藏笺未成功';
  } finally {
    state.loading = false;
    renderAll();
  }
}

function collectTagsForTab(tab) {
  const freq = new Map();
  const add = (t) => {
    const clean = String(t || '').trim();
    if (clean) freq.set(clean, (freq.get(clean) || 0) + 1);
  };
  if (tab === 'cards') {
    state.cards.forEach((c) => (c.tags || []).forEach(add));
  } else if (tab === 'worldbooks') {
    state.worldbooks.forEach((w) => (w.tags || []).forEach(add));
  } else if (tab === 'prompts') {
    state.prompts.forEach((p) => add(p.category));
  } else if (tab === 'personas') {
    state.personas.forEach((p) => (p.impressionTags || []).forEach(add));
  }
  return Array.from(freq.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-Hans-CN'))
    .map(([t]) => t);
}

function renderTabs() {
  if (!tabsEl) return;
  const defs = [
    ['cards', '角色', state.cards.length],
    ['worldbooks', '世界书', state.worldbooks.length],
    ['prompts', '提示词', state.prompts.length],
    ['personas', '人设', state.personas.length],
  ];
  tabsEl.innerHTML = defs
    .map(
      ([id, label, count]) => `
      <button type="button" class="cj-drawer-tab ${state.tab === id ? 'is-active' : ''}" data-cj-act="switch-tab" data-tab="${id}">
        <span>${label}</span>
        ${state.loadedOnce ? `<span class="cj-drawer-tab__count">${count}</span>` : ''}
      </button>`
    )
    .join('');
}

function renderToolbar() {
  if (!searchInputEl || !chipsEl) return;
  const tab = state.tab;
  const placeholders = {
    cards: '搜角色名、作者或标签…',
    worldbooks: '搜世界书名或分类标签…',
    prompts: '搜提示词标题、分类、正文或用途手记…',
    personas: '搜人设姓名、系列或印象短签…',
  };
  searchInputEl.placeholder = placeholders[tab] || '检索…';
  const curQ = state.searchByTab[tab] || '';
  if (!isComposingSearch && document.activeElement !== searchInputEl && searchInputEl.value !== curQ) {
    searchInputEl.value = curQ;
  }
  if (searchClearEl) searchClearEl.hidden = !curQ;

  chipsEl.hidden = false;
  const chips = [];
  const favOn = !!state.favOnlyByTab[tab];
  chips.push(
    `<button type="button" class="cj-drawer-chip ${favOn ? 'is-active' : ''}" data-cj-act="toggle-fav-filter">✦ 星标</button>`
  );

  const curTag = state.tagByTab[tab] || 'all';
  chips.push(
    `<button type="button" class="cj-drawer-chip ${curTag === 'all' ? 'is-active' : ''}" data-cj-act="set-tag-filter" data-tag="all">全部</button>`
  );
  for (const tag of collectTagsForTab(tab)) {
    chips.push(
      `<button type="button" class="cj-drawer-chip ${curTag === tag ? 'is-active' : ''}" data-cj-act="set-tag-filter" data-tag="${escapeHtml(tag)}">${escapeHtml(tag)}</button>`
    );
  }
  if (tab === 'prompts' && state.prompts.some((p) => !String(p.category || '').trim())) {
    chips.push(
      `<button type="button" class="cj-drawer-chip ${curTag === '__uncategorized__' ? 'is-active' : ''}" data-cj-act="set-tag-filter" data-tag="__uncategorized__">未分类</button>`
    );
  }

  chipsEl.innerHTML = chips.join('');

  if (fmtBarEl) {
    if (tab === 'personas') {
      fmtBarEl.hidden = false;
      fmtBarEl.innerHTML = `
        <span class="cj-drawer-fmt-bar__label">复制格式</span>
        <div class="cj-drawer-seg">
          ${FORMAT_OPTIONS.map(
            ([k, label]) =>
              `<button type="button" class="cj-drawer-seg__btn ${prefs.personaFormat === k ? 'is-active' : ''}" data-cj-act="set-persona-fmt" data-fmt="${k}">${label}</button>`
          ).join('')}
        </div>`;
    } else {
      fmtBarEl.hidden = true;
      fmtBarEl.innerHTML = '';
    }
  }
}

function observeVisibleThumbs() {
  if (!bodyEl) return;
  if (thumbObserver) thumbObserver.disconnect();
  // 注意：必须观察可见的 .cj-drawer-cover 容器而非 hidden(display:none) 的 img，否则 IntersectionObserver 永远不会触发！
  const covers = bodyEl.querySelectorAll('.cj-drawer-cover[data-cj-cover-key]');
  if (!covers.length) return;

  const loadCover = async (coverEl) => {
    const cacheKey = coverEl.dataset.cjCoverKey;
    if (!cacheKey || coverEl.dataset.cjThumbLoaded === '1') return;
    coverEl.dataset.cjThumbLoaded = '1';
    const objUrl = await fetchThumbObjectUrl(cacheKey, {
      thumbPath: coverEl.dataset.cjThumb || '',
      pngCardId: coverEl.dataset.cjPngId || '',
      localAvatar: coverEl.dataset.cjLocalAvatar || '',
    });
    if (!objUrl || !coverEl.isConnected) return;
    const img = coverEl.querySelector('.cj-drawer-cover__img');
    const mono = coverEl.querySelector('.cj-drawer-cover__mono');
    if (!img) return;
    img.onerror = () => {
      img.hidden = true;
      if (mono) mono.hidden = false;
    };
    img.src = objUrl;
    img.hidden = false;
    if (mono) mono.hidden = true;
  };

  if (typeof IntersectionObserver === 'function') {
    thumbObserver = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            thumbObserver.unobserve(entry.target);
            loadCover(entry.target);
          }
        });
      },
      { root: bodyEl, rootMargin: '140px 0px' }
    );
    covers.forEach((el) => thumbObserver.observe(el));
  } else {
    covers.forEach(loadCover);
  }
}

function renderCardsTab() {
  const q = (state.searchByTab.cards || '').trim().toLowerCase();
  const favOnly = !!state.favOnlyByTab.cards;
  const tag = state.tagByTab.cards || 'all';

  const list = state.cards.filter((c) => {
    if (favOnly && !c.favorite) return false;
    if (tag !== 'all' && !(c.tags || []).includes(tag) && !(c.subtags || []).includes(tag)) return false;
    if (q) {
      const hay = [c.name, c.subtitle, c.author, ...(c.tags || []), ...(c.subtags || [])].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (!list.length) {
    return `<div class="cj-drawer-empty">${state.cards.length ? '当前筛选下没有匹配的角色。' : '藏笺角色卷暂无藏品。'}</div>`;
  }

  return `
    <div class="cj-drawer-card-list">
      ${list
        .map((c) => {
          const localMatch = findLocalTavernMatch(c);
          const inLocal = Boolean(localMatch);
          const busy = state.busyIds.has(`card:${c.id}`);
          const fallbackFile = state.fallbackCardFiles.get(c.id);
          const isPng = String(c.fileType || '').toUpperCase() === 'PNG';
          const coverKey = c.thumbUrl || (isPng ? `png:${c.id}` : localMatch?.avatar ? `local:${localMatch.avatar}` : '');
          const cachedThumb = coverKey ? thumbCache.get(coverKey) : null;
          const monoChar = String(c.name || '笺').trim().slice(0, 1) || '笺';
          const tagList = [...(c.tags || []), ...(c.subtags || [])].slice(0, 4);

          return `
            <div class="cj-drawer-card-row">
              <div
                class="cj-drawer-cover"
                ${
                  coverKey && !cachedThumb
                    ? `data-cj-cover-key="${escapeHtml(coverKey)}"` +
                      (c.thumbUrl ? ` data-cj-thumb="${escapeHtml(c.thumbUrl)}"` : '') +
                      (isPng ? ` data-cj-png-id="${escapeHtml(c.id)}"` : '') +
                      (localMatch?.avatar ? ` data-cj-local-avatar="${escapeHtml(localMatch.avatar)}"` : '')
                    : ''
                }
              >
                <img
                  class="cj-drawer-cover__img"
                  ${cachedThumb ? `src="${escapeHtml(cachedThumb)}"` : 'hidden'}
                  alt="${escapeHtml(c.name)}"
                />
                <span class="cj-drawer-cover__mono" ${cachedThumb ? 'hidden' : ''}>${escapeHtml(monoChar)}</span>
              </div>
              <div class="cj-drawer-card-main">
                <div class="cj-drawer-card-title-flow" title="${escapeHtml(c.name)}">
                  ${c.favorite ? '<span class="cj-drawer-star" title="星标">✦</span>' : ''}<span class="cj-drawer-card-title">${escapeHtml(c.name)}</span>${inLocal ? '<span class="cj-drawer-badge cj-drawer-badge--accent">已在酒馆</span>' : ''}
                </div>
                <div class="cj-drawer-card-meta">
                  ${escapeHtml(c.author ? `作者：${c.author}` : c.subtitle || (c.fileType === 'JSON' ? '纯文角色卡' : '角色藏书'))}
                </div>
                ${
                  tagList.length
                    ? `<div class="cj-drawer-card-tags">${tagList.map((t) => `<span class="cj-drawer-badge">${escapeHtml(t)}</span>`).join('')}</div>`
                    : ''
                }
              </div>
              <div class="cj-drawer-card-acts">
                ${
                  inLocal
                    ? `<button type="button" class="cj-drawer-btn" data-cj-act="switch-card" data-id="${escapeHtml(c.id)}">切到此卡</button>`
                    : `<button type="button" class="cj-drawer-btn cj-drawer-btn--primary" ${busy ? 'disabled' : ''} data-cj-act="import-card" data-id="${escapeHtml(c.id)}">${busy ? '取书中…' : '取入酒馆'}</button>`
                }
                ${
                  fallbackFile
                    ? `<button type="button" class="cj-drawer-btn" data-cj-act="download-fallback-card" data-id="${escapeHtml(c.id)}">下载原卡</button>`
                    : ''
                }
              </div>
            </div>`;
        })
        .join('')}
    </div>`;
}

function sortDrawerWorldbookEntries(entries = [], mode = 'custom') {
  const list = Array.isArray(entries) ? entries : [];
  return list
    .map((entry, idx) => {
      const dispRaw = entry?.displayIndex ?? entry?.extensions?.display_index;
      const hasDisp = dispRaw !== undefined && dispRaw !== null && dispRaw !== '' && Number.isFinite(Number(dispRaw));
      const ordRaw = entry?.order ?? entry?.insertion_order;
      const ord = ordRaw !== undefined && ordRaw !== null && ordRaw !== '' && Number.isFinite(Number(ordRaw)) ? Number(ordRaw) : 100;
      return {
        entry,
        rawIdx: Number.isInteger(entry?.rawIndex) ? entry.rawIndex : idx,
        hasDisp,
        disp: hasDisp ? Number(dispRaw) : 0,
        ord,
      };
    })
    .sort((a, b) => {
      if (mode === 'priority') {
        if (a.ord !== b.ord) return a.ord - b.ord;
        if (a.hasDisp && b.hasDisp && a.disp !== b.disp) return a.disp - b.disp;
        if (a.hasDisp !== b.hasDisp) return a.hasDisp ? -1 : 1;
        return a.rawIdx - b.rawIdx;
      }
      if (a.hasDisp && b.hasDisp) {
        if (a.disp !== b.disp) return a.disp - b.disp;
        if (a.ord !== b.ord) return a.ord - b.ord;
        return a.rawIdx - b.rawIdx;
      }
      if (a.hasDisp !== b.hasDisp) return a.hasDisp ? -1 : 1;
      if (a.ord !== b.ord) return a.ord - b.ord;
      return a.rawIdx - b.rawIdx;
    })
    .map((x) => x.entry);
}

function renderWorldbooksTab() {
  const q = (state.searchByTab.worldbooks || '').trim().toLowerCase();
  const favOnly = !!state.favOnlyByTab.worldbooks;
  const tag = state.tagByTab.worldbooks || 'all';

  const list = state.worldbooks.filter((w) => {
    if (favOnly && !w.favorite) return false;
    if (tag !== 'all' && !(w.tags || []).includes(tag)) return false;
    if (q) {
      const detail = state.worldbookDetails.get(w.id);
      const entryHay = detail
        ? (detail.entries || []).map((e) => `${e.comment || ''} ${(e.key || []).join(' ')} ${e.content || ''}`).join(' ')
        : '';
      const hay = `${w.name} ${w.note || ''} ${(w.tags || []).join(' ')} ${entryHay}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (!list.length) {
    return `<div class="cj-drawer-empty">${state.worldbooks.length ? '当前筛选下没有匹配的世界书。' : '藏笺世界书卷暂无藏品。'}</div>`;
  }

  return `
    <div class="cj-drawer-list">
      ${list
        .map((w) => {
          const isExpanded = state.expandedWbIds.has(w.id);
          const detail = state.worldbookDetails.get(w.id);
          const busyImport = state.busyIds.has(`wb-import:${w.id}`);
          const busyLoad = state.busyIds.has(`wb-load:${w.id}`);
          const sortMode = prefs.wbSortModes?.[w.id] === 'priority' ? 'priority' : 'custom';
          const oneLineNote = String(w.note || detail?.note || '').replace(/\s+/g, ' ').trim();

          let entriesBlock = '';
          if (isExpanded) {
            if (busyLoad && !detail) {
              entriesBlock = `<div class="cj-drawer-wb-entries"><div style="font-size:12px; color:var(--cj-drawer-ink-muted); padding:6px 2px;">正在翻阅条目…</div></div>`;
            } else if (detail) {
              const rawEntries = Array.isArray(detail.entries) ? detail.entries : [];
              const entries = sortDrawerWorldbookEntries(rawEntries, sortMode);
              const toolbarHtml = `<div class="cj-drawer-wb-tools">
                  <div class="cj-drawer-seg">
                    <button type="button" class="cj-drawer-seg__btn ${sortMode === 'custom' ? 'is-active' : ''}" data-cj-act="set-wb-entry-sort" data-wbid="${escapeHtml(w.id)}" data-sort="custom">自定义</button>
                    <button type="button" class="cj-drawer-seg__btn ${sortMode === 'priority' ? 'is-active' : ''}" data-cj-act="set-wb-entry-sort" data-wbid="${escapeHtml(w.id)}" data-sort="priority">优先级</button>
                  </div>
                  <div class="cj-drawer-wb-tools__right">
                    <span class="cj-drawer-wb-tools__meta">共 ${entries.length} 条</span>
                    <button type="button" class="cj-drawer-wb-dl-link" data-cj-act="download-wb" data-id="${escapeHtml(w.id)}">下载 JSON</button>
                  </div>
                </div>`;

              entriesBlock = entries.length
                ? `<div class="cj-drawer-wb-entries">
                    ${toolbarHtml}
                    ${entries
                      .map((en, idx) => {
                        const uid = String(en.uid ?? en._rawKey ?? idx);
                        const eKey = `${w.id}:${uid}`;
                        const entryOpen = state.expandedWbEntries.has(eKey);
                        const title = en.comment || en.name || `条目 #${idx + 1}`;
                        const keys = (en.key || en.keys || []).filter(Boolean);
                        const secKeys = (en.keysecondary || []).filter(Boolean);
                        const isOff = en.disable === true || en.enabled === false;
                        const isConst = !isOff && Boolean(en.constant);
                        const lampMod = isOff ? 'off' : isConst ? 'const' : 'sel';
                        const lampTitle = isOff ? '已停用' : isConst ? '常驻条目' : '关键词触发';

                        return `
                          <div class="cj-drawer-wb-entry">
                            <div class="cj-drawer-wb-entry__bar">
                              <div class="cj-drawer-wb-entry__left" role="button" tabindex="0" aria-expanded="${entryOpen ? 'true' : 'false'}" data-cj-act="toggle-wb-entry" data-wbid="${escapeHtml(w.id)}" data-euid="${escapeHtml(uid)}">
                                <span class="cj-drawer-lamp cj-drawer-lamp--${lampMod}" title="${lampTitle}"></span>
                                <span class="cj-drawer-wb-entry__name ${isOff ? 'is-off' : ''} ${keys.length ? 'has-keys' : ''}">${escapeHtml(title)}</span>
                                ${keys.length ? `<span class="cj-drawer-wb-entry__kshort">${escapeHtml(keys.join('、'))}</span>` : ''}
                              </div>
                              <button type="button" class="cj-drawer-wb-entry__copy" data-cj-act="copy-wb-entry" data-wbid="${escapeHtml(w.id)}" data-euid="${escapeHtml(uid)}">复制</button>
                            </div>
                            ${
                              entryOpen
                                ? `<div class="cj-drawer-wb-entry__detail">
                                    ${secKeys.length ? `<div class="cj-drawer-wb-entry__keys">次触发词：${escapeHtml(secKeys.join('、'))}</div>` : ''}
                                    <div style="white-space:pre-wrap; word-break:break-word; color:var(--cj-drawer-ink-sec);">${escapeHtml(en.content || '（空白正文）')}</div>
                                  </div>`
                                : ''
                            }
                          </div>`;
                      })
                      .join('')}
                  </div>`
                : `<div class="cj-drawer-wb-entries">${toolbarHtml}<div style="font-size:12px; color:var(--cj-drawer-ink-muted); padding:4px 2px;">此世界书尚无条目。</div></div>`;
            }
          }

          return `
            <div class="cj-drawer-box ${isExpanded ? 'is-expanded' : ''}">
              <div class="cj-drawer-box__head">
                <div class="cj-drawer-box__title-area" role="button" tabindex="0" aria-expanded="${isExpanded ? 'true' : 'false'}" data-cj-act="toggle-wb" data-id="${escapeHtml(w.id)}">
                  <div class="cj-drawer-box__title-row--caret">
                    <span class="cj-drawer-wb-caret ${isExpanded ? 'is-open' : ''}" aria-hidden="true">
                      <svg viewBox="0 0 10 10" width="8" height="8" aria-hidden="true">
                        <path d="M2.8 1.9L7.8 5L2.8 8.1Z" fill="currentColor"/>
                      </svg>
                    </span>
                    <div class="cj-drawer-box__title-flow">
                      ${w.favorite ? '<span class="cj-drawer-star" title="星标">✦</span>' : ''}<span class="cj-drawer-box__title">${escapeHtml(w.name)}</span>${(w.tags || []).map((t) => `<span class="cj-drawer-badge cj-drawer-box__trail-badge">${escapeHtml(t)}</span>`).join('')}<span class="cj-drawer-wb-count">${w.entryCount ?? 0} 条</span>
                    </div>
                  </div>
                  ${oneLineNote ? `<div class="cj-drawer-box__sub">${escapeHtml(oneLineNote)}</div>` : ''}
                </div>
                <div class="cj-drawer-box__acts">
                  <button type="button" class="cj-drawer-btn cj-drawer-btn--primary cj-drawer-btn--compact" ${busyImport ? 'disabled' : ''} data-cj-act="import-wb" data-id="${escapeHtml(w.id)}" title="整本安全取入酒馆，重名自动加后缀不覆盖">${busyImport ? '取入中…' : '取入'}</button>
                </div>
              </div>
              ${entriesBlock}
            </div>`;
        })
        .join('')}
    </div>`;
}

function renderPromptsTab() {
  const q = (state.searchByTab.prompts || '').trim().toLowerCase();
  const favOnly = !!state.favOnlyByTab.prompts;
  const cat = state.tagByTab.prompts || 'all';

  const filtered = state.prompts.filter((p) => {
    const pCat = String(p.category || '').trim();
    if (favOnly && !p.favorite) return false;
    if (cat === '__uncategorized__') {
      if (pCat) return false;
    } else if (cat !== 'all' && pCat !== cat) {
      return false;
    }
    if (q) {
      const hay = `${p.name || ''} ${pCat} ${p.content || ''} ${p.note || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  // 置顶提示词始终保持位于列表最前
  const list = [...filtered.filter((p) => p.pinned), ...filtered.filter((p) => !p.pinned)];

  if (!list.length) {
    return `<div class="cj-drawer-empty">${state.prompts.length ? '当前筛选下没有匹配的提示词。' : '藏笺提示词卷暂无藏品。'}</div>`;
  }

  return `
    <div class="cj-drawer-list">
      ${list
        .map((p) => {
          const expanded = state.expandedPromptIds.has(p.id);
          const pCat = String(p.category || '').trim();
          return `
            <div class="cj-drawer-box ${expanded ? 'is-expanded' : ''}">
              <div class="cj-drawer-box__head">
                <div class="cj-drawer-box__title-area" role="button" tabindex="0" aria-expanded="${expanded ? 'true' : 'false'}" data-cj-act="toggle-prompt" data-id="${escapeHtml(p.id)}">
                  <div class="cj-drawer-box__title-flow">
                    ${p.pinned ? '<span class="cj-drawer-badge cj-drawer-badge--accent cj-drawer-box__lead-badge">置顶</span>' : ''}${p.favorite ? '<span class="cj-drawer-star" title="星标">✦</span>' : ''}<span class="cj-drawer-box__title">${escapeHtml(p.name || '未命名提示词')}</span>${pCat ? `<span class="cj-drawer-badge cj-drawer-box__trail-badge">${escapeHtml(pCat)}</span>` : ''}
                  </div>
                  <div class="cj-drawer-box__sub">${p.charCount ?? String(p.content || '').length} 字 · 点标题${expanded ? '收起' : '展开全文'}</div>
                </div>
                <div class="cj-drawer-box__acts">
                  <button type="button" class="cj-drawer-btn" data-cj-act="copy-prompt" data-id="${escapeHtml(p.id)}">复制</button>
                  <button type="button" class="cj-drawer-btn cj-drawer-btn--primary" data-cj-act="fill-prompt" data-id="${escapeHtml(p.id)}">填入输入框</button>
                </div>
              </div>
              <div class="cj-drawer-prose ${expanded ? '' : 'cj-drawer-prose--clamp'}" data-cj-act="toggle-prompt" data-id="${escapeHtml(p.id)}">${escapeHtml(p.content || '（空文稿）')}</div>
            </div>`;
        })
        .join('')}
    </div>`;
}

function getPersonaFormattedText(per) {
  const fmt = prefs.personaFormat || 'raw';
  return per.formats?.[fmt] ?? per.formats?.raw ?? '';
}

function renderPersonasTab() {
  const q = (state.searchByTab.personas || '').trim().toLowerCase();
  const favOnly = !!state.favOnlyByTab.personas;
  const tag = state.tagByTab.personas || 'all';

  const list = state.personas.filter((p) => {
    if (favOnly && !p.favorite) return false;
    if (tag !== 'all' && !(p.impressionTags || []).includes(tag)) return false;
    if (q) {
      const hay = `${p.name || ''} ${p.series || ''} ${(p.impressionTags || []).join(' ')} ${p.formats?.raw || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (!list.length) {
    return `<div class="cj-drawer-empty">${state.personas.length ? '当前筛选下没有匹配的人设。' : '藏笺人设卷暂无藏品。'}</div>`;
  }

  const fmtLabel = FORMAT_OPTIONS.find(([k]) => k === prefs.personaFormat)?.[1] || '原稿';
  const { items: localPersonas } = buildAllPersonaItems();
  const cjLinkCounts = new Map();
  localPersonas.forEach((it) => {
    if (it.cangjianId) cjLinkCounts.set(it.cangjianId, (cjLinkCounts.get(it.cangjianId) || 0) + 1);
  });
  const localByCjId = new Map();
  const localByAvatarId = new Map();
  const localByNameList = new Map();
  localPersonas.forEach((it) => {
    localByAvatarId.set(it.avatarId, it);
    if (it.cangjianId && cjLinkCounts.get(it.cangjianId) === 1) {
      localByCjId.set(it.cangjianId, it);
    }
    const norm = it.name.trim().toLowerCase();
    if (norm) {
      if (!localByNameList.has(norm)) localByNameList.set(norm, []);
      localByNameList.get(norm).push(it);
    }
  });

  const renderItem = (p) => {
    const expanded = state.expandedPersonaIds.has(p.id);
    const formatted = getPersonaFormattedText(p);
    const exactMatch =
      localByCjId.get(String(p.id)) ||
      (p.linkedTavernAvatarId && localByAvatarId.get(String(p.linkedTavernAvatarId))) ||
      null;
    const sameNames = (localByNameList.get(String(p.name || '').trim().toLowerCase()) || []).filter(
      (x) => !exactMatch || x.avatarId !== exactMatch.avatarId
    );
    return `
      <div class="cj-drawer-box ${expanded ? 'is-expanded' : ''}">
        <div class="cj-drawer-box__head">
          <div class="cj-drawer-box__title-area" role="button" tabindex="0" aria-expanded="${expanded ? 'true' : 'false'}" data-cj-act="toggle-persona" data-id="${escapeHtml(p.id)}">
            <div class="cj-drawer-box__title-flow">
              ${p.favorite ? '<span class="cj-drawer-star" title="星标">✦</span>' : ''}<span class="cj-drawer-box__title">${escapeHtml(p.name)}</span>${
                exactMatch
                  ? `<span class="cj-drawer-badge cj-drawer-badge--in cj-drawer-box__trail-badge">已在酒馆</span>`
                  : sameNames.length
                    ? `<span class="cj-drawer-badge cj-drawer-badge--warn cj-drawer-box__trail-badge">酒馆有同名（未关联）</span>`
                    : ''
              }${(p.impressionTags || [])
                .map((t) => `<span class="cj-drawer-badge cj-drawer-box__trail-badge">${escapeHtml(t)}</span>`)
                .join('')}
            </div>
            <div class="cj-drawer-box__sub">
              ${p.charCount ? `${p.charCount} 字 · ` : ''}${fmtLabel} · ${expanded ? '收起预览 ▲' : '展开预览 ▼'}
            </div>
          </div>
          <div class="cj-drawer-box__acts">
            ${
              exactMatch
                ? `<button type="button" class="cj-drawer-btn" data-cj-act="use-local-persona" data-avatar-id="${escapeHtml(exactMatch.avatarId)}" title="在当前聊天中直接切换使用已关联的人设（不改动原有角色绑定）">切用</button>`
                : ''
            }
            <button type="button" class="cj-drawer-btn cj-drawer-btn--primary" data-cj-act="pull-persona" data-id="${escapeHtml(p.id)}">${
              exactMatch ? '同步' : sameNames.length ? '核对取入' : '取入酒馆'
            }</button>
            <button type="button" class="cj-drawer-btn" data-cj-act="copy-persona" data-id="${escapeHtml(p.id)}">复制</button>
          </div>
        </div>
        ${expanded ? `<div class="cj-drawer-prose">${escapeHtml(formatted || '（空人设）')}</div>` : ''}
      </div>`;
  };

  // 按系列平铺展示（非文件夹，一步直选），无系列的独立人设排在下方
  const seriesMap = new Map();
  const standalone = [];
  list.forEach((p) => {
    const s = String(p.series || '').trim();
    if (s) {
      if (!seriesMap.has(s)) seriesMap.set(s, []);
      seriesMap.get(s).push(p);
    } else {
      standalone.push(p);
    }
  });

  if (seriesMap.size === 0) {
    return `<div class="cj-drawer-list">${standalone.map(renderItem).join('')}</div>`;
  }

  const blocks = [];
  const hasQuery = Boolean(q || favOnly || tag !== 'all');
  for (const [sName, members] of Array.from(seriesMap.entries()).sort((a, b) => a[0].localeCompare(b[0], 'zh-Hans-CN'))) {
    const collapsed = !hasQuery && isSeriesCollapsed(sName);
    blocks.push(`
      <div class="cj-drawer-series-section ${collapsed ? 'is-collapsed' : ''}">
        <button type="button" class="cj-drawer-series-title cj-drawer-series-toggle" data-cj-act="toggle-persona-series" data-series="${escapeHtml(sName)}" aria-expanded="${collapsed ? 'false' : 'true'}">
          <span>${collapsed ? '▸' : '▾'} 系列 · ${escapeHtml(sName)}（${members.length}）</span>
        </button>
        ${collapsed ? '' : `<div class="cj-drawer-list">${members.map(renderItem).join('')}</div>`}
      </div>
    `);
  }
  if (standalone.length > 0) {
    blocks.push(`
      <div class="cj-drawer-series-section">
        <div class="cj-drawer-series-title">独立人设（${standalone.length}）</div>
        <div class="cj-drawer-list">${standalone.map(renderItem).join('')}</div>
      </div>
    `);
  }
  return `<div class="cj-drawer-list">${blocks.join('')}</div>`;
}

function renderBody() {
  if (!bodyEl) return;
  if (connEl) {
    connEl.hidden = !state.connOpen;
    const connBtn = rootEl?.querySelector('[data-cj-act="toggle-conn"]');
    if (connBtn) connBtn.classList.toggle('is-active', state.connOpen);
  }

  if (state.loading && !state.loadedOnce) {
    bodyEl.innerHTML = `<div class="cj-drawer-empty">正在从藏笺书阁取阅目录…</div>`;
    return;
  }

  if (state.errorMsg && !state.loadedOnce) {
    bodyEl.innerHTML = `
      <div class="cj-drawer-empty">
        <div>${escapeHtml(state.errorMsg)}</div>
        <div style="margin-top:10px;">
          <button type="button" class="cj-drawer-btn cj-drawer-btn--primary" data-cj-act="open-conn">配置藏笺连接</button>
        </div>
      </div>`;
    return;
  }

  if (state.tab === 'cards') bodyEl.innerHTML = renderCardsTab();
  else if (state.tab === 'worldbooks') bodyEl.innerHTML = renderWorldbooksTab();
  else if (state.tab === 'prompts') bodyEl.innerHTML = renderPromptsTab();
  else bodyEl.innerHTML = renderPersonasTab();

  if (state.tab === 'cards') observeVisibleThumbs();
}

function renderAll() {
  applyThemeAttr();
  renderTabs();
  renderToolbar();
  renderBody();
}

// ============================================================================
// 窗口与悬浮印章定位（双端分离记忆 + 自动贴边）
// ============================================================================
function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function applyDesktopWindowPos() {
  if (!panelEl || isMobileViewport()) return;
  const w = panelEl.offsetWidth || 406;
  const h = panelEl.offsetHeight || 560;
  const maxL = Math.max(14, window.innerWidth - w - 14);
  const maxT = Math.max(14, window.innerHeight - h - 14);
  const saved = prefs.winPosDesktop;
  const left = saved && Number.isFinite(saved.left) ? clamp(saved.left, 14, maxL) : maxL - 6;
  const top = saved && Number.isFinite(saved.top) ? clamp(saved.top, 14, maxT) : clamp(60, 14, maxT);
  panelEl.style.left = `${left}px`;
  panelEl.style.top = `${top}px`;
}

function updateFabVisibilityAndPosition() {
  if (!fabEl) return;
  fabEl.hidden = !prefs.showFab;
  fabEl.classList.toggle('is-open', state.open);
  if (!prefs.showFab) return;

  const mobile = isMobileViewport();
  const size = mobile ? 42 : 38;
  const edgePad = mobile ? 8 : 12;
  const saved = mobile ? prefs.fabPosMobile : prefs.fabPosDesktop;
  const side = saved?.side === 'left' ? 'left' : 'right';
  const ratio = Number.isFinite(saved?.topRatio) ? clamp(saved.topRatio, 0.08, 0.88) : mobile ? 0.72 : 0.62;

  const left = side === 'left' ? edgePad : Math.max(edgePad, window.innerWidth - size - edgePad);
  const top = clamp(Math.round(window.innerHeight * ratio), 48, Math.max(48, window.innerHeight - size - 24));
  fabEl.style.left = `${left}px`;
  fabEl.style.top = `${top}px`;
}

function bindFabDrag(el) {
  let dragging = false;
  let moved = false;
  let startX = 0;
  let startY = 0;
  let origLeft = 0;
  let origTop = 0;
  let activePointerId = null;

  el.addEventListener('pointerdown', (ev) => {
    if (ev.button !== undefined && ev.button !== 0) return;
    dragging = true;
    moved = false;
    activePointerId = ev.pointerId;
    startX = ev.clientX;
    startY = ev.clientY;
    const rect = el.getBoundingClientRect();
    origLeft = rect.left;
    origTop = rect.top;
    try {
      el.setPointerCapture(ev.pointerId);
    } catch (_) {}
  });

  el.addEventListener('pointermove', (ev) => {
    if (!dragging || ev.pointerId !== activePointerId) return;
    const dx = ev.clientX - startX;
    const dy = ev.clientY - startY;
    if (!moved && Math.hypot(dx, dy) >= 6) {
      moved = true;
      el.classList.add('is-dragging');
    }
    if (!moved) return;
    ev.preventDefault();
    const size = el.offsetWidth || 40;
    const nextLeft = clamp(origLeft + dx, 4, Math.max(4, window.innerWidth - size - 4));
    const nextTop = clamp(origTop + dy, 20, Math.max(20, window.innerHeight - size - 16));
    el.style.left = `${nextLeft}px`;
    el.style.top = `${nextTop}px`;
  });

  let pointerJustToggled = false;
  const finish = (ev) => {
    if (!dragging || ev.pointerId !== activePointerId) return;
    dragging = false;
    activePointerId = null;
    try {
      el.releasePointerCapture(ev.pointerId);
    } catch (_) {}

    if (!moved) {
      pointerJustToggled = true;
      setTimeout(() => {
        pointerJustToggled = false;
      }, 250);
      toggleDrawer();
      return;
    }

    el.classList.remove('is-dragging');
    const rect = el.getBoundingClientRect();
    const centerX = rect.left + rect.width / 2;
    const side = centerX < window.innerWidth / 2 ? 'left' : 'right';
    const topRatio = clamp(rect.top / Math.max(1, window.innerHeight), 0.08, 0.88);
    if (isMobileViewport()) prefs.fabPosMobile = { side, topRatio };
    else prefs.fabPosDesktop = { side, topRatio };
    savePrefs();
    updateFabVisibilityAndPosition();
  };

  el.addEventListener('click', () => {
    if (pointerJustToggled || moved) return;
    toggleDrawer();
  });

  el.addEventListener('pointerup', finish);
  el.addEventListener('pointercancel', finish);
}

function bindDesktopWindowDrag(headEl) {
  let dragging = false;
  let startX = 0;
  let startY = 0;
  let origLeft = 0;
  let origTop = 0;

  headEl.addEventListener('pointerdown', (ev) => {
    if (isMobileViewport()) return;
    if (ev.button !== undefined && ev.button !== 0) return;
    if (ev.target.closest('button, input, a')) return;
    dragging = true;
    startX = ev.clientX;
    startY = ev.clientY;
    const rect = panelEl.getBoundingClientRect();
    origLeft = rect.left;
    origTop = rect.top;
    try {
      headEl.setPointerCapture(ev.pointerId);
    } catch (_) {}
  });

  headEl.addEventListener('pointermove', (ev) => {
    if (!dragging || isMobileViewport()) return;
    const w = panelEl.offsetWidth || 406;
    const h = panelEl.offsetHeight || 560;
    const nextL = clamp(origLeft + (ev.clientX - startX), 8, Math.max(8, window.innerWidth - w - 8));
    const nextT = clamp(origTop + (ev.clientY - startY), 8, Math.max(8, window.innerHeight - h - 8));
    panelEl.style.left = `${nextL}px`;
    panelEl.style.top = `${nextT}px`;
  });

  const endDrag = (ev) => {
    if (!dragging) return;
    dragging = false;
    try {
      headEl.releasePointerCapture(ev.pointerId);
    } catch (_) {}
    const rect = panelEl.getBoundingClientRect();
    prefs.winPosDesktop = { left: Math.round(rect.left), top: Math.round(rect.top) };
    savePrefs();
  };

  headEl.addEventListener('pointerup', endDrag);
  headEl.addEventListener('pointercancel', endDrag);
}

// ============================================================================
// 交互动作委派
// ============================================================================
async function ensureWorldbookDetail(wbId) {
  if (state.worldbookDetails.has(wbId)) return state.worldbookDetails.get(wbId);
  state.busyIds.add(`wb-load:${wbId}`);
  renderBody();
  try {
    const res = await drawerGetJson(`/api/v1/tavern/drawer/worldbooks/${encodeURIComponent(wbId)}`);
    state.worldbookDetails.set(wbId, res.data);
    return res.data;
  } finally {
    state.busyIds.delete(`wb-load:${wbId}`);
  }
}

async function handleDrawerClick(ev) {
  const btn = ev.target.closest('[data-cj-act]');
  if (!btn) return;
  const act = btn.dataset.cjAct;

  if (act === 'close') {
    closeDrawer();
    return;
  }
  if (act === 'toggle-theme') {
    prefs.theme = prefs.theme === 'light' ? 'dark' : 'light';
    savePrefs();
    applyThemeAttr();
    return;
  }
  if (act === 'toggle-conn' || act === 'open-conn') {
    state.connOpen = act === 'open-conn' ? true : !state.connOpen;
    renderBody();
    return;
  }
  if (act === 'open-cleaner') {
    ensureCleanerCtrl().open();
    return;
  }
  if (act === 'save-conn') {
    const urlVal = document.getElementById('cj-drawer-conn-url')?.value || '';
    const tokVal = document.getElementById('cj-drawer-conn-token')?.value || '';
    const fabChecked = document.getElementById('cj-drawer-conn-fab')?.checked ?? true;
    const cleanerChecked = document.getElementById('cj-drawer-conn-cleaner')?.checked ?? false;
    const changedCreds = normalizeBaseUrl(urlVal) !== normalizeBaseUrl(prefs.baseUrl) || tokVal.trim() !== prefs.token.trim();
    prefs.baseUrl = normalizeBaseUrl(urlVal);
    prefs.token = tokVal.trim();
    prefs.showFab = Boolean(fabChecked);
    prefs.enableCleaner = Boolean(cleanerChecked);
    savePrefs();
    syncSettingsInputs();
    if (changedCreds) {
      clearThumbCache();
      state.loadedOnce = false;
    }
    state.connOpen = false;
    showToast('已保存本机连接设置');
    await refreshLibraryData();
    return;
  }
  if (act === 'refresh') {
    await syncLocalTavernCharacters({ forceReload: true });
    await refreshLibraryData();
    if (!state.errorMsg) showToast('书目已刷新');
    return;
  }
  if (act === 'switch-tab') {
    state.tab = btn.dataset.tab || 'cards';
    renderAll();
    return;
  }
  if (act === 'clear-search') {
    state.searchByTab[state.tab] = '';
    if (searchInputEl) {
      searchInputEl.value = '';
      searchInputEl.focus();
    }
    renderToolbar();
    renderBody();
    return;
  }
  if (act === 'toggle-fav-filter') {
    state.favOnlyByTab[state.tab] = !state.favOnlyByTab[state.tab];
    renderToolbar();
    renderBody();
    return;
  }
  if (act === 'set-tag-filter') {
    state.tagByTab[state.tab] = btn.dataset.tag || 'all';
    renderToolbar();
    renderBody();
    return;
  }
  if (act === 'set-persona-fmt') {
    prefs.personaFormat = btn.dataset.fmt || 'raw';
    savePrefs();
    renderToolbar();
    renderBody();
    return;
  }

  // ---- 角色签页动作 ----
  if (act === 'switch-card') {
    const card = state.cards.find((c) => c.id === btn.dataset.id);
    if (!card) return;
    const match = findLocalTavernMatch(card);
    const switched = await switchToTavernCharacter(match);
    if (switched) {
      showToast(`已切至《${card.name}》`);
      if (isMobileViewport()) closeDrawer();
    } else {
      showToast('请在酒馆角色列表中点选该角色');
    }
    return;
  }

  if (act === 'import-card') {
    const card = state.cards.find((c) => c.id === btn.dataset.id);
    if (!card || state.busyIds.has(`card:${card.id}`)) return;
    state.busyIds.add(`card:${card.id}`);
    renderBody();
    try {
      const res = await drawerFetchRaw(`/api/v1/tavern/drawer/cards/${encodeURIComponent(card.id)}/file`);
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      const ext = ct.includes('json') || card.fileType === 'JSON' ? 'json' : 'png';
      const blob = await res.blob();
      const result = await importCardFileToTavern(blob, ext, card.name);
      if (result.ok) {
        state.fallbackCardFiles.delete(card.id);
        showToast(`已将《${card.name}》取入酒馆`);
      } else {
        state.fallbackCardFiles.set(card.id, { blob, filename: result.filename });
        showToast('当前客户端暂未开放自动导入，已备好「下载原卡」按钮');
      }
    } catch (err) {
      showToast(err.message || '取入角色卡未成功');
    } finally {
      state.busyIds.delete(`card:${card.id}`);
      renderBody();
    }
    return;
  }

  if (act === 'download-fallback-card') {
    const file = state.fallbackCardFiles.get(btn.dataset.id);
    if (file) {
      triggerBlobDownload(file.blob, file.filename);
      showToast(`已下载 ${file.filename}`);
    }
    return;
  }

  // ---- 世界书签页动作 ----
  if (act === 'toggle-wb') {
    const wbId = btn.dataset.id;
    if (state.expandedWbIds.has(wbId)) {
      state.expandedWbIds.delete(wbId);
      renderBody();
    } else {
      state.expandedWbIds.add(wbId);
      renderBody();
      try {
        await ensureWorldbookDetail(wbId);
      } catch (err) {
        showToast(err.message || '读取世界书详情未成功');
      }
      renderBody();
    }
    return;
  }

  if (act === 'set-wb-entry-sort') {
    ev.stopPropagation();
    const wbId = btn.dataset.wbid;
    const mode = btn.dataset.sort === 'priority' ? 'priority' : 'custom';
    if (wbId) {
      prefs.wbSortModes = { ...(prefs.wbSortModes || {}), [wbId]: mode };
      savePrefs();
      renderBody();
    }
    return;
  }

  if (act === 'toggle-wb-entry') {
    const key = `${btn.dataset.wbid}:${btn.dataset.euid}`;
    if (state.expandedWbEntries.has(key)) state.expandedWbEntries.delete(key);
    else state.expandedWbEntries.add(key);
    renderBody();
    return;
  }

  if (act === 'copy-wb-entry') {
    ev.stopPropagation();
    const wbId = btn.dataset.wbid;
    const euid = btn.dataset.euid;
    try {
      const detail = await ensureWorldbookDetail(wbId);
      const entry = (detail?.entries || []).find((e, idx) => String(e.uid ?? e._rawKey ?? idx) === String(euid));
      if (!entry?.content) {
        showToast('此条目正文为空');
        return;
      }
      const ok = await copyTextSafe(entry.content);
      const title = entry.comment || entry.name || '该条';
      showToast(ok ? `已复制「${title}」` : '复制未成功，请展开手动选取');
    } catch (err) {
      showToast(err.message || '读取条目未成功');
    }
    return;
  }

  if (act === 'download-wb') {
    const wbId = btn.dataset.id;
    try {
      const detail = await ensureWorldbookDetail(wbId);
      const jsonText = JSON.stringify(detail.exportData || { name: detail.name, entries: {} }, null, 2);
      const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
      const filename = `${sanitizeFileName(detail.name, 'worldbook')}.json`;
      triggerBlobDownload(blob, filename);
      showToast(`已下载《${detail.name}》`);
    } catch (err) {
      showToast(err.message || '下载世界书未成功');
    }
    return;
  }

  if (act === 'import-wb') {
    const wbId = btn.dataset.id;
    if (state.busyIds.has(`wb-import:${wbId}`)) return;
    state.busyIds.add(`wb-import:${wbId}`);
    renderBody();
    try {
      const detail = await ensureWorldbookDetail(wbId);
      const res = await importWorldbookToTavern(detail.name, detail.exportData);
      if (res.ok) {
        showToast(`已将世界书《${res.importedName}》取入酒馆`);
      } else {
        triggerBlobDownload(res.blob, res.filename);
        showToast('当前客户端不支持直导世界书，已自动下载文件供手动导入');
      }
    } catch (err) {
      showToast(err.message || '取入世界书未成功');
    } finally {
      state.busyIds.delete(`wb-import:${wbId}`);
      renderBody();
    }
    return;
  }

  // ---- 提示词签页动作 ----
  if (act === 'toggle-prompt') {
    const id = btn.dataset.id;
    if (state.expandedPromptIds.has(id)) state.expandedPromptIds.delete(id);
    else state.expandedPromptIds.add(id);
    renderBody();
    return;
  }

  if (act === 'copy-prompt') {
    const prm = state.prompts.find((p) => p.id === btn.dataset.id);
    if (!prm) return;
    const ok = await copyTextSafe(prm.content || '');
    showToast(ok ? `已复制「${prm.name || '提示词'}」` : '复制未成功');
    return;
  }

  if (act === 'fill-prompt') {
    const prm = state.prompts.find((p) => p.id === btn.dataset.id);
    if (!prm) return;
    const filled = fillTavernChatInput(prm.content || '');
    if (filled) {
      showToast(`已将「${prm.name || '提示词'}」填入聊天输入框`);
      if (isMobileViewport()) closeDrawer();
    } else {
      await copyTextSafe(prm.content || '');
      showToast('未找到聊天输入框，已为您复制到剪贴板');
    }
    return;
  }

  // ---- 人设签页动作 ----
  if (act === 'toggle-persona-series') {
    const sName = btn.dataset.series;
    if (sName) {
      toggleCollapsedSeries(sName);
      renderBody();
      schedulePersonaPanelRender(20);
    }
    return;
  }

  if (act === 'toggle-persona') {
    const id = btn.dataset.id;
    if (state.expandedPersonaIds.has(id)) state.expandedPersonaIds.delete(id);
    else state.expandedPersonaIds.add(id);
    renderBody();
    return;
  }

  if (act === 'pull-persona') {
    const per = state.personas.find((p) => String(p.id) === String(btn.dataset.id));
    if (!per) return;
    try {
      await pullSingleCangjianPersonaToTavern(per);
      renderBody();
    } catch (err) {
      showToast(err?.message || '取入人设未成功');
    }
    return;
  }

  if (act === 'use-local-persona') {
    const avatarId = btn.dataset.avatarId;
    if (!avatarId) return;
    await selectPersonaPreservingBindings(avatarId);
    schedulePersonaPanelRender(20);
    showToast('已切换使用该人设（未改动原有角色绑定）');
    return;
  }

  if (act === 'copy-persona') {
    const per = state.personas.find((p) => p.id === btn.dataset.id);
    if (!per) return;
    const text = getPersonaFormattedText(per);
    const ok = await copyTextSafe(text);
    const fmtLabel = FORMAT_OPTIONS.find(([k]) => k === prefs.personaFormat)?.[1] || '原稿';
    showToast(ok ? `已按 ${fmtLabel} 格式复制《${per.name}》` : '复制未成功');
  }
}

// ============================================================================
// 打开 / 关闭取书窗与挂载主界面
// ============================================================================
export async function openDrawer() {
  ensureMounted();
  state.open = true;
  rootEl.hidden = false;
  updateFabVisibilityAndPosition();
  applyDesktopWindowPos();

  if (!prefs.baseUrl.trim() || !prefs.token.trim()) {
    state.connOpen = true;
    renderAll();
    return;
  }

  await syncLocalTavernCharacters({ forceReload: false });
  if (!state.loadedOnce) {
    await refreshLibraryData();
  } else {
    renderAll();
    if (!state.loading) {
      refreshLibraryData({ silent: true }).catch(() => {});
    }
  }
}

export function closeDrawer() {
  state.open = false;
  if (rootEl) rootEl.hidden = true;
  updateFabVisibilityAndPosition();
}

export function toggleDrawer() {
  if (state.open) closeDrawer();
  else openDrawer();
}

function ensureMounted() {
  if (rootEl) return;

  // 1. 悬浮贴边「笺」字小印章
  fabEl = document.createElement('button');
  fabEl.type = 'button';
  fabEl.id = 'cj-drawer-fab';
  fabEl.className = 'cj-drawer-fab';
  fabEl.dataset.cjTheme = prefs.theme;
  fabEl.title = '打开藏笺取书窗（可拖动贴边）';
  fabEl.setAttribute('aria-label', '打开藏笺取书窗');
  fabEl.innerHTML = `<span class="cj-drawer-fab__inner">笺</span>`;
  bindFabDrag(fabEl);
  document.body.appendChild(fabEl);

  // 2. 纸面轻提示
  toastEl = document.createElement('div');
  toastEl.id = 'cj-drawer-toast';
  toastEl.className = 'cj-drawer-toast';
  toastEl.dataset.cjTheme = prefs.theme;
  toastEl.setAttribute('role', 'status');
  toastEl.hidden = true;
  document.body.appendChild(toastEl);

  // 3. 取书窗主面板
  rootEl = document.createElement('div');
  rootEl.id = 'cj-drawer-root';
  rootEl.className = 'cj-drawer-root';
  rootEl.dataset.cjTheme = prefs.theme;
  rootEl.hidden = true;
  rootEl.innerHTML = `
    <div class="cj-drawer-scrim" data-cj-act="close"></div>
    <section class="cj-drawer-panel" role="dialog" aria-label="藏笺 · 取书窗">
      <header class="cj-drawer-head">
        <div class="cj-drawer-brand">
          <span class="cj-drawer-brand__seal">✦</span>
          <span class="cj-drawer-brand__title">藏笺 · 取书窗</span>
          <span class="cj-drawer-brand__sub">只读随取</span>
        </div>
        <div class="cj-drawer-head__acts">
          <button type="button" class="cj-drawer-link-btn cj-drawer-link-btn--cleaner" data-cj-act="open-cleaner" title="酒馆瘦身：批量删未聊角色卡与独占世界书" ${prefs.enableCleaner ? '' : 'hidden'}>清理</button>
          <button type="button" class="cj-drawer-link-btn" data-cj-act="refresh" title="刷新书目">刷新</button>
          <button type="button" class="cj-drawer-link-btn" data-cj-act="toggle-conn" title="连接与功能开关设置">连接</button>
          <button type="button" class="cj-drawer-link-btn" data-cj-act="toggle-theme" title="切换棉纸与黑卡">${prefs.theme === 'light' ? '夜' : '日'}</button>
          <button type="button" class="cj-drawer-link-btn cj-drawer-close-btn" data-cj-act="close" aria-label="关闭取书窗">
            <svg viewBox="0 0 12 12" width="11" height="11" fill="none" aria-hidden="true">
              <path d="M2.5 2.5L9.5 9.5M9.5 2.5L2.5 9.5" stroke="currentColor" stroke-width="1.35" stroke-linecap="round"/>
            </svg>
          </button>
        </div>
      </header>

      <div class="cj-drawer-conn" hidden>
        <div class="cj-drawer-conn__row">
          <label class="cj-drawer-conn__label" for="cj-drawer-conn-url">藏笺地址（本机与手机各自独立保存）</label>
          <input id="cj-drawer-conn-url" class="cj-drawer-input" type="url" autocomplete="off" spellcheck="false" placeholder="如 http://127.0.0.1:18866 或局域网地址" />
        </div>
        <div class="cj-drawer-conn__row">
          <label class="cj-drawer-conn__label" for="cj-drawer-conn-token">取书窗口令</label>
          <input id="cj-drawer-conn-token" class="cj-drawer-input" type="password" autocomplete="off" spellcheck="false" placeholder="粘贴 zj_drawer_ 开头的取书口令" />
        </div>
        <div class="cj-drawer-conn__toggles">
          <label style="display:inline-flex; align-items:center; gap:6px; font-size:12px; color:var(--cj-drawer-ink-sec); cursor:pointer;">
            <input id="cj-drawer-conn-fab" type="checkbox" />
            <span>显示悬浮「笺」字印章</span>
          </label>
          <div class="cj-drawer-conn__toggle-line">
            <label style="display:inline-flex; align-items:center; gap:6px; font-size:12px; color:var(--cj-drawer-ink-sec); cursor:pointer;">
              <input id="cj-drawer-conn-cleaner" type="checkbox" />
              <span>开启「酒馆瘦身清理」入口（默认关闭，用完即关）</span>
            </label>
            <button type="button" id="cj-drawer-conn-open-cleaner" class="cj-drawer-btn" style="padding:2px 7px; font-size:11px;" data-cj-act="open-cleaner" hidden>打开清理窗</button>
          </div>
        </div>
        <div class="cj-drawer-conn__foot" style="justify-content:flex-end;">
          <div class="cj-drawer-conn__btns">
            <button type="button" class="cj-drawer-btn" data-cj-act="toggle-conn">收起</button>
            <button type="button" class="cj-drawer-btn cj-drawer-btn--primary" data-cj-act="save-conn">保存并连接</button>
          </div>
        </div>
      </div>

      <nav class="cj-drawer-tabs" aria-label="取书分卷"></nav>

      <div class="cj-drawer-toolbar">
        <div class="cj-drawer-search-row">
          <div class="cj-drawer-search-wrap">
            <span class="cj-drawer-search-icon" aria-hidden="true">
              <svg viewBox="0 0 14 14" width="12" height="12" fill="none">
                <circle cx="6.1" cy="6.1" r="4.3" stroke="currentColor" stroke-width="1.25"/>
                <path d="M9.4 9.4L12.3 12.3" stroke="currentColor" stroke-width="1.25" stroke-linecap="round"/>
              </svg>
            </span>
            <input class="cj-drawer-search" type="text" autocomplete="off" placeholder="检索…" aria-label="检索藏笺藏品" />
            <button type="button" class="cj-drawer-search-clear" data-cj-act="clear-search" hidden aria-label="清空检索">×</button>
          </div>
        </div>
        <div class="cj-drawer-chips"></div>
        <div class="cj-drawer-fmt-bar" hidden></div>
      </div>

      <div class="cj-drawer-body"></div>
    </section>
  `;

  document.body.appendChild(rootEl);

  panelEl = rootEl.querySelector('.cj-drawer-panel');
  connEl = rootEl.querySelector('.cj-drawer-conn');
  tabsEl = rootEl.querySelector('.cj-drawer-tabs');
  searchInputEl = rootEl.querySelector('.cj-drawer-search');
  searchClearEl = rootEl.querySelector('.cj-drawer-search-clear');
  chipsEl = rootEl.querySelector('.cj-drawer-chips');
  fmtBarEl = rootEl.querySelector('.cj-drawer-fmt-bar');
  bodyEl = rootEl.querySelector('.cj-drawer-body');

  bindDesktopWindowDrag(rootEl.querySelector('.cj-drawer-head'));
  rootEl.addEventListener('click', handleDrawerClick);
  rootEl.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target?.matches?.('[role="button"][data-cj-act]')) {
      e.preventDefault();
      e.target.click();
    }
  });

  const connFabInput = rootEl.querySelector('#cj-drawer-conn-fab');
  connFabInput?.addEventListener('change', () => {
    prefs.showFab = Boolean(connFabInput.checked);
    savePrefs();
    syncSettingsInputs();
  });

  const connCleanerInput = rootEl.querySelector('#cj-drawer-conn-cleaner');
  connCleanerInput?.addEventListener('change', () => {
    prefs.enableCleaner = Boolean(connCleanerInput.checked);
    savePrefs();
    syncSettingsInputs();
    showToast(prefs.enableCleaner ? '已开启「酒馆瘦身清理」入口' : '已隐藏「酒馆瘦身清理」入口');
  });

  // 中文输入法保护：组词期间绝不重建输入框
  searchInputEl.addEventListener('compositionstart', () => {
    isComposingSearch = true;
  });
  searchInputEl.addEventListener('compositionend', () => {
    isComposingSearch = false;
    state.searchByTab[state.tab] = searchInputEl.value;
    if (searchClearEl) searchClearEl.hidden = !searchInputEl.value;
    renderBody();
  });
  searchInputEl.addEventListener('input', () => {
    state.searchByTab[state.tab] = searchInputEl.value;
    if (searchClearEl) searchClearEl.hidden = !searchInputEl.value;
    if (!isComposingSearch) renderBody();
  });

  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') {
      if (cleanerCtrl?.isOpen()) {
        cleanerCtrl.close();
        return;
      }
      if (state.open) {
        closeDrawer();
      }
    }
  });

  window.addEventListener('resize', () => {
    updateFabVisibilityAndPosition();
    if (state.open) applyDesktopWindowPos();
  });

  syncSettingsInputs();
  renderAll();
}

// ============================================================================
// 酒馆魔棒菜单与扩展设置面板挂载
// ============================================================================
function mountWandMenuEntry() {
  if (document.getElementById('cj-drawer-wand-item')) return true;
  const menu = document.getElementById('extensionsMenu');
  if (!menu) return false;

  const item = document.createElement('div');
  item.id = 'cj-drawer-wand-item';
  item.className = 'list-group-item flex-container flexGap5 interactable';
  item.tabIndex = 0;
  item.setAttribute('role', 'button');
  item.innerHTML = `
    <div class="fa-solid fa-book-bookmark extensionsMenuExtensionButton"></div>
    <span>打开藏笺取书窗</span>
  `;
  item.addEventListener('click', () => {
    menu.style.display = 'none';
    openDrawer();
  });
  item.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' || ev.key === ' ') {
      ev.preventDefault();
      openDrawer();
    }
  });
  menu.appendChild(item);
  return true;
}

async function mountExtensionSettingsPanel() {
  if (document.querySelector('.cj-drawer-ext-settings')) return true;
  const host = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
  if (!host) return false;

  let html = '';
  try {
    const settingsUrl = new URL('./settings.html', import.meta.url).href;
    const res = await fetch(settingsUrl);
    if (res.ok) html = await res.text();
  } catch (_) {}
  if (!html) return false;

  const wrap = document.createElement('div');
  wrap.innerHTML = html.trim();
  const rootNode = wrap.firstElementChild;
  if (!rootNode) return false;
  host.appendChild(rootNode);

  const urlInp = document.getElementById('cj-drawer-ext-url');
  const tokInp = document.getElementById('cj-drawer-ext-token');
  const toggleSecretBtn = document.getElementById('cj-drawer-ext-toggle-secret');
  const showFabChk = document.getElementById('cj-drawer-ext-show-fab');
  const enhancePersonaChk = document.getElementById('cj-drawer-ext-enhance-persona');
  const enableCleanerChk = document.getElementById('cj-drawer-ext-enable-cleaner');
  const saveBtn = document.getElementById('cj-drawer-ext-save');
  const testBtn = document.getElementById('cj-drawer-ext-test');
  const openBtn = document.getElementById('cj-drawer-ext-open');
  const openCleanerBtn = document.getElementById('cj-drawer-ext-open-cleaner');
  const resetFabBtn = document.getElementById('cj-drawer-ext-reset-fab');
  const statusEl = document.getElementById('cj-drawer-ext-status');

  const setStatus = (text, tone = '') => {
    if (!statusEl) return;
    statusEl.textContent = text;
    statusEl.dataset.tone = tone;
  };

  syncSettingsInputs();

  toggleSecretBtn?.addEventListener('click', () => {
    if (!tokInp) return;
    const nextType = tokInp.type === 'password' ? 'text' : 'password';
    tokInp.type = nextType;
    toggleSecretBtn.textContent = nextType === 'password' ? '显示' : '隐藏';
  });

  showFabChk?.addEventListener('change', () => {
    prefs.showFab = Boolean(showFabChk.checked);
    savePrefs();
    syncSettingsInputs();
  });

  enhancePersonaChk?.addEventListener('change', () => {
    const meta = getMetaStore();
    meta.ui.enhancedEnabled = Boolean(enhancePersonaChk.checked);
    saveMetaStore();
    schedulePersonaPanelRender(10);
  });

  enableCleanerChk?.addEventListener('change', () => {
    prefs.enableCleaner = Boolean(enableCleanerChk.checked);
    savePrefs();
    syncSettingsInputs();
  });

  openCleanerBtn?.addEventListener('click', () => {
    ensureCleanerCtrl().open();
  });

  saveBtn?.addEventListener('click', () => {
    const nextUrl = normalizeBaseUrl(urlInp?.value || '');
    const nextTok = (tokInp?.value || '').trim();
    if (nextUrl !== prefs.baseUrl || nextTok !== prefs.token) {
      clearThumbCache();
      state.loadedOnce = false;
    }
    prefs.baseUrl = nextUrl;
    prefs.token = nextTok;
    prefs.showFab = Boolean(showFabChk?.checked ?? true);
    prefs.enableCleaner = Boolean(enableCleanerChk?.checked ?? false);
    savePrefs();
    syncSettingsInputs();
    setStatus('已保存在当前设备。', 'ok');
  });

  testBtn?.addEventListener('click', async () => {
    const candidateUrl = normalizeBaseUrl(urlInp?.value || prefs.baseUrl);
    const candidateTok = (tokInp?.value || prefs.token).trim();
    setStatus('正在连接藏笺书阁…');
    try {
      const [cardsRes, wbRes, prmRes, perRes] = await Promise.all([
        drawerGetJson('/api/v1/tavern/drawer/cards?page=1&pageSize=1', { baseUrl: candidateUrl, token: candidateTok }),
        drawerGetJson('/api/v1/tavern/drawer/worldbooks', { baseUrl: candidateUrl, token: candidateTok }),
        drawerGetJson('/api/v1/tavern/drawer/prompts', { baseUrl: candidateUrl, token: candidateTok }),
        drawerGetJson('/api/v1/tavern/drawer/personas', { baseUrl: candidateUrl, token: candidateTok }),
      ]);
      prefs.baseUrl = candidateUrl;
      prefs.token = candidateTok;
      savePrefs();
      syncSettingsInputs();
      const cardTotal = cardsRes.meta?.total ?? (cardsRes.data?.length || 0);
      setStatus(
        `已连通藏笺：角色 ${cardTotal} 册 · 世界书 ${wbRes.data?.length || 0} 部 · 提示词 ${prmRes.data?.length || 0} 则 · 人设 ${perRes.data?.length || 0} 份`,
        'ok'
      );
    } catch (err) {
      setStatus(err.message || '连接未成功', 'err');
    }
  });

  openBtn?.addEventListener('click', () => {
    openDrawer();
  });

  resetFabBtn?.addEventListener('click', () => {
    prefs.fabPosDesktop = null;
    prefs.fabPosMobile = null;
    prefs.showFab = true;
    savePrefs();
    syncSettingsInputs();
    setStatus('悬浮印章已归位。', 'ok');
  });

  return true;
}

function bootExtension() {
  ensureMounted();
  mountWandMenuEntry();
  mountExtensionSettingsPanel();
  initPersonaPanelEnhancer({
    getPrefs: () => prefs,
    drawerGetJson,
    drawerPostJson,
    drawerFetchRaw,
    showToast,
    openDrawerSettings: () => {
      state.connOpen = true;
      openDrawer();
    },
    refreshDrawerLibrary: async () => {
      if (state.loadedOnce || state.open) {
        await refreshLibraryData({ silent: true });
      }
    },
    onTavernPersonasChanged: () => {
      if (state.open && state.tab === 'personas') {
        renderBody();
      }
    },
  });

  // 若酒馆宿主异步挂载菜单或扩展栏，短轮询兜底挂载一次即可，不常驻消耗性能
  let tries = 0;
  const timer = setInterval(async () => {
    tries += 1;
    const wandOk = mountWandMenuEntry();
    const settingsOk = await mountExtensionSettingsPanel();
    if ((wandOk && settingsOk) || tries >= 25) {
      clearInterval(timer);
    }
  }, 400);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootExtension, { once: true });
} else {
  bootExtension();
}
