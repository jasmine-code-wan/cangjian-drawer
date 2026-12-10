// ============================================================================
// 藏笺 · 取书窗 — 酒馆 User 人设管理核心引擎（纯原创 · 零外部依赖）
// 独立人设 + 平铺系列 · 印象短签 · 场景感知三级动态置顶 · 默认问号假头像自动识别 · 相似废稿聚类
// ============================================================================

const LOCAL_META_KEY = 'cangjian_persona_meta_v1';
const DUMMY_CACHE_KEY = 'cangjian_persona_dummy_avatars_v1';
const EXT_SETTINGS_KEY = 'cangjian_persona_v1';

let stPersonasMod = null;
let stScriptMod = null;
let stModsProbed = false;

export async function ensureStModules() {
  if (stModsProbed) return { personasMod: stPersonasMod, scriptMod: stScriptMod };
  stModsProbed = true;
  try {
    stPersonasMod = await import('../../../personas.js');
  } catch (_) {
    stPersonasMod = null;
  }
  try {
    stScriptMod = await import('../../../../script.js');
  } catch (_) {
    stScriptMod = null;
  }
  return { personasMod: stPersonasMod, scriptMod: stScriptMod };
}

export function getStContext() {
  try {
    return window.SillyTavern?.getContext?.() || null;
  } catch (_) {
    return null;
  }
}

export function getPowerUser() {
  const ctx = getStContext();
  return ctx?.powerUserSettings || window.power_user || null;
}

export function getChatMetadata() {
  const ctx = getStContext();
  return ctx?.chatMetadata || stScriptMod?.chat_metadata || window.chat_metadata || null;
}

export function getActiveUserAvatar() {
  if (stPersonasMod && typeof stPersonasMod.user_avatar === 'string' && stPersonasMod.user_avatar) {
    return stPersonasMod.user_avatar;
  }
  const selectedDom = document.querySelector('#user_avatar_block .avatar-container.selected');
  const domId = selectedDom?.getAttribute('data-avatar-id');
  if (domId) return domId;
  const ctx = getStContext();
  if (typeof ctx?.userAvatar === 'string' && ctx.userAvatar) return ctx.userAvatar;
  if (typeof window.user_avatar === 'string' && window.user_avatar) return window.user_avatar;
  return '';
}

export function saveTavernSettings() {
  const ctx = getStContext();
  const fn = ctx?.saveSettingsDebounced || stScriptMod?.saveSettingsDebounced || window.saveSettingsDebounced;
  if (typeof fn === 'function') fn();
}

export function saveTavernChatMetadata() {
  const ctx = getStContext();
  const fn = ctx?.saveMetadataDebounced || window.saveMetadataDebounced;
  if (typeof fn === 'function') fn();
}

export async function buildStHeaders({ multipart = false } = {}) {
  const ctx = getStContext();
  let headers = {};
  try {
    const fn = ctx?.getRequestHeaders || stScriptMod?.getRequestHeaders || window.getRequestHeaders;
    const raw = typeof fn === 'function' ? fn(multipart ? { omitContentType: true } : undefined) : null;
    if (raw && typeof raw === 'object') headers = { ...raw };
  } catch (_) {}

  const hasCsrf = Object.keys(headers).some((k) => k.toLowerCase() === 'x-csrf-token');
  if (!hasCsrf) {
    for (const ep of ['/csrf-token', '/api/csrf-token']) {
      try {
        const r = await fetch(ep, { credentials: 'same-origin' });
        if (r.ok) {
          const d = await r.json();
          if (d?.token) {
            headers['X-CSRF-Token'] = d.token;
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
  } else if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) {
    headers['Content-Type'] = 'application/json';
  }
  return headers;
}

// ============================================================================
// 元数据存储（系列 series 与印象短签 shortTags 严格分离，不写入人设正文、零字数损耗）
// 同时保存在酒馆服务端 extensionSettings 与浏览器本地镜像，双端不丢
// ============================================================================
function createDefaultMeta() {
  return {
    version: 1,
    updatedAt: 0,
    ui: {
      enhancedEnabled: true,
      pinEnabled: true,
      wideLeft: false,
      sortOrder: 'series_asc', // 'series_asc' | 'name_asc' | 'name_desc' | 'bound_first'
      pageSize: 0, // 0 = 全部平铺一滑到底, 或 30 | 50 | 100
      collapsedSeries: [],
    },
    seriesList: [],
    items: {},
  };
}

function sanitizeMeta(raw) {
  const base = createDefaultMeta();
  if (!raw || typeof raw !== 'object') return base;
  base.updatedAt = Number(raw.updatedAt) || 0;

  if (raw.ui && typeof raw.ui === 'object') {
    base.ui.enhancedEnabled = raw.ui.enhancedEnabled !== false;
    base.ui.pinEnabled = raw.ui.pinEnabled !== false;
    base.ui.wideLeft = Boolean(raw.ui.wideLeft);
    const validSorts = ['series_asc', 'name_asc', 'name_desc', 'bound_first'];
    base.ui.sortOrder = validSorts.includes(raw.ui.sortOrder) ? raw.ui.sortOrder : 'series_asc';
    const ps = Number(raw.ui.pageSize);
    base.ui.pageSize = [0, 30, 50, 100].includes(ps) ? ps : 0;
    if (Array.isArray(raw.ui.collapsedSeries)) {
      base.ui.collapsedSeries = Array.from(
        new Set(raw.ui.collapsedSeries.map((s) => String(s ?? '').trim()).filter(Boolean))
      );
    }
  }

  const seriesSet = new Set();
  if (Array.isArray(raw.seriesList)) {
    raw.seriesList.forEach((s) => {
      const t = String(s ?? '').trim();
      if (t) seriesSet.add(t);
    });
  }

  if (raw.items && typeof raw.items === 'object') {
    for (const [avatarId, entry] of Object.entries(raw.items)) {
      if (!avatarId || !entry || typeof entry !== 'object') continue;
      const series = String(entry.series ?? '').trim();
      if (series) seriesSet.add(series);
      const shortTags = [];
      const seenTags = new Set();
      if (Array.isArray(entry.shortTags)) {
        for (const tag of entry.shortTags) {
          const clean = String(tag ?? '').trim();
          if (clean && !seenTags.has(clean)) {
            seenTags.add(clean);
            shortTags.push(clean);
          }
        }
      }
      const cangjianId = String(entry.cangjianId ?? '').trim();
      if (series || shortTags.length || cangjianId) {
        base.items[avatarId] = {
          series,
          shortTags,
          cangjianId,
          updatedAt: Number(entry.updatedAt) || 0,
        };
      }
    }
  }

  base.seriesList = Array.from(seriesSet);
  if (Array.isArray(raw.ui?.collapsedSeries)) {
    const collapsed = new Set(raw.ui.collapsedSeries.map((s) => String(s ?? '').trim()).filter(Boolean));
    base.ui.collapsedSeries = base.seriesList.filter((name) => collapsed.has(name));
  }
  return base;
}

let cachedMeta = null;

export function getMetaStore() {
  const ctx = getStContext();
  const extRoot = ctx?.extensionSettings || window.extension_settings || null;
  const serverRaw = extRoot?.[EXT_SETTINGS_KEY] || null;

  let localRaw = null;
  try {
    const txt = window.localStorage.getItem(LOCAL_META_KEY);
    if (txt) localRaw = JSON.parse(txt);
  } catch (_) {}

  if (!cachedMeta) {
    const sMeta = sanitizeMeta(serverRaw);
    const lMeta = sanitizeMeta(localRaw);
    cachedMeta = (sMeta.updatedAt || 0) >= (lMeta.updatedAt || 0) ? sMeta : lMeta;
    // 合并另一侧可能独有的条目，防止任何一端漏数据
    const other = cachedMeta === sMeta ? lMeta : sMeta;
    for (const [k, v] of Object.entries(other.items)) {
      const cur = cachedMeta.items[k];
      if (!cur || (v.updatedAt || 0) > (cur.updatedAt || 0)) {
        cachedMeta.items[k] = v;
        if (v.series && !cachedMeta.seriesList.includes(v.series)) {
          cachedMeta.seriesList.push(v.series);
        }
      }
    }
    if (extRoot && !extRoot[EXT_SETTINGS_KEY]) {
      extRoot[EXT_SETTINGS_KEY] = cachedMeta;
    }
  }
  return cachedMeta;
}

export function saveMetaStore() {
  const meta = getMetaStore();
  meta.updatedAt = Date.now();
  try {
    window.localStorage.setItem(LOCAL_META_KEY, JSON.stringify(meta));
  } catch (_) {}
  const ctx = getStContext();
  const extRoot = ctx?.extensionSettings || window.extension_settings || null;
  if (extRoot && typeof extRoot === 'object') {
    extRoot[EXT_SETTINGS_KEY] = JSON.parse(JSON.stringify(meta));
    saveTavernSettings();
  }
}

export function getPersonaMeta(avatarId) {
  const meta = getMetaStore();
  const row = meta.items[avatarId];
  return {
    series: row?.series || '',
    shortTags: Array.isArray(row?.shortTags) ? [...row.shortTags] : [],
    cangjianId: row?.cangjianId || '',
  };
}

export function updatePersonaMeta(avatarId, patch) {
  if (!avatarId) return;
  const meta = getMetaStore();
  const prev = meta.items[avatarId] || { series: '', shortTags: [], cangjianId: '', updatedAt: 0 };
  const nextSeries = patch.series !== undefined ? String(patch.series ?? '').trim() : prev.series;
  let nextTags = prev.shortTags;
  if (Array.isArray(patch.shortTags)) {
    const seen = new Set();
    nextTags = [];
    for (const t of patch.shortTags) {
      const clean = String(t ?? '').trim();
      if (clean && !seen.has(clean)) {
        seen.add(clean);
        nextTags.push(clean);
      }
    }
  }
  const nextCjId = patch.cangjianId !== undefined ? String(patch.cangjianId ?? '').trim() : prev.cangjianId;

  if (nextCjId && patch.cangjianId !== undefined && patch.relink) {
    for (const [otherId, entry] of Object.entries(meta.items)) {
      if (otherId !== avatarId && entry && entry.cangjianId === nextCjId) {
        entry.cangjianId = '';
        entry.updatedAt = Date.now();
        if (!entry.series && (!entry.shortTags || !entry.shortTags.length)) {
          delete meta.items[otherId];
        }
      }
    }
  }

  if (nextSeries && !meta.seriesList.includes(nextSeries)) {
    meta.seriesList.push(nextSeries);
  }

  if (!nextSeries && !nextTags.length && !nextCjId) {
    delete meta.items[avatarId];
  } else {
    meta.items[avatarId] = {
      series: nextSeries,
      shortTags: nextTags,
      cangjianId: nextCjId,
      updatedAt: Date.now(),
    };
  }
  saveMetaStore();
}

export function toggleCollapsedSeries(seriesName) {
  const clean = String(seriesName ?? '').trim();
  if (!clean) return false;
  const meta = getMetaStore();
  if (!Array.isArray(meta.ui.collapsedSeries)) meta.ui.collapsedSeries = [];
  const idx = meta.ui.collapsedSeries.indexOf(clean);
  let collapsed = false;
  if (idx >= 0) {
    meta.ui.collapsedSeries.splice(idx, 1);
    collapsed = false;
  } else {
    meta.ui.collapsedSeries.push(clean);
    collapsed = true;
  }
  saveMetaStore();
  return collapsed;
}

export function isSeriesCollapsed(seriesName) {
  const clean = String(seriesName ?? '').trim();
  if (!clean) return false;
  const meta = getMetaStore();
  return Array.isArray(meta.ui.collapsedSeries) && meta.ui.collapsedSeries.includes(clean);
}

export function findDuplicateCangjianBindings(localItems) {
  const byCjId = new Map();
  for (const it of localItems || []) {
    const cid = String(it?.cangjianId || '').trim();
    if (!cid) continue;
    if (!byCjId.has(cid)) byCjId.set(cid, []);
    byCjId.get(cid).push(it);
  }
  const dups = [];
  for (const [cangjianId, members] of byCjId.entries()) {
    if (members.length > 1) dups.push({ cangjianId, members });
  }
  return dups;
}

export function ensureSeriesExists(seriesName) {
  const clean = String(seriesName ?? '').trim();
  if (!clean) return '';
  const meta = getMetaStore();
  if (!meta.seriesList.includes(clean)) {
    meta.seriesList.push(clean);
    saveMetaStore();
  }
  return clean;
}

export function renameSeries(oldName, newName) {
  const from = String(oldName ?? '').trim();
  const to = String(newName ?? '').trim();
  if (!from || !to || from === to) return false;
  const meta = getMetaStore();
  meta.seriesList = Array.from(new Set(meta.seriesList.map((s) => (s === from ? to : s))));
  if (Array.isArray(meta.ui.collapsedSeries) && meta.ui.collapsedSeries.includes(from)) {
    meta.ui.collapsedSeries = Array.from(new Set(meta.ui.collapsedSeries.map((name) => (name === from ? to : name))));
  }
  if (!meta.seriesList.includes(to)) meta.seriesList.push(to);
  const now = Date.now();
  for (const row of Object.values(meta.items)) {
    if (row.series === from) {
      row.series = to;
      row.updatedAt = now;
    }
  }
  saveMetaStore();
  return true;
}

export function dissolveSeries(seriesName) {
  const target = String(seriesName ?? '').trim();
  if (!target) return false;
  const meta = getMetaStore();
  if (Array.isArray(meta.ui.collapsedSeries)) {
    meta.ui.collapsedSeries = meta.ui.collapsedSeries.filter((name) => name !== target);
  }
  meta.seriesList = meta.seriesList.filter((s) => s !== target);
  const now = Date.now();
  for (const [id, row] of Object.entries(meta.items)) {
    if (row.series === target) {
      row.series = '';
      row.updatedAt = now;
      if (!row.shortTags?.length && !row.cangjianId) {
        delete meta.items[id];
      }
    }
  }
  saveMetaStore();
  return true;
}

export function getAllSeriesNames() {
  const meta = getMetaStore();
  const set = new Set(meta.seriesList);
  for (const row of Object.values(meta.items)) {
    if (row?.series) set.add(row.series);
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
}

// ============================================================================
// 默认黑底问号头像（img/ai4.png）像素级自动识别（无真头像自动隐藏问号方块，真头像正常显示）
// ============================================================================
let defaultAvatarSig = null;
let defaultSigPromise = null;
const dummyAvatarCache = new Map(); // avatarId -> boolean (true = 默认黑问号假头像)
const probingAvatars = new Set();

function loadDummyCacheFromStorage() {
  try {
    const raw = window.localStorage.getItem(DUMMY_CACHE_KEY);
    if (!raw) return;
    const obj = JSON.parse(raw);
    if (obj && typeof obj === 'object') {
      for (const [k, v] of Object.entries(obj)) {
        if (typeof v === 'boolean') dummyAvatarCache.set(k, v);
      }
    }
  } catch (_) {}
}
loadDummyCacheFromStorage();

function persistDummyCache() {
  try {
    const obj = {};
    for (const [k, v] of dummyAvatarCache.entries()) obj[k] = v;
    window.localStorage.setItem(DUMMY_CACHE_KEY, JSON.stringify(obj));
  } catch (_) {}
}

function computeImageSignature12(img) {
  const size = 12;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const c2d = canvas.getContext('2d', { willReadFrequently: true });
  if (!c2d) return null;
  c2d.fillStyle = '#000';
  c2d.fillRect(0, 0, size, size);
  c2d.drawImage(img, 0, 0, size, size);
  const data = c2d.getImageData(0, 0, size, size).data;
  const sig = new Uint8Array(size * size);
  for (let i = 0; i < size * size; i += 1) {
    const o = i * 4;
    const a = data[o + 3] / 255;
    const lum = (data[o] * 0.299 + data[o + 1] * 0.587 + data[o + 2] * 0.114) * a;
    sig[i] = Math.round(lum);
  }
  return sig;
}

function loadImageElement(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('img load failed'));
    img.src = src;
  });
}

async function ensureDefaultAvatarSig() {
  if (defaultAvatarSig) return defaultAvatarSig;
  if (defaultSigPromise) return defaultSigPromise;
  defaultSigPromise = (async () => {
    const candidates = [stScriptMod?.default_user_avatar, '/img/ai4.png', 'img/ai4.png'].filter(Boolean);
    for (const url of candidates) {
      try {
        const img = await loadImageElement(url);
        const sig = computeImageSignature12(img);
        if (sig) {
          defaultAvatarSig = sig;
          return sig;
        }
      } catch (_) {}
    }
    return null;
  })();
  return defaultSigPromise;
}

export function getPersonaThumbUrl(avatarId) {
  if (!avatarId) return '';
  try {
    const fn = stScriptMod?.getThumbnailUrl || window.getThumbnailUrl;
    if (typeof fn === 'function') return fn('persona', avatarId);
  } catch (_) {}
  return `/thumbnail?type=persona&file=${encodeURIComponent(avatarId)}`;
}

export function isKnownDummyAvatar(avatarId) {
  if (!avatarId || avatarId === 'user-default.png') return true;
  if (dummyAvatarCache.has(avatarId)) return dummyAvatarCache.get(avatarId);
  // 尚未完成像素探测前：形如 1731234567-.png 的空白新建人设先默认视作默认头像避免黑问号闪烁，探测完如是真头像立刻自动补显
  return /^\d+-\.png$/i.test(avatarId);
}

export function invalidateAvatarDummyCache(avatarId) {
  if (!avatarId) {
    dummyAvatarCache.clear();
  } else {
    dummyAvatarCache.delete(avatarId);
  }
  persistDummyCache();
}

export async function probeDummyAvatars(avatarIds, onChanged) {
  const baseSig = await ensureDefaultAvatarSig();
  if (!baseSig) return;
  const queue = avatarIds.filter((id) => id && !dummyAvatarCache.has(id) && !probingAvatars.has(id));
  if (!queue.length) return;

  let changed = false;
  let cursor = 0;
  const workers = Array.from({ length: Math.min(4, queue.length) }, async () => {
    while (cursor < queue.length) {
      const id = queue[cursor];
      cursor += 1;
      probingAvatars.add(id);
      try {
        const prevGuess = isKnownDummyAvatar(id);
        const img = await loadImageElement(getPersonaThumbUrl(id));
        const sig = computeImageSignature12(img);
        let isDummy = false;
        if (sig) {
          let diff = 0;
          for (let i = 0; i < sig.length; i += 1) diff += Math.abs(sig[i] - baseSig[i]);
          const mad = diff / sig.length;
          isDummy = mad < 14;
        }
        dummyAvatarCache.set(id, isDummy);
        if (isDummy !== prevGuess) changed = true;
      } catch (_) {
        dummyAvatarCache.set(id, true);
      } finally {
        probingAvatars.delete(id);
      }
    }
  });

  await Promise.all(workers);
  persistDummyCache();
  if (changed && typeof onChanged === 'function') onChanged();
}

// ============================================================================
// 角色 / 群聊 / 当前聊天场景解析 & 三级场景感知动态置顶（严格遵循需求 4.1 / 4.2 / 4.3）
// ============================================================================
export function getSceneSnapshot() {
  const ctx = getStContext();
  const chars = ctx?.characters || stScriptMod?.characters || window.characters || [];
  const groups = ctx?.groups || window.groups || [];
  const rawChid = ctx?.characterId ?? stScriptMod?.this_chid ?? window.this_chid;
  const selectedGroup = ctx?.groupId ?? window.selected_group ?? null;
  const cm = getChatMetadata();
  const pu = getPowerUser();
  const activeAvatar = getActiveUserAvatar();

  const charByAvatar = new Map();
  if (Array.isArray(chars)) {
    chars.forEach((c, idx) => {
      if (!c || !c.avatar) return;
      charByAvatar.set(String(c.avatar), {
        chid: idx,
        avatar: String(c.avatar),
        name: String(c.name || c.avatar.replace(/\.png$/i, '')),
        thumbUrl: `/thumbnail?type=avatar&file=${encodeURIComponent(c.avatar)}`,
      });
    });
  }

  const groupById = new Map();
  if (Array.isArray(groups)) {
    groups.forEach((g) => {
      if (!g || !g.id) return;
      groupById.set(String(g.id), {
        id: String(g.id),
        name: String(g.name || g.id),
      });
    });
  }

  let currentChar = null;
  let currentGroup = null;
  if (selectedGroup && groupById.has(String(selectedGroup))) {
    currentGroup = groupById.get(String(selectedGroup));
  } else if (rawChid !== undefined && rawChid !== null && rawChid !== '' && Number.isFinite(Number(rawChid))) {
    const chObj = chars[Number(rawChid)];
    if (chObj?.avatar) {
      currentChar = charByAvatar.get(String(chObj.avatar)) || {
        chid: Number(rawChid),
        avatar: String(chObj.avatar),
        name: String(chObj.name || chObj.avatar.replace(/\.png$/i, '')),
        thumbUrl: `/thumbnail?type=avatar&file=${encodeURIComponent(chObj.avatar)}`,
      };
    }
  }

  const chatLockedPersona = typeof cm?.persona === 'string' && cm.persona ? cm.persona : '';
  const defaultPersona = typeof pu?.default_persona === 'string' && pu.default_persona ? pu.default_persona : '';
  const currentSceneName = currentGroup
    ? `群聊：${currentGroup.name}`
    : currentChar
      ? currentChar.name
      : '';

  return {
    charByAvatar,
    groupById,
    currentChar,
    currentGroup,
    currentSceneName,
    chatLockedPersona,
    defaultPersona,
    activeAvatar,
  };
}

export function buildAllPersonaItems() {
  const pu = getPowerUser();
  if (!pu || !pu.personas || typeof pu.personas !== 'object') {
    return { items: [], scene: getSceneSnapshot(), pinned: { tier: 'off', label: '', ids: [] } };
  }

  const scene = getSceneSnapshot();
  const meta = getMetaStore();
  const descriptions = pu.persona_descriptions || {};

  const items = Object.keys(pu.personas).map((avatarId) => {
    const name = String(pu.personas[avatarId] || avatarId);
    const descObj = descriptions[avatarId] || {};
    const description = String(descObj.description || '');
    const title = String(descObj.title || '').trim();
    const lorebook = String(descObj.lorebook || '').trim();
    const connections = Array.isArray(descObj.connections) ? descObj.connections : [];
    const pMeta = getPersonaMeta(avatarId);

    const boundValid = [];
    const boundOrphans = [];
    let isBoundToCurrentCharOrGroup = false;

    for (const conn of connections) {
      if (!conn || !conn.id) continue;
      const cid = String(conn.id);
      if (conn.type === 'group') {
        const grp = scene.groupById.get(cid);
        if (grp) {
          const isCur = Boolean(scene.currentGroup && scene.currentGroup.id === cid);
          if (isCur) isBoundToCurrentCharOrGroup = true;
          boundValid.push({ type: 'group', id: cid, name: `群聊·${grp.name}`, thumbUrl: '', isCurrent: isCur });
        } else {
          boundOrphans.push({ type: 'group', id: cid, name: cid });
        }
      } else {
        const ch = scene.charByAvatar.get(cid);
        if (ch) {
          const isCur = Boolean(scene.currentChar && scene.currentChar.avatar === cid);
          if (isCur) isBoundToCurrentCharOrGroup = true;
          boundValid.push({ type: 'character', id: cid, name: ch.name, thumbUrl: ch.thumbUrl, isCurrent: isCur });
        } else {
          boundOrphans.push({ type: 'character', id: cid, name: cid.replace(/\.png$/i, '') });
        }
      }
    }

    const isLockedToCurrentChat = Boolean(scene.chatLockedPersona && scene.chatLockedPersona === avatarId);
    const isSceneBound = isBoundToCurrentCharOrGroup || isLockedToCurrentChat;
    const isDefault = Boolean(scene.defaultPersona && scene.defaultPersona === avatarId);
    const isActive = Boolean(scene.activeAvatar && scene.activeAvatar === avatarId);

    return {
      avatarId,
      name,
      description,
      charCount: [...description].length,
      title,
      lorebook,
      series: pMeta.series,
      shortTags: pMeta.shortTags,
      cangjianId: pMeta.cangjianId,
      boundValid,
      boundOrphans,
      isBoundToCurrentCharOrGroup,
      isLockedToCurrentChat,
      isSceneBound,
      isDefault,
      isActive,
      isDummyAvatar: isKnownDummyAvatar(avatarId),
      thumbUrl: getPersonaThumbUrl(avatarId),
    };
  });

  // 严格按 4.1 计算三级动态置顶
  let pinned = { tier: 'off', label: '', ids: [] };
  if (meta.ui.pinEnabled) {
    const sceneBoundItems = items.filter((it) => it.isSceneBound);
    // 聊天锁定优先排前，其次当前角色/群聊绑定
    sceneBoundItems.sort((a, b) => Number(b.isLockedToCurrentChat) - Number(a.isLockedToCurrentChat));

    if (sceneBoundItems.length > 0) {
      pinned = {
        tier: 'bound',
        label: scene.currentSceneName ? `当前场景绑定 · ${scene.currentSceneName}` : '当前聊天绑定',
        ids: sceneBoundItems.map((it) => it.avatarId),
      };
    } else {
      const defItem = items.find((it) => it.isDefault);
      if (defItem) {
        pinned = {
          tier: 'default',
          label: '默认人设（当前场景未单独绑定）',
          ids: [defItem.avatarId],
        };
      } else {
        const actItem = items.find((it) => it.isActive);
        if (actItem) {
          pinned = {
            tier: 'active',
            label: '当前使用中',
            ids: [actItem.avatarId],
          };
        }
      }
    }
  }

  return { items, scene, pinned };
}

// ============================================================================
// 酒馆原生人设操作封装：无副作用切换（保护原有绑定）、新建、更新、解绑角色、安全串行删除
// ============================================================================
export async function selectPersonaPreservingBindings(avatarId) {
  if (!avatarId) return;
  await ensureStModules();
  const pu = getPowerUser();
  const prevAutoLock = pu ? pu.persona_auto_lock : undefined;

  // 核心保护（需求 4.1 & 4.2）：在人设列表点击查看或临时切换其他人设时，
  // 绝不因酒馆全局开启了「自动将选择的用户设定绑定到聊天」而篡改当前聊天的原有绑定关系！
  if (pu && prevAutoLock) {
    pu.persona_auto_lock = false;
  }

  try {
    if (typeof stPersonasMod?.setUserAvatar === 'function') {
      await stPersonasMod.setUserAvatar(avatarId, { navigateToCurrent: false });
    } else {
      // 兜底：通过隐藏的原生 #user_avatar_block 节点触发酒馆委托点击
      const host = document.getElementById('user_avatar_block');
      if (host) {
        let proxy = host.querySelector(`.avatar-container[data-avatar-id="${CSS.escape(avatarId)}"]`);
        let tempCreated = false;
        if (!proxy) {
          proxy = document.createElement('div');
          proxy.className = 'avatar-container';
          proxy.setAttribute('data-avatar-id', avatarId);
          proxy.style.display = 'none';
          host.appendChild(proxy);
          tempCreated = true;
        }
        proxy.click();
        if (tempCreated) setTimeout(() => proxy.remove(), 50);
      }
    }
  } finally {
    if (pu && prevAutoLock !== undefined) {
      pu.persona_auto_lock = prevAutoLock;
      const autoChk = document.getElementById('persona_auto_lock');
      if (autoChk) autoChk.checked = Boolean(prevAutoLock);
    }
  }
}

export async function refreshNativePersonaList(openAtAvatarId = '') {
  await ensureStModules();
  if (typeof stPersonasMod?.getUserAvatars === 'function') {
    await stPersonasMod.getUserAvatars(true, openAtAvatarId);
  }
  if (typeof stPersonasMod?.updatePersonaUIStates === 'function') {
    stPersonasMod.updatePersonaUIStates();
  }
  if (typeof stPersonasMod?.updatePersonaConnectionsAvatarList === 'function') {
    stPersonasMod.updatePersonaConnectionsAvatarList();
  }
}

export async function createIndependentTavernPersona({
  name,
  description = '',
  title = '',
  series = '',
  shortTags = [],
  cangjianId = '',
  avatarBlob = null,
}) {
  await ensureStModules();
  const cleanName = String(name ?? '').trim();
  if (!cleanName) throw new Error('人设姓名不能为空');

  const asciiSlug = cleanName.replace(/[^a-zA-Z0-9]/g, '');
  const requestedId = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}${asciiSlug ? '-' + asciiSlug : ''}.png`;

  let blobToUpload = avatarBlob;
  if (!blobToUpload) {
    const defaultUrl = stScriptMod?.default_user_avatar || '/img/ai4.png';
    const r = await fetch(defaultUrl);
    if (!r.ok) throw new Error('读取酒馆默认头像模板未成功');
    blobToUpload = await r.blob();
  }

  const file = new File([blobToUpload], 'avatar.png', { type: blobToUpload.type || 'image/png' });
  const form = new FormData();
  form.append('avatar', file);
  form.append('overwrite_name', requestedId);

  const headers = await buildStHeaders({ multipart: true });
  const upRes = await fetch('/api/avatars/upload', {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    cache: 'no-cache',
    body: form,
  });
  if (!upRes.ok) {
    throw new Error(`创建人设头像文件未成功（状态 ${upRes.status}）`);
  }
  const upData = await upRes.json().catch(() => ({}));
  const finalAvatarId = String(upData?.path || requestedId);

  if (typeof stPersonasMod?.initPersona === 'function') {
    await stPersonasMod.initPersona(finalAvatarId, cleanName, String(description ?? ''), String(title ?? ''));
  } else {
    const pu = getPowerUser();
    if (!pu) throw new Error('未读取到酒馆人设配置');
    pu.personas[finalAvatarId] = cleanName;
    pu.persona_descriptions[finalAvatarId] = {
      description: String(description ?? ''),
      position: 0,
      depth: 2,
      role: 0,
      lorebook: '',
      connections: [],
      title: String(title ?? ''),
    };
    saveTavernSettings();
  }

  if (avatarBlob) {
    dummyAvatarCache.set(finalAvatarId, false);
    persistDummyCache();
  } else {
    dummyAvatarCache.set(finalAvatarId, true);
    persistDummyCache();
  }

  updatePersonaMeta(finalAvatarId, { series, shortTags, cangjianId });
  await refreshNativePersonaList(finalAvatarId);
  return finalAvatarId;
}

export async function updateExistingTavernPersona(
  avatarId,
  { name, description, series, shortTags, cangjianId, avatarBlob = null }
) {
  await ensureStModules();
  const pu = getPowerUser();
  if (!pu || !pu.personas?.[avatarId]) throw new Error('未找到要更新的酒馆人设');

  if (name !== undefined && String(name).trim()) {
    pu.personas[avatarId] = String(name).trim();
  }
  if (!pu.persona_descriptions[avatarId]) {
    pu.persona_descriptions[avatarId] = {
      description: '',
      position: 0,
      depth: 2,
      role: 0,
      lorebook: '',
      connections: [],
      title: '',
    };
  }
  if (description !== undefined) {
    pu.persona_descriptions[avatarId].description = String(description ?? '');
  }

  if (avatarBlob) {
    const file = new File([avatarBlob], 'avatar.png', { type: avatarBlob.type || 'image/png' });
    const form = new FormData();
    form.append('avatar', file);
    form.append('overwrite_name', avatarId);
    const headers = await buildStHeaders({ multipart: true });
    const upRes = await fetch('/api/avatars/upload', {
      method: 'POST',
      credentials: 'same-origin',
      headers,
      cache: 'no-cache',
      body: form,
    });
    if (upRes.ok) {
      dummyAvatarCache.set(avatarId, false);
      persistDummyCache();
    }
  }

  // 若更新的正是当前激活人设，同步刷新右侧编辑框
  if (getActiveUserAvatar() === avatarId) {
    pu.persona_description = pu.persona_descriptions[avatarId].description;
    const descEl = document.getElementById('persona_description');
    if (descEl) {
      descEl.value = pu.persona_description;
      descEl.dispatchEvent(new Event('input', { bubbles: true }));
    }
    const nameEl = document.getElementById('your_name');
    if (nameEl) nameEl.textContent = pu.personas[avatarId];
  }

  saveTavernSettings();
  updatePersonaMeta(avatarId, { series, shortTags, cangjianId });
  await refreshNativePersonaList(avatarId);
}

export function removePersonaConnection(avatarId, connType, connId) {
  const pu = getPowerUser();
  const desc = pu?.persona_descriptions?.[avatarId];
  if (!desc || !Array.isArray(desc.connections)) return false;
  const before = desc.connections.length;
  desc.connections = desc.connections.filter((c) => !(c && c.type === connType && String(c.id) === String(connId)));
  if (desc.connections.length === before) return false;
  saveTavernSettings();
  if (typeof stPersonasMod?.updatePersonaConnectionsAvatarList === 'function') {
    stPersonasMod.updatePersonaConnectionsAvatarList();
  }
  if (typeof stPersonasMod?.updatePersonaUIStates === 'function') {
    stPersonasMod.updatePersonaUIStates();
  }
  return true;
}

export function cleanOrphanConnections(avatarId, validSet) {
  const pu = getPowerUser();
  const desc = pu?.persona_descriptions?.[avatarId];
  if (!desc || !Array.isArray(desc.connections)) return 0;
  const before = desc.connections.length;
  desc.connections = desc.connections.filter((c) => c && validSet.has(`${c.type}:${c.id}`));
  const removed = before - desc.connections.length;
  if (removed > 0) {
    saveTavernSettings();
    if (typeof stPersonasMod?.updatePersonaConnectionsAvatarList === 'function') {
      stPersonasMod.updatePersonaConnectionsAvatarList();
    }
    if (typeof stPersonasMod?.updatePersonaUIStates === 'function') {
      stPersonasMod.updatePersonaUIStates();
    }
  }
  return removed;
}

export async function deletePersonasSerial(avatarIds, onProgress) {
  await ensureStModules();
  const pu = getPowerUser();
  const cm = getChatMetadata();
  const meta = getMetaStore();
  let deleted = 0;
  const failed = [];

  for (let i = 0; i < avatarIds.length; i += 1) {
    const id = avatarIds[i];
    const pName = pu?.personas?.[id] || id;
    if (typeof onProgress === 'function') onProgress(i + 1, avatarIds.length, pName);

    try {
      const headers = await buildStHeaders();
      const res = await fetch('/api/avatars/delete', {
        method: 'POST',
        credentials: 'same-origin',
        headers,
        body: JSON.stringify({ avatar: id }),
      });
      if (!res.ok) {
        failed.push({ id, name: pName, reason: `状态 ${res.status}` });
        continue;
      }
      if (pu?.personas) delete pu.personas[id];
      if (pu?.persona_descriptions) delete pu.persona_descriptions[id];
      if (pu && pu.default_persona === id) pu.default_persona = null;
      if (cm && cm.persona === id) {
        delete cm.persona;
        saveTavernChatMetadata();
      }
      delete meta.items[id];
      dummyAvatarCache.delete(id);
      deleted += 1;
    } catch (err) {
      failed.push({ id, name: pName, reason: err?.message || '请求未成功' });
    }
  }

  saveMetaStore();
  persistDummyCache();
  saveTavernSettings();
  await refreshNativePersonaList(getActiveUserAvatar());
  return { deleted, failed };
}

// ============================================================================
// 90% 雷同旧模板人设本地快速聚类（自动隐去人设自身名字后再比对正文重合度）
// ============================================================================
function buildMaskedShingles(name, description) {
  let text = String(description ?? '');
  const cleanName = String(name ?? '').trim();
  if (cleanName.length >= 2) {
    text = text.split(cleanName).join('§');
  }
  // 去掉空白与常见标点，保留纯正文骨架
  const compact = text.replace(/[\s\p{P}\p{S}]+/gu, '').toLowerCase();
  if (compact.length < 24) return null;

  const k = 4;
  const total = compact.length - k + 1;
  // 超长人设（如上万字）均匀采样最多 360 个特征片段，保证 150 个人设两两比对在 10 毫秒内完成
  const step = Math.max(1, Math.floor(total / 360));
  const set = new Set();
  for (let i = 0; i < total; i += step) {
    set.add(compact.slice(i, i + k));
  }
  return set;
}

function diceSimilarity(setA, setB) {
  if (!setA || !setB || !setA.size || !setB.size) return 0;
  // 长度差距过大直接跳过
  const ratio = Math.min(setA.size, setB.size) / Math.max(setA.size, setB.size);
  if (ratio < 0.55) return 0;
  const [small, large] = setA.size <= setB.size ? [setA, setB] : [setB, setA];
  let hit = 0;
  for (const token of small) {
    if (large.has(token)) hit += 1;
  }
  return (2 * hit) / (setA.size + setB.size);
}

export function clusterSimilarPersonas(personaItems, threshold = 0.78) {
  const prepared = personaItems
    .map((item) => ({
      item,
      shingles: buildMaskedShingles(item.name, item.description),
    }))
    .filter((x) => x.shingles !== null);

  const n = prepared.length;
  if (n < 2) return [];

  const parent = Array.from({ length: n }, (_, i) => i);
  const maxSimWithPeer = new Array(n).fill(0);

  const find = (x) => {
    let cur = x;
    while (parent[cur] !== cur) {
      parent[cur] = parent[parent[cur]];
      cur = parent[cur];
    }
    return cur;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  for (let i = 0; i < n; i += 1) {
    for (let j = i + 1; j < n; j += 1) {
      const sim = diceSimilarity(prepared[i].shingles, prepared[j].shingles);
      if (sim >= threshold) {
        union(i, j);
        if (sim > maxSimWithPeer[i]) maxSimWithPeer[i] = sim;
        if (sim > maxSimWithPeer[j]) maxSimWithPeer[j] = sim;
      }
    }
  }

  const groupsMap = new Map();
  for (let i = 0; i < n; i += 1) {
    const root = find(i);
    if (!groupsMap.has(root)) groupsMap.set(root, []);
    groupsMap.get(root).push({
      item: prepared[i].item,
      similarity: Math.round(maxSimWithPeer[i] * 100),
    });
  }

  const clusters = [];
  for (const members of groupsMap.values()) {
    if (members.length < 2) continue;
    // 在组内把正在使用/默认/已绑定有效角色的排在最前（作为建议保留项）
    members.sort((a, b) => {
      const score = (m) =>
        (m.item.isActive ? 100 : 0) +
        (m.item.isSceneBound ? 50 : 0) +
        (m.item.isDefault ? 40 : 0) +
        (m.item.boundValid.length > 0 ? 20 : 0) +
        (m.item.series ? 5 : 0);
      return score(b) - score(a) || a.item.name.localeCompare(b.item.name, 'zh-Hans-CN');
    });
    const avgSim = Math.round(members.reduce((acc, m) => acc + m.similarity, 0) / members.length);
    clusters.push({
      avgSimilarity: avgSim,
      members,
    });
  }

  clusters.sort((a, b) => b.members.length - a.members.length || b.avgSimilarity - a.avgSimilarity);
  return clusters;
}
