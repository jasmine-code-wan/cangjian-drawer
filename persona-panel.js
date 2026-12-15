// ============================================================================
// 藏笺 · 书匣 — 酒馆原生「用户设定管理」面板原地增强与轻快双向互通视图
// 常驻场景置顶 · 系列默认收起与一键直达 · 整列自然滚动 · 最新优先 · 纯化搜索 · 轻快互通与双边换图检测
// ============================================================================

import {
  ensureStModules,
  getStContext,
  getPowerUser,
  getActiveUserAvatar,
  getMetaStore,
  saveMetaStore,
  getPersonaMeta,
  updatePersonaMeta,
  touchPersonaTimestamp,
  toggleCollapsedSeries,
  isSeriesCollapsed,
  togglePinSeries,
  isSeriesPinnedTop,
  findDuplicateCangjianBindings,
  ensureSeriesExists,
  renameSeries,
  dissolveSeries,
  getAllSeriesNames,
  getOrderedSeriesNames,
  invalidateAvatarDummyCache,
  invalidateLocalAvatarSigCache,
  computeLocalAvatarSig,
  compareAvatarVisualSimilarity,
  sha256BytesHex,
  probeDummyAvatars,
  buildAllPersonaItems,
  selectPersonaPreservingBindings,
  createIndependentTavernPersona,
  updateExistingTavernPersona,
  removePersonaConnection,
  cleanOrphanConnections,
  deletePersonasSerial,
  fetchTavernLorebookJson,
} from './persona-core.js';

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
  ta.focus();
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch (_) {
    ok = false;
  }
  ta.remove();
  return ok;
}

function triggerJsonDownload(obj, filename) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json;charset=utf-8' });
  if (typeof bridge?.saveBlobFileSmart === 'function') {
    return bridge.saveBlobFileSmart(blob, filename);
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 15000);
  return Promise.resolve({ ok: true, mode: 'download' });
}

const SNIPPET_KEY_PREFIX_RE =
  /^(?:basic[_\s]*info|profile|info|user[_\s]*info|persona|name|chinese[_\s]*name|english[_\s]*name|full[_\s]*name|alias|aliases|nickname|nick|age|gender|sex|birthday|birth|height|weight|appearance|identity|occupation|role|background|personality|姓名|名字|昵称|别名|年龄|性别|身高|体重|生日|身份|职业|基础信息|基本信息|基本身份|人物设定)\s*[:：=]\s*/i;

const SNIPPET_NOISE_HEADING_RE =
  /^(?:基础信息|基本信息|基本身份|人物设定|个人资料|角色信息|外貌特征|性格特点|背景设定|设定信息|basic[_\s]*info|profile|user[_\s]*info|persona|info)$/i;

function makeSnippet(description, personaName = '') {
  let clean = String(description ?? '');
  if (!clean.trim()) return '';

  // 1. 剥离 <xml> / </xml> 尖括号标签与 Markdown 符号
  clean = clean
    .replace(/<\/?[a-zA-Z0-9_\-\u4e00-\u9fa5][^>\n]{0,40}>/g, ' ')
    .replace(/\r?\n+/g, ' · ')
    .replace(/[`*_~]+/g, '')
    .replace(/(?:^|·\s*)#+\s*/g, ' · ')
    .replace(/(?:^|·\s*)[•\-—*]\s+/g, ' · ')
    .replace(/\s+/g, ' ')
    .trim();

  // 2. 剥离【块头】、重复人设名与英文/中文属性键前缀
  const pName = String(personaName ?? '').trim();
  const escName = pName ? pName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : '';
  const segs = clean
    .split('·')
    .map((rawSeg) => {
      let s = rawSeg.trim();
      for (let i = 0; i < 4; i += 1) {
        const before = s;
        s = s
          .replace(/^【[^】]{1,14}】\s*/g, '')
          .replace(/^\[[^\]]{1,16}\]\s*/g, '')
          .replace(/^#+\s*/g, '')
          .replace(/^[\-—:：•|/\s]+/, '')
          .replace(SNIPPET_KEY_PREFIX_RE, '')
          .trim();
        if (escName) {
          s = s.replace(new RegExp(`^${escName}(?:\\s*[:：=\\-—/|]\\s*|\\s+|$)`, 'i'), '').trim();
        }
        if (s === before) break;
      }
      return s.replace(/^[\-—:：•|/\s]+|[\-—:：•|/\s]+$/g, '').trim();
    })
    .filter((s) => s && !SNIPPET_NOISE_HEADING_RE.test(s));

  clean = segs.join(' · ').replace(/\s*·(?:\s*·)+\s*/g, ' · ').trim();
  if (!clean) return '';
  return [...clean].length > 44 ? [...clean].slice(0, 44).join('') + '…' : clean;
}

function shortSnippet(text, maxLen = 48) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  return [...s].length > maxLen ? [...s].slice(0, maxLen).join('') + '…' : s;
}

let bridge = null;
let mounted = false;
let renderTimer = null;
let descTouchTimer = null;
const lastKnownNames = new Map();

const uiState = {
  searchQuery: '',
  seriesFilter: '', // '' = 全部 | '__standalone__' = 仅独立人设 | 具体系列名
  seriesPopoverOpen: false,
  shortTagFilter: '', // '' = 全部 | '__untagged__' = 未打短签 | 具体短签
  tagPopoverOpen: false,
  openSeriesMenu: '', // 当前展开「···」菜单的系列名
  batchMode: false,
  selectedIds: new Set(),
  lastClickedId: '',
  addingShortTag: false,
  openedActiveAvatarId: '',
  mobileListCollapsed: false,
  modal: null,
};

let headerToolsEl = null;
let leftHostEl = null;
let composingSearchInput = null;
let composingHubSearchInput = null;
let rightMetaEl = null;
let rightConnEl = null;
let modalRootEl = null;
let globalModalRootEl = null;
let activeModalHostEl = null;

function notifyToast(msg) {
  if (bridge?.showToast) {
    bridge.showToast(msg);
  }
}

export function schedulePersonaPanelRender(delayMs = 40) {
  if (renderTimer) clearTimeout(renderTimer);
  renderTimer = setTimeout(() => {
    renderTimer = null;
    renderPersonaPanel();
  }, delayMs);
}

// ============================================================================
// 挂载原生 #PersonaManagement 内部增强节点（保留全部原生节点在文档中）
// ============================================================================
function ensurePanelNodes() {
  const panel = document.getElementById('PersonaManagement');
  const block = document.getElementById('persona-management-block');
  if (!panel || !block) return false;

  const leftCol = block.querySelector('.persona_management_left_column');
  const rightCol = block.querySelector('.persona_management_right_column');
  if (!leftCol || !rightCol) return false;

  // 1. 顶部工具按钮（⇄ 藏笺互通 | 宽屏名册）
  if (!headerToolsEl || !panel.contains(headerToolsEl)) {
    const backupBtn = document.getElementById('personas_backup');
    const topBtnRow = backupBtn?.parentElement;
    headerToolsEl = document.createElement('div');
    headerToolsEl.id = 'cj-pm-header-tools';
    headerToolsEl.className = 'cj-pm-header-tools';
    headerToolsEl.addEventListener('click', onHeaderToolsClick);
    if (topBtnRow) {
      topBtnRow.insertBefore(headerToolsEl, topBtnRow.firstChild);
    } else {
      panel.insertBefore(headerToolsEl, block);
    }
  }

  // 2. 左栏覆盖宿主（独立滚动，不随右栏跑偏）
  if (!leftHostEl || !leftCol.contains(leftHostEl)) {
    leftHostEl = document.createElement('div');
    leftHostEl.id = 'cj-pm-left-host';
    leftHostEl.className = 'cj-pm-left-host';
    leftHostEl.addEventListener('click', onLeftHostClick);
    leftHostEl.addEventListener('compositionstart', (e) => {
      if (e.target.id === 'cj-pm-search-input') composingSearchInput = e.target;
    });
    leftHostEl.addEventListener('compositionend', (e) => {
      if (e.target !== composingSearchInput) return;
      composingSearchInput = null;
      uiState.searchQuery = e.target.value;
      schedulePersonaPanelRender(0);
    });
    leftHostEl.addEventListener('input', onLeftHostInput);
    leftHostEl.addEventListener('change', onLeftHostChange);
    leftCol.appendChild(leftHostEl);
  }

  // 3. 右栏双行属性条（系列下拉 + 入藏/已关联 + 短签快选）
  const controls = document.getElementById('persona_controls');
  if (controls && (!rightMetaEl || !rightCol.contains(rightMetaEl))) {
    rightMetaEl = document.createElement('div');
    rightMetaEl.id = 'cj-pm-right-meta';
    rightMetaEl.className = 'cj-pm-right-meta';
    rightMetaEl.addEventListener('mousedown', (e) => {
      if (e.target.closest('[data-pm-act="quick-pick-short-tag"]')) {
        e.preventDefault();
      }
    });
    rightMetaEl.addEventListener('click', onRightMetaClick);
    rightMetaEl.addEventListener('change', onRightMetaChange);
    rightMetaEl.addEventListener('keydown', onRightMetaKeydown);
    rightMetaEl.addEventListener('focusout', onRightMetaFocusOut);
    controls.insertAdjacentElement('afterend', rightMetaEl);
  }

  // 4. 右栏「链接」下方直观显示绑定的角色真名与头像卡片
  const connBtns = document.getElementById('persona_connections_buttons');
  if (connBtns && (!rightConnEl || !rightCol.contains(rightConnEl))) {
    rightConnEl = document.createElement('div');
    rightConnEl.id = 'cj-pm-conn-cards';
    rightConnEl.className = 'cj-pm-conn-cards';
    rightConnEl.addEventListener('click', onRightConnClick);
    const infoBlock = document.getElementById('persona_connections_info_block');
    const anchor = infoBlock || connBtns;
    anchor.insertAdjacentElement('afterend', rightConnEl);
  }

  // 5. 轻量模态框宿主
  if (!modalRootEl || !panel.contains(modalRootEl)) {
    modalRootEl = document.createElement('div');
    modalRootEl.id = 'cj-pm-modal-root';
    modalRootEl.className = 'cj-pm-modal-root';
    modalRootEl.hidden = true;
    bindModalHostEvents(modalRootEl);
    panel.appendChild(modalRootEl);
  }

  return true;
}

function bindModalHostEvents(el) {
  el.addEventListener('click', onModalClick);
  el.addEventListener('change', onModalChange);
  el.addEventListener('input', onModalInput);
  el.addEventListener('keydown', onModalKeydown);
  el.addEventListener('compositionstart', (e) => {
    if (e.target.id === 'cj-pm-hub-search') composingHubSearchInput = e.target;
  });
  el.addEventListener('compositionend', (e) => {
    if (e.target !== composingHubSearchInput) return;
    composingHubSearchInput = null;
    if (uiState.modal?.type === 'cj-hub') {
      uiState.modal.searchQuery = e.target.value;
      rerenderHubModalInPlace(uiState.modal);
    }
  });
}

// ============================================================================
// 主渲染流程（保留滚动条位置与焦点，零跳动）
// ============================================================================
export function renderPersonaPanel() {
  if (!ensurePanelNodes()) return;

  const panel = document.getElementById('PersonaManagement');
  const meta = getMetaStore();
  const enhanced = meta.ui.enhancedEnabled !== false;

  panel.classList.toggle('cj-pm-enhanced', enhanced);
  panel.classList.toggle('cj-pm-wide', Boolean(enhanced && meta.ui.wideLeft));

  renderHeaderTools(enhanced, meta.ui.wideLeft);

  if (!enhanced) {
    if (headerToolsEl) headerToolsEl.hidden = true;
    if (leftHostEl) leftHostEl.hidden = true;
    if (rightMetaEl) rightMetaEl.hidden = true;
    if (rightConnEl) rightConnEl.hidden = true;
    return;
  }

  if (headerToolsEl) headerToolsEl.hidden = false;
  if (leftHostEl) leftHostEl.hidden = false;
  if (rightMetaEl) rightMetaEl.hidden = false;
  if (rightConnEl) rightConnEl.hidden = false;

  const snapshot = buildAllPersonaItems();
  const { items, scene, pinned } = snapshot;

  // 侦测原生改名以自动刷新「最新优先」活跃时间
  let touchedRenamed = false;
  for (const it of items) {
    const prevName = lastKnownNames.get(it.avatarId);
    if (prevName !== undefined && prevName !== it.name) {
      touchPersonaTimestamp(it.avatarId);
      it.touchedAt = Date.now();
      it.recencyTs = Math.max(it.recencyTs, it.touchedAt);
      touchedRenamed = true;
    }
    lastKnownNames.set(it.avatarId, it.name);
  }
  if (touchedRenamed) {
    const validNow = new Set(items.map((x) => x.avatarId));
    for (const k of Array.from(lastKnownNames.keys())) {
      if (!validNow.has(k)) lastKnownNames.delete(k);
    }
  }

  // 清理已不存在于酒馆的选中项
  const validIdSet = new Set(items.map((it) => it.avatarId));
  for (const selId of Array.from(uiState.selectedIds)) {
    if (!validIdSet.has(selId)) uiState.selectedIds.delete(selId);
  }

  probeDummyAvatars(
    items.map((it) => it.avatarId),
    () => schedulePersonaPanelRender(60)
  );

  renderLeftColumn(items, scene, pinned, meta);
  renderRightEnhancements(items, scene);
}

function renderHeaderTools(enhanced, wideLeft) {
  if (!headerToolsEl) return;
  if (!enhanced) {
    headerToolsEl.innerHTML = '';
    return;
  }
  headerToolsEl.innerHTML = `
    <button type="button" class="menu_button menu_button_icon cj-pm-top-btn" data-pm-act="open-sync-modal" title="与藏笺人设卷双向互通（从藏笺取入 / 收入藏笺）">
      <i class="fa-solid fa-arrows-rotate"></i>
      <span>藏笺互通</span>
    </button>
    <button type="button" class="menu_button menu_button_icon cj-pm-top-btn cj-pm-top-btn--icon cj-pm-desktop-only ${wideLeft ? 'is-active' : ''}" data-pm-act="toggle-wide" title="${wideLeft ? '恢复标准左右栏宽' : '加宽左侧人设名册栏'}">
      <i class="fa-solid fa-arrows-left-right"></i>
    </button>
  `;
}

// ============================================================================
// 纯化搜索（仅搜姓名 / 绑定角色或群聊 / 系列）与四档排序
// ============================================================================
function scoreIdentitySearch(it, qLower) {
  if (!qLower) return 1;
  const nameLower = String(it.name || '').trim().toLowerCase();
  if (nameLower.startsWith(qLower)) return 3;
  if (nameLower.includes(qLower)) return 2;
  const seriesLower = String(it.series || '').trim().toLowerCase();
  if (seriesLower && seriesLower.includes(qLower)) return 1;
  const boundHay = [...(it.boundValid || []), ...(it.boundOrphans || [])]
    .map((b) => String(b.name || ''))
    .join(' ')
    .toLowerCase();
  if (boundHay.includes(qLower)) return 1;
  return 0;
}

function compareBySortOrder(a, b, sortOrder) {
  if (sortOrder === 'name_desc') {
    return b.name.localeCompare(a.name, 'zh-Hans-CN');
  }
  if (sortOrder === 'name_asc') {
    return a.name.localeCompare(b.name, 'zh-Hans-CN');
  }
  if (sortOrder === 'bound_first') {
    const diff = Number(b.boundValid.length > 0) - Number(a.boundValid.length > 0);
    if (diff !== 0) return diff;
    return a.name.localeCompare(b.name, 'zh-Hans-CN');
  }
  // recent_desc（默认最新优先）
  const tsDiff = (b.recencyTs || 0) - (a.recencyTs || 0);
  if (tsDiff !== 0) return tsDiff;
  const ordDiff = (b.orderIndex || 0) - (a.orderIndex || 0);
  if (ordDiff !== 0) return ordDiff;
  return a.name.localeCompare(b.name, 'zh-Hans-CN');
}

function sortPersonaItems(list, sortOrder) {
  return [...list].sort((a, b) => compareBySortOrder(a, b, sortOrder));
}

function collectShortTagStats(items) {
  const freq = new Map();
  let untaggedCount = 0;
  for (const it of items) {
    if (!it.shortTags || !it.shortTags.length) {
      untaggedCount += 1;
    } else {
      for (const tg of it.shortTags) {
        freq.set(tg, (freq.get(tg) || 0) + 1);
      }
    }
  }
  const tags = Array.from(freq.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-Hans-CN'))
    .map(([tag, count]) => ({ tag, count }));
  return { tags, untaggedCount };
}

export function syncPersonaThemeSurfaces() {
  const applyFn = bridge?.applyThemeToSurface;
  if (typeof applyFn !== 'function') return;
  if (leftHostEl) applyFn(leftHostEl);
  if (modalRootEl) applyFn(modalRootEl);
  if (globalModalRootEl) applyFn(globalModalRootEl);
}

function renderPersonaCard(it, { inPinnedZone = false, showSeriesBadge = false, isTempActive = false } = {}) {
  const checked = uiState.selectedIds.has(it.avatarId);
  const selectedClass = it.isActive ? 'is-selected' : '';
  const boundSceneClass = it.isSceneBound ? 'is-scene-bound' : '';
  const pinnedCardClass = inPinnedZone ? 'is-pinned-card' : '';

  const statusBadges = [];
  if (it.isLockedToCurrentChat) {
    statusBadges.push(
      `<span class="cj-pm-pill cj-pm-pill--bound" title="已锁定到当前打开的这份聊天记录"><i class="fa-solid fa-lock cj-pm-ico"></i>本场聊天</span>`
    );
  }
  if (it.isBoundToCurrentCharOrGroup) {
    const curTarget = it.boundValid.find((b) => b.isCurrent);
    statusBadges.push(
      `<span class="cj-pm-pill cj-pm-pill--bound" title="已绑定当前角色/群聊"><i class="fa-solid fa-thumbtack cj-pm-ico"></i>${escapeHtml(curTarget?.name || '当前角色')}</span>`
    );
  }
  if (it.isDefault) {
    statusBadges.push(
      `<span class="cj-pm-pill cj-pm-pill--default" title="新聊天的默认人设"><i class="fa-solid fa-crown cj-pm-ico"></i>默认</span>`
    );
  }
  if (it.isActive) {
    statusBadges.push(
      `<span class="cj-pm-pill cj-pm-pill--active" title="当前对话正在生效的人设"><span class="cj-pm-dot"></span>${isTempActive ? '临时使用' : '使用中'}</span>`
    );
  }

  let bindingSummaryHtml = '';
  const nonCurrentBounds = inPinnedZone ? it.boundValid.filter((b) => !b.isCurrent) : it.boundValid;
  if (nonCurrentBounds.length > 0) {
    const names = nonCurrentBounds.slice(0, 2).map((b) => b.name).join('、');
    const extra = nonCurrentBounds.length > 2 ? ` +${nonCurrentBounds.length - 2}` : '';
    const fullTitle = it.boundValid.map((b) => b.name).join('、');
    bindingSummaryHtml = `<span class="cj-pm-bind-tag" title="已绑定角色：${escapeHtml(fullTitle)}"><i class="fa-solid fa-link cj-pm-ico"></i>${escapeHtml(names + extra)}</span>`;
  } else if (!it.isSceneBound && it.boundOrphans.length > 0) {
    const oldNames = it.boundOrphans.slice(0, 2).map((b) => b.name).join('、');
    bindingSummaryHtml = `<span class="cj-pm-bind-tag cj-pm-bind-tag--orphan" title="原先绑定的角色已不在酒馆中：${escapeHtml(it.boundOrphans.map((b) => b.name).join('、'))}"><i class="fa-solid fa-circle-exclamation cj-pm-ico"></i>旧绑：${escapeHtml(oldNames)}</span>`;
  }

  // 第二行：无短签且无正文/副题/世界书的空白人设渲染为紧凑单行（不显示空占位行）
  let secondRowHtml = '';
  if (it.shortTags.length > 0) {
    secondRowHtml = `<div class="cj-pm-short-tags">${it.shortTags
      .map((t) => `<span class="cj-pm-short-tag">${escapeHtml(t)}</span>`)
      .join('')}${it.lorebook ? `<span class="cj-pm-short-tag cj-pm-short-tag--lore" title="绑定人设世界书：${escapeHtml(it.lorebook)}"><i class="fa-solid fa-book-open cj-pm-ico"></i>${escapeHtml(it.lorebook)}</span>` : ''}</div>`;
  } else {
    const snippet = makeSnippet(it.description, it.name);
    const titlePrefix = it.title ? `<span class="cj-pm-native-title">${escapeHtml(it.title)}</span>` : '';
    const loreTag = it.lorebook
      ? `<span class="cj-pm-short-tag cj-pm-short-tag--lore" title="绑定人设世界书：${escapeHtml(it.lorebook)}"><i class="fa-solid fa-book-open cj-pm-ico"></i>${escapeHtml(it.lorebook)}</span>`
      : '';
    if (titlePrefix || loreTag || snippet) {
      secondRowHtml = `<div class="cj-pm-fallback-line">${titlePrefix}${loreTag}${snippet ? `<span class="cj-pm-snippet">${escapeHtml(snippet)}</span>` : ''}</div>`;
    }
  }

  return `
    <div class="cj-pm-card ${selectedClass} ${boundSceneClass} ${pinnedCardClass} ${secondRowHtml ? '' : 'is-compact-single'}" role="button" tabindex="0" data-pm-card="${escapeHtml(it.avatarId)}" data-avatar-id="${escapeHtml(it.avatarId)}">
      ${
        uiState.batchMode
          ? `<label class="cj-pm-check-wrap" data-pm-stop="1" title="勾选此独立人设（按住 Shift 点击可连续区间勾选）">
              <input type="checkbox" class="cj-pm-checkbox" data-pm-act="toggle-select" data-id="${escapeHtml(it.avatarId)}" ${checked ? 'checked' : ''} />
            </label>`
          : ''
      }
      ${
        !it.isDummyAvatar
          ? `<img class="cj-pm-avatar" src="${escapeHtml(it.thumbUrl)}" alt="" loading="lazy" />`
          : ''
      }
      <div class="cj-pm-card__main">
        <div class="cj-pm-card__row1">
          <div class="cj-pm-card__title-group">
            <span class="cj-pm-card__name">${escapeHtml(it.name)}</span>
            ${showSeriesBadge && it.series ? `<span class="cj-pm-series-badge" title="所属系列（独立于印象短签）">${escapeHtml(it.series)}</span>` : ''}
            ${it.cangjianId ? `<span class="cj-pm-cj-dot" title="已与藏笺人设卷关联">笺</span>` : ''}
            ${statusBadges.join('')}
          </div>
          ${bindingSummaryHtml ? `<div class="cj-pm-card__bind-area">${bindingSummaryHtml}</div>` : ''}
        </div>
        ${secondRowHtml}
      </div>
    </div>
  `;
}

// ============================================================================
// 左栏渲染：工具条（含系列▾一键直达 + 短签▾）+ 批量栏 + 极薄常驻场景置顶 + 整列自然滚动名册
// ============================================================================
function renderLeftColumn(items, scene, pinned, meta) {
  if (!leftHostEl || (composingSearchInput && leftHostEl.contains(composingSearchInput))) return;

  syncPersonaThemeSurfaces();

  const prevListScroll = leftHostEl.querySelector('#cj-pm-list-scroll')?.scrollTop || 0;
  const searchWasFocused = document.activeElement?.id === 'cj-pm-search-input';
  const searchSelStart = searchWasFocused ? document.activeElement.selectionStart : null;
  const searchSelEnd = searchWasFocused ? document.activeElement.selectionEnd : null;

  const qRaw = uiState.searchQuery;
  const qLower = qRaw.trim().toLowerCase();
  const tagFilter = uiState.shortTagFilter || '';
  const orderedAllSeries = getOrderedSeriesNames(items.map((it) => it.series));

  // 若当前聚焦的系列已被删除或解散，自动退回全表
  if (uiState.seriesFilter && uiState.seriesFilter !== '__standalone__' && !orderedAllSeries.includes(uiState.seriesFilter)) {
    uiState.seriesFilter = '';
  }
  const seriesFilter = uiState.seriesFilter || '';
  const hasFilter = Boolean(qLower || tagFilter || seriesFilter);
  const { tags: shortTagStats, untaggedCount } = collectShortTagStats(items);

  // 常驻顶部场景置顶区（保留人设在下方所属系列内，避免单人系列凭空消失）
  const pinnedIdSet = new Set(pinned.ids);
  const byId = new Map(items.map((it) => [it.avatarId, it]));
  const pinnedItems = pinned.ids.map((pid) => byId.get(pid)).filter(Boolean);
  const activeItem = items.find((it) => it.isActive);
  const isTempUsingOther = Boolean(activeItem && !pinnedIdSet.has(activeItem.avatarId));

  // 统计各系列成员数及是否包含当前使用中的人设（用于「系列 ▾」直达菜单）
  const seriesCountMap = new Map();
  const seriesActiveSet = new Set();
  let totalStandaloneCount = 0;
  for (const sName of orderedAllSeries) seriesCountMap.set(sName, 0);
  for (const it of items) {
    if (it.series) {
      seriesCountMap.set(it.series, (seriesCountMap.get(it.series) || 0) + 1);
      if (it.isActive) seriesActiveSet.add(it.series);
    } else {
      totalStandaloneCount += 1;
    }
  }

  // 全量过滤（保留全部人设，不剔除 pinnedIdSet）
  const scoredFiltered = [];
  for (const it of items) {
    const score = scoreIdentitySearch(it, qLower);
    if (score <= 0) continue;
    if (seriesFilter === '__standalone__' && it.series) continue;
    if (seriesFilter && seriesFilter !== '__standalone__' && it.series !== seriesFilter) continue;
    if (tagFilter === '__untagged__' && it.shortTags && it.shortTags.length > 0) continue;
    if (tagFilter && tagFilter !== '__untagged__' && !(it.shortTags || []).includes(tagFilter)) continue;
    scoredFiltered.push({ it, score });
  }

  // 有搜索词时按「姓名开头命中 → 姓名包含 → 绑定角色/系列命中」平铺直出
  const orderedFiltered = qLower
    ? scoredFiltered
        .sort((a, b) => b.score - a.score || compareBySortOrder(a.it, b.it, meta.ui.sortOrder))
        .map((x) => x.it)
    : sortPersonaItems(
        scoredFiltered.map((x) => x.it),
        meta.ui.sortOrder
      );

  // 全表视图下：系列默认收起排在整列滚动最上方，下方紧跟独立人设（下滑时整列自然滚走不霸屏）
  const useSeriesLayout = !qLower && !seriesFilter;
  const seriesBuckets = new Map();
  const standalone = [];

  if (useSeriesLayout) {
    if (!tagFilter) {
      for (const sName of orderedAllSeries) {
        seriesBuckets.set(sName, []);
      }
    }
    for (const it of orderedFiltered) {
      if (it.series) {
        if (!seriesBuckets.has(it.series)) seriesBuckets.set(it.series, []);
        seriesBuckets.get(it.series).push(it);
      } else {
        standalone.push(it);
      }
    }
    const sortedEntries = orderedAllSeries
      .filter((sName) => seriesBuckets.has(sName))
      .map((sName) => [sName, sortPersonaItems(seriesBuckets.get(sName), meta.ui.sortOrder)]);
    seriesBuckets.clear();
    for (const [sName, arr] of sortedEntries) {
      seriesBuckets.set(sName, arr);
    }
  }

  const seriesFilterLabel =
    seriesFilter === '__standalone__' ? '独立' : seriesFilter ? seriesFilter : '系列';
  const seriesPopoverHtml = uiState.seriesPopoverOpen
    ? `<div class="cj-pm-tag-popover cj-pm-series-popover" role="menu" aria-label="一键进入人设系列">
        <button type="button" class="cj-pm-tag-opt ${!seriesFilter ? 'is-selected' : ''}" data-pm-act="pick-series-filter" data-series="">
          <span>全部名册</span><span class="cj-pm-tag-opt__cnt">${items.length}</span>
        </button>
        ${
          orderedAllSeries.length
            ? `<div class="cj-pm-tag-popover__sep"></div>` +
              orderedAllSeries
                .map((sName) => {
                  const cnt = seriesCountMap.get(sName) || 0;
                  const pinnedTop = isSeriesPinnedTop(sName);
                  const hasUsing = seriesActiveSet.has(sName);
                  return `<button type="button" class="cj-pm-tag-opt ${seriesFilter === sName ? 'is-selected' : ''}" data-pm-act="pick-series-filter" data-series="${escapeHtml(sName)}">
                    <span class="cj-pm-tag-opt__name">${pinnedTop ? '<i class="fa-solid fa-thumbtack cj-pm-ico cj-pm-series-pin-ico"></i>' : ''}${escapeHtml(sName)}${hasUsing ? '<span class="cj-pm-dot cj-pm-pop-active-dot" title="正在使用中"></span>' : ''}</span>
                    <span class="cj-pm-tag-opt__cnt">${cnt}</span>
                  </button>`;
                })
                .join('')
            : ''
        }
        <div class="cj-pm-tag-popover__sep"></div>
        <button type="button" class="cj-pm-tag-opt ${seriesFilter === '__standalone__' ? 'is-selected' : ''}" data-pm-act="pick-series-filter" data-series="__standalone__">
          <span>仅看独立人设</span><span class="cj-pm-tag-opt__cnt">${totalStandaloneCount}</span>
        </button>
      </div>`
    : '';

  const tagFilterLabel = tagFilter === '__untagged__' ? '未打短签' : tagFilter ? tagFilter : '短签';
  const tagPopoverHtml = uiState.tagPopoverOpen
    ? `<div class="cj-pm-tag-popover" role="menu" aria-label="按印象短签筛选">
        <button type="button" class="cj-pm-tag-opt ${!tagFilter ? 'is-selected' : ''}" data-pm-act="pick-short-tag-filter" data-tag="">
          <span>全部人设</span><span class="cj-pm-tag-opt__cnt">${items.length}</span>
        </button>
        <button type="button" class="cj-pm-tag-opt ${tagFilter === '__untagged__' ? 'is-selected' : ''}" data-pm-act="pick-short-tag-filter" data-tag="__untagged__">
          <span>未打短签</span><span class="cj-pm-tag-opt__cnt">${untaggedCount}</span>
        </button>
        ${
          shortTagStats.length
            ? `<div class="cj-pm-tag-popover__sep"></div>` +
              shortTagStats
                .map(
                  (st) => `<button type="button" class="cj-pm-tag-opt ${tagFilter === st.tag ? 'is-selected' : ''}" data-pm-act="pick-short-tag-filter" data-tag="${escapeHtml(st.tag)}">
                    <span class="cj-pm-tag-opt__name">${escapeHtml(st.tag)}</span>
                    <span class="cj-pm-tag-opt__cnt">${st.count}</span>
                  </button>`
                )
                .join('')
            : ''
        }
      </div>`
    : '';

  // 1. 顶部工具栏（含「系列 ▾」一键直达 + 「短签 ▾」筛选 + 排序 + 整理）
  const toolbarHtml = `
    <div class="cj-pm-toolbar">
      <div class="cj-pm-toolbar__primary">
        <button type="button" class="menu_button cj-pm-ctl-btn cj-pm-ctl-btn--icon" data-pm-act="open-create-modal" title="新建独立人设（可直接设定所属系列与印象短签）"><i class="fa-solid fa-plus"></i></button>
        <div class="cj-pm-search-box">
          <i class="fa-solid fa-magnifying-glass cj-pm-search-ico"></i>
          <input
            id="cj-pm-search-input"
            class="text_pole cj-pm-search-input"
            type="text"
            autocomplete="off"
            spellcheck="false"
            placeholder="搜姓名 / 角色…"
            title="支持按人设姓名、绑定角色名或系列名检索"
            value="${escapeHtml(qRaw)}"
          />
          ${qRaw ? `<button type="button" class="cj-pm-search-clear" data-pm-act="clear-search" aria-label="清空搜索" title="清空搜索">×</button>` : ''}
        </div>
        <button type="button" class="menu_button cj-pm-ctl-btn cj-pm-toolbar-batch-mobile ${uiState.batchMode ? 'is-active' : ''}" data-pm-act="toggle-batch" title="开启跨系列批量选择、收入藏笺与安全清理">
          ${uiState.batchMode ? '完成' : '整理'}
        </button>
      </div>
      <div class="cj-pm-toolbar__secondary">
        <div class="cj-pm-tag-filter-wrap cj-pm-series-filter-wrap">
          <button type="button" class="menu_button cj-pm-ctl-btn cj-pm-tag-filter-btn ${seriesFilter ? 'is-active' : ''}" data-pm-act="toggle-series-popover" aria-expanded="${uiState.seriesPopoverOpen ? 'true' : 'false'}" aria-haspopup="menu" title="一键进入指定系列">
            <span class="cj-pm-tag-filter-label">${escapeHtml(seriesFilterLabel)}</span>
            ${seriesFilter ? '' : `<span class="cj-pm-tag-caret" aria-hidden="true">▾</span>`}
          </button>
          ${
            seriesFilter
              ? `<button type="button" class="cj-pm-tag-filter-x" data-pm-act="clear-series-filter" aria-label="退出系列筛选" title="返回全部名册">×</button>`
              : ''
          }
          ${seriesPopoverHtml}
        </div>
        <div class="cj-pm-tag-filter-wrap">
          <button type="button" class="menu_button cj-pm-ctl-btn cj-pm-tag-filter-btn ${tagFilter ? 'is-active' : ''}" data-pm-act="toggle-tag-popover" aria-expanded="${uiState.tagPopoverOpen ? 'true' : 'false'}" aria-haspopup="menu" title="按印象短签筛选">
            <span class="cj-pm-tag-filter-label">${escapeHtml(tagFilterLabel)}</span>
            ${tagFilter ? '' : `<span class="cj-pm-tag-caret" aria-hidden="true">▾</span>`}
          </button>
          ${
            tagFilter
              ? `<button type="button" class="cj-pm-tag-filter-x" data-pm-act="clear-short-tag-filter" aria-label="清除短签筛选" title="清除短签筛选">×</button>`
              : ''
          }
          ${tagPopoverHtml}
        </div>
        <select class="text_pole cj-pm-sort-select" data-pm-role="sort-select" title="人设排序方式">
          <option value="recent_desc" ${meta.ui.sortOrder === 'recent_desc' ? 'selected' : ''}>最新优先</option>
          <option value="name_asc" ${meta.ui.sortOrder === 'name_asc' ? 'selected' : ''}>姓名 A - Z</option>
          <option value="name_desc" ${meta.ui.sortOrder === 'name_desc' ? 'selected' : ''}>姓名 Z - A</option>
          <option value="bound_first" ${meta.ui.sortOrder === 'bound_first' ? 'selected' : ''}>已绑角色</option>
        </select>
        <button type="button" class="menu_button cj-pm-ctl-btn cj-pm-toolbar-batch-desktop ${uiState.batchMode ? 'is-active' : ''}" data-pm-act="toggle-batch" title="开启跨系列批量选择、收入藏笺与安全清理">
          ${uiState.batchMode ? '完成' : '整理'}
        </button>
      </div>
    </div>
  `;

  // 2. 批量管理栏
  let batchBarHtml = '';
  if (uiState.batchMode) {
    const selCount = uiState.selectedIds.size;
    batchBarHtml = `
      <div class="cj-pm-batch-bar">
        <div class="cj-pm-batch-bar__top">
          <span class="cj-pm-batch-count">已选 <b>${selCount}</b> 项</span>
          <div class="cj-pm-batch-quick">
            <button type="button" class="cj-pm-ghost-pill" data-pm-act="select-visible">全选列表</button>
            <button type="button" class="cj-pm-ghost-pill" data-pm-act="clear-selection">清空</button>
          </div>
        </div>
        <div class="cj-pm-batch-bar__acts">
          <button type="button" class="menu_button cj-pm-ctl-btn" data-pm-act="batch-set-series" ${selCount ? '' : 'disabled'}>归入系列</button>
          <button type="button" class="menu_button cj-pm-ctl-btn" data-pm-act="batch-clear-series" ${selCount ? '' : 'disabled'}>移出系列</button>
          <button type="button" class="menu_button cj-pm-ctl-btn" data-pm-act="batch-push-cj" ${selCount ? '' : 'disabled'}><i class="fa-solid fa-cloud-arrow-up cj-pm-ico"></i>收入藏笺</button>
          <button type="button" class="menu_button cj-pm-ctl-btn cj-pm-btn--danger" data-pm-act="batch-delete" ${selCount ? '' : 'disabled'}><i class="fa-solid fa-trash-can cj-pm-ico"></i>删除</button>
        </div>
      </div>
    `;
  }

  // 3. 极薄常驻顶部场景置顶区（去冗余按钮，干净克制）
  const pinnedZoneHtml =
    items.length > 0 && pinnedItems.length > 0
      ? `
      <div class="cj-pm-pinned-zone">
        <div class="cj-pm-pinned-zone__head">
          <span class="cj-pm-pinned-zone__title"><i class="fa-solid fa-thumbtack cj-pm-ico"></i>${escapeHtml(pinned.label || '当前使用中')}</span>
          ${
            isTempUsingOther
              ? `<div class="cj-pm-pinned-zone__right">
                  <button type="button" class="cj-pm-temp-using-btn" data-pm-act="locate-persona" data-id="${escapeHtml(activeItem.avatarId)}" title="当前临时切换使用了此人设，点击可在下方列表中定位它"><span class="cj-pm-dot"></span>临时：${escapeHtml(activeItem.name)}</button>
                </div>`
              : ''
          }
        </div>
        <div class="cj-pm-pinned-zone__list">
          ${pinnedItems.map((pit) => renderPersonaCard(pit, { inPinnedZone: true, showSeriesBadge: true, isTempActive: false })).join('')}
        </div>
      </div>
    `
      : '';

  // 4. 整列统一自然滚动名册主体（系列默认收起，随整列自然滑走不占屏；支持「系列 ▾」一键直达单系列）
  let mainListContainerHtml = '';
  if (seriesFilter && seriesFilter !== '__standalone__' && !qLower) {
    const isPinnedSeries = isSeriesPinnedTop(seriesFilter);
    const menuOpen = uiState.openSeriesMenu === seriesFilter;
    const focusHeadHtml = `
      <div class="cj-pm-series-focus-bar ${menuOpen ? 'has-menu-open' : ''}">
        <div class="cj-pm-series-focus-bar__left">
          ${isPinnedSeries ? `<i class="fa-solid fa-thumbtack cj-pm-ico cj-pm-series-pin-ico" title="已固定在系列最前"></i>` : ''}
          <span class="cj-pm-series-focus-bar__title">系列 · ${escapeHtml(seriesFilter)}</span>
          <span class="cj-pm-series-head__meta">（${orderedFiltered.length}）</span>
        </div>
        <div class="cj-pm-series-head__acts">
          ${
            uiState.batchMode && orderedFiltered.length > 0
              ? `<button type="button" class="cj-pm-link-btn" data-pm-act="select-series" data-series="${escapeHtml(seriesFilter)}">全选</button>`
              : ''
          }
          <div class="cj-pm-series-menu-wrap">
            <button type="button" class="cj-pm-series-more-btn ${menuOpen ? 'is-active' : ''}" data-pm-act="toggle-series-menu" data-series="${escapeHtml(seriesFilter)}" aria-expanded="${menuOpen ? 'true' : 'false'}" aria-haspopup="menu" title="管理此系列">···</button>
            ${
              menuOpen
                ? `<div class="cj-pm-series-menu" role="menu">
                    <button type="button" class="cj-pm-series-menu__opt" data-pm-act="series-menu-pin" data-series="${escapeHtml(seriesFilter)}">${isPinnedSeries ? '取消固定置前' : '固定在系列最前'}</button>
                    <button type="button" class="cj-pm-series-menu__opt" data-pm-act="series-menu-rename" data-series="${escapeHtml(seriesFilter)}">重命名系列…</button>
                    <button type="button" class="cj-pm-series-menu__opt is-danger" data-pm-act="series-menu-dissolve" data-series="${escapeHtml(seriesFilter)}">解散系列</button>
                  </div>`
                : ''
            }
          </div>
          <button type="button" class="cj-pm-ghost-pill" data-pm-act="clear-series-filter">返回全部</button>
        </div>
      </div>`;
    const bodyHtml = orderedFiltered.length
      ? `<div class="cj-pm-flat-list">${orderedFiltered.map((it) => renderPersonaCard(it, { showSeriesBadge: false, isTempActive: isTempUsingOther && it.isActive })).join('')}</div>`
      : `<div class="cj-pm-empty">${tagFilter ? '该系列在当前短签下没有匹配人设。' : '此系列暂无成员（可在右栏将人设归入，或点右上角「···」解散）。'}</div>`;
    mainListContainerHtml = `<div id="cj-pm-list-scroll" class="cj-pm-list-scroll">${focusHeadHtml}${bodyHtml}</div>`;
  } else if (orderedFiltered.length === 0 && (!useSeriesLayout || seriesBuckets.size === 0)) {
    mainListContainerHtml = `<div id="cj-pm-list-scroll" class="cj-pm-list-scroll"><div class="cj-pm-empty">${
      hasFilter
        ? '当前搜索或筛选下没有匹配的人设。'
        : '当前还没有人设，点击左上角「+」或顶部「⇄ 藏笺互通」添加吧。'
    }</div></div>`;
  } else if (useSeriesLayout && seriesBuckets.size > 0) {
    const parts = [];
    for (const [seriesName, members] of seriesBuckets.entries()) {
      const collapsed = !tagFilter && isSeriesCollapsed(seriesName);
      const isPinnedSeries = isSeriesPinnedTop(seriesName);
      const hasUsingMember = members.some((m) => m.isActive);
      const menuOpen = uiState.openSeriesMenu === seriesName;
      parts.push(`
        <div class="cj-pm-series-group ${collapsed ? 'is-collapsed' : ''}">
          <div class="cj-pm-series-head ${menuOpen ? 'has-menu-open' : ''}">
            <button type="button" class="cj-pm-series-toggle" data-pm-act="toggle-series-collapse" data-series="${escapeHtml(seriesName)}" aria-expanded="${collapsed ? 'false' : 'true'}">
              <span class="cj-pm-series-caret">${collapsed ? '▸' : '▾'}</span>
              ${isPinnedSeries ? `<i class="fa-solid fa-thumbtack cj-pm-ico cj-pm-series-pin-ico" title="已固定在系列最前"></i>` : ''}
              <span class="cj-pm-series-head__title">系列 · ${escapeHtml(seriesName)}<span class="cj-pm-series-head__meta">（${members.length}）</span></span>
              ${hasUsingMember ? `<span class="cj-pm-pill cj-pm-pill--active cj-pm-series-using-pill"><span class="cj-pm-dot"></span>使用中</span>` : ''}
            </button>
            <div class="cj-pm-series-head__acts">
              ${
                uiState.batchMode && members.length > 0
                  ? `<button type="button" class="cj-pm-link-btn" data-pm-act="select-series" data-series="${escapeHtml(seriesName)}">全选</button>`
                  : ''
              }
              <div class="cj-pm-series-menu-wrap">
                <button type="button" class="cj-pm-series-more-btn ${menuOpen ? 'is-active' : ''}" data-pm-act="toggle-series-menu" data-series="${escapeHtml(seriesName)}" aria-expanded="${menuOpen ? 'true' : 'false'}" aria-haspopup="menu" title="管理此系列">···</button>
                ${
                  menuOpen
                    ? `<div class="cj-pm-series-menu" role="menu">
                        <button type="button" class="cj-pm-series-menu__opt" data-pm-act="pick-series-filter" data-series="${escapeHtml(seriesName)}">只看本系列</button>
                        <button type="button" class="cj-pm-series-menu__opt" data-pm-act="series-menu-pin" data-series="${escapeHtml(seriesName)}">${isPinnedSeries ? '取消固定置前' : '固定在系列最前'}</button>
                        <button type="button" class="cj-pm-series-menu__opt" data-pm-act="series-menu-rename" data-series="${escapeHtml(seriesName)}">重命名系列…</button>
                        <button type="button" class="cj-pm-series-menu__opt is-danger" data-pm-act="series-menu-dissolve" data-series="${escapeHtml(seriesName)}">解散系列</button>
                      </div>`
                    : ''
                }
              </div>
            </div>
          </div>
          ${
            collapsed
              ? ''
              : members.length > 0
                ? `<div class="cj-pm-series-body">
                    ${members.map((it) => renderPersonaCard(it, { showSeriesBadge: false, isTempActive: isTempUsingOther && it.isActive })).join('')}
                  </div>`
                : `<div class="cj-pm-series-empty">空系列（可在右侧将人设归入，或点右上角「···」解散）</div>`
          }
        </div>
      `);
    }

    if (standalone.length > 0) {
      parts.push(`<div class="cj-pm-standalone-divider">独立人设（${standalone.length}）</div>`);
      parts.push(
        `<div class="cj-pm-flat-list">${standalone.map((it) => renderPersonaCard(it, { showSeriesBadge: false, isTempActive: isTempUsingOther && it.isActive })).join('')}</div>`
      );
    }

    mainListContainerHtml = `<div id="cj-pm-list-scroll" class="cj-pm-list-scroll">${parts.join('')}</div>`;
  } else {
    mainListContainerHtml = `
      <div id="cj-pm-list-scroll" class="cj-pm-list-scroll">
        <div class="cj-pm-flat-list">${orderedFiltered.map((it) => renderPersonaCard(it, { showSeriesBadge: !seriesFilter, isTempActive: isTempUsingOther && it.isActive })).join('')}</div>
      </div>
    `;
  }

  // 5. 极薄统计底栏（无分页器）
  const footerHtml = `
    <div class="cj-pm-footer">
      <span class="cj-pm-footer__stat">共 ${items.length} 个人设${hasFilter ? ` · 匹配 ${orderedFiltered.length} 项` : seriesBuckets.size ? ` · ${seriesBuckets.size} 个系列 · ${standalone.length} 项独立` : ''}</span>
    </div>
  `;

  const dupBindings = findDuplicateCangjianBindings(items);
  const dupWarnHtml = dupBindings.length
    ? `
      <div class="cj-pm-dup-warn">
        <span>检测到 ${dupBindings.length} 组人设共用了同一条藏笺关联（${escapeHtml(
          dupBindings
            .slice(0, 2)
            .map((g) => g.members.map((m) => m.name).join(' / '))
            .join('；')
        )}），建议解除重复关联以防互相覆盖。</span>
        <button type="button" class="cj-pm-ghost-pill" data-pm-act="fix-dup-cj-links">一键解除错绑</button>
      </div>
    `
    : '';

  const openedOrigItem =
    uiState.openedActiveAvatarId && uiState.openedActiveAvatarId !== scene.activeAvatar
      ? items.find((it) => it.avatarId === uiState.openedActiveAvatarId) || null
      : null;
  const restoreOpenedHtml = openedOrigItem
    ? `
      <div class="cj-pm-restore-bar">
        <span>当前预览已切用其他设，原聊天人设：<b>${escapeHtml(openedOrigItem.name)}</b></span>
        <button type="button" class="cj-pm-ghost-pill" data-pm-act="restore-opened-persona" data-id="${escapeHtml(openedOrigItem.avatarId)}">切回原人设</button>
      </div>
    `
    : '';

  const mobileToggleHtml = `
    <button type="button" class="cj-pm-mobile-toggle" data-pm-act="toggle-mobile-list" aria-expanded="${uiState.mobileListCollapsed ? 'false' : 'true'}">
      <span>${uiState.mobileListCollapsed ? `展开人设名册（${items.length}）` : '收起名册，专注编辑下方正文'}</span>
      <span aria-hidden="true">${uiState.mobileListCollapsed ? '▾' : '▴'}</span>
    </button>
  `;

  leftHostEl.classList.toggle('is-mobile-collapsed', Boolean(uiState.mobileListCollapsed));
  leftHostEl.innerHTML = `
    ${mobileToggleHtml}
    <div class="cj-pm-collapsible-body">
      ${toolbarHtml}
      ${dupWarnHtml}
      ${restoreOpenedHtml}
      ${batchBarHtml}
      ${pinnedZoneHtml}
      ${mainListContainerHtml}
      ${footerHtml}
    </div>
  `;

  const nextList = leftHostEl.querySelector('#cj-pm-list-scroll');
  if (nextList) nextList.scrollTop = prevListScroll;

  if (searchWasFocused) {
    const inp = leftHostEl.querySelector('#cj-pm-search-input');
    if (inp) {
      inp.focus();
      if (searchSelStart !== null && searchSelEnd !== null) {
        try {
          inp.setSelectionRange(searchSelStart, searchSelEnd);
        } catch (_) {}
      }
    }
  }
}

// ============================================================================
// 右栏增强渲染：系列 + 入藏 / 低调单行「已关联」+ 印象短签 + 绑定角色名牌
// ============================================================================
let isRenderingRightMeta = false;

function renderRightEnhancements(items, scene) {
  const activeId = scene.activeAvatar;
  const current = items.find((it) => it.avatarId === activeId) || null;

  if (rightMetaEl) {
    isRenderingRightMeta = true;
    try {
      if (!current) {
        rightMetaEl.innerHTML = `<div class="cj-pm-right-empty">在左侧点选任意人设后，即可在此设置它的所属系列与印象短签。</div>`;
      } else {
        const tagInputWasFocused = document.activeElement?.id === 'cj-pm-short-tag-input';
        const pendingVal = tagInputWasFocused ? document.activeElement.value : '';
        const allSeries = getAllSeriesNames();

        rightMetaEl.innerHTML = `
          <div class="cj-pm-meta-grid">
            <span class="cj-pm-meta-label">系列</span>
            <div class="cj-pm-meta-controls">
              <select class="text_pole cj-pm-series-select" data-pm-role="current-series" title="选择所属系列，或在此直接新建、改名、解散系列">
                <option value="" ${!current.series ? 'selected' : ''}>未归入系列（独立人设）</option>
                ${allSeries
                  .map(
                    (s) =>
                      `<option value="${escapeHtml(s)}" ${current.series === s ? 'selected' : ''}>${escapeHtml(s)}</option>`
                  )
                  .join('')}
                <option disabled>──────────</option>
                <option value="__cj_new__">＋ 新建系列…</option>
                ${
                  current.series
                    ? `
                      <option value="__cj_rename__">✎ 重命名「${escapeHtml(current.series)}」…</option>
                      <option value="__cj_dissolve__">✕ 解散「${escapeHtml(current.series)}」…</option>
                    `
                    : ''
                }
              </select>
              <div class="cj-pm-meta-right-acts">
                ${
                  current.cangjianId
                    ? `<button type="button" class="cj-pm-linked-badge" data-pm-act="ask-unbind-current-cj" title="已与藏笺人设卷关联，点击可确认解除关联（不删原件）">已关联</button>`
                    : ''
                }
                <button type="button" class="cj-pm-quiet-push" data-pm-act="push-current-cj" title="${
                  current.cangjianId
                    ? '检查并将当前人设的最新改动原位同步至藏笺（正文变化会自动留底快照）'
                    : '将当前人设（含系列与印象短签）收入藏笺'
                }">
                  <i class="fa-solid ${current.cangjianId ? 'fa-arrows-rotate' : 'fa-feather-pointed'}"></i><span>${
                    current.cangjianId ? '同步' : '入藏'
                  }</span>
                </button>
              </div>
            </div>

            <span class="cj-pm-meta-label" title="用于快速唤起记忆的特征摘要，独立于系列">短签</span>
            <div class="cj-pm-tags-editor">
              ${current.shortTags
                .map(
                  (t) => `
                  <span class="cj-pm-tag-chip">
                    <span>${escapeHtml(t)}</span>
                    <button type="button" class="cj-pm-tag-chip__del" data-pm-act="remove-short-tag" data-tag="${escapeHtml(t)}" title="移除此短签">×</button>
                  </span>
                `
                )
                .join('')}
              ${
                uiState.addingShortTag
                  ? `<input
                      id="cj-pm-short-tag-input"
                      type="text"
                      class="text_pole cj-pm-tag-input-inline"
                      autocomplete="off"
                      placeholder="回车添加，Esc收起"
                      value="${escapeHtml(pendingVal)}"
                    />`
                  : `<button type="button" class="cj-pm-tag-add-trigger" data-pm-act="open-short-tag-input" title="为此人设添加特征短签">+ 短签</button>`
              }
              ${
                uiState.addingShortTag
                  ? (() => {
                      const quick = collectShortTagStats(items)
                        .tags.filter((st) => !current.shortTags.includes(st.tag))
                        .slice(0, 10);
                      return quick.length
                        ? `<div class="cj-pm-quick-tags">
                            <span class="cj-pm-quick-tags__lbl">高频快选：</span>
                            ${quick
                              .map(
                                (st) =>
                                  `<button type="button" class="cj-pm-quick-tag-btn" data-pm-act="quick-pick-short-tag" data-tag="${escapeHtml(st.tag)}">${escapeHtml(st.tag)}<em>${st.count}</em></button>`
                              )
                              .join('')}
                          </div>`
                        : '';
                    })()
                  : ''
              }
            </div>
          </div>
        `;

        if (uiState.addingShortTag) {
          document.getElementById('cj-pm-short-tag-input')?.focus();
        }
      }
    } finally {
      isRenderingRightMeta = false;
    }
  }

  if (rightConnEl) {
    if (!current) {
      rightConnEl.innerHTML = '';
    } else {
      const chips = [];
      if (current.isLockedToCurrentChat) {
        chips.push(`
          <div class="cj-pm-conn-chip cj-pm-conn-chip--chat">
            <i class="fa-solid fa-lock cj-pm-ico"></i>
            <span class="cj-pm-conn-chip__name">已锁定本场聊天${scene.currentSceneName ? ` · ${escapeHtml(scene.currentSceneName)}` : ''}</span>
          </div>
        `);
      }
      for (const b of current.boundValid) {
        chips.push(`
          <div class="cj-pm-conn-chip ${b.isCurrent ? 'is-current' : ''}">
            ${b.thumbUrl ? `<img class="cj-pm-conn-chip__img" src="${escapeHtml(b.thumbUrl)}" alt="" loading="lazy" />` : ''}
            <span class="cj-pm-conn-chip__name">${escapeHtml(b.name)}${b.isCurrent ? '（当前）' : ''}</span>
            <button
              type="button"
              class="cj-pm-conn-chip__del"
              data-pm-act="unbind-conn"
              data-conn-type="${escapeHtml(b.type)}"
              data-conn-id="${escapeHtml(b.id)}"
              data-conn-name="${escapeHtml(b.name)}"
              title="解除与「${escapeHtml(b.name)}」的绑定"
            >×</button>
          </div>
        `);
      }

      let orphanHtml = '';
      if (current.boundOrphans.length > 0) {
        orphanHtml = `
          <div class="cj-pm-conn-orphans">
            <span class="cj-pm-conn-orphans__text"><i class="fa-solid fa-circle-exclamation cj-pm-ico"></i>残留 ${current.boundOrphans.length} 个已删旧角色记录（${escapeHtml(
              current.boundOrphans.map((o) => o.name).join('、')
            )}）</span>
            <button type="button" class="cj-pm-ghost-pill" data-pm-act="clean-orphan-conns">清理失效记录</button>
          </div>
        `;
      }

      rightConnEl.innerHTML =
        chips.length || orphanHtml
          ? `<div class="cj-pm-conn-grid">${chips.join('')}</div>${orphanHtml}`
          : `<div class="cj-pm-conn-none">当前人设尚未绑定任何角色或聊天（可点击上方「角色」或「聊天」按钮绑定）。</div>`;
    }
  }
}

// ============================================================================
// 事件处理：顶部、左栏、右栏
// ============================================================================
function onHeaderToolsClick(e) {
  const btn = e.target.closest('[data-pm-act]');
  if (!btn) return;
  const act = btn.dataset.pmAct;
  const meta = getMetaStore();

  if (act === 'toggle-wide') {
    meta.ui.wideLeft = !meta.ui.wideLeft;
    saveMetaStore();
    renderPersonaPanel();
    return;
  }
  if (act === 'open-sync-modal') {
    openCangjianHubModal('pull');
  }
}

async function onLeftHostClick(e) {
  if (uiState.tagPopoverOpen && !e.target.closest('.cj-pm-tag-filter-wrap')) {
    uiState.tagPopoverOpen = false;
    if (!e.target.closest('[data-pm-act]')) {
      renderPersonaPanel();
      return;
    }
  }
  if (uiState.openSeriesMenu && !e.target.closest('.cj-pm-series-menu-wrap')) {
    uiState.openSeriesMenu = '';
    if (!e.target.closest('[data-pm-act]')) {
      renderPersonaPanel();
      return;
    }
  }

  const actEl = e.target.closest('[data-pm-act]');
  if (actEl) {
    const act = actEl.dataset.pmAct;

    if (act === 'toggle-select') {
      const id = actEl.dataset.id;
      if (!id) return;
      const checked = Boolean(actEl.checked);
      if (e.shiftKey && uiState.lastClickedId && uiState.lastClickedId !== id) {
        const visibleIds = Array.from(
          new Set(
            Array.from(leftHostEl.querySelectorAll('.cj-pm-split-wrap .cj-pm-checkbox, #cj-pm-list-scroll .cj-pm-checkbox')).map(
              (el) => el.dataset.id
            )
          )
        );
        const i1 = visibleIds.indexOf(uiState.lastClickedId);
        const i2 = visibleIds.indexOf(id);
        if (i1 !== -1 && i2 !== -1) {
          const [start, end] = i1 < i2 ? [i1, i2] : [i2, i1];
          for (let k = start; k <= end; k += 1) {
            if (checked) uiState.selectedIds.add(visibleIds[k]);
            else uiState.selectedIds.delete(visibleIds[k]);
          }
        }
      } else if (checked) {
        uiState.selectedIds.add(id);
      } else {
        uiState.selectedIds.delete(id);
      }
      uiState.lastClickedId = id;
      renderPersonaPanel();
      return;
    }

    e.preventDefault();
    e.stopPropagation();

    if (act === 'toggle-mobile-list') {
      uiState.mobileListCollapsed = !uiState.mobileListCollapsed;
      renderPersonaPanel();
      return;
    }
    if (act === 'open-create-modal') {
      openCreatePersonaModal();
      return;
    }
    if (act === 'clear-search') {
      uiState.searchQuery = '';
      renderPersonaPanel();
      leftHostEl.querySelector('#cj-pm-search-input')?.focus();
      return;
    }
    if (act === 'toggle-series-popover') {
      uiState.openSeriesMenu = '';
      uiState.tagPopoverOpen = false;
      uiState.seriesPopoverOpen = !uiState.seriesPopoverOpen;
      renderPersonaPanel();
      return;
    }
    if (act === 'clear-series-filter') {
      uiState.seriesFilter = '';
      uiState.seriesPopoverOpen = false;
      uiState.openSeriesMenu = '';
      renderPersonaPanel();
      return;
    }
    if (act === 'pick-series-filter') {
      uiState.seriesFilter = actEl.dataset.series || '';
      uiState.seriesPopoverOpen = false;
      uiState.openSeriesMenu = '';
      renderPersonaPanel();
      return;
    }
    if (act === 'toggle-tag-popover') {
      uiState.openSeriesMenu = '';
      uiState.seriesPopoverOpen = false;
      uiState.tagPopoverOpen = !uiState.tagPopoverOpen;
      renderPersonaPanel();
      return;
    }
    if (act === 'clear-short-tag-filter') {
      uiState.shortTagFilter = '';
      uiState.tagPopoverOpen = false;
      renderPersonaPanel();
      return;
    }
    if (act === 'pick-short-tag-filter') {
      uiState.shortTagFilter = actEl.dataset.tag || '';
      uiState.tagPopoverOpen = false;
      renderPersonaPanel();
      return;
    }
    if (act === 'toggle-batch') {
      uiState.batchMode = !uiState.batchMode;
      if (!uiState.batchMode) uiState.selectedIds.clear();
      renderPersonaPanel();
      return;
    }
    if (act === 'toggle-series-collapse') {
      const sName = actEl.dataset.series;
      if (sName) {
        toggleCollapsedSeries(sName);
        renderPersonaPanel();
        leftHostEl
          .querySelector(`[data-pm-act="toggle-series-collapse"][data-series="${CSS.escape(sName)}"]`)
          ?.focus({ preventScroll: true });
      }
      return;
    }
    if (act === 'toggle-series-menu') {
      const sName = actEl.dataset.series || '';
      uiState.tagPopoverOpen = false;
      uiState.seriesPopoverOpen = false;
      uiState.openSeriesMenu = uiState.openSeriesMenu === sName ? '' : sName;
      renderPersonaPanel();
      return;
    }
    if (act === 'series-menu-pin') {
      const sName = actEl.dataset.series || '';
      uiState.openSeriesMenu = '';
      if (sName) {
        const pinned = togglePinSeries(sName);
        notifyToast(pinned ? `已将系列「${sName}」固定在系列最前` : `已取消固定系列「${sName}」`);
        renderPersonaPanel();
      }
      return;
    }
    if (act === 'series-menu-rename') {
      const sName = actEl.dataset.series || '';
      uiState.openSeriesMenu = '';
      renderPersonaPanel();
      if (sName) promptRenameSeriesByName(sName);
      return;
    }
    if (act === 'series-menu-dissolve') {
      const sName = actEl.dataset.series || '';
      uiState.openSeriesMenu = '';
      renderPersonaPanel();
      if (sName) promptDissolveSeriesByName(sName);
      return;
    }
    if (act === 'fix-dup-cj-links') {
      const { items } = buildAllPersonaItems();
      const dups = findDuplicateCangjianBindings(items);
      let cleared = 0;
      dups.forEach((g) => {
        g.members.forEach((m) => {
          updatePersonaMeta(m.avatarId, { cangjianId: '' });
          cleared += 1;
        });
      });
      notifyToast(cleared ? `已解除 ${cleared} 条重复关联（人设原文均完好保留），下次入藏时可分别核对` : '未发现重复关联');
      renderPersonaPanel();
      return;
    }
    if (act === 'restore-opened-persona') {
      const targetId = actEl.dataset.id;
      if (targetId) {
        await selectPersonaPreservingBindings(targetId);
        schedulePersonaPanelRender(20);
        notifyToast('已切回打开面板前使用的人设');
      }
      return;
    }
    if (act === 'locate-persona') {
      const targetId = actEl.dataset.id;
      if (targetId) locatePersonaInList(targetId);
      return;
    }
    if (act === 'select-visible') {
      leftHostEl.querySelectorAll('#cj-pm-list-scroll .cj-pm-checkbox').forEach((cb) => {
        if (cb.dataset.id) uiState.selectedIds.add(cb.dataset.id);
      });
      renderPersonaPanel();
      return;
    }
    if (act === 'clear-selection') {
      uiState.selectedIds.clear();
      renderPersonaPanel();
      return;
    }
    if (act === 'select-series') {
      const sName = actEl.dataset.series;
      const { items } = buildAllPersonaItems();
      items.forEach((it) => {
        if (it.series === sName) uiState.selectedIds.add(it.avatarId);
      });
      renderPersonaPanel();
      return;
    }
    if (act === 'batch-set-series') {
      openBatchSeriesModal(Array.from(uiState.selectedIds));
      return;
    }
    if (act === 'batch-clear-series') {
      const ids = Array.from(uiState.selectedIds);
      if (!ids.length) return;
      ids.forEach((id) => updatePersonaMeta(id, { series: '' }));
      notifyToast(`已将 ${ids.length} 个人设移出系列`);
      renderPersonaPanel();
      return;
    }
    if (act === 'batch-push-cj') {
      openPushToCangjianModal(Array.from(uiState.selectedIds));
      return;
    }
    if (act === 'batch-delete') {
      openBatchDeleteConfirmModal(Array.from(uiState.selectedIds));
      return;
    }
    return;
  }

  if (e.target.closest('[data-pm-stop]')) return;

  const card = e.target.closest('[data-pm-card]');
  if (card) {
    const avatarId = card.dataset.pmCard;
    if (!avatarId) return;
    await selectPersonaPreservingBindings(avatarId);
    schedulePersonaPanelRender(20);
  }
}

function onLeftHostInput(e) {
  if (e.target.id === 'cj-pm-search-input') {
    if (e.isComposing || e.target === composingSearchInput || e.target.value === uiState.searchQuery) return;
    uiState.searchQuery = e.target.value;
    renderPersonaPanel();
  }
}

function onLeftHostChange(e) {
  const role = e.target.dataset.pmRole;
  const meta = getMetaStore();
  if (role === 'sort-select') {
    meta.ui.sortOrder = e.target.value;
    saveMetaStore();
    renderPersonaPanel();
  }
}

function locatePersonaInList(avatarId) {
  const meta = getMetaStore();
  const { items } = buildAllPersonaItems();
  const target = items.find((it) => it.avatarId === avatarId);
  let needRender = false;

  if (uiState.mobileListCollapsed) {
    uiState.mobileListCollapsed = false;
    needRender = true;
  }
  if (target) {
    const qLower = uiState.searchQuery.trim().toLowerCase();
    if (qLower && scoreIdentitySearch(target, qLower) <= 0) {
      uiState.searchQuery = '';
      needRender = true;
    }
    const tf = uiState.shortTagFilter;
    if (
      (tf === '__untagged__' && target.shortTags.length > 0) ||
      (tf && tf !== '__untagged__' && !target.shortTags.includes(tf))
    ) {
      uiState.shortTagFilter = '';
      needRender = true;
    }
    if (uiState.seriesFilter) {
      const matchSeries =
        (uiState.seriesFilter === '__standalone__' && !target.series) ||
        (uiState.seriesFilter !== '__standalone__' && target.series === uiState.seriesFilter);
      if (!matchSeries) {
        uiState.seriesFilter = '';
        needRender = true;
      }
    }
    if (!uiState.seriesFilter && target.series && isSeriesCollapsed(target.series)) {
      toggleCollapsedSeries(target.series);
      needRender = true;
    }
  }
  if (needRender) renderPersonaPanel();

  requestAnimationFrame(() => {
    const sel = `#cj-pm-list-scroll [data-pm-card="${CSS.escape(avatarId)}"]`;
    const el = leftHostEl?.querySelector(sel) || leftHostEl?.querySelector(`[data-pm-card="${CSS.escape(avatarId)}"]`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el.classList.add('is-flash');
      setTimeout(() => el.classList.remove('is-flash'), 1300);
    }
  });
}

// ============================================================================
// 右栏系列、印象短签与角色解绑事件
// ============================================================================
function addShortTagsToCurrentFromInput() {
  const activeId = getActiveUserAvatar();
  const inp = document.getElementById('cj-pm-short-tag-input');
  if (!activeId || !inp) return;
  const raw = inp.value.trim();
  if (!raw) return;
  const parts = raw
    .split(/[,，、/]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!parts.length) return;
  const cur = getPersonaMeta(activeId);
  updatePersonaMeta(activeId, { shortTags: [...cur.shortTags, ...parts] });
  inp.value = '';
  renderPersonaPanel();
}

function promptNewSeriesForActive(activeId) {
  openSimplePromptModal({
    title: '新建人设系列',
    desc: '同一系列下的各个独立人设会在列表中平铺归拢展示，方便一眼识别关联、一步点选。',
    placeholder: '例如：小提琴学生',
    initialValue: '',
    confirmText: '创建并归入',
    onConfirm: (val) => {
      const clean = ensureSeriesExists(val);
      if (!clean) return;
      updatePersonaMeta(activeId, { series: clean });
      notifyToast(`已创建系列「${clean}」并将当前人设归入其中`);
      renderPersonaPanel();
    },
  });
}

function promptRenameSeriesByName(seriesName) {
  const cleanOld = String(seriesName ?? '').trim();
  if (!cleanOld) return;
  openSimplePromptModal({
    title: '修改系列名称',
    desc: `将系列「${cleanOld}」统一改名（该系列下的所有独立人设会一并更新系列名）：`,
    placeholder: '输入新的系列名称',
    initialValue: cleanOld,
    confirmText: '确认改名',
    onConfirm: (val) => {
      const clean = String(val || '').trim();
      if (!clean || clean === cleanOld) return;
      renameSeries(cleanOld, clean);
      if (uiState.seriesFilter === cleanOld) uiState.seriesFilter = clean;
      notifyToast(`系列已改名为「${clean}」`);
      renderPersonaPanel();
    },
  });
}

function promptDissolveSeriesByName(seriesName) {
  const cleanOld = String(seriesName ?? '').trim();
  if (!cleanOld) return;
  openSimpleConfirmModal({
    title: `解散系列「${cleanOld}」`,
    desc: `确定要解散系列「${cleanOld}」吗？这只会解除系列归属，恢复为普通独立人设，绝不会删除任何人设或印象短签。`,
    confirmText: '确认解散系列',
    onConfirm: () => {
      dissolveSeries(cleanOld);
      if (uiState.seriesFilter === cleanOld) uiState.seriesFilter = '';
      notifyToast(`已解散系列「${cleanOld}」，所属人设均完好保留`);
      renderPersonaPanel();
    },
  });
}

function onRightMetaClick(e) {
  const btn = e.target.closest('[data-pm-act]');
  if (!btn) return;
  const act = btn.dataset.pmAct;
  const activeId = getActiveUserAvatar();
  if (!activeId) return;

  if (act === 'push-current-cj') {
    openPushToCangjianModal([activeId]);
    return;
  }
  if (act === 'ask-unbind-current-cj') {
    const pu = getPowerUser();
    const curName = pu?.personas?.[activeId] || activeId;
    openSimpleConfirmModal({
      title: `解除「${curName}」的藏笺关联？`,
      desc: '解除后酒馆与藏笺中的人设原件均完好保留，后续互通时可重新匹配关联。',
      confirmText: '确认解除关联',
      onConfirm: () => {
        updatePersonaMeta(activeId, { cangjianId: '' });
        notifyToast('已解除此人设的藏笺关联（酒馆与藏笺原件均保留）');
        renderPersonaPanel();
      },
    });
    return;
  }
  if (act === 'open-short-tag-input') {
    uiState.addingShortTag = true;
    renderPersonaPanel();
    return;
  }
  if (act === 'quick-pick-short-tag') {
    const tag = String(btn.dataset.tag || '').trim();
    if (!tag) return;
    const cur = getPersonaMeta(activeId);
    if (!cur.shortTags.includes(tag)) {
      updatePersonaMeta(activeId, { shortTags: [...cur.shortTags, tag] });
      renderPersonaPanel();
    }
    return;
  }
  if (act === 'remove-short-tag') {
    const targetTag = btn.dataset.tag;
    const cur = getPersonaMeta(activeId);
    updatePersonaMeta(activeId, { shortTags: cur.shortTags.filter((t) => t !== targetTag) });
    renderPersonaPanel();
  }
}

function onRightMetaChange(e) {
  if (e.target.dataset.pmRole === 'current-series') {
    const activeId = getActiveUserAvatar();
    if (!activeId) return;
    const val = e.target.value;
    const cur = getPersonaMeta(activeId);

    if (val === '__cj_new__') {
      e.target.value = cur.series || '';
      promptNewSeriesForActive(activeId);
      return;
    }
    if (val === '__cj_rename__') {
      e.target.value = cur.series || '';
      if (cur.series) promptRenameSeriesByName(cur.series);
      return;
    }
    if (val === '__cj_dissolve__') {
      e.target.value = cur.series || '';
      if (cur.series) promptDissolveSeriesByName(cur.series);
      return;
    }

    updatePersonaMeta(activeId, { series: val });
    renderPersonaPanel();
  }
}

function onRightMetaKeydown(e) {
  if (e.target.id === 'cj-pm-short-tag-input') {
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      if (!e.target.value.trim()) {
        uiState.addingShortTag = false;
        renderPersonaPanel();
      } else {
        addShortTagsToCurrentFromInput();
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      uiState.addingShortTag = false;
      renderPersonaPanel();
    }
  }
}

function onRightMetaFocusOut(e) {
  if (isRenderingRightMeta) return;
  if (e.target.id === 'cj-pm-short-tag-input') {
    const raw = e.target.value.trim();
    if (raw) {
      addShortTagsToCurrentFromInput();
    }
    uiState.addingShortTag = false;
    schedulePersonaPanelRender(20);
  }
}

function onRightConnClick(e) {
  const btn = e.target.closest('[data-pm-act]');
  if (!btn) return;
  const act = btn.dataset.pmAct;
  const activeId = getActiveUserAvatar();
  if (!activeId) return;

  if (act === 'unbind-conn') {
    const connType = btn.dataset.connType;
    const connId = btn.dataset.connId;
    const connName = btn.dataset.connName || connId;
    if (removePersonaConnection(activeId, connType, connId)) {
      notifyToast(`已解除与「${connName}」的绑定`);
      renderPersonaPanel();
    }
    return;
  }
  if (act === 'clean-orphan-conns') {
    const { items } = buildAllPersonaItems();
    const cur = items.find((it) => it.avatarId === activeId);
    if (!cur) return;
    const validSet = new Set(cur.boundValid.map((b) => `${b.type}:${b.id}`));
    const count = cleanOrphanConnections(activeId, validSet);
    notifyToast(`已清理 ${count} 条失效的旧角色绑定`);
    renderPersonaPanel();
  }
}

// ============================================================================
// 模态框系统
// ============================================================================
function ensureGlobalModalRoot() {
  if (!globalModalRootEl || !document.body.contains(globalModalRootEl)) {
    globalModalRootEl = document.createElement('div');
    globalModalRootEl.id = 'cj-pm-global-modal-root';
    globalModalRootEl.className = 'cj-pm-modal-root cj-pm-modal-root--global';
    globalModalRootEl.hidden = true;
    bindModalHostEvents(globalModalRootEl);
    document.body.appendChild(globalModalRootEl);
  }
  return globalModalRootEl;
}

function isNativePersonaPanelVisible() {
  const panel = document.getElementById('PersonaManagement');
  if (!panel) return false;
  if (panel.classList.contains('closedDrawer')) return false;
  return panel.offsetParent !== null || getComputedStyle(panel).display !== 'none';
}

function closeModal() {
  uiState.modal = null;
  activeModalHostEl = null;
  if (modalRootEl) {
    modalRootEl.hidden = true;
    modalRootEl.innerHTML = '';
  }
  if (globalModalRootEl) {
    globalModalRootEl.hidden = true;
    globalModalRootEl.innerHTML = '';
  }
}

function showModalHtml(html, modalCtx, { host = 'auto', wideHub = false, preserveFocusId = '' } = {}) {
  if (uiState.tagPopoverOpen || uiState.seriesPopoverOpen || uiState.openSeriesMenu) {
    uiState.tagPopoverOpen = false;
    uiState.seriesPopoverOpen = false;
    uiState.openSeriesMenu = '';
    renderPersonaPanel();
  }
  const useGlobal = host === 'global' || !isNativePersonaPanelVisible() || !ensurePanelNodes() || !modalRootEl;
  const targetHost = useGlobal ? ensureGlobalModalRoot() : modalRootEl;
  const otherHost = useGlobal ? modalRootEl : globalModalRootEl;
  if (otherHost) {
    otherHost.hidden = true;
    otherHost.innerHTML = '';
  }
  activeModalHostEl = targetHost;
  uiState.modal = modalCtx;
  bridge?.applyThemeToSurface?.(targetHost);
  targetHost.innerHTML = `<div class="cj-pm-modal-backdrop" data-pm-modal-act="backdrop"><div class="cj-pm-modal-card ${wideHub ? 'cj-pm-modal-card--hub' : ''}" role="dialog" aria-modal="true" tabindex="-1">${html}</div></div>`;
  targetHost.hidden = false;
  if (!preserveFocusId) {
    const firstInput = targetHost.querySelector('input[type="text"], textarea');
    const cardEl = targetHost.querySelector('.cj-pm-modal-card');
    setTimeout(() => (firstInput || cardEl)?.focus(), 20);
  }
}

function openSimplePromptModal({ title, desc, placeholder, initialValue, confirmText, onConfirm }) {
  showModalHtml(
    `
      <div class="cj-pm-modal-head">
        <h4>${escapeHtml(title)}</h4>
        <button type="button" class="cj-pm-modal-close" data-pm-modal-act="close" aria-label="关闭" title="关闭">×</button>
      </div>
      <div class="cj-pm-modal-body">
        ${desc ? `<p class="cj-pm-modal-desc">${escapeHtml(desc)}</p>` : ''}
        <input id="cj-pm-prompt-val" type="text" class="text_pole cj-pm-modal-input" placeholder="${escapeHtml(placeholder || '')}" value="${escapeHtml(initialValue || '')}" autocomplete="off" />
      </div>
      <div class="cj-pm-modal-foot">
        <button type="button" class="menu_button cj-pm-btn" data-pm-modal-act="close">取消</button>
        <button type="button" class="menu_button cj-pm-btn cj-pm-btn--primary" data-pm-modal-act="confirm-prompt">${escapeHtml(confirmText || '确定')}</button>
      </div>
    `,
    { type: 'prompt', onConfirm }
  );
}

function openSimpleConfirmModal({ title, desc, confirmText, danger = false, onConfirm }) {
  showModalHtml(
    `
      <div class="cj-pm-modal-head">
        <h4>${escapeHtml(title)}</h4>
        <button type="button" class="cj-pm-modal-close" data-pm-modal-act="close" aria-label="关闭" title="关闭">×</button>
      </div>
      <div class="cj-pm-modal-body">
        <p class="cj-pm-modal-desc">${escapeHtml(desc)}</p>
      </div>
      <div class="cj-pm-modal-foot">
        <button type="button" class="menu_button cj-pm-btn" data-pm-modal-act="close">取消</button>
        <button type="button" class="menu_button cj-pm-btn ${danger ? 'cj-pm-btn--danger' : 'cj-pm-btn--primary'}" data-pm-modal-act="confirm-simple">${escapeHtml(confirmText || '确定')}</button>
      </div>
    `,
    { type: 'confirm', onConfirm }
  );
}

function openCreatePersonaModal() {
  const allSeries = getAllSeriesNames();
  showModalHtml(
    `
      <div class="cj-pm-modal-head">
        <h4>新建独立 User 人设</h4>
        <button type="button" class="cj-pm-modal-close" data-pm-modal-act="close" aria-label="关闭" title="关闭">×</button>
      </div>
      <div class="cj-pm-modal-body">
        <label class="cj-pm-field">
          <span>人设姓名（必填）</span>
          <input id="cj-pm-new-name" type="text" class="text_pole cj-pm-modal-input" placeholder="如：虞韶音" autocomplete="off" />
        </label>
        <div class="cj-pm-field-row">
          <label class="cj-pm-field">
            <span>归入已有系列（可选）</span>
            <select id="cj-pm-new-series-sel" class="text_pole cj-pm-modal-input">
              <option value="">（不归属系列）</option>
              ${allSeries.map((s) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join('')}
            </select>
          </label>
          <label class="cj-pm-field">
            <span>或新建系列名（可选）</span>
            <input id="cj-pm-new-series-custom" type="text" class="text_pole cj-pm-modal-input" placeholder="如：小提琴学生" autocomplete="off" />
          </label>
        </div>
        <label class="cj-pm-field">
          <span>印象短签（可选，多个短签用逗号或顿号隔开）</span>
          <input id="cj-pm-new-tags" type="text" class="text_pole cj-pm-modal-input" placeholder="如：学小提琴、上海长大、21岁" autocomplete="off" />
        </label>
        <label class="cj-pm-field">
          <span>人设描述正文（可先留空，创建后在右侧继续编辑）</span>
          <textarea id="cj-pm-new-desc" class="text_pole cj-pm-modal-textarea" rows="5" placeholder="输入人设背景与设定描述…"></textarea>
        </label>
      </div>
      <div class="cj-pm-modal-foot">
        <button type="button" class="menu_button cj-pm-btn" data-pm-modal-act="native-upload-create" title="使用酒馆原生上传图片流程创建带头像的人设">上传图片新建…</button>
        <div class="cj-pm-modal-foot__right">
          <button type="button" class="menu_button cj-pm-btn" data-pm-modal-act="close">取消</button>
          <button type="button" class="menu_button cj-pm-btn cj-pm-btn--primary" data-pm-modal-act="submit-create">创建并选中</button>
        </div>
      </div>
    `,
    { type: 'create' }
  );
}

function openBatchSeriesModal(targetIds) {
  if (!targetIds.length) return;
  const allSeries = getAllSeriesNames();
  showModalHtml(
    `
      <div class="cj-pm-modal-head">
        <h4>批量归入系列（已选 ${targetIds.length} 个独立人设）</h4>
        <button type="button" class="cj-pm-modal-close" data-pm-modal-act="close" aria-label="关闭" title="关闭">×</button>
      </div>
      <div class="cj-pm-modal-body">
        <p class="cj-pm-modal-desc">可跨系列自由归整：选择一个已有系列，或直接输入一个新系列名称。</p>
        <label class="cj-pm-field">
          <span>选择已有系列</span>
          <select id="cj-pm-batch-series-sel" class="text_pole cj-pm-modal-input">
            <option value="">-- 请选择已有系列 --</option>
            ${allSeries.map((s) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join('')}
          </select>
        </label>
        <label class="cj-pm-field">
          <span>或直接新建系列名称（填写后优先使用新名称）</span>
          <input id="cj-pm-batch-series-new" type="text" class="text_pole cj-pm-modal-input" placeholder="如：小提琴学生" autocomplete="off" />
        </label>
      </div>
      <div class="cj-pm-modal-foot">
        <button type="button" class="menu_button cj-pm-btn" data-pm-modal-act="close">取消</button>
        <button type="button" class="menu_button cj-pm-btn cj-pm-btn--primary" data-pm-modal-act="submit-batch-series">确认归入系列</button>
      </div>
    `,
    { type: 'batch-series', targetIds }
  );
}

function openBatchDeleteConfirmModal(selectedIds) {
  const { items } = buildAllPersonaItems();
  const byId = new Map(items.map((it) => [it.avatarId, it]));

  const lockedProtected = [];
  const warnBoundOther = [];
  const safeCleanable = [];

  for (const id of selectedIds) {
    const it = byId.get(id);
    if (!it) continue;
    if (it.isActive || it.isDefault || it.isSceneBound) {
      const reasons = [];
      if (it.isActive) reasons.push('当前使用中');
      if (it.isSceneBound) reasons.push('当前场景已绑定');
      if (it.isDefault) reasons.push('默认人设');
      lockedProtected.push({ item: it, reason: reasons.join(' / ') });
    } else if (it.boundValid.length > 0) {
      warnBoundOther.push(it);
    } else {
      safeCleanable.push(it);
    }
  }

  const deletable = [...safeCleanable, ...warnBoundOther];

  showModalHtml(
    `
      <div class="cj-pm-modal-head">
        <h4>核对待删除的人设（可删 ${deletable.length} 个）</h4>
        <button type="button" class="cj-pm-modal-close" data-pm-modal-act="close" aria-label="关闭" title="关闭">×</button>
      </div>
      <div class="cj-pm-modal-body">
        ${
          lockedProtected.length > 0
            ? `<div class="cj-pm-alert cj-pm-alert--protect">
                <b>🔒 已自动拦截保护 ${lockedProtected.length} 个正在生效的人设（本次绝不会删除）：</b>
                <div>${lockedProtected.map((x) => `${escapeHtml(x.item.name)}（${escapeHtml(x.reason)}）`).join('、')}</div>
              </div>`
            : ''
        }
        ${
          warnBoundOther.length > 0
            ? `<div class="cj-pm-alert cj-pm-alert--warn">
                <label class="cj-pm-check-line">
                  <input id="cj-pm-del-include-bound" type="checkbox" />
                  <span><b>同时删除 ${warnBoundOther.length} 个仍绑定了其他在馆角色的人设</b>（默认不勾，防止误删绑定人设）：</span>
                </label>
                <div class="cj-pm-alert__sub">${warnBoundOther
                  .map((it) => `${escapeHtml(it.name)} → 绑：${escapeHtml(it.boundValid.map((b) => b.name).join('、'))}`)
                  .join('；')}</div>
              </div>`
            : ''
        }
        <div class="cj-pm-del-preview">
          <div class="cj-pm-del-preview__title">未绑定有效角色的待删人设（共 ${safeCleanable.length} 个）：</div>
          ${
            safeCleanable.length === 0
              ? `<div class="cj-pm-muted">（无未绑定角色的待删项）</div>`
              : `<div class="cj-pm-del-list">${safeCleanable
                  .map(
                    (it) =>
                      `<span class="cj-pm-del-chip">${escapeHtml(it.name)}${
                        it.boundOrphans.length ? ` <em>(旧绑已删)</em>` : ''
                      }</span>`
                  )
                  .join('')}</div>`
          }
        </div>
        <div id="cj-pm-del-progress" class="cj-pm-progress" hidden></div>
      </div>
      <div class="cj-pm-modal-foot">
        <button type="button" class="menu_button cj-pm-btn" data-pm-modal-act="backup-before-delete" ${deletable.length ? '' : 'disabled'}>先下载待删备份 (.json)</button>
        <div class="cj-pm-modal-foot__right">
          <button type="button" class="menu_button cj-pm-btn" data-pm-modal-act="close">取消</button>
          <button type="button" class="menu_button cj-pm-btn cj-pm-btn--danger" data-pm-modal-act="execute-batch-delete" ${
            safeCleanable.length || warnBoundOther.length ? '' : 'disabled'
          }>确认删除</button>
        </div>
      </div>
    `,
    {
      type: 'batch-delete',
      safeIds: safeCleanable.map((it) => it.avatarId),
      warnBoundIds: warnBoundOther.map((it) => it.avatarId),
      allCandidates: deletable,
      running: false,
    }
  );
}

// ============================================================================
// 轻快 ⇄ 藏笺互通双页签引擎（单点即得 + 批量勾选 + 双边换头像精确检测）
// ============================================================================
function checkCangjianConfigured() {
  const prefs = bridge?.getPrefs?.() || {};
  if (!prefs.baseUrl || !prefs.token) {
    openSimpleConfirmModal({
      title: '尚未配置藏笺连接',
      desc: '请先在酒馆顶部「扩展 → 藏笺 · 书匣」中填写藏笺地址与书匣访问口令，即可开启双向人设互通。现在定位到扩展设置吗？',
      confirmText: '前往配置连接',
      onConfirm: () => {
        bridge?.openDrawerSettings?.();
      },
    });
    return false;
  }
  return true;
}

async function fetchCangjianPersonas() {
  const res = await bridge.drawerGetJson('/api/v1/tavern/drawer/personas');
  return Array.isArray(res?.data) ? res.data : [];
}

function getCjPersonaRawText(cjPer) {
  return cjPer?.formats?.raw ?? cjPer?.rawText ?? '';
}

function normBodyText(s) {
  return String(s ?? '').replace(/\r\n/g, '\n');
}

function sameTagSet(a, b) {
  const norm = (arr) =>
    Array.from(new Set((Array.isArray(arr) ? arr : []).map((t) => String(t ?? '').trim()).filter(Boolean))).sort();
  const sa = norm(a);
  const sb = norm(b);
  if (sa.length !== sb.length) return false;
  return sa.every((v, idx) => v === sb[idx]);
}

function computePushDiffTags(localIt, cjPer, overwriteEmptyMeta = false, avatarCtx = {}) {
  const diffs = [];
  const cjRaw = getCjPersonaRawText(cjPer);
  if (normBodyText(localIt.description) !== normBodyText(cjRaw)) diffs.push('正文变化');
  if (localIt.name.trim() !== String(cjPer?.name || '').trim()) diffs.push('名称变化');
  const locSeries = String(localIt.series || '').trim();
  const cjSeries = String(cjPer?.series || '').trim();
  if ((locSeries || overwriteEmptyMeta) && locSeries !== cjSeries) diffs.push('系列变化');
  const locTags = Array.isArray(localIt.shortTags) ? localIt.shortTags : [];
  const cjTags = Array.isArray(cjPer?.impressionTags) ? cjPer.impressionTags : [];
  if ((locTags.length > 0 || overwriteEmptyMeta) && !sameTagSet(locTags, cjTags)) diffs.push('短签变化');

  // 头像检测：酒馆有真图而藏笺无图；或双方均有真图时比对双边基线 / 首次视觉指纹
  if (!localIt.isDummyAvatar && !cjPer?.hasCustomAvatar) {
    diffs.push('头像更新');
  } else if (!localIt.isDummyAvatar && cjPer?.hasCustomAvatar) {
    const curLocalSig = avatarCtx.localSigMap?.get(localIt.avatarId) || '';
    if (localIt.syncedLocalAvatarSig) {
      if (curLocalSig && curLocalSig !== localIt.syncedLocalAvatarSig) diffs.push('头像更新');
    } else if (avatarCtx.visualDiffMap?.get(localIt.avatarId) === true) {
      diffs.push('头像更新');
    }
  }
  return diffs;
}

function computePullDiffTags(cjPer, localIt, overwriteEmptyMeta = false, avatarCtx = {}) {
  const diffs = [];
  const cjRaw = getCjPersonaRawText(cjPer);
  if (normBodyText(cjRaw) !== normBodyText(localIt.description)) diffs.push('正文变化');
  if (String(cjPer?.name || '').trim() !== localIt.name.trim()) diffs.push('名称变化');
  const cjSeries = String(cjPer?.series || '').trim();
  const locSeries = String(localIt.series || '').trim();
  if ((cjSeries || overwriteEmptyMeta) && cjSeries !== locSeries) diffs.push('系列变化');
  const cjTags = Array.isArray(cjPer?.impressionTags) ? cjPer.impressionTags : [];
  const locTags = Array.isArray(localIt.shortTags) ? localIt.shortTags : [];
  if ((cjTags.length > 0 || overwriteEmptyMeta) && !sameTagSet(cjTags, locTags)) diffs.push('短签变化');

  // 头像检测：藏笺有真图而酒馆无图；或双方均有真图时比对藏笺 avatarSha256 基线 / 首次视觉指纹
  if (localIt.isDummyAvatar && cjPer?.hasCustomAvatar) {
    diffs.push('头像更新');
  } else if (!localIt.isDummyAvatar && cjPer?.hasCustomAvatar) {
    const cjSha = String(cjPer.avatarSha256 || '').trim();
    if (localIt.syncedCjAvatarSha) {
      if (cjSha && cjSha !== localIt.syncedCjAvatarSha) diffs.push('头像更新');
    } else if (avatarCtx.visualDiffMap?.get(localIt.avatarId) === true) {
      diffs.push('头像更新');
    }
  }
  return diffs;
}

function buildCangjianMaps(cjList) {
  const cjById = new Map(cjList.map((p) => [String(p.id), p]));
  const cjByAvatarId = new Map();
  const cjByNameList = new Map();
  cjList.forEach((p) => {
    if (p.linkedTavernAvatarId) cjByAvatarId.set(String(p.linkedTavernAvatarId), p);
    const norm = String(p.name || '').trim().toLowerCase();
    if (norm) {
      if (!cjByNameList.has(norm)) cjByNameList.set(norm, []);
      cjByNameList.get(norm).push(p);
    }
  });
  return { cjById, cjByAvatarId, cjByNameList };
}

function buildUniqueLocalMaps(localItems) {
  const cjCounts = new Map();
  localItems.forEach((it) => {
    if (it.cangjianId) cjCounts.set(it.cangjianId, (cjCounts.get(it.cangjianId) || 0) + 1);
  });
  const localByCjId = new Map();
  const localByAvatarId = new Map();
  const localByNameList = new Map();
  localItems.forEach((it) => {
    localByAvatarId.set(it.avatarId, it);
    if (it.cangjianId && cjCounts.get(it.cangjianId) === 1) {
      localByCjId.set(it.cangjianId, it);
    }
    const norm = it.name.trim().toLowerCase();
    if (norm) {
      if (!localByNameList.has(norm)) localByNameList.set(norm, []);
      localByNameList.get(norm).push(it);
    }
  });
  return { localByCjId, localByAvatarId, localByNameList, cjCounts };
}

function analyzeSyncHubState(cjList, { subsetAvatarIds = null, overwriteEmptyMeta = false, localSigMap = null, visualDiffMap = null } = {}) {
  const { items: localAll } = buildAllPersonaItems();
  const dupGroups = findDuplicateCangjianBindings(localAll);
  const dupCjIds = new Set(dupGroups.map((g) => g.cangjianId));
  const localTargets =
    Array.isArray(subsetAvatarIds) && subsetAvatarIds.length
      ? subsetAvatarIds.map((id) => localAll.find((it) => it.avatarId === id)).filter(Boolean)
      : localAll;

  const { cjById, cjByAvatarId, cjByNameList } = buildCangjianMaps(cjList);
  const { localByCjId, localByAvatarId, localByNameList } = buildUniqueLocalMaps(localAll);
  const avatarCtx = { localSigMap, visualDiffMap };

  // 1. 推向藏笺分组
  const pushGroups = { unarchived: [], changed: [], sameName: [], synced: [] };
  for (const it of localTargets) {
    const hasDupLink = Boolean(it.cangjianId && dupCjIds.has(it.cangjianId));
    const exactByServer = cjByAvatarId.get(it.avatarId) || null;
    const exactByLocal = !hasDupLink && it.cangjianId ? cjById.get(it.cangjianId) || null : null;
    const exact = exactByServer || exactByLocal;
    const normName = it.name.trim().toLowerCase();
    const sameNames = (cjByNameList.get(normName) || []).filter(
      (p) => !exact || String(p.id) !== String(exact.id)
    );
    const dupTarget = hasDupLink && it.cangjianId ? cjById.get(it.cangjianId) || null : null;
    const candidates = [
      ...(dupTarget && !sameNames.some((p) => String(p.id) === String(dupTarget.id)) ? [dupTarget] : []),
      ...sameNames,
    ];

    if (exact) {
      const diffTags = computePushDiffTags(it, exact, overwriteEmptyMeta, avatarCtx);
      if (diffTags.length > 0) {
        pushGroups.changed.push({ item: it, exact, diffTags, candidates });
      } else {
        pushGroups.synced.push({ item: it, exact, needsRelink: false });
      }
    } else {
      const locBody = normBodyText(it.description);
      const identicalCand = candidates.find((cand) => normBodyText(getCjPersonaRawText(cand)) === locBody);
      if (identicalCand) {
        pushGroups.synced.push({ item: it, exact: identicalCand, needsRelink: true });
      } else if (candidates.length > 0 || hasDupLink) {
        pushGroups.sameName.push({ item: it, candidates, hasDupLink });
      } else {
        pushGroups.unarchived.push({ item: it });
      }
    }
  }

  // 2. 从藏笺取入酒馆分组
  const pullGroups = { updated: [], notInTavern: [], sameName: [], synced: [] };
  for (const p of cjList) {
    const exact =
      localByCjId.get(String(p.id)) ||
      (p.linkedTavernAvatarId && localByAvatarId.get(String(p.linkedTavernAvatarId))) ||
      null;
    const normName = String(p.name || '').trim().toLowerCase();
    const sameNames = (localByNameList.get(normName) || []).filter(
      (x) => !exact || x.avatarId !== exact.avatarId
    );
    if (exact) {
      const diffTags = computePullDiffTags(p, exact, overwriteEmptyMeta, avatarCtx);
      if (diffTags.length > 0) {
        pullGroups.updated.push({ cjPer: p, exact, diffTags, sameNames });
      } else {
        pullGroups.synced.push({ cjPer: p, exact, needsRelink: false });
      }
    } else {
      const cjBody = normBodyText(getCjPersonaRawText(p));
      const identicalLocal = sameNames.find((cand) => normBodyText(cand.description) === cjBody);
      if (identicalLocal) {
        pullGroups.synced.push({ cjPer: p, exact: identicalLocal, needsRelink: true });
      } else if (sameNames.length > 0) {
        pullGroups.sameName.push({ cjPer: p, sameNames });
      } else {
        pullGroups.notInTavern.push({ cjPer: p });
      }
    }
  }

  return {
    localAll,
    localTargets,
    localByCjId,
    localByAvatarId,
    localByNameList,
    pushGroups,
    pullGroups,
  };
}

function matchesHubIdentityQuery(qLower, { name, series, boundNames = [] }) {
  if (!qLower) return true;
  if (String(name || '').toLowerCase().includes(qLower)) return true;
  if (String(series || '').toLowerCase().includes(qLower)) return true;
  if (boundNames.some((n) => String(n || '').toLowerCase().includes(qLower))) return true;
  return false;
}

function collectTopHubTags(list, getTagsFn) {
  const freq = new Map();
  for (const x of list || []) {
    for (const t of getTagsFn(x) || []) {
      const clean = String(t || '').trim();
      if (clean) freq.set(clean, (freq.get(clean) || 0) + 1);
    }
  }
  return Array.from(freq.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-Hans-CN'))
    .slice(0, 12)
    .map(([tag]) => tag);
}

function renderHubRowsGroupedBySeries(entries, { side, groupKind, ctx, renderRowFn, getSeriesFn }) {
  if (!entries.length) return '';
  const hasAnySeries = entries.some((e) => Boolean(getSeriesFn(e)));
  if (!hasAnySeries || ctx.searchQuery.trim()) {
    return entries.map((e) => renderRowFn(e, groupKind, ctx)).join('');
  }

  const buckets = new Map();
  const standalone = [];
  for (const e of entries) {
    const s = String(getSeriesFn(e) || '').trim();
    if (s) {
      if (!buckets.has(s)) buckets.set(s, []);
      buckets.get(s).push(e);
    } else {
      standalone.push(e);
    }
  }

  const parts = [];
  const sortedNames = Array.from(buckets.keys()).sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
  for (const sName of sortedNames) {
    const members = buckets.get(sName);
    const collapseKey = `${side}:${groupKind}:${sName}`;
    const collapsed = ctx.modalCollapsedSeries.has(collapseKey);
    parts.push(`
      <div class="cj-pm-hub-series">
        <button type="button" class="cj-pm-hub-series__head" data-pm-modal-act="hub-toggle-series" data-collapse-key="${escapeHtml(collapseKey)}" aria-expanded="${collapsed ? 'false' : 'true'}">
          <span>${collapsed ? '▸' : '▾'} 系列 · ${escapeHtml(sName)}（${members.length}）</span>
        </button>
        ${collapsed ? '' : `<div class="cj-pm-hub-series__rows">${members.map((e) => renderRowFn(e, groupKind, ctx)).join('')}</div>`}
      </div>
    `);
  }
  if (standalone.length > 0) {
    parts.push(standalone.map((e) => renderRowFn(e, groupKind, ctx)).join(''));
  }
  return parts.join('');
}

function renderPushRowHtml(entry, groupKind, ctx) {
  const it = entry.item;
  const rowKey = `push:${it.avatarId}`;
  const isExpanded = ctx.expandedPreviewIds.has(rowKey);
  const isBusy = ctx.busyRowKeys.has(rowKey);
  const isChecked = ctx.checkedPushIds.has(it.avatarId);
  const sameChoice = ctx.sameNameChoices.get(rowKey) || 'create_new';

  const extraMeta = [
    it.boundValid.length ? `绑 ${it.boundValid.length} 角色` : '',
    it.title ? `副题「${shortSnippet(it.title, 12)}」` : '',
    it.lorebook ? `世界书「${it.lorebook}」` : '',
  ]
    .filter(Boolean)
    .join(' · ');

  let rightActsHtml = '';
  if (groupKind === 'synced' && entry.needsRelink) {
    rightActsHtml = `<button type="button" class="cj-pm-hub-act-btn" ${isBusy ? 'disabled' : ''} data-pm-modal-act="quick-relink-persona" data-avatar-id="${escapeHtml(it.avatarId)}" data-cj-id="${escapeHtml(entry.exact.id)}">补连</button>`;
  } else if (groupKind === 'changed') {
    rightActsHtml = `<button type="button" class="cj-pm-hub-act-btn cj-pm-hub-act-btn--primary" ${isBusy ? 'disabled' : ''} data-pm-modal-act="hub-single-push" data-avatar-id="${escapeHtml(it.avatarId)}" title="将酒馆中的最新改动原位更新到藏笺（覆盖前自动留底快照）">${isBusy ? '…' : '更新藏笺'}</button>`;
  } else if (groupKind === 'unarchived' || groupKind === 'sameName') {
    rightActsHtml = `<button type="button" class="cj-pm-hub-act-btn cj-pm-hub-act-btn--primary" ${isBusy ? 'disabled' : ''} data-pm-modal-act="hub-single-push" data-avatar-id="${escapeHtml(it.avatarId)}" title="将此酒馆人设收入藏笺">${isBusy ? '…' : '入藏'}</button>`;
  }

  let sameNameSelectHtml = '';
  if (groupKind === 'sameName') {
    const opts = [`<option value="create_new" ${sameChoice === 'create_new' ? 'selected' : ''}>另存为新独立人设（不覆盖同名）</option>`];
    (entry.candidates || []).forEach((cand) => {
      const val = `relink:${cand.id}`;
      const hint = [cand.series ? `系列：${cand.series}` : '', (cand.impressionTags || []).slice(0, 2).join('、')].filter(Boolean).join(' · ');
      opts.push(
        `<option value="${escapeHtml(val)}" ${sameChoice === val ? 'selected' : ''}>覆盖并关联「${escapeHtml(cand.name)}」${hint ? `（${escapeHtml(hint)}）` : ''}</option>`
      );
    });
    sameNameSelectHtml = `
      <div class="cj-pm-row-action-line">
        <select class="text_pole cj-pm-mini-select cj-pm-hub-samename-sel" data-row-key="${escapeHtml(rowKey)}">
          ${opts.join('')}
        </select>
      </div>`;
  }

  return `
    <div class="cj-pm-cj-row ${isExpanded ? 'is-expanded' : ''}" data-push-row-id="${escapeHtml(it.avatarId)}">
      ${
        groupKind === 'synced' && entry.needsRelink
          ? `<span class="cj-pm-hub-cb-spacer"></span>`
          : `<input type="checkbox" class="cj-pm-cj-push-cb" value="${escapeHtml(it.avatarId)}" aria-label="勾选 ${escapeHtml(it.name)}" ${isChecked ? 'checked' : ''} />`
      }
      <div class="cj-pm-cj-row__main">
        <div class="cj-pm-cj-row__head">
          <div class="cj-pm-cj-row__top">
            <button type="button" class="cj-pm-hub-name-btn" data-pm-modal-act="hub-toggle-preview" data-row-key="${escapeHtml(rowKey)}" aria-expanded="${isExpanded ? 'true' : 'false'}" title="点击原地展开/收起原稿正文">
              <b>${escapeHtml(it.name)}</b>
            </button>
            ${it.series ? `<span class="cj-pm-series-badge">${escapeHtml(it.series)}</span>` : ''}
            ${
              groupKind === 'changed'
                ? (entry.diffTags || []).map((d) => `<span class="cj-pm-pill cj-pm-pill--diff">${escapeHtml(d)}</span>`).join('')
                : groupKind === 'sameName'
                  ? `<span class="cj-pm-pill cj-pm-pill--warn">${entry.hasDupLink ? '重复关联' : `藏笺有 ${entry.candidates.length} 份同名`}</span>`
                  : groupKind === 'synced' && entry.needsRelink
                    ? `<span class="cj-pm-pill cj-pm-pill--active">内容一致 · 未关联</span>`
                    : groupKind === 'synced'
                      ? `<span class="cj-pm-pill">已一致</span>`
                      : `<span class="cj-pm-pill">未入藏</span>`
            }
          </div>
          ${rightActsHtml ? `<div class="cj-pm-hub-row-acts">${rightActsHtml}</div>` : ''}
        </div>
        ${
          it.shortTags.length || extraMeta
            ? `<div class="cj-pm-short-tags">
                ${it.shortTags.map((t) => `<span class="cj-pm-short-tag">${escapeHtml(t)}</span>`).join('')}
                ${extraMeta ? `<span class="cj-pm-muted" style="font-size:11px;">${escapeHtml(extraMeta)}</span>` : ''}
              </div>`
            : ''
        }
        ${sameNameSelectHtml}
        ${isExpanded ? `<div class="cj-pm-hub-preview">${escapeHtml(it.description || '（空白人设正文）')}</div>` : ''}
      </div>
    </div>`;
}

function renderPullRowHtml(entry, groupKind, ctx) {
  const p = entry.cjPer;
  const pid = String(p.id);
  const rowKey = `pull:${pid}`;
  const isExpanded = ctx.expandedPreviewIds.has(rowKey);
  const isBusy = ctx.busyRowKeys.has(rowKey);
  const isChecked = ctx.checkedPullIds.has(pid);
  const sameChoice = ctx.sameNameChoices.get(rowKey) || 'create_new';
  const seriesText = String(p.series || '').trim();
  const tags = Array.isArray(p.impressionTags) ? p.impressionTags : [];

  let primaryBtnHtml = '';
  if (groupKind === 'synced' && entry.needsRelink) {
    primaryBtnHtml = `<button type="button" class="cj-pm-hub-act-btn" ${isBusy ? 'disabled' : ''} data-pm-modal-act="quick-relink-persona" data-avatar-id="${escapeHtml(entry.exact.avatarId)}" data-cj-id="${escapeHtml(pid)}">补连</button>`;
  } else if (groupKind === 'updated') {
    primaryBtnHtml = `<button type="button" class="cj-pm-hub-act-btn cj-pm-hub-act-btn--primary" ${isBusy ? 'disabled' : ''} data-pm-modal-act="hub-single-pull" data-cj-id="${escapeHtml(pid)}" title="用藏笺最新版本原位更新酒馆人设（完好保留角色与聊天绑定）">${isBusy ? '…' : '更新酒馆'}</button>`;
  } else if (groupKind === 'synced') {
    primaryBtnHtml = `<button type="button" class="cj-pm-hub-act-btn" ${isBusy ? 'disabled' : ''} data-pm-modal-act="hub-single-pull" data-cj-id="${escapeHtml(pid)}" title="再次从藏笺同步更新到已关联酒馆人设">${isBusy ? '…' : '更新酒馆'}</button>`;
  } else {
    primaryBtnHtml = `<button type="button" class="cj-pm-hub-act-btn cj-pm-hub-act-btn--primary" ${isBusy ? 'disabled' : ''} data-pm-modal-act="hub-single-pull" data-cj-id="${escapeHtml(pid)}" title="将此藏笺人设安全取入酒馆">${isBusy ? '…' : '取入'}</button>`;
  }

  const rightActsHtml = `
    <div class="cj-pm-hub-row-acts">
      ${primaryBtnHtml}
      <button type="button" class="cj-pm-hub-act-btn" data-pm-modal-act="hub-copy-raw" data-cj-id="${escapeHtml(pid)}" title="复制纯原稿正文">复制</button>
    </div>`;

  let sameNameSelectHtml = '';
  if (groupKind === 'sameName') {
    const opts = [`<option value="create_new" ${sameChoice === 'create_new' ? 'selected' : ''}>另存为新独立人设（不覆盖同名）</option>`];
    (entry.sameNames || []).forEach((cand) => {
      const val = `overwrite:${cand.avatarId}`;
      const hint = [cand.series ? `系列:${cand.series}` : '', cand.shortTags.slice(0, 2).join('/'), shortSnippet(cand.description, 18)].filter(Boolean).join(' · ');
      opts.push(
        `<option value="${escapeHtml(val)}" ${sameChoice === val ? 'selected' : ''}>覆盖并关联同名「${escapeHtml(cand.name)}」${hint ? `（${escapeHtml(hint)}）` : ''}</option>`
      );
    });
    sameNameSelectHtml = `
      <div class="cj-pm-row-action-line">
        <select class="text_pole cj-pm-mini-select cj-pm-hub-samename-sel" data-row-key="${escapeHtml(rowKey)}">
          ${opts.join('')}
        </select>
      </div>`;
  }

  return `
    <div class="cj-pm-cj-row ${isExpanded ? 'is-expanded' : ''}" data-pull-row-id="${escapeHtml(pid)}">
      ${
        groupKind === 'synced' && entry.needsRelink
          ? `<span class="cj-pm-hub-cb-spacer"></span>`
          : `<input type="checkbox" class="cj-pm-cj-pull-cb" value="${escapeHtml(pid)}" aria-label="勾选 ${escapeHtml(p.name)}" ${isChecked ? 'checked' : ''} />`
      }
      <div class="cj-pm-cj-row__main">
        <div class="cj-pm-cj-row__head">
          <div class="cj-pm-cj-row__top">
            <button type="button" class="cj-pm-hub-name-btn" data-pm-modal-act="hub-toggle-preview" data-row-key="${escapeHtml(rowKey)}" aria-expanded="${isExpanded ? 'true' : 'false'}" title="点击原地展开/收起原稿正文">
              ${p.favorite ? '<span class="cj-pm-hub-star" title="星标">✦</span>' : ''}<b>${escapeHtml(p.name)}</b>
            </button>
            ${seriesText ? `<span class="cj-pm-series-badge">${escapeHtml(seriesText)}</span>` : ''}
            ${
              groupKind === 'updated'
                ? `<span class="cj-pm-pill cj-pm-pill--diff">藏笺有更新</span>${(entry.diffTags || []).map((d) => `<span class="cj-pm-pill">${escapeHtml(d)}</span>`).join('')}`
                : groupKind === 'sameName'
                  ? `<span class="cj-pm-pill cj-pm-pill--warn">酒馆有 ${entry.sameNames.length} 个同名</span>`
                  : groupKind === 'synced'
                    ? `<span class="cj-pm-pill cj-pm-pill--active">${entry.needsRelink ? '内容一致 · 未关联' : '已一致'}</span>`
                    : `<span class="cj-pm-pill">未入酒馆</span>`
            }
          </div>
          ${rightActsHtml}
        </div>
        ${
          tags.length
            ? `<div class="cj-pm-short-tags">${tags.map((t) => `<span class="cj-pm-short-tag">${escapeHtml(t)}</span>`).join('')}</div>`
            : ''
        }
        ${sameNameSelectHtml}
        ${isExpanded ? `<div class="cj-pm-hub-preview">${escapeHtml(getCjPersonaRawText(p) || '（空白人设正文）')}</div>` : ''}
      </div>
    </div>`;
}

function createHubContext(cjList, opts = {}) {
  const ctx = {
    type: 'cj-hub',
    sessionId: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    tab: opts.tab === 'push' ? 'push' : 'pull',
    cjList: Array.isArray(cjList) ? cjList : [],
    subsetAvatarIds: Array.isArray(opts.subsetAvatarIds) && opts.subsetAvatarIds.length ? opts.subsetAvatarIds.slice() : null,
    overwriteEmptyMeta: Boolean(opts.overwriteEmptyMeta),
    expandSyncedPush: Boolean(opts.expandSyncedPush),
    expandSyncedPull: Boolean(opts.expandSyncedPull),
    searchQuery: '',
    favOnly: false,
    statusFilter: 'all',
    tagFilter: '',
    modalCollapsedSeries: new Set(),
    expandedPreviewIds: new Set(),
    busyRowKeys: new Set(),
    checkedPushIds: new Set(),
    checkedPullIds: new Set(),
    checkedInitialized: false,
    sameNameChoices: new Map(),
    localSigMap: new Map(),
    visualDiffMap: new Map(),
    avatarProbing: false,
    analysis: null,
    retryIds: null,
    running: false,
  };
  return ctx;
}

function rerenderHubModalInPlace(ctx, { reinitChecks = false } = {}) {
  if (!ctx || ctx.type !== 'cj-hub') return;
  const hostEl = activeModalHostEl || modalRootEl;
  const prevListScroll = hostEl?.querySelector('.cj-pm-cj-list--hub')?.scrollTop || 0;
  const searchFocused = document.activeElement?.id === 'cj-pm-hub-search';
  const selStart = searchFocused ? document.activeElement.selectionStart : null;
  const selEnd = searchFocused ? document.activeElement.selectionEnd : null;

  const analysis = analyzeSyncHubState(ctx.cjList, {
    subsetAvatarIds: ctx.subsetAvatarIds,
    overwriteEmptyMeta: ctx.overwriteEmptyMeta,
    localSigMap: ctx.localSigMap,
    visualDiffMap: ctx.visualDiffMap,
  });
  ctx.analysis = analysis;

  const { pushGroups, pullGroups, localAll, localTargets } = analysis;

  if (!ctx.checkedInitialized || reinitChecks) {
    ctx.checkedInitialized = true;
    ctx.checkedPushIds = new Set([
      ...pushGroups.unarchived.map((e) => e.item.avatarId),
      ...pushGroups.changed.map((e) => e.item.avatarId),
    ]);
    ctx.checkedPullIds = new Set([
      ...pullGroups.updated.map((e) => String(e.cjPer.id)),
      ...pullGroups.notInTavern.map((e) => String(e.cjPer.id)),
    ]);
  } else {
    // 清理已失效项
    const validPush = new Set(localTargets.map((it) => it.avatarId));
    for (const id of Array.from(ctx.checkedPushIds)) if (!validPush.has(id)) ctx.checkedPushIds.delete(id);
    const validPull = new Set(ctx.cjList.map((p) => String(p.id)));
    for (const id of Array.from(ctx.checkedPullIds)) if (!validPull.has(id)) ctx.checkedPullIds.delete(id);
  }

  const qLower = ctx.searchQuery.trim().toLowerCase();
  const statusF = ctx.statusFilter || 'all';
  const tagF = ctx.tagFilter || '';
  const pushActionCount = pushGroups.unarchived.length + pushGroups.changed.length;
  const pullActionCount = pullGroups.updated.length + pullGroups.notInTavern.length;

  let chipsHtml = '';
  let tagSelectHtml = '';
  let toolbarMetaHtml = '';
  let listHtml = '';
  let footActionHtml = '';

  if (ctx.tab === 'pull') {
    const topTags = collectTopHubTags(ctx.cjList, (p) => p.impressionTags);
    const filterPullEntry = (entry) => {
      const p = entry.cjPer;
      if (ctx.favOnly && !p.favorite) return false;
      if (tagF && !(p.impressionTags || []).includes(tagF)) return false;
      const boundNames = (p.linkedCards || []).map((c) => c.name);
      if (entry.exact?.boundValid) boundNames.push(...entry.exact.boundValid.map((b) => b.name));
      return matchesHubIdentityQuery(qLower, { name: p.name, series: p.series, boundNames });
    };

    const fUpdated = pullGroups.updated.filter(filterPullEntry);
    const fNotIn = pullGroups.notInTavern.filter(filterPullEntry);
    const fSame = pullGroups.sameName.filter(filterPullEntry);
    const fSynced = pullGroups.synced.filter(filterPullEntry);

    const statusChips = [
      ['all', '全部'],
      ['updated', `有更新 (${pullGroups.updated.length})`],
      ['notInTavern', `未入酒馆 (${pullGroups.notInTavern.length})`],
      ['sameName', `同名待核对 (${pullGroups.sameName.length})`],
      ['synced', `已一致 (${pullGroups.synced.length})`],
    ];
    chipsHtml = [
      `<button type="button" class="cj-pm-hub-chip ${ctx.favOnly ? 'is-active' : ''}" data-pm-modal-act="hub-toggle-fav">✦ 星标</button>`,
      ...statusChips.map(
        ([val, lbl]) =>
          `<button type="button" class="cj-pm-hub-chip ${statusF === val ? 'is-active' : ''}" data-pm-modal-act="hub-set-status" data-status="${val}">${lbl}</button>`
      ),
    ].join('');
    tagSelectHtml = topTags.length
      ? `<select id="cj-pm-hub-tag-select" class="text_pole cj-pm-hub-tag-select" aria-label="按印象短签筛选">
          <option value="" ${!tagF ? 'selected' : ''}>全部短签</option>
          ${topTags.map((tg) => `<option value="${escapeHtml(tg)}" ${tagF === tg ? 'selected' : ''}>短签 · ${escapeHtml(tg)}</option>`).join('')}
        </select>`
      : '';

    const showSynced = statusF === 'synced' || ctx.expandSyncedPull;
    const sections = [];
    if ((statusF === 'all' || statusF === 'updated') && fUpdated.length) {
      sections.push(`
        <div class="cj-pm-hub-group">
          <div class="cj-pm-hub-group__head">藏笺有更新（${fUpdated.length} · 原位更新并完好保留绑定、副题与世界书）</div>
          ${renderHubRowsGroupedBySeries(fUpdated, { side: 'pull', groupKind: 'updated', ctx, renderRowFn: renderPullRowHtml, getSeriesFn: (e) => e.cjPer.series })}
        </div>`);
    }
    if ((statusF === 'all' || statusF === 'notInTavern') && fNotIn.length) {
      sections.push(`
        <div class="cj-pm-hub-group">
          <div class="cj-pm-hub-group__head">未入酒馆（${fNotIn.length}）</div>
          ${renderHubRowsGroupedBySeries(fNotIn, { side: 'pull', groupKind: 'notInTavern', ctx, renderRowFn: renderPullRowHtml, getSeriesFn: (e) => e.cjPer.series })}
        </div>`);
    }
    if ((statusF === 'all' || statusF === 'sameName') && fSame.length) {
      sections.push(`
        <div class="cj-pm-hub-group">
          <div class="cj-pm-hub-group__head">酒馆已有同名（${fSame.length} · 默认另存新独立人设防误覆盖）</div>
          ${renderHubRowsGroupedBySeries(fSame, { side: 'pull', groupKind: 'sameName', ctx, renderRowFn: renderPullRowHtml, getSeriesFn: (e) => e.cjPer.series })}
        </div>`);
    }
    if ((statusF === 'all' || statusF === 'synced') && fSynced.length) {
      const relinkCnt = fSynced.filter((x) => x.needsRelink).length;
      sections.push(`
        <div class="cj-pm-hub-group cj-pm-hub-group--synced">
          <button type="button" class="cj-pm-hub-group__toggle" data-pm-modal-act="toggle-hub-synced" data-side="pull">
            <span>${showSynced ? '▾' : '▸'} 已一致（${fSynced.length}${relinkCnt ? ` · 含 ${relinkCnt} 项可一键补连` : ''}）</span>
          </button>
          ${showSynced ? renderHubRowsGroupedBySeries(fSynced, { side: 'pull', groupKind: 'synced', ctx, renderRowFn: renderPullRowHtml, getSeriesFn: (e) => e.cjPer.series }) : ''}
        </div>`);
    }

    toolbarMetaHtml = `
      <span>已勾 <b>${ctx.checkedPullIds.size}</b> 项${ctx.avatarProbing ? ' · 正在校验头像基线…' : ''}</span>
      <span class="cj-pm-hub-quick-acts">
        <button type="button" class="cj-pm-link-btn" data-pm-modal-act="hub-select-visible">全选当前</button>
        <button type="button" class="cj-pm-link-btn" data-pm-modal-act="hub-clear-selection">清空勾选</button>
        ${pullGroups.sameName.length ? `<button type="button" class="cj-pm-link-btn" data-pm-modal-act="hub-samename-all-new">同名全另存</button>` : ''}
      </span>`;

    listHtml = !ctx.cjList.length
      ? `<div class="cj-pm-empty">藏笺人设卷暂无藏品，可切至「将酒馆收入藏笺」归档。</div>`
      : sections.length
        ? sections.join('')
        : `<div class="cj-pm-empty">当前筛选下没有匹配的藏笺人设。</div>`;

    footActionHtml = `<button type="button" class="menu_button cj-pm-btn cj-pm-btn--primary" data-pm-modal-act="execute-cj-pull" ${ctx.checkedPullIds.size ? '' : 'disabled'}>批量同步到酒馆（${ctx.checkedPullIds.size}）</button>`;
  } else {
    const topTags = collectTopHubTags(localTargets, (it) => it.shortTags);
    const filterPushEntry = (entry) => {
      const it = entry.item;
      if (tagF && !(it.shortTags || []).includes(tagF)) return false;
      const boundNames = [...(it.boundValid || []), ...(it.boundOrphans || [])].map((b) => b.name);
      return matchesHubIdentityQuery(qLower, { name: it.name, series: it.series, boundNames });
    };

    const fUnarch = pushGroups.unarchived.filter(filterPushEntry);
    const fChanged = pushGroups.changed.filter(filterPushEntry);
    const fSame = pushGroups.sameName.filter(filterPushEntry);
    const fSynced = pushGroups.synced.filter(filterPushEntry);

    const statusChips = [
      ['all', '全部'],
      ['unarchived', `未入藏 (${pushGroups.unarchived.length})`],
      ['changed', `有新改动 (${pushGroups.changed.length})`],
      ['sameName', `同名待核对 (${pushGroups.sameName.length})`],
      ['synced', `已一致 (${pushGroups.synced.length})`],
    ];
    chipsHtml = statusChips
      .map(
        ([val, lbl]) =>
          `<button type="button" class="cj-pm-hub-chip ${statusF === val ? 'is-active' : ''}" data-pm-modal-act="hub-set-status" data-status="${val}">${lbl}</button>`
      )
      .join('');
    tagSelectHtml = topTags.length
      ? `<select id="cj-pm-hub-tag-select" class="text_pole cj-pm-hub-tag-select" aria-label="按印象短签筛选">
          <option value="" ${!tagF ? 'selected' : ''}>全部短签</option>
          ${topTags.map((tg) => `<option value="${escapeHtml(tg)}" ${tagF === tg ? 'selected' : ''}>短签 · ${escapeHtml(tg)}</option>`).join('')}
        </select>`
      : '';

    const showSynced = statusF === 'synced' || ctx.expandSyncedPush;
    const sections = [];
    if ((statusF === 'all' || statusF === 'unarchived') && fUnarch.length) {
      sections.push(`
        <div class="cj-pm-hub-group">
          <div class="cj-pm-hub-group__head">未入藏（${fUnarch.length}）</div>
          ${renderHubRowsGroupedBySeries(fUnarch, { side: 'push', groupKind: 'unarchived', ctx, renderRowFn: renderPushRowHtml, getSeriesFn: (e) => e.item.series })}
        </div>`);
    }
    if ((statusF === 'all' || statusF === 'changed') && fChanged.length) {
      sections.push(`
        <div class="cj-pm-hub-group">
          <div class="cj-pm-hub-group__head">有新改动（${fChanged.length} · 覆盖前藏笺自动留底快照）</div>
          ${renderHubRowsGroupedBySeries(fChanged, { side: 'push', groupKind: 'changed', ctx, renderRowFn: renderPushRowHtml, getSeriesFn: (e) => e.item.series })}
        </div>`);
    }
    if ((statusF === 'all' || statusF === 'sameName') && fSame.length) {
      sections.push(`
        <div class="cj-pm-hub-group">
          <div class="cj-pm-hub-group__head">同名待核对（${fSame.length} · 默认另存新独立人设防误覆盖）</div>
          ${renderHubRowsGroupedBySeries(fSame, { side: 'push', groupKind: 'sameName', ctx, renderRowFn: renderPushRowHtml, getSeriesFn: (e) => e.item.series })}
        </div>`);
    }
    if ((statusF === 'all' || statusF === 'synced') && fSynced.length) {
      const relinkCnt = fSynced.filter((x) => x.needsRelink).length;
      sections.push(`
        <div class="cj-pm-hub-group cj-pm-hub-group--synced">
          <button type="button" class="cj-pm-hub-group__toggle" data-pm-modal-act="toggle-hub-synced" data-side="push">
            <span>${showSynced ? '▾' : '▸'} 已一致（${fSynced.length}${relinkCnt ? ` · 含 ${relinkCnt} 项可一键补连` : ''}）</span>
          </button>
          ${showSynced ? renderHubRowsGroupedBySeries(fSynced, { side: 'push', groupKind: 'synced', ctx, renderRowFn: renderPushRowHtml, getSeriesFn: (e) => e.item.series }) : ''}
        </div>`);
    }

    toolbarMetaHtml = `
      <span>${ctx.subsetAvatarIds ? `已选定 ${localTargets.length} 项 · ` : ''}已勾 <b>${ctx.checkedPushIds.size}</b> 项${ctx.avatarProbing ? ' · 正在校验头像基线…' : ''}</span>
      <span class="cj-pm-hub-quick-acts">
        ${ctx.subsetAvatarIds ? `<button type="button" class="cj-pm-link-btn" data-pm-modal-act="hub-scan-all">扫描全库</button>` : ''}
        <button type="button" class="cj-pm-link-btn" data-pm-modal-act="hub-select-visible">全选当前</button>
        <button type="button" class="cj-pm-link-btn" data-pm-modal-act="hub-clear-selection">清空勾选</button>
        ${pushGroups.sameName.length ? `<button type="button" class="cj-pm-link-btn" data-pm-modal-act="hub-samename-all-new">同名全另存</button>` : ''}
      </span>`;

    listHtml = !localTargets.length
      ? `<div class="cj-pm-empty">酒馆当前暂无可收入藏笺的人设。</div>`
      : sections.length
        ? sections.join('')
        : `<div class="cj-pm-empty">当前筛选下没有匹配的酒馆人设。</div>`;

    footActionHtml = `<button type="button" class="menu_button cj-pm-btn cj-pm-btn--primary" data-pm-modal-act="execute-cj-push" ${ctx.checkedPushIds.size ? '' : 'disabled'}>批量同步到藏笺（${ctx.checkedPushIds.size}）</button>`;
  }

  showModalHtml(
    `
      <div class="cj-pm-modal-head">
        <h4>⇄ 藏笺人设互通（藏笺 ${ctx.cjList.length} · 酒馆 ${localAll.length}）</h4>
        <button type="button" class="cj-pm-modal-close" data-pm-modal-act="close" aria-label="关闭" title="关闭">×</button>
      </div>
      <div class="cj-pm-hub-tabs" role="tablist">
        <button type="button" class="cj-pm-hub-tab ${ctx.tab === 'pull' ? 'is-active' : ''}" data-pm-modal-act="switch-hub-tab" data-hub-tab="pull">
          从藏笺取入酒馆${pullActionCount ? ` <em>${pullActionCount}</em>` : ''}
        </button>
        <button type="button" class="cj-pm-hub-tab ${ctx.tab === 'push' ? 'is-active' : ''}" data-pm-modal-act="switch-hub-tab" data-hub-tab="push">
          将酒馆收入藏笺${pushActionCount ? ` <em>${pushActionCount}</em>` : ''}
        </button>
      </div>
      <div class="cj-pm-modal-body cj-pm-modal-body--hub">
        <div class="cj-pm-hub-controls">
          <div class="cj-pm-hub-search-row">
            <div class="cj-pm-search-box">
              <i class="fa-solid fa-magnifying-glass cj-pm-search-ico"></i>
              <input
                id="cj-pm-hub-search"
                class="text_pole cj-pm-search-input"
                type="text"
                autocomplete="off"
                spellcheck="false"
                placeholder="搜姓名 / 绑定角色 / 系列…"
                value="${escapeHtml(ctx.searchQuery)}"
              />
              ${ctx.searchQuery ? `<button type="button" class="cj-pm-search-clear" data-pm-modal-act="hub-clear-search" aria-label="清空搜索" title="清空搜索">×</button>` : ''}
            </div>
            ${tagSelectHtml}
          </div>
          <div class="cj-pm-hub-chips">${chipsHtml}</div>
          <div class="cj-pm-cj-conflict-bar">${toolbarMetaHtml}</div>
        </div>

        <div class="cj-pm-cj-list cj-pm-cj-list--hub">${listHtml}</div>

        <label class="cj-pm-meta-protect-opt">
          <input id="cj-pm-overwrite-empty-meta" type="checkbox" ${ctx.overwriteEmptyMeta ? 'checked' : ''} />
          <span>空值也覆盖（默认不勾：来源端系列或短签为空时，完好保留目标端已有值绝不清空）</span>
        </label>
        <div id="cj-pm-sync-progress" class="cj-pm-progress" hidden></div>
        <div id="cj-pm-sync-report" class="cj-pm-sync-report" hidden></div>
      </div>
      <div class="cj-pm-modal-foot">
        <button type="button" class="menu_button cj-pm-btn" data-pm-modal-act="close">关闭</button>
        ${footActionHtml}
      </div>
    `,
    ctx,
    { wideHub: true, preserveFocusId: searchFocused ? 'cj-pm-hub-search' : '' }
  );

  const nextHost = activeModalHostEl || modalRootEl;
  const nextList = nextHost?.querySelector('.cj-pm-cj-list--hub');
  if (nextList) nextList.scrollTop = prevListScroll;

  if (searchFocused) {
    const inp = nextHost?.querySelector('#cj-pm-hub-search');
    if (inp) {
      inp.focus();
      if (selStart !== null && selEnd !== null) {
        try {
          inp.setSelectionRange(selStart, selEnd);
        } catch (_) {}
      }
    }
  }
}

async function probeHubAvatarBaselines(ctx) {
  if (!ctx || ctx.type !== 'cj-hub') return;
  const sessionId = ctx.sessionId;
  const { items: localAll } = buildAllPersonaItems();
  const { cjById, cjByAvatarId } = buildCangjianMaps(ctx.cjList);

  const linkedPairs = [];
  for (const loc of localAll) {
    if (loc.isDummyAvatar) continue;
    const cj = cjByAvatarId.get(loc.avatarId) || (loc.cangjianId ? cjById.get(loc.cangjianId) : null);
    if (cj) linkedPairs.push({ loc, cj });
  }
  if (!linkedPairs.length) return;

  ctx.avatarProbing = true;
  let changed = false;

  // 1. 计算已关联且有真头像的本地 SHA-256（并发 4）
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(4, linkedPairs.length) }, async () => {
      while (cursor < linkedPairs.length) {
        const pair = linkedPairs[cursor++];
        const sig = await computeLocalAvatarSig(pair.loc.avatarId);
        if (sig) {
          if (ctx.localSigMap.get(pair.loc.avatarId) !== sig) {
            ctx.localSigMap.set(pair.loc.avatarId, sig);
            changed = true;
          }
        }
      }
    })
  );

  // 2. 历史旧关联缺少基线且双方均有自定义头像时，按需做一次视觉感知指纹比对并静默回填基线
  const needVisual = linkedPairs.filter(
    ({ loc, cj }) => cj.hasCustomAvatar && (!loc.syncedLocalAvatarSig || !loc.syncedCjAvatarSha)
  );
  let vCursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(3, needVisual.length) }, async () => {
      while (vCursor < needVisual.length) {
        const { loc, cj } = needVisual[vCursor++];
        if (uiState.modal !== ctx || ctx.sessionId !== sessionId) return;
        const cjBlob = await tryFetchCangjianPersonaAvatar(cj);
        if (!cjBlob) continue;
        const cmp = await compareAvatarVisualSimilarity(loc.avatarId, cjBlob);
        if (!cmp.comparable) continue;
        if (cmp.same) {
          const localSig = ctx.localSigMap.get(loc.avatarId) || (await computeLocalAvatarSig(loc.avatarId));
          updatePersonaMeta(loc.avatarId, {
            syncedLocalAvatarSig: localSig,
            syncedCjAvatarSha: String(cj.avatarSha256 || ''),
          });
          ctx.visualDiffMap.set(loc.avatarId, false);
        } else {
          ctx.visualDiffMap.set(loc.avatarId, true);
          changed = true;
        }
      }
    })
  );

  ctx.avatarProbing = false;
  if (uiState.modal === ctx && ctx.sessionId === sessionId) {
    rerenderHubModalInPlace(ctx, { reinitChecks: changed });
  }
}

export async function openCangjianHubModal(initialTab = 'pull', subsetAvatarIds = null) {
  if (!checkCangjianConfigured()) return;

  showModalHtml(
    `
      <div class="cj-pm-modal-head">
        <h4>⇄ 藏笺人设互通</h4>
        <button type="button" class="cj-pm-modal-close" data-pm-modal-act="close" aria-label="关闭" title="关闭">×</button>
      </div>
      <div class="cj-pm-modal-body">
        <div class="cj-pm-muted">正在读取藏笺人设卷并核对双边差异…</div>
      </div>
    `,
    { type: 'cj-loading' },
    { wideHub: true }
  );

  try {
    const cjList = await fetchCangjianPersonas();
    const ctx = createHubContext(cjList, { tab: initialTab, subsetAvatarIds });
    rerenderHubModalInPlace(ctx, { reinitChecks: true });
    probeHubAvatarBaselines(ctx).catch(() => {});
  } catch (err) {
    showModalHtml(
      `
        <div class="cj-pm-modal-head">
          <h4>⇄ 藏笺人设互通</h4>
          <button type="button" class="cj-pm-modal-close" data-pm-modal-act="close" aria-label="关闭" title="关闭">×</button>
        </div>
        <div class="cj-pm-modal-body">
          <div class="cj-pm-alert cj-pm-alert--warn">${escapeHtml(err?.message || '连接藏笺未成功')}</div>
        </div>
        <div class="cj-pm-modal-foot">
          <button type="button" class="menu_button cj-pm-btn" data-pm-modal-act="open-drawer-conn">检查连接口令</button>
          <button type="button" class="menu_button cj-pm-btn" data-pm-modal-act="close">关闭</button>
        </div>
      `,
      { type: 'cj-error' }
    );
  }
}

export async function openPushToCangjianModal(targetAvatarIds) {
  const ids = Array.isArray(targetAvatarIds) ? targetAvatarIds.filter(Boolean) : [];
  return openCangjianHubModal('push', ids.length ? ids : null);
}

async function tryFetchCangjianPersonaAvatar(cjPer) {
  if (!cjPer?.hasCustomAvatar || !cjPer?.avatarUrl || !bridge?.drawerFetchRaw) return null;
  try {
    const path = cjPer.avatarUrl.startsWith('/api/')
      ? cjPer.avatarUrl
      : `/api/v1/tavern/drawer/personas/${encodeURIComponent(cjPer.id)}/avatar`;
    const res = await bridge.drawerFetchRaw(path);
    if (res.ok) return await res.blob();
  } catch (_) {}
  return null;
}

async function readAvatarUploadPayload(item) {
  if (item.isDummyAvatar) return { dataUrl: null, sha256: '' };
  try {
    const r = await fetch(`/User Avatars/${encodeURIComponent(item.avatarId)}`, {
      credentials: 'same-origin',
      cache: 'no-cache',
    });
    if (!r.ok) return { dataUrl: null, sha256: '' };
    const blob = await r.blob();
    if (!blob || !blob.size || blob.size > 4 * 1024 * 1024) return { dataUrl: null, sha256: '' };
    const buf = await blob.arrayBuffer();
    const sha256 = sha256BytesHex(new Uint8Array(buf));
    const dataUrl = await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
    return { dataUrl, sha256 };
  } catch (_) {
    return { dataUrl: null, sha256: '' };
  }
}

async function executeSinglePullItem(cjPer, ctx, { overwriteEmptyMeta = false } = {}) {
  const pid = String(cjPer.id);
  const { items: localAll } = buildAllPersonaItems();
  const { localByCjId, localByAvatarId } = buildUniqueLocalMaps(localAll);
  const exact =
    localByCjId.get(pid) ||
    (cjPer.linkedTavernAvatarId && localByAvatarId.get(String(cjPer.linkedTavernAvatarId))) ||
    null;

  const rowKey = `pull:${pid}`;
  const sameChoice = ctx.sameNameChoices.get(rowKey) || 'create_new';
  let mode = 'create_new';
  let targetLocal = null;

  if (exact) {
    mode = 'overwrite';
    targetLocal = exact;
  } else if (sameChoice.startsWith('overwrite:')) {
    const targetAv = sameChoice.slice('overwrite:'.length);
    targetLocal = localByAvatarId.get(targetAv) || null;
    if (targetLocal) mode = 'overwrite';
  }

  const avatarBlob = await tryFetchCangjianPersonaAvatar(cjPer);
  const incomingSeries = String(cjPer.series || '').trim();
  const incomingTags = Array.isArray(cjPer.impressionTags) ? cjPer.impressionTags.filter(Boolean) : [];
  let finalAvatarId = '';
  let actionLabel = '';

  if (mode === 'overwrite' && targetLocal) {
    await updateExistingTavernPersona(targetLocal.avatarId, {
      name: cjPer.name,
      description: getCjPersonaRawText(cjPer),
      series: incomingSeries ? incomingSeries : overwriteEmptyMeta ? '' : targetLocal.series,
      shortTags: incomingTags.length ? incomingTags : overwriteEmptyMeta ? [] : targetLocal.shortTags,
      cangjianId: pid,
      avatarBlob,
    });
    finalAvatarId = targetLocal.avatarId;
    actionLabel = `已更新酒馆「${targetLocal.name}」`;
  } else {
    const alreadyLinked = Boolean(localByCjId.has(pid));
    finalAvatarId = await createIndependentTavernPersona({
      name: cjPer.name,
      description: getCjPersonaRawText(cjPer),
      series: incomingSeries,
      shortTags: incomingTags,
      cangjianId: alreadyLinked ? '' : pid,
      avatarBlob,
    });
    actionLabel = '已新建独立人设';
  }

  // 刷新本地与藏笺双边头像基线（消除 ST 重编码误报）
  invalidateLocalAvatarSigCache(finalAvatarId);
  const newLocalSig = avatarBlob || (targetLocal && !targetLocal.isDummyAvatar)
    ? await computeLocalAvatarSig(finalAvatarId, { force: true })
    : '';
  const cjSha = String(cjPer.avatarSha256 || '').trim();
  if (mode === 'overwrite' || !localByCjId.has(pid)) {
    updatePersonaMeta(finalAvatarId, {
      cangjianId: pid,
      relink: true,
      syncedLocalAvatarSig: newLocalSig,
      syncedCjAvatarSha: cjSha,
    });
  }
  if (newLocalSig) ctx.localSigMap.set(finalAvatarId, newLocalSig);
  ctx.visualDiffMap.set(finalAvatarId, false);

  return { avatarId: finalAvatarId, action: mode === 'overwrite' ? 'updated' : 'created', label: actionLabel };
}

async function executeSinglePushItem(localIt, ctx, { overwriteEmptyMeta = false } = {}) {
  const { cjById, cjByAvatarId } = buildCangjianMaps(ctx.cjList);
  const exact =
    cjByAvatarId.get(localIt.avatarId) || (localIt.cangjianId ? cjById.get(localIt.cangjianId) : null) || null;
  const rowKey = `push:${localIt.avatarId}`;
  const sameChoice = ctx.sameNameChoices.get(rowKey) || 'create_new';

  let mode = 'create_new';
  let targetCjId = '';
  let forceRelink = false;
  let targetCj = exact;

  if (exact) {
    mode = 'overwrite';
    targetCjId = String(exact.id);
  } else if (sameChoice.startsWith('relink:')) {
    mode = 'overwrite';
    targetCjId = sameChoice.slice('relink:'.length);
    forceRelink = true;
    targetCj = cjById.get(targetCjId) || null;
  }

  const { dataUrl: avatarDataUrl, sha256: uploadedAvatarSha } = await readAvatarUploadPayload(localIt);
  const lorebookName = String(localIt.lorebook || '').trim();
  const lorebookData = lorebookName ? await fetchTavernLorebookJson(lorebookName) : null;
  const boundCharacters = (localIt.boundValid || [])
    .filter((b) => b.type === 'character')
    .map((b) => ({ avatar: b.id, name: b.name }));

  const res = await bridge.drawerPostJson('/api/v1/tavern/drawer/personas/upsert', {
    cangjianId: targetCjId,
    tavernAvatarId: localIt.avatarId,
    mode,
    forceRelink,
    overwriteEmptyMeta,
    name: localIt.name,
    title: localIt.title || '',
    rawText: localIt.description || `${localIt.name}`,
    series: localIt.series || '',
    impressionTags: localIt.shortTags || [],
    boundCharacters,
    lorebookName,
    lorebookData,
    avatarDataUrl,
  });
  const saved = res?.data;
  const nextLocalSig = uploadedAvatarSha || (localIt.isDummyAvatar ? '' : await computeLocalAvatarSig(localIt.avatarId));
  const nextCjSha = uploadedAvatarSha || String(targetCj?.avatarSha256 || '');

  if (saved?.id) {
    updatePersonaMeta(localIt.avatarId, {
      cangjianId: String(saved.id),
      relink: true,
      syncedLocalAvatarSig: nextLocalSig,
      syncedCjAvatarSha: nextCjSha,
    });
  }
  if (nextLocalSig) ctx.localSigMap.set(localIt.avatarId, nextLocalSig);
  ctx.visualDiffMap.set(localIt.avatarId, false);

  return {
    saved,
    action: saved?.action === 'updated' ? 'updated' : 'created',
    label: saved?.action === 'updated' ? '已更新藏笺（原版已留底快照）' : '已新收入藏',
  };
}

// ============================================================================
// 模态框交互事件委托
// ============================================================================
function onModalInput(e) {
  if (e.target.id === 'cj-pm-hub-search' && uiState.modal?.type === 'cj-hub') {
    if (e.isComposing || e.target === composingHubSearchInput || e.target.value === uiState.modal.searchQuery) return;
    uiState.modal.searchQuery = e.target.value;
    rerenderHubModalInPlace(uiState.modal);
  }
}

async function onModalClick(e) {
  e.stopPropagation();
  const actEl = e.target.closest('[data-pm-modal-act]');
  if (!actEl) return;
  const act = actEl.dataset.pmModalAct;
  const ctx = uiState.modal;
  const hostEl = activeModalHostEl || modalRootEl;

  if (act === 'backdrop' && e.target !== actEl) return;
  if (act === 'backdrop' || act === 'close') {
    if (ctx?.running) return;
    closeModal();
    return;
  }

  if (act === 'confirm-prompt' && ctx?.type === 'prompt') {
    const val = document.getElementById('cj-pm-prompt-val')?.value || '';
    const cb = ctx.onConfirm;
    closeModal();
    cb?.(val);
    return;
  }

  if (act === 'confirm-simple' && ctx?.type === 'confirm') {
    const cb = ctx.onConfirm;
    closeModal();
    cb?.();
    return;
  }

  if (act === 'native-upload-create') {
    closeModal();
    const overwriteInp = document.getElementById('avatar_upload_overwrite');
    const fileInp = document.getElementById('avatar_upload_file');
    if (overwriteInp) overwriteInp.value = '';
    fileInp?.click();
    return;
  }

  if (act === 'submit-create' && ctx?.type === 'create') {
    const nameVal = (document.getElementById('cj-pm-new-name')?.value || '').trim();
    if (!nameVal) {
      notifyToast('请填写人设姓名');
      document.getElementById('cj-pm-new-name')?.focus();
      return;
    }
    const customSeries = (document.getElementById('cj-pm-new-series-custom')?.value || '').trim();
    const pickedSeries = (document.getElementById('cj-pm-new-series-sel')?.value || '').trim();
    const finalSeries = customSeries || pickedSeries;
    const rawTags = (document.getElementById('cj-pm-new-tags')?.value || '').trim();
    const shortTags = rawTags
      ? rawTags
          .split(/[,，、/]+/)
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
    const descVal = document.getElementById('cj-pm-new-desc')?.value || '';

    actEl.disabled = true;
    try {
      if (finalSeries) ensureSeriesExists(finalSeries);
      const newAvatarId = await createIndependentTavernPersona({
        name: nameVal,
        description: descVal,
        series: finalSeries,
        shortTags,
      });
      await selectPersonaPreservingBindings(newAvatarId);
      closeModal();
      notifyToast(`已创建独立人设「${nameVal}」`);
      renderPersonaPanel();
      locatePersonaInList(newAvatarId);
    } catch (err) {
      actEl.disabled = false;
      notifyToast(err?.message || '创建人设未成功');
    }
    return;
  }

  if (act === 'submit-batch-series' && ctx?.type === 'batch-series') {
    const custom = (document.getElementById('cj-pm-batch-series-new')?.value || '').trim();
    const picked = (document.getElementById('cj-pm-batch-series-sel')?.value || '').trim();
    const targetSeries = custom || picked;
    if (!targetSeries) {
      notifyToast('请选择或输入系列名称');
      return;
    }
    ensureSeriesExists(targetSeries);
    ctx.targetIds.forEach((id) => updatePersonaMeta(id, { series: targetSeries }));
    closeModal();
    notifyToast(`已将 ${ctx.targetIds.length} 个人设归入系列「${targetSeries}」`);
    renderPersonaPanel();
    return;
  }

  if (act === 'backup-before-delete' && ctx?.type === 'batch-delete') {
    const includeBound = Boolean(document.getElementById('cj-pm-del-include-bound')?.checked);
    const chosenSet = new Set(includeBound ? [...ctx.safeIds, ...ctx.warnBoundIds] : ctx.safeIds);
    const payload = {
      exportedAt: new Date().toISOString(),
      note: '酒馆待删除 User 人设本地备份',
      personas: ctx.allCandidates
        .filter((it) => chosenSet.has(it.avatarId))
        .map((it) => ({
          avatarId: it.avatarId,
          name: it.name,
          series: it.series,
          shortTags: it.shortTags,
          title: it.title,
          lorebook: it.lorebook,
          description: it.description,
          boundCharacters: it.boundValid.map((b) => b.name),
        })),
    };
    const stamp = new Date().toISOString().slice(0, 10);
    await triggerJsonDownload(payload, `酒馆待删人设备份-${stamp}.json`);
    notifyToast(`已备份 ${payload.personas.length} 个待删人设`);
    return;
  }

  if (act === 'execute-batch-delete' && ctx?.type === 'batch-delete') {
    if (ctx.running) return;
    const includeBound = Boolean(document.getElementById('cj-pm-del-include-bound')?.checked);
    const toDelete = includeBound ? [...ctx.safeIds, ...ctx.warnBoundIds] : ctx.safeIds;
    if (!toDelete.length) {
      notifyToast('当前没有勾选可删除的人设（若需删除已绑角色的人设请先勾选上方确认框）');
      return;
    }
    ctx.running = true;
    actEl.disabled = true;
    const prog = document.getElementById('cj-pm-del-progress');
    if (prog) prog.hidden = false;

    const { deleted, failed } = await deletePersonasSerial(toDelete, (cur, total, pName) => {
      if (prog) prog.textContent = `正在安全清理 (${cur}/${total})：${pName}…`;
    });

    toDelete.forEach((id) => uiState.selectedIds.delete(id));
    ctx.running = false;
    closeModal();
    renderPersonaPanel();
    notifyToast(failed.length ? `已删除 ${deleted} 个人设，${failed.length} 个未成功` : `已干净删除 ${deleted} 个旧人设`);
    return;
  }

  if (act === 'open-drawer-conn') {
    closeModal();
    bridge?.openDrawerSettings?.();
    return;
  }

  if (ctx?.type !== 'cj-hub') return;

  if (act === 'switch-hub-tab') {
    if (ctx.running) return;
    ctx.tab = actEl.dataset.hubTab === 'push' ? 'push' : 'pull';
    ctx.statusFilter = 'all';
    ctx.tagFilter = '';
    ctx.retryIds = null;
    rerenderHubModalInPlace(ctx);
    return;
  }
  if (act === 'hub-clear-search') {
    ctx.searchQuery = '';
    rerenderHubModalInPlace(ctx);
    hostEl?.querySelector('#cj-pm-hub-search')?.focus();
    return;
  }
  if (act === 'hub-toggle-fav') {
    ctx.favOnly = !ctx.favOnly;
    rerenderHubModalInPlace(ctx);
    return;
  }
  if (act === 'hub-set-status') {
    ctx.statusFilter = actEl.dataset.status || 'all';
    rerenderHubModalInPlace(ctx);
    return;
  }
  if (act === 'hub-toggle-series') {
    const key = actEl.dataset.collapseKey;
    if (key) {
      if (ctx.modalCollapsedSeries.has(key)) ctx.modalCollapsedSeries.delete(key);
      else ctx.modalCollapsedSeries.add(key);
      rerenderHubModalInPlace(ctx);
    }
    return;
  }
  if (act === 'hub-toggle-preview') {
    const key = actEl.dataset.rowKey;
    if (key) {
      if (ctx.expandedPreviewIds.has(key)) ctx.expandedPreviewIds.delete(key);
      else ctx.expandedPreviewIds.add(key);
      rerenderHubModalInPlace(ctx);
    }
    return;
  }
  if (act === 'hub-scan-all') {
    if (ctx.running) return;
    ctx.subsetAvatarIds = null;
    rerenderHubModalInPlace(ctx, { reinitChecks: true });
    return;
  }
  if (act === 'toggle-hub-synced') {
    if (ctx.running) return;
    const side = actEl.dataset.side;
    if (side === 'push') ctx.expandSyncedPush = !ctx.expandSyncedPush;
    else ctx.expandSyncedPull = !ctx.expandSyncedPull;
    rerenderHubModalInPlace(ctx);
    return;
  }
  if (act === 'hub-select-visible') {
    if (ctx.tab === 'pull') {
      hostEl?.querySelectorAll('.cj-pm-cj-pull-cb').forEach((cb) => {
        if (cb.value) ctx.checkedPullIds.add(cb.value);
      });
    } else {
      hostEl?.querySelectorAll('.cj-pm-cj-push-cb').forEach((cb) => {
        if (cb.value) ctx.checkedPushIds.add(cb.value);
      });
    }
    rerenderHubModalInPlace(ctx);
    return;
  }
  if (act === 'hub-clear-selection') {
    if (ctx.tab === 'pull') ctx.checkedPullIds.clear();
    else ctx.checkedPushIds.clear();
    rerenderHubModalInPlace(ctx);
    return;
  }
  if (act === 'hub-samename-all-new') {
    for (const key of Array.from(ctx.sameNameChoices.keys())) {
      if (key.startsWith(`${ctx.tab}:`)) ctx.sameNameChoices.set(key, 'create_new');
    }
    rerenderHubModalInPlace(ctx);
    return;
  }
  if (act === 'hub-copy-raw') {
    const pid = String(actEl.dataset.cjId || '');
    const p = ctx.cjList.find((x) => String(x.id) === pid);
    if (!p) return;
    const ok = await copyTextSafe(getCjPersonaRawText(p));
    notifyToast(ok ? `已复制《${p.name}》原稿正文` : '复制未成功');
    return;
  }
  if (act === 'quick-relink-persona') {
    if (ctx.running) return;
    const avatarId = actEl.dataset.avatarId;
    const cjId = actEl.dataset.cjId;
    if (!avatarId || !cjId) return;
    const rowKey = ctx.tab === 'pull' ? `pull:${cjId}` : `push:${avatarId}`;
    ctx.busyRowKeys.add(rowKey);
    rerenderHubModalInPlace(ctx);
    try {
      const { items: localAll } = buildAllPersonaItems();
      const loc = localAll.find((x) => x.avatarId === avatarId);
      const cjTarget = ctx.cjList.find((p) => String(p.id) === String(cjId));
      if (!loc || !cjTarget) throw new Error('目标记录已不存在');
      await bridge.drawerPostJson('/api/v1/tavern/drawer/personas/upsert', {
        cangjianId: String(cjTarget.id),
        tavernAvatarId: loc.avatarId,
        mode: 'overwrite',
        forceRelink: true,
        overwriteEmptyMeta: false,
        name: loc.name,
        title: loc.title || '',
        rawText: loc.description || `${loc.name}`,
        series: loc.series || '',
        impressionTags: loc.shortTags || [],
        boundCharacters: (loc.boundValid || [])
          .filter((b) => b.type === 'character')
          .map((b) => ({ avatar: b.id, name: b.name })),
      });
      const localSig = loc.isDummyAvatar ? '' : await computeLocalAvatarSig(loc.avatarId);
      updatePersonaMeta(loc.avatarId, {
        cangjianId: String(cjTarget.id),
        relink: true,
        syncedLocalAvatarSig: localSig,
        syncedCjAvatarSha: String(cjTarget.avatarSha256 || ''),
      });
      cjTarget.linkedTavernAvatarId = loc.avatarId;
      notifyToast(`已为「${loc.name}」一键补连藏笺关联`);
      renderPersonaPanel();
    } catch (err) {
      notifyToast(err?.message || '补连关联未成功');
    } finally {
      ctx.busyRowKeys.delete(rowKey);
      if (uiState.modal === ctx) rerenderHubModalInPlace(ctx);
    }
    return;
  }
  if (act === 'hub-single-pull') {
    if (ctx.running) return;
    const pid = String(actEl.dataset.cjId || '');
    const cjPer = ctx.cjList.find((p) => String(p.id) === pid);
    if (!cjPer) return;
    const rowKey = `pull:${pid}`;
    ctx.busyRowKeys.add(rowKey);
    rerenderHubModalInPlace(ctx);
    try {
      const res = await executeSinglePullItem(cjPer, ctx, { overwriteEmptyMeta: ctx.overwriteEmptyMeta });
      ctx.checkedPullIds.delete(pid);
      notifyToast(`「${cjPer.name}」${res.label}`);
      renderPersonaPanel();
    } catch (err) {
      notifyToast(err?.message || '取入人设未成功');
    } finally {
      ctx.busyRowKeys.delete(rowKey);
      if (uiState.modal === ctx) rerenderHubModalInPlace(ctx);
    }
    return;
  }
  if (act === 'hub-single-push') {
    if (ctx.running) return;
    const avatarId = actEl.dataset.avatarId || '';
    const { items: localAll } = buildAllPersonaItems();
    const localIt = localAll.find((x) => x.avatarId === avatarId);
    if (!localIt) return;
    const rowKey = `push:${avatarId}`;
    ctx.busyRowKeys.add(rowKey);
    rerenderHubModalInPlace(ctx);
    try {
      const res = await executeSinglePushItem(localIt, ctx, { overwriteEmptyMeta: ctx.overwriteEmptyMeta });
      ctx.checkedPushIds.delete(avatarId);
      // 刷新藏笺人设列表使 avatarSha256 与最新记录实时对齐
      try {
        ctx.cjList = await fetchCangjianPersonas();
      } catch (_) {}
      notifyToast(`「${localIt.name}」${res.label}`);
      renderPersonaPanel();
    } catch (err) {
      notifyToast(err?.message || '收入藏笺未成功');
    } finally {
      ctx.busyRowKeys.delete(rowKey);
      if (uiState.modal === ctx) rerenderHubModalInPlace(ctx);
    }
    return;
  }

  if (act === 'execute-cj-pull') {
    if (ctx.running) return;
    const checkedIds =
      Array.isArray(ctx.retryIds) && ctx.retryIds.length
        ? ctx.retryIds.slice()
        : Array.from(ctx.checkedPullIds);
    if (!checkedIds.length) {
      notifyToast('请至少勾选一份要取入酒馆的藏笺人设');
      return;
    }
    const cjMap = new Map(ctx.cjList.map((p) => [String(p.id), p]));

    ctx.running = true;
    actEl.disabled = true;
    const prog = document.getElementById('cj-pm-sync-progress');
    const reportEl = document.getElementById('cj-pm-sync-report');
    if (prog) prog.hidden = false;

    let created = 0;
    let updated = 0;
    let lastTargetAvatarId = '';
    const failedIds = [];
    const logs = [];

    try {
      for (let i = 0; i < checkedIds.length; i += 1) {
        const pid = String(checkedIds[i]);
        const p = cjMap.get(pid);
        if (!p) continue;
        if (prog) prog.textContent = `正在取入酒馆 (${i + 1}/${checkedIds.length})：${p.name}…`;
        try {
          const r = await executeSinglePullItem(p, ctx, { overwriteEmptyMeta: ctx.overwriteEmptyMeta });
          lastTargetAvatarId = r.avatarId;
          if (r.action === 'updated') updated += 1;
          else created += 1;
          ctx.checkedPullIds.delete(pid);
          logs.push({ name: p.name, ok: true, label: r.label });
        } catch (err) {
          failedIds.push(pid);
          logs.push({ name: p.name, ok: false, label: err?.message || '取入失败' });
        }
      }
      if (lastTargetAvatarId && checkedIds.length === 1 && failedIds.length === 0) {
        await selectPersonaPreservingBindings(lastTargetAvatarId);
      }
    } finally {
      ctx.running = false;
      renderPersonaPanel();
    }

    if (failedIds.length === 0) {
      closeModal();
      notifyToast(`已完成取入：新增 ${created} 个 · 更新 ${updated} 个`);
      return;
    }

    ctx.retryIds = failedIds;
    actEl.disabled = false;
    actEl.textContent = `仅重试失败项（${failedIds.length}）`;
    if (prog) prog.textContent = `部分完成：新增 ${created} · 更新 ${updated} · 失败 ${failedIds.length}`;
    if (reportEl) {
      reportEl.hidden = false;
      reportEl.innerHTML = logs
        .map((r) => `<div class="cj-pm-sync-report__row ${r.ok ? 'is-ok' : 'is-err'}"><span>${r.ok ? '✓' : '✕'} ${escapeHtml(r.name)}</span><span>${escapeHtml(r.label)}</span></div>`)
        .join('');
    }
    return;
  }

  if (act === 'execute-cj-push') {
    if (ctx.running) return;
    const checkedAvIds =
      Array.isArray(ctx.retryIds) && ctx.retryIds.length
        ? ctx.retryIds.slice()
        : Array.from(ctx.checkedPushIds);
    const { items: localAll } = buildAllPersonaItems();
    const targetMap = new Map(localAll.map((it) => [it.avatarId, it]));
    const runTargets = checkedAvIds.map((id) => targetMap.get(id)).filter(Boolean);
    if (!runTargets.length) {
      notifyToast('请至少勾选一份要收入藏笺的酒馆人设');
      return;
    }

    ctx.running = true;
    actEl.disabled = true;
    const prog = document.getElementById('cj-pm-sync-progress');
    const reportEl = document.getElementById('cj-pm-sync-report');
    if (prog) prog.hidden = false;

    let created = 0;
    let updated = 0;
    const failedIds = [];
    const logs = [];

    try {
      for (let i = 0; i < runTargets.length; i += 1) {
        const it = runTargets[i];
        if (prog) prog.textContent = `正在收入藏笺 (${i + 1}/${runTargets.length})：${it.name}…`;
        try {
          const r = await executeSinglePushItem(it, ctx, { overwriteEmptyMeta: ctx.overwriteEmptyMeta });
          if (r.action === 'updated') updated += 1;
          else created += 1;
          ctx.checkedPushIds.delete(it.avatarId);
          logs.push({ name: it.name, ok: true, label: r.label });
        } catch (err) {
          failedIds.push(it.avatarId);
          logs.push({ name: it.name, ok: false, label: err?.message || '写入失败' });
        }
      }
    } finally {
      ctx.running = false;
      renderPersonaPanel();
    }

    if (failedIds.length === 0) {
      closeModal();
      notifyToast(`已同步至藏笺人设卷：新入藏 ${created} 个 · 更新 ${updated} 个`);
      return;
    }

    ctx.retryIds = failedIds;
    actEl.disabled = false;
    actEl.textContent = `仅重试失败项（${failedIds.length}）`;
    if (prog) prog.textContent = `部分完成：新入藏 ${created} · 更新 ${updated} · 失败 ${failedIds.length}`;
    if (reportEl) {
      reportEl.hidden = false;
      reportEl.innerHTML = logs
        .map((r) => `<div class="cj-pm-sync-report__row ${r.ok ? 'is-ok' : 'is-err'}"><span>${r.ok ? '✓' : '✕'} ${escapeHtml(r.name)}</span><span>${escapeHtml(r.label)}</span></div>`)
        .join('');
    }
  }
}

function onModalChange(e) {
  const hostEl = activeModalHostEl || modalRootEl;
  const ctx = uiState.modal;

  if (e.target.id === 'cj-pm-del-include-bound' && ctx?.type === 'batch-delete') {
    const includeBound = Boolean(e.target.checked);
    const total = ctx.safeIds.length + (includeBound ? ctx.warnBoundIds.length : 0);
    const headTitle = hostEl?.querySelector('.cj-pm-modal-head h4');
    if (headTitle) headTitle.textContent = `核对待删除的人设（可删 ${total} 个）`;
    return;
  }

  if (ctx?.type !== 'cj-hub' || ctx.running) return;

  if (e.target.id === 'cj-pm-hub-tag-select') {
    ctx.tagFilter = e.target.value || '';
    rerenderHubModalInPlace(ctx);
    return;
  }

  if (e.target.id === 'cj-pm-overwrite-empty-meta') {
    ctx.overwriteEmptyMeta = Boolean(e.target.checked);
    rerenderHubModalInPlace(ctx);
    return;
  }
  if (e.target.classList.contains('cj-pm-cj-pull-cb')) {
    const val = String(e.target.value || '');
    if (val) {
      if (e.target.checked) ctx.checkedPullIds.add(val);
      else ctx.checkedPullIds.delete(val);
      rerenderHubModalInPlace(ctx);
    }
    return;
  }
  if (e.target.classList.contains('cj-pm-cj-push-cb')) {
    const val = String(e.target.value || '');
    if (val) {
      if (e.target.checked) ctx.checkedPushIds.add(val);
      else ctx.checkedPushIds.delete(val);
      rerenderHubModalInPlace(ctx);
    }
    return;
  }
  if (e.target.classList.contains('cj-pm-hub-samename-sel')) {
    const key = e.target.dataset.rowKey;
    if (key) ctx.sameNameChoices.set(key, e.target.value);
  }
}

function onModalKeydown(e) {
  const hostEl = activeModalHostEl || modalRootEl;
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key === 'Escape' && !uiState.modal?.running) {
    closeModal();
    return;
  }
  if (e.key === 'Enter' && e.target.id === 'cj-pm-prompt-val') {
    e.preventDefault();
    hostEl?.querySelector('[data-pm-modal-act="confirm-prompt"]')?.click();
  }
}

// ============================================================================
// 宿主事件监听：抽屉展开、切换聊天/角色、编辑正文防抖记时、换头像缓存失效
// ============================================================================
function attachHostListeners() {
  if (mounted) return;
  mounted = true;

  const ctx = getStContext();
  const es = ctx?.eventSource || window.eventSource;
  const et = ctx?.event_types || ctx?.eventTypes || window.event_types || {};
  if (es && typeof es.on === 'function') {
    const refreshEvents = [
      et.CHAT_CHANGED || 'chat_id_changed',
      et.PERSONA_CHANGED || 'persona_changed',
      et.PERSONA_CREATED || 'persona_created',
      et.PERSONA_DELETED || 'persona_deleted',
      et.SETTINGS_UPDATED || 'settings_updated',
    ];
    for (const evName of new Set(refreshEvents.filter(Boolean))) {
      try {
        es.on(evName, () => schedulePersonaPanelRender(35));
      } catch (_) {}
    }
  }

  // 右栏编辑正文防抖 600ms 刷新 touchedAt，让刚改稿的人设在「最新优先」下自动浮前
  document.addEventListener(
    'input',
    (e) => {
      if (e.target?.id === 'persona_description') {
        const curId = getActiveUserAvatar();
        if (!curId) return;
        clearTimeout(descTouchTimer);
        descTouchTimer = setTimeout(() => {
          touchPersonaTimestamp(curId);
          if (getMetaStore().ui.sortOrder === 'recent_desc') {
            schedulePersonaPanelRender(30);
          }
        }, 600);
      }
    },
    true
  );

  document.addEventListener(
    'click',
    (e) => {
      const hit = e.target.closest(
        '#persona-management-button .drawer-toggle, #lock_persona_default, #lock_persona_to_char, #lock_user_name, #persona_rename_button, #persona_delete_button, #persona_duplicate_button'
      );
      if (hit) {
        schedulePersonaPanelRender(90);
        setTimeout(() => schedulePersonaPanelRender(320), 320);
      }
    },
    true
  );

  document.addEventListener(
    'change',
    (e) => {
      if (e.target.id === 'avatar_upload_file') {
        const cur = getActiveUserAvatar();
        invalidateAvatarDummyCache(cur);
        invalidateLocalAvatarSigCache(cur);
        setTimeout(() => {
          const latest = getActiveUserAvatar();
          invalidateAvatarDummyCache(latest);
          invalidateLocalAvatarSigCache(latest);
          schedulePersonaPanelRender(120);
        }, 600);
      } else if (e.target.id === 'personas_restore_input') {
        setTimeout(() => schedulePersonaPanelRender(400), 400);
      }
    },
    true
  );

  const attachObservers = () => {
    const panel = document.getElementById('PersonaManagement');
    const avatarBlock = document.getElementById('user_avatar_block');
    if (!panel) return false;

    const panelObs = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.attributeName === 'class' && panel.classList.contains('openDrawer')) {
          uiState.openedActiveAvatarId = getActiveUserAvatar() || '';
          schedulePersonaPanelRender(15);
        }
      }
    });
    panelObs.observe(panel, { attributes: true, attributeFilter: ['class'] });

    if (avatarBlock) {
      const listObs = new MutationObserver(() => {
        if (panel.classList.contains('openDrawer')) {
          schedulePersonaPanelRender(50);
        }
      });
      listObs.observe(avatarBlock, { childList: true });
    }

    ensurePanelNodes();
    schedulePersonaPanelRender(30);
    return true;
  };

  if (!attachObservers()) {
    let tries = 0;
    const timer = setInterval(() => {
      tries += 1;
      if (attachObservers() || tries >= 30) clearInterval(timer);
    }, 400);
  }
}

export function initPersonaPanelEnhancer(hostBridge) {
  bridge = hostBridge;
  if (!window.__cjPmGlobalKeysBound) {
    window.__cjPmGlobalKeysBound = true;
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (uiState.modal && !uiState.modal.running) {
          closeModal();
          return;
        }
        if (uiState.tagPopoverOpen || uiState.seriesPopoverOpen || uiState.openSeriesMenu) {
          uiState.tagPopoverOpen = false;
          uiState.seriesPopoverOpen = false;
          uiState.openSeriesMenu = '';
          renderPersonaPanel();
        }
        return;
      }
      if ((e.key === 'Enter' || e.key === ' ') && e.target?.matches?.('.cj-pm-card[role="button"]')) {
        e.preventDefault();
        e.target.click();
      }
    });
    document.addEventListener('click', (e) => {
      let changed = false;
      if (uiState.seriesPopoverOpen && !e.target?.closest?.('.cj-pm-series-filter-wrap')) {
        uiState.seriesPopoverOpen = false;
        changed = true;
      }
      if (uiState.tagPopoverOpen && !e.target?.closest?.('.cj-pm-tag-filter-wrap')) {
        uiState.tagPopoverOpen = false;
        changed = true;
      }
      if (uiState.openSeriesMenu && !e.target?.closest?.('.cj-pm-series-menu-wrap')) {
        uiState.openSeriesMenu = '';
        changed = true;
      }
      if (changed) renderPersonaPanel();
    });
  }
  ensureStModules().finally(() => {
    attachHostListeners();
  });
}
