// ============================================================================
// 藏笺 · 取书窗 — 酒馆原生「用户设定管理」面板原地增强与双向互通视图
// 左右独立滚动（右栏常驻不跑偏）· 场景感知三级置顶 · 平铺系列 · 印象短签筛选 · 绑定角色直显 · 藏笺双向互通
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
  toggleCollapsedSeries,
  isSeriesCollapsed,
  findDuplicateCangjianBindings,
  ensureSeriesExists,
  renameSeries,
  dissolveSeries,
  getAllSeriesNames,
  invalidateAvatarDummyCache,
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

function triggerJsonDownload(obj, filename) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json;charset=utf-8' });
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

function makeSnippet(description, personaName = '') {
  let clean = String(description ?? '')
    .replace(/\r?\n+/g, ' · ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return '';

  // 去掉开头【基本身份】/ Basic Info 等常见块标题，再去掉重复的人设姓名，让摘要一眼看到实质内容
  clean = clean
    .replace(/^【[^】]{1,10}】\s*(?:·\s*)?/i, '')
    .replace(/^#+\s*(?:基础信息|基本身份|基本信息|Basic\s*Info)\s*(?:·\s*)?/i, '')
    .replace(/^(?:Basic\s*Info|basic_info)\s*[:：]\s*(?:·\s*)?/i, '');

  const pName = String(personaName ?? '').trim();
  if (pName) {
    const esc = pName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    clean = clean
      .replace(new RegExp(`^<\\s*${esc}\\s*>\\s*(?:·\\s*)?`, 'i'), '')
      .replace(new RegExp(`^【[^】]{1,10}】\\s*(?:·\\s*)?`, 'i'), '')
      .replace(new RegExp(`^#\\s*基础信息\\s*(?:·\\s*)?`, 'i'), '')
      .replace(new RegExp(`^(?:姓名|name|Chinese_name)\\s*[:：]\\s*${esc}\\s*(?:·\\s*)?`, 'i'), '')
      .replace(new RegExp(`^${esc}\\s*[:：]\\s*(?:Chinese_name\\s*[:：]\\s*${esc}\\s*)?(?:·\\s*)?`, 'i'), '')
      .replace(new RegExp(`^(?:姓名|name|Chinese_name)\\s*[:：]\\s*${esc}\\s*(?:·\\s*)?`, 'i'), '');
  }
  clean = clean
    .replace(/^【[^】]{1,10}】\s*(?:·\s*)?/i, '')
    .replace(/^(?:Basic\s*Info|basic_info)\s*[:：]\s*(?:·\s*)?/i, '')
    .replace(/^[·\-—#:\s•]+/, '')
    .trim();
  if (!clean) return '';
  return [...clean].length > 44 ? [...clean].slice(0, 44).join('') + '…' : clean;
}

let bridge = null;
let mounted = false;
let renderTimer = null;

const uiState = {
  searchQuery: '',
  shortTagFilter: '', // '' = 全部 | '__untagged__' = 未打短签 | 具体短签
  tagPopoverOpen: false,
  page: 1,
  batchMode: false,
  selectedIds: new Set(),
  lastClickedId: '',
  addingShortTag: false,
  openedActiveAvatarId: '',
  modal: null, // 当前打开的轻量对话框配置
};

let headerToolsEl = null;
let leftHostEl = null;
let composingSearchInput = null;
let rightMetaEl = null;
let rightConnEl = null;
let pushDropdownOptEl = null;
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
// 挂载原生 #PersonaManagement 内部增强节点（保留全部原生节点在文档中，可随时一键切回原版）
// ============================================================================
function ensurePanelNodes() {
  const panel = document.getElementById('PersonaManagement');
  const block = document.getElementById('persona-management-block');
  if (!panel || !block) return false;

  const leftCol = block.querySelector('.persona_management_left_column');
  const rightCol = block.querySelector('.persona_management_right_column');
  if (!leftCol || !rightCol) return false;

  // 1. 顶部工具按钮（⇄ 藏笺同步 | 宽屏名册 | 切回原版）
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

  // 2. 左栏覆盖宿主（独立上下滚动，不随右栏跑偏）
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
      uiState.page = 1;
      schedulePersonaPanelRender(0);
    });
    leftHostEl.addEventListener('input', onLeftHostInput);
    leftHostEl.addEventListener('change', onLeftHostChange);
    leftCol.appendChild(leftHostEl);
  }

  // 3. 保持原生 6 个操作小图标单行舒展不换行（清理可能挤落骷髅图标的额外图标），同时在「更多...」下拉菜单保留「收入藏笺人设卷」
  document.getElementById('cj-pm-push-current-btn')?.remove();
  document.getElementById('cj-pm-push-icon-btn')?.remove();
  const controls = document.getElementById('persona_controls');

  const moreDropdown = document.getElementById('persona-management-dropdown');
  if (moreDropdown && (!pushDropdownOptEl || !moreDropdown.contains(pushDropdownOptEl))) {
    pushDropdownOptEl = document.createElement('option');
    pushDropdownOptEl.id = 'cj_pm_push_dropdown_opt';
    pushDropdownOptEl.value = 'cj_push_current';
    pushDropdownOptEl.textContent = '收入藏笺人设卷';
    moreDropdown.appendChild(pushDropdownOptEl);
    moreDropdown.addEventListener(
      'change',
      (ev) => {
        if (moreDropdown.value === 'cj_push_current') {
          ev.stopImmediatePropagation();
          moreDropdown.selectedIndex = 0;
          const curId = getActiveUserAvatar();
          if (curId) openPushToCangjianModal([curId]);
        }
      },
      true
    );
  }

  // 4. 右栏极简双行属性条：「系列」单一下拉框 + 「短签」行内折叠式输入（无外层套框，55% 窄屏也绝不拥挤折行）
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

  // 5. 右栏「链接」下方直观显示绑定的角色真名与头像卡片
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

  // 6. 轻量模态框宿主（挂载在人设抽屉内，避免确认时触发酒馆的点击外部收起逻辑，供新建/批量/同步确认使用）
  if (!modalRootEl || !panel.contains(modalRootEl)) {
    modalRootEl = document.createElement('div');
    modalRootEl.id = 'cj-pm-modal-root';
    modalRootEl.className = 'cj-pm-modal-root';
    modalRootEl.hidden = true;
    modalRootEl.addEventListener('click', onModalClick);
    modalRootEl.addEventListener('change', onModalChange);
    modalRootEl.addEventListener('keydown', onModalKeydown);
    panel.appendChild(modalRootEl);
  }

  return true;
}

// ============================================================================
// 主渲染流程（保留左栏滚动条位置，不闪烁、不跳顶）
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
    if (leftHostEl) leftHostEl.hidden = true;
    if (rightMetaEl) rightMetaEl.hidden = true;
    if (rightConnEl) rightConnEl.hidden = true;
    if (pushDropdownOptEl) pushDropdownOptEl.hidden = true;
    return;
  }

  if (leftHostEl) leftHostEl.hidden = false;
  if (rightMetaEl) rightMetaEl.hidden = false;
  if (rightConnEl) rightConnEl.hidden = false;
  if (pushDropdownOptEl) pushDropdownOptEl.hidden = false;

  const snapshot = buildAllPersonaItems();
  const { items, scene, pinned } = snapshot;

  // 清理已不存在于酒馆的选中项
  const validIdSet = new Set(items.map((it) => it.avatarId));
  for (const selId of Array.from(uiState.selectedIds)) {
    if (!validIdSet.has(selId)) uiState.selectedIds.delete(selId);
  }

  // 异步像素级探测默认问号头像，探测结果有变化时静默重绘一次以显示真头像
  probeDummyAvatars(
    items.map((it) => it.avatarId),
    () => schedulePersonaPanelRender(60)
  );

  renderLeftColumn(items, scene, pinned, meta);
  renderRightEnhancements(items, scene);
}

function renderHeaderTools(enhanced, wideLeft) {
  if (!headerToolsEl) return;
  headerToolsEl.innerHTML = `
    <button type="button" class="menu_button menu_button_icon cj-pm-top-btn" data-pm-act="open-sync-modal" title="与藏笺人设卷双向同步（取入酒馆 / 收入藏笺）">
      <i class="fa-solid fa-arrows-rotate"></i>
      <span>藏笺互通</span>
    </button>
    ${
      enhanced
        ? `<button type="button" class="menu_button menu_button_icon cj-pm-top-btn cj-pm-top-btn--icon ${wideLeft ? 'is-active' : ''}" data-pm-act="toggle-wide" title="${wideLeft ? '恢复标准左右栏宽' : '加宽左侧人设名册栏'}">
            <i class="fa-solid fa-arrows-left-right"></i>
          </button>`
        : ''
    }
    <button type="button" class="menu_button menu_button_icon cj-pm-top-btn" data-pm-act="toggle-enhanced" title="${enhanced ? '临时切回酒馆原生列表视图' : '开启增强人设名册视图'}">
      <i class="fa-solid ${enhanced ? 'fa-rotate-left' : 'fa-list-ul'}"></i>
      <span>${enhanced ? '原版' : '增强名册'}</span>
    </button>
  `;
}

// ============================================================================
// 左栏渲染：顶部工具条 + 批量栏 + 独立场景置顶区 + 平铺系列/相似聚类独立滚动列表 + 分页脚栏
// ============================================================================
function filterItemByQuery(it, qLower) {
  if (!qLower) return true;
  const boundNames = it.boundValid.map((b) => b.name).join(' ');
  const orphanNames = it.boundOrphans.map((b) => b.name).join(' ');
  const hay = `${it.name} ${it.series} ${it.shortTags.join(' ')} ${boundNames} ${orphanNames} ${it.title} ${it.description}`.toLowerCase();
  return hay.includes(qLower);
}

function sortOrdinaryItems(list, sortOrder) {
  const arr = [...list];
  if (sortOrder === 'name_desc') {
    arr.sort((a, b) => b.name.localeCompare(a.name, 'zh-Hans-CN'));
  } else if (sortOrder === 'bound_first') {
    arr.sort((a, b) => {
      const diff = Number(b.boundValid.length > 0) - Number(a.boundValid.length > 0);
      if (diff !== 0) return diff;
      return a.name.localeCompare(b.name, 'zh-Hans-CN');
    });
  } else if (sortOrder === 'name_asc') {
    arr.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));
  } else {
    // series_asc: 有系列的按系列名归拢平铺，同系列内按姓名排；无系列的独立人设排在后面
    arr.sort((a, b) => {
      const aHas = Boolean(a.series);
      const bHas = Boolean(b.series);
      if (aHas !== bHas) return aHas ? -1 : 1;
      if (aHas && bHas && a.series !== b.series) {
        return a.series.localeCompare(b.series, 'zh-Hans-CN');
      }
      return a.name.localeCompare(b.name, 'zh-Hans-CN');
    });
  }
  return arr;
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

function renderPersonaCard(it, { inPinnedZone = false, showSeriesBadge = false } = {}) {
  const checked = uiState.selectedIds.has(it.avatarId);
  const selectedClass = it.isActive ? 'is-selected' : '';
  const boundSceneClass = it.isSceneBound ? 'is-scene-bound' : '';
  const pinnedCardClass = inPinnedZone ? 'is-pinned-card' : '';

  // 状态微章（去卡通 Emoji，改用克制素雅的微圆点与细线条图标，明确区分“绑定”与“使用中”）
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
      `<span class="cj-pm-pill cj-pm-pill--active" title="当前对话正在生效的人设"><span class="cj-pm-dot"></span>${!it.isSceneBound && !inPinnedZone ? '临时使用' : '使用中'}</span>`
    );
  }

  // 右上角：仅在存在绑定（或旧绑失效）时显示角色真名，未绑角色时留白呼吸，不刷满屏“未绑角色”噪音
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

  // 第二行：优先展示印象短签；若尚未添加印象短签，柔和展示原生副标题或去重后的干净一行摘要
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
    } else {
      secondRowHtml = `<div class="cj-pm-fallback-line"><span class="cj-pm-snippet cj-pm-snippet--empty">尚未填写描述</span></div>`;
    }
  }

  return `
    <div class="cj-pm-card ${selectedClass} ${boundSceneClass} ${pinnedCardClass}" role="button" tabindex="0" data-pm-card="${escapeHtml(it.avatarId)}" data-avatar-id="${escapeHtml(it.avatarId)}">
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

function renderLeftColumn(items, scene, pinned, meta) {
  if (!leftHostEl || (composingSearchInput && leftHostEl.contains(composingSearchInput))) return;

  // 保存原先的搜索框焦点状态与滚动条高度，做到重绘零跳动
  const prevScrollEl = leftHostEl.querySelector('#cj-pm-list-scroll');
  const prevScrollTop = prevScrollEl ? prevScrollEl.scrollTop : 0;
  const searchWasFocused = document.activeElement?.id === 'cj-pm-search-input';
  const searchSelStart = searchWasFocused ? document.activeElement.selectionStart : null;
  const searchSelEnd = searchWasFocused ? document.activeElement.selectionEnd : null;

  const qRaw = uiState.searchQuery;
  const qLower = qRaw.trim().toLowerCase();
  const tagFilter = uiState.shortTagFilter || '';
  const hasFilter = Boolean(qLower || tagFilter);
  const { tags: shortTagStats, untaggedCount } = collectShortTagStats(items);

  // 严格遵守 4.3：置顶人设不参与普通列表排序、不参与普通列表分页、不在普通列表重复出现
  const pinnedIdSet = new Set(pinned.ids);
  const pinnedItems = [];
  if (meta.ui.pinEnabled) {
    const byId = new Map(items.map((it) => [it.avatarId, it]));
    for (const pid of pinned.ids) {
      const found = byId.get(pid);
      if (found) pinnedItems.push(found);
    }
  }

  // 计算每个系列有哪些成员正在上方置顶（方便在下方系列头提示“另有 1 个在上方置顶”，不重复卡片又不丢系列脉络）
  const pinnedNamesBySeries = new Map();
  for (const pit of pinnedItems) {
    if (pit.series) {
      if (!pinnedNamesBySeries.has(pit.series)) pinnedNamesBySeries.set(pit.series, []);
      pinnedNamesBySeries.get(pit.series).push(pit.name);
    }
  }

  // 普通列表数据源（剔除已置顶项，再应用搜索、短签筛选与排序）
  const unpinnedAll = items.filter((it) => !pinnedIdSet.has(it.avatarId));
  const filteredOrdinary = unpinnedAll.filter((it) => {
    if (!filterItemByQuery(it, qLower)) return false;
    if (tagFilter === '__untagged__') return !it.shortTags || it.shortTags.length === 0;
    if (tagFilter) return (it.shortTags || []).includes(tagFilter);
    return true;
  });
  const sortedOrdinary = sortOrdinaryItems(filteredOrdinary, meta.ui.sortOrder);

  // 普通列表分页计算（0 = 全部平铺一滑到底）
  const pageSize = Number(meta.ui.pageSize) || 0;
  const totalOrdinary = sortedOrdinary.length;
  const totalPages = pageSize > 0 ? Math.max(1, Math.ceil(totalOrdinary / pageSize)) : 1;
  if (uiState.page > totalPages) uiState.page = totalPages;
  if (uiState.page < 1) uiState.page = 1;

  const pagedOrdinary =
    pageSize > 0
      ? sortedOrdinary.slice((uiState.page - 1) * pageSize, uiState.page * pageSize)
      : sortedOrdinary;

  const tagFilterLabel =
    tagFilter === '__untagged__' ? '未打短签' : tagFilter ? tagFilter : '短签';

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

  // 1. 顶部常驻工具栏（紧凑搜索 + 短签 ▾ 筛选浮层 + 排序 + 整理）
  const toolbarHtml = `
    <div class="cj-pm-toolbar">
      <button type="button" class="menu_button cj-pm-ctl-btn cj-pm-ctl-btn--icon" data-pm-act="open-create-modal" title="新建独立人设（可直接设定所属系列与印象短签）"><i class="fa-solid fa-plus"></i></button>
      <div class="cj-pm-search-box">
        <i class="fa-solid fa-magnifying-glass cj-pm-search-ico"></i>
        <input
          id="cj-pm-search-input"
          class="text_pole cj-pm-search-input"
          type="search"
          autocomplete="off"
          placeholder="搜索人设 / 角色…"
          value="${escapeHtml(qRaw)}"
        />
        ${qRaw ? `<button type="button" class="cj-pm-search-clear" data-pm-act="clear-search" title="清空搜索">×</button>` : ''}
      </div>
      <div class="cj-pm-tag-filter-wrap">
        <button type="button" class="menu_button cj-pm-ctl-btn cj-pm-tag-filter-btn ${tagFilter ? 'is-active' : ''}" data-pm-act="toggle-tag-popover" aria-expanded="${uiState.tagPopoverOpen ? 'true' : 'false'}" aria-haspopup="menu" title="按印象短签筛选">
          <span class="cj-pm-tag-filter-label">${escapeHtml(tagFilterLabel)}</span>
          ${
            tagFilter
              ? ''
              : `<span class="cj-pm-tag-caret" aria-hidden="true">▾</span>`
          }
        </button>
        ${
          tagFilter
            ? `<button type="button" class="cj-pm-tag-filter-x" data-pm-act="clear-short-tag-filter" aria-label="清除短签筛选" title="清除短签筛选">×</button>`
            : ''
        }
        ${tagPopoverHtml}
      </div>
      <select class="text_pole cj-pm-sort-select" data-pm-role="sort-select" title="普通列表排列方式（不影响上方置顶区）">
        <option value="series_asc" ${meta.ui.sortOrder === 'series_asc' ? 'selected' : ''}>按系列</option>
        <option value="name_asc" ${meta.ui.sortOrder === 'name_asc' ? 'selected' : ''}>A - Z</option>
        <option value="name_desc" ${meta.ui.sortOrder === 'name_desc' ? 'selected' : ''}>Z - A</option>
        <option value="bound_first" ${meta.ui.sortOrder === 'bound_first' ? 'selected' : ''}>已绑定</option>
      </select>
      <button type="button" class="menu_button cj-pm-ctl-btn ${uiState.batchMode ? 'is-active' : ''}" data-pm-act="toggle-batch" title="开启跨系列批量选择、收入藏笺与安全清理">
        ${uiState.batchMode ? '完成' : '整理'}
      </button>
    </div>
  `;

  // 2. 批量管理栏（平时完全隐身，仅点开「整理」才出现）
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

  // 3. 场景感知动态置顶区（带独立启用/关闭微胶囊，去除粗重双层套框）
  let pinnedZoneHtml = '';
  if (!meta.ui.pinEnabled) {
    pinnedZoneHtml = `
      <div class="cj-pm-pin-collapsed">
        <span>场景动态置顶已关闭</span>
        <button type="button" class="cj-pm-ghost-pill" data-pm-act="toggle-pin">开启置顶</button>
      </div>
    `;
  } else if (pinnedItems.length > 0) {
    const activeItem = items.find((it) => it.isActive);
    const isTempUsingOther = Boolean(activeItem && !pinnedIdSet.has(activeItem.avatarId));
    pinnedZoneHtml = `
      <div class="cj-pm-pinned-zone">
        <div class="cj-pm-pinned-zone__head">
          <span class="cj-pm-pinned-zone__title"><i class="fa-solid fa-thumbtack cj-pm-ico"></i>${escapeHtml(pinned.label)}</span>
          <div class="cj-pm-pinned-zone__right">
            ${
              isTempUsingOther
                ? `<button type="button" class="cj-pm-temp-using-btn" data-pm-act="locate-persona" data-id="${escapeHtml(activeItem.avatarId)}" title="当前临时切换使用了此人设，点击可在下方列表中定位它"><span class="cj-pm-dot"></span>临时：${escapeHtml(activeItem.name)}</button>`
                : ''
            }
            <button type="button" class="cj-pm-ghost-pill" data-pm-act="toggle-pin" title="关闭场景动态置顶">置顶 · 开</button>
          </div>
        </div>
        <div class="cj-pm-pinned-zone__list">
          ${pinnedItems.map((pit) => renderPersonaCard(pit, { inPinnedZone: true, showSeriesBadge: true })).join('')}
        </div>
      </div>
    `;
  }

  // 4. 普通列表（系列平铺直选 / 普通排序）
  let listBodyHtml = '';
  if (pagedOrdinary.length === 0) {
    listBodyHtml = `<div class="cj-pm-empty">${
      hasFilter
        ? '当前搜索或短签筛选下没有匹配的人设。'
        : items.length > 0 && pinnedItems.length === items.length
          ? '全部人设均已在上方置顶区展示。'
          : '当前还没有人设，点击左上角「+ 创建」或顶部「⇄ 藏笺互通」添加吧。'
    }</div>`;
  } else if (meta.ui.sortOrder === 'series_asc') {
    // 按系列平铺展开（非文件夹！无需点进下一级即可直接点选任意独立人设）
    const seriesBuckets = new Map();
    const standalone = [];
    for (const it of pagedOrdinary) {
      if (it.series) {
        if (!seriesBuckets.has(it.series)) seriesBuckets.set(it.series, []);
        seriesBuckets.get(it.series).push(it);
      } else {
        standalone.push(it);
      }
    }

    const parts = [];
    for (const [seriesName, members] of seriesBuckets.entries()) {
      const pinnedPeers = pinnedNamesBySeries.get(seriesName) || [];
      const peerHint = pinnedPeers.length ? ` · 另有「${pinnedPeers.join('、')}」在上方置顶` : '';
      const collapsed = !hasFilter && isSeriesCollapsed(seriesName);
      parts.push(`
        <div class="cj-pm-series-group ${collapsed ? 'is-collapsed' : ''}">
          <div class="cj-pm-series-head">
            <button type="button" class="cj-pm-series-toggle" data-pm-act="toggle-series-collapse" data-series="${escapeHtml(seriesName)}" aria-expanded="${collapsed ? 'false' : 'true'}">
              <span class="cj-pm-series-caret">${collapsed ? '▸' : '▾'}</span>
              <span class="cj-pm-series-head__title">系列 · ${escapeHtml(seriesName)}<span class="cj-pm-series-head__meta">（${members.length + pinnedPeers.length}）${escapeHtml(peerHint)}</span></span>
            </button>
            ${
              uiState.batchMode
                ? `<button type="button" class="cj-pm-link-btn" data-pm-act="select-series" data-series="${escapeHtml(seriesName)}">全选本系列</button>`
                : ''
            }
          </div>
          ${
            collapsed
              ? ''
              : `<div class="cj-pm-series-body">
                  ${members.map((it) => renderPersonaCard(it, { showSeriesBadge: false })).join('')}
                </div>`
          }
        </div>
      `);
    }

    if (standalone.length > 0) {
      if (seriesBuckets.size > 0) {
        parts.push(`<div class="cj-pm-standalone-divider">独立人设（未归入系列 · ${standalone.length}）</div>`);
      }
      parts.push(
        `<div class="cj-pm-flat-list">${standalone.map((it) => renderPersonaCard(it, { showSeriesBadge: false })).join('')}</div>`
      );
    }

    listBodyHtml = parts.join('');
  } else {
    listBodyHtml = `<div class="cj-pm-flat-list">${pagedOrdinary
      .map((it) => renderPersonaCard(it, { showSeriesBadge: true }))
      .join('')}</div>`;
  }

  // 5. 底部汇总与可选分页条（置顶人设不参与分页）
  const footerHtml = `
    <div class="cj-pm-footer">
      <span class="cj-pm-footer__stat">共 ${items.length} 个人设${pinnedItems.length ? `（置顶 ${pinnedItems.length} · 列表 ${totalOrdinary}）` : ''}</span>
      <div class="cj-pm-footer__pager">
        ${
          pageSize > 0 && totalPages > 1
            ? `
              <button type="button" class="cj-pm-page-btn" data-pm-act="page-prev" aria-label="上一页" title="上一页" ${uiState.page <= 1 ? 'disabled' : ''}>‹</button>
              <span class="cj-pm-page-num">${uiState.page} / ${totalPages}</span>
              <button type="button" class="cj-pm-page-btn" data-pm-act="page-next" aria-label="下一页" title="下一页" ${uiState.page >= totalPages ? 'disabled' : ''}>›</button>
            `
            : ''
        }
        <select class="text_pole cj-pm-pagesize-select" data-pm-role="page-size" title="设置每页显示数量（选择“全部平铺”即可左栏一滑到底免翻页）">
          <option value="0" ${pageSize === 0 ? 'selected' : ''}>全部平铺</option>
          <option value="30" ${pageSize === 30 ? 'selected' : ''}>30 / 页</option>
          <option value="50" ${pageSize === 50 ? 'selected' : ''}>50 / 页</option>
          <option value="100" ${pageSize === 100 ? 'selected' : ''}>100 / 页</option>
        </select>
      </div>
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

  leftHostEl.innerHTML = `
    ${toolbarHtml}
    ${dupWarnHtml}
    ${restoreOpenedHtml}
    ${batchBarHtml}
    ${pinnedZoneHtml}
    <div id="cj-pm-list-scroll" class="cj-pm-list-scroll">${listBodyHtml}</div>
    ${footerHtml}
  `;

  const nextScrollEl = leftHostEl.querySelector('#cj-pm-list-scroll');
  if (nextScrollEl) nextScrollEl.scrollTop = prevScrollTop;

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
// 右栏增强渲染：当前人设的「所属系列」+「印象短签」+「已绑定角色直观名牌」
// ============================================================================
let isRenderingRightMeta = false;

function renderRightEnhancements(items, scene) {
  const activeId = scene.activeAvatar;
  const current = items.find((it) => it.avatarId === activeId) || null;

  // 1. 系列与印象短签编辑盒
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
            <button type="button" class="cj-pm-quiet-push" data-pm-act="push-current-cj" title="将当前人设（含系列与印象短签）收入藏笺人设卷">
              <i class="fa-solid fa-feather-pointed"></i><span>入藏</span>
            </button>
            ${
              current.cangjianId
                ? `<button type="button" class="cj-pm-ghost-pill" data-pm-act="unbind-current-cj" title="解除当前人设与藏笺记录的关联（不删任何原件）">已关联 · 解绑</button>`
                : ''
            }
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
                : `<button type="button" class="cj-pm-tag-add-trigger" data-pm-act="start-add-short-tag" title="为此人设添加特征短签">+ 短签</button>`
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
        const nextInp = document.getElementById('cj-pm-short-tag-input');
        nextInp?.focus();
      }
      }
    } finally {
      isRenderingRightMeta = false;
    }
  }

  // 2. 右侧「链接」下方：带真实角色名与头像的名牌列表（取代原生无名字的灰方块盲猜）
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

  if (act === 'toggle-enhanced') {
    meta.ui.enhancedEnabled = !meta.ui.enhancedEnabled;
    saveMetaStore();
    renderPersonaPanel();
    return;
  }
  if (act === 'toggle-wide') {
    meta.ui.wideLeft = !meta.ui.wideLeft;
    saveMetaStore();
    renderPersonaPanel();
    return;
  }
  if (act === 'open-sync-modal') {
    openCangjianHubModal();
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
  const actEl = e.target.closest('[data-pm-act]');
  if (actEl) {
    const act = actEl.dataset.pmAct;

    if (act === 'toggle-select') {
      const id = actEl.dataset.id;
      if (!id) return;
      const checked = Boolean(actEl.checked);
      // 支持按住 Shift 连续区间勾选
      if (e.shiftKey && uiState.lastClickedId && uiState.lastClickedId !== id) {
        const visibleIds = Array.from(leftHostEl.querySelectorAll('.cj-pm-checkbox')).map((el) => el.dataset.id);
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

    if (act === 'open-create-modal') {
      openCreatePersonaModal();
      return;
    }
    if (act === 'clear-search') {
      uiState.searchQuery = '';
      uiState.page = 1;
      renderPersonaPanel();
      return;
    }
    if (act === 'toggle-tag-popover') {
      uiState.tagPopoverOpen = !uiState.tagPopoverOpen;
      renderPersonaPanel();
      return;
    }
    if (act === 'clear-short-tag-filter') {
      uiState.shortTagFilter = '';
      uiState.tagPopoverOpen = false;
      uiState.page = 1;
      renderPersonaPanel();
      return;
    }
    if (act === 'pick-short-tag-filter') {
      uiState.shortTagFilter = actEl.dataset.tag || '';
      uiState.tagPopoverOpen = false;
      uiState.page = 1;
      renderPersonaPanel();
      return;
    }
    if (act === 'toggle-batch') {
      uiState.batchMode = !uiState.batchMode;
      if (!uiState.batchMode) {
        uiState.selectedIds.clear();
      }
      renderPersonaPanel();
      return;
    }
    if (act === 'toggle-series-collapse') {
      const sName = actEl.dataset.series;
      if (sName) {
        toggleCollapsedSeries(sName);
        renderPersonaPanel();
        leftHostEl.querySelector(`[data-pm-act="toggle-series-collapse"][data-series="${CSS.escape(sName)}"]`)?.focus({ preventScroll: true });
      }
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
      bridge?.onTavernPersonasChanged?.();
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
    if (act === 'toggle-pin') {
      const meta = getMetaStore();
      meta.ui.pinEnabled = !meta.ui.pinEnabled;
      saveMetaStore();
      renderPersonaPanel();
      return;
    }
    if (act === 'locate-persona') {
      const targetId = actEl.dataset.id;
      if (!targetId) return;
      locatePersonaInList(targetId);
      return;
    }
    if (act === 'select-visible') {
      leftHostEl.querySelectorAll('.cj-pm-checkbox').forEach((cb) => {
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
    if (act === 'page-prev') {
      uiState.page = Math.max(1, uiState.page - 1);
      renderPersonaPanel();
      return;
    }
    if (act === 'page-next') {
      uiState.page += 1;
      renderPersonaPanel();
      return;
    }
    return;
  }

  // 点击复选框外包裹层时不触发右侧切换
  if (e.target.closest('[data-pm-stop]')) return;

  // 点击人设卡片：切换当前选用人设并同步右侧原生编辑框（且绝不破坏当前角色/聊天的原有绑定！）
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
    uiState.page = 1;
    renderPersonaPanel();
  }
}

function onLeftHostChange(e) {
  const role = e.target.dataset.pmRole;
  const meta = getMetaStore();
  if (role === 'sort-select') {
    meta.ui.sortOrder = e.target.value;
    uiState.page = 1;
    saveMetaStore();
    renderPersonaPanel();
  } else if (role === 'page-size') {
    meta.ui.pageSize = Number(e.target.value) || 0;
    uiState.page = 1;
    saveMetaStore();
    renderPersonaPanel();
  }
}

function locatePersonaInList(avatarId) {
  const meta = getMetaStore();
  // 若开启了分页，先跳到它所在页
  if (meta.ui.pageSize > 0) {
    const { items, pinned } = buildAllPersonaItems();
    const pinnedSet = new Set(meta.ui.pinEnabled ? pinned.ids : []);
    const qLower = uiState.searchQuery.trim().toLowerCase();
    const sorted = sortOrdinaryItems(
      items.filter((it) => !pinnedSet.has(it.avatarId) && filterItemByQuery(it, qLower)),
      meta.ui.sortOrder
    );
    const idx = sorted.findIndex((it) => it.avatarId === avatarId);
    if (idx !== -1) {
      uiState.page = Math.floor(idx / meta.ui.pageSize) + 1;
      renderPersonaPanel();
    }
  }
  requestAnimationFrame(() => {
    const el = leftHostEl?.querySelector(`[data-pm-card="${CSS.escape(avatarId)}"]`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el.classList.add('is-flash');
      setTimeout(() => el.classList.remove('is-flash'), 1200);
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
  // 支持一次用逗号、顿号或斜杠输入多个短签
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

function promptRenameSeriesForActive(activeId) {
  const cur = getPersonaMeta(activeId);
  if (!cur.series) return;
  openSimplePromptModal({
    title: '修改系列名称',
    desc: `将系列「${cur.series}」统一改名（该系列下的所有独立人设会一并更新系列名）：`,
    placeholder: '输入新的系列名称',
    initialValue: cur.series,
    confirmText: '确认改名',
    onConfirm: (val) => {
      const clean = String(val || '').trim();
      if (!clean || clean === cur.series) return;
      renameSeries(cur.series, clean);
      notifyToast(`系列已改名为「${clean}」`);
      renderPersonaPanel();
    },
  });
}

function promptDissolveSeriesForActive(activeId) {
  const cur = getPersonaMeta(activeId);
  if (!cur.series) return;
  openSimpleConfirmModal({
    title: `解散系列「${cur.series}」`,
    desc: `确定要解散系列「${cur.series}」吗？这只会解除系列归属，恢复为普通独立人设，绝不会删除任何人设或印象短签。`,
    confirmText: '确认解散系列',
    onConfirm: () => {
      const old = cur.series;
      dissolveSeries(old);
      notifyToast(`已解散系列「${old}」，所属人设均完好保留`);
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
  if (act === 'unbind-current-cj') {
    updatePersonaMeta(activeId, { cangjianId: '' });
    notifyToast('已解除此人设的藏笺关联（酒馆与藏笺原件均保留）');
    renderPersonaPanel();
    bridge?.onTavernPersonasChanged?.();
    return;
  }
  if (act === 'start-add-short-tag') {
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
  if (act === 'add-short-tag') {
    addShortTagsToCurrentFromInput();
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
      promptRenameSeriesForActive(activeId);
      return;
    }
    if (val === '__cj_dissolve__') {
      e.target.value = cur.series || '';
      promptDissolveSeriesForActive(activeId);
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
// 模态框系统：支持原生面板内挂载与全局顶层宿主挂载（修复浮窗调起确认框静默无反应）
// ============================================================================
function ensureGlobalModalRoot() {
  if (!globalModalRootEl || !document.body.contains(globalModalRootEl)) {
    globalModalRootEl = document.createElement('div');
    globalModalRootEl.id = 'cj-pm-global-modal-root';
    globalModalRootEl.className = 'cj-pm-modal-root cj-pm-modal-root--global';
    globalModalRootEl.hidden = true;
    globalModalRootEl.addEventListener('click', onModalClick);
    globalModalRootEl.addEventListener('change', onModalChange);
    globalModalRootEl.addEventListener('keydown', onModalKeydown);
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

function showModalHtml(html, modalCtx, { host = 'auto' } = {}) {
  if (uiState.tagPopoverOpen) {
    uiState.tagPopoverOpen = false;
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
  targetHost.innerHTML = `<div class="cj-pm-modal-backdrop" data-pm-modal-act="backdrop"><div class="cj-pm-modal-card" role="dialog" aria-modal="true" tabindex="-1">${html}</div></div>`;
  targetHost.hidden = false;
  const firstInput = targetHost.querySelector('input[type="text"], textarea');
  const cardEl = targetHost.querySelector('.cj-pm-modal-card');
  setTimeout(() => (firstInput || cardEl)?.focus(), 20);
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
    // 硬件级防误删锁：当前使用中、默认人设、当前聊天/角色正在绑定的人设一律锁死不删！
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
// 藏笺双向互通：从藏笺取入酒馆（Pull） & 从酒馆收入藏笺（Push）
// ============================================================================
function checkCangjianConfigured() {
  const prefs = bridge?.getPrefs?.() || {};
  if (!prefs.baseUrl || !prefs.token) {
    openSimpleConfirmModal({
      title: '尚未配置藏笺连接',
      desc: '请先在「藏笺 · 取书窗」的连接栏中填入藏笺地址与取书口令，即可开启双向人设同步。现在打开取书窗连接设置吗？',
      confirmText: '打开连接设置',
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
  const fmt = bridge?.getPrefs?.()?.personaFormat || 'raw';
  return cjPer?.formats?.raw ?? cjPer?.formats?.[fmt] ?? cjPer?.rawText ?? '';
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

function computePushDiffTags(localIt, cjPer, overwriteEmptyMeta = false) {
  const diffs = [];
  const cjRaw = cjPer?.formats?.raw ?? cjPer?.rawText ?? '';
  if (normBodyText(localIt.description) !== normBodyText(cjRaw)) diffs.push('正文变化');
  if (localIt.name.trim() !== String(cjPer?.name || '').trim()) diffs.push('名称变化');
  const locSeries = String(localIt.series || '').trim();
  const cjSeries = String(cjPer?.series || '').trim();
  if ((locSeries || overwriteEmptyMeta) && locSeries !== cjSeries) diffs.push('系列变化');
  const locTags = Array.isArray(localIt.shortTags) ? localIt.shortTags : [];
  const cjTags = Array.isArray(cjPer?.impressionTags) ? cjPer.impressionTags : [];
  if ((locTags.length > 0 || overwriteEmptyMeta) && !sameTagSet(locTags, cjTags)) diffs.push('短签变化');
  if (!localIt.isDummyAvatar && !cjPer?.hasCustomAvatar) diffs.push('头像更新');
  return diffs;
}

function computePullDiffTags(cjPer, localIt, overwriteEmptyMeta = false) {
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

function analyzeSyncHubState(cjList, { subsetAvatarIds = null, overwriteEmptyMeta = false } = {}) {
  const { items: localAll } = buildAllPersonaItems();
  const dupGroups = findDuplicateCangjianBindings(localAll);
  const dupCjIds = new Set(dupGroups.map((g) => g.cangjianId));
  const localTargets =
    Array.isArray(subsetAvatarIds) && subsetAvatarIds.length
      ? subsetAvatarIds.map((id) => localAll.find((it) => it.avatarId === id)).filter(Boolean)
      : localAll;

  const { cjById, cjByAvatarId, cjByNameList } = buildCangjianMaps(cjList);
  const { localByCjId, localByAvatarId, localByNameList } = buildUniqueLocalMaps(localAll);

  // 1. 推向藏笺分组：未入藏 / 有新改动 / 同名待核对 / 已一致（含未关联但同名同文一键补连）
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
      const diffTags = computePushDiffTags(it, exact, overwriteEmptyMeta);
      if (diffTags.length > 0) {
        pushGroups.changed.push({ item: it, exact, diffTags, candidates });
      } else {
        pushGroups.synced.push({ item: it, exact, needsRelink: false });
      }
    } else {
      const locBody = normBodyText(it.description);
      const identicalCand = candidates.find(
        (cand) => normBodyText(cand.formats?.raw ?? cand.rawText ?? '') === locBody
      );
      if (identicalCand) {
        pushGroups.synced.push({ item: it, exact: identicalCand, needsRelink: true });
      } else if (candidates.length > 0 || hasDupLink) {
        pushGroups.sameName.push({ item: it, candidates, hasDupLink });
      } else {
        pushGroups.unarchived.push({ item: it });
      }
    }
  }

  // 2. 从藏笺取入酒馆分组：藏笺有更新（置前） / 未入酒馆 / 酒馆有同名 / 已一致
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
      const diffTags = computePullDiffTags(p, exact, overwriteEmptyMeta);
      if (diffTags.length > 0) {
        pullGroups.updated.push({ cjPer: p, exact, diffTags, sameNames });
      } else {
        pullGroups.synced.push({ cjPer: p, exact });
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

function renderPushRowHtml(entry, groupKind) {
  const it = entry.item;
  const isDefaultChecked = groupKind === 'unarchived' || groupKind === 'changed';
  const opts = [];
  if (groupKind === 'changed' || (groupKind === 'synced' && !entry.needsRelink)) {
    const ex = entry.exact;
    const hint = ex.series ? `系列：${ex.series}` : '';
    opts.push(`<option value="overwrite:${escapeHtml(ex.id)}" selected>覆盖更新已关联「${escapeHtml(ex.name)}」${hint ? `（${escapeHtml(hint)}）` : ''}</option>`);
    opts.push(`<option value="create_new">另存为新独立人设</option>`);
  } else if (groupKind === 'sameName') {
    opts.push(`<option value="create_new" selected>作为新独立人设收入（不覆盖同名）</option>`);
    (entry.candidates || []).forEach((cand) => {
      const hint = [cand.series ? `系列：${cand.series}` : '', (cand.impressionTags || []).slice(0, 2).join('、')].filter(Boolean).join(' · ');
      opts.push(`<option value="relink:${escapeHtml(cand.id)}">覆盖并关联「${escapeHtml(cand.name)}」${hint ? `（${escapeHtml(hint)}）` : ''}</option>`);
    });
  } else if (groupKind === 'synced' && entry.needsRelink) {
    opts.push(`<option value="relink:${escapeHtml(entry.exact.id)}" selected>补连关联藏笺「${escapeHtml(entry.exact.name)}」（内容一致）</option>`);
  } else {
    opts.push(`<option value="create_new" selected>作为新独立人设收入藏笺</option>`);
  }

  const extraMeta = [
    it.boundValid.length ? `绑 ${it.boundValid.length} 角色` : '',
    it.title ? `副题「${shortSnippet(it.title, 12)}」` : '',
    it.lorebook ? `世界书「${it.lorebook}」` : '',
  ]
    .filter(Boolean)
    .join(' · ');

  return `
    <div class="cj-pm-cj-row" data-push-row-id="${escapeHtml(it.avatarId)}">
      ${
        groupKind === 'synced' && entry.needsRelink
          ? ''
          : `<input type="checkbox" class="cj-pm-cj-push-cb" value="${escapeHtml(it.avatarId)}" aria-label="勾选 ${escapeHtml(it.name)}" ${isDefaultChecked ? 'checked' : ''} />`
      }
      <div class="cj-pm-cj-row__main">
        <div class="cj-pm-cj-row__top">
          <b>${escapeHtml(it.name)}</b>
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
          ${
            groupKind === 'synced' && entry.needsRelink
              ? `<button type="button" class="cj-pm-ghost-pill cj-pm-relink-btn" data-pm-modal-act="quick-relink-persona" data-avatar-id="${escapeHtml(it.avatarId)}" data-cj-id="${escapeHtml(entry.exact.id)}">一键补连关联</button>`
              : ''
          }
        </div>
        ${
          it.shortTags.length || extraMeta
            ? `<div class="cj-pm-short-tags">
                ${it.shortTags.map((t) => `<span class="cj-pm-short-tag">${escapeHtml(t)}</span>`).join('')}
                ${extraMeta ? `<span class="cj-pm-muted" style="font-size:11px;">${escapeHtml(extraMeta)}</span>` : ''}
              </div>`
            : `<div class="cj-pm-muted">${it.charCount} 字</div>`
        }
        ${
          groupKind !== 'synced'
            ? `<div class="cj-pm-row-action-line">
                <select class="text_pole cj-pm-mini-select cj-pm-push-row-act" data-avatar-id="${escapeHtml(it.avatarId)}">
                  ${opts.join('')}
                </select>
              </div>`
            : ''
        }
      </div>
    </div>`;
}

function renderPullRowHtml(entry, groupKind) {
  const p = entry.cjPer;
  const isDefaultChecked = groupKind === 'updated' || groupKind === 'notInTavern';
  const seriesText = String(p.series || '').trim();
  const tags = Array.isArray(p.impressionTags) ? p.impressionTags : [];
  const opts = [];
  if (groupKind === 'updated' || groupKind === 'synced') {
    const ex = entry.exact;
    opts.push(`<option value="overwrite:${escapeHtml(ex.avatarId)}" selected>更新已关联「${escapeHtml(ex.name)}」（保绑定/副题/世界书）</option>`);
    opts.push(`<option value="create_new">另存为新独立人设</option>`);
    opts.push(`<option value="skip">跳过此项</option>`);
  } else if (groupKind === 'sameName') {
    opts.push(`<option value="create_new" selected>作为新独立人设取入（不覆盖同名）</option>`);
    (entry.sameNames || []).forEach((cand) => {
      const hint = [cand.series ? `系列:${cand.series}` : '', cand.shortTags.slice(0, 2).join('/'), shortSnippet(cand.description, 20)].filter(Boolean).join(' · ');
      opts.push(`<option value="overwrite:${escapeHtml(cand.avatarId)}">覆盖酒馆同名「${escapeHtml(cand.name)}」${hint ? `（${escapeHtml(hint)}）` : ''}</option>`);
    });
    opts.push(`<option value="skip">跳过此项</option>`);
  } else {
    opts.push(`<option value="create_new" selected>作为新独立人设取入</option>`);
  }

  return `
    <div class="cj-pm-cj-row">
      <input type="checkbox" class="cj-pm-cj-pull-cb" value="${escapeHtml(p.id)}" ${isDefaultChecked ? 'checked' : ''} />
      <div class="cj-pm-cj-row__main">
        <div class="cj-pm-cj-row__top">
          <b>${escapeHtml(p.name)}</b>
          ${seriesText ? `<span class="cj-pm-series-badge">${escapeHtml(seriesText)}</span>` : ''}
          ${
            groupKind === 'updated'
              ? `<span class="cj-pm-pill cj-pm-pill--diff">藏笺有更新</span>${(entry.diffTags || []).map((d) => `<span class="cj-pm-pill">${escapeHtml(d)}</span>`).join('')}`
              : groupKind === 'sameName'
                ? `<span class="cj-pm-pill cj-pm-pill--warn">酒馆有 ${entry.sameNames.length} 个同名（未关联）</span>`
                : groupKind === 'synced'
                  ? `<span class="cj-pm-pill cj-pm-pill--active">${entry.needsRelink ? '内容一致 · 未关联' : '已一致'}</span>`
                  : `<span class="cj-pm-pill">未入酒馆</span>`
          }
          ${
            groupKind === 'synced' && entry.needsRelink
              ? `<button type="button" class="cj-pm-ghost-pill cj-pm-relink-btn" data-pm-modal-act="quick-relink-persona" data-avatar-id="${escapeHtml(entry.exact.avatarId)}" data-cj-id="${escapeHtml(p.id)}">一键补连关联</button>`
              : ''
          }
        </div>
        ${
          tags.length
            ? `<div class="cj-pm-short-tags">${tags.map((t) => `<span class="cj-pm-short-tag">${escapeHtml(t)}</span>`).join('')}</div>`
            : ''
        }
        ${
          groupKind !== 'synced'
            ? `<div class="cj-pm-row-action-line">
                <select class="text_pole cj-pm-mini-select cj-pm-pull-row-act" data-cj-id="${escapeHtml(p.id)}">
                  ${opts.join('')}
                </select>
              </div>`
            : ''
        }
      </div>
    </div>`;
}

function renderSyncHubModal(
  cjList,
  { tab = 'push', subsetAvatarIds = null, overwriteEmptyMeta = false, expandSyncedPush = false, expandSyncedPull = false } = {}
) {
  const analysis = analyzeSyncHubState(cjList, { subsetAvatarIds, overwriteEmptyMeta });
  const { pushGroups, pullGroups, localAll, localTargets } = analysis;
  const pushActionCount = pushGroups.unarchived.length + pushGroups.changed.length;
  const pullActionCount = pullGroups.updated.length + pullGroups.notInTavern.length;
  const relinkPushCount = pushGroups.synced.filter((x) => x.needsRelink).length;

  let tabBodyHtml = '';
  let footActionHtml = '';

  if (tab === 'push') {
    const hasAnyPush = localTargets.length > 0;
    tabBodyHtml = !hasAnyPush
      ? `<div class="cj-pm-empty">酒馆当前暂无可收入藏笺的人设。</div>`
      : `
        <div class="cj-pm-cj-conflict-bar">
          <span>${subsetAvatarIds ? `已选定 <b>${localTargets.length}</b> 份酒馆人设` : `全库扫描完成：未入藏 <b>${pushGroups.unarchived.length}</b> · 有新改动 <b>${pushGroups.changed.length}</b> · 同名待核对 <b>${pushGroups.sameName.length}</b> · 已一致 <b>${pushGroups.synced.length}</b>`}</span>
          <span style="display:inline-flex; gap:8px;">
            ${subsetAvatarIds ? `<button type="button" class="cj-pm-link-btn" data-pm-modal-act="hub-scan-all">扫描全部酒馆人设</button>` : ''}
            ${pushGroups.sameName.length ? `<button type="button" class="cj-pm-link-btn" data-pm-modal-act="cj-push-all-new">同名项全另存</button>` : ''}
          </span>
        </div>
        <div class="cj-pm-cj-list">
          ${
            pushGroups.unarchived.length
              ? `<div class="cj-pm-hub-group">
                  <div class="cj-pm-hub-group__head">未入藏（${pushGroups.unarchived.length} · 默认勾选）</div>
                  ${pushGroups.unarchived.map((e) => renderPushRowHtml(e, 'unarchived')).join('')}
                </div>`
              : ''
          }
          ${
            pushGroups.changed.length
              ? `<div class="cj-pm-hub-group">
                  <div class="cj-pm-hub-group__head">有新改动（${pushGroups.changed.length} · 默认勾选 · 覆盖前藏笺自动留底快照）</div>
                  ${pushGroups.changed.map((e) => renderPushRowHtml(e, 'changed')).join('')}
                </div>`
              : ''
          }
          ${
            pushGroups.sameName.length
              ? `<div class="cj-pm-hub-group">
                  <div class="cj-pm-hub-group__head">同名待核对（${pushGroups.sameName.length} · 默认另存新独立人设防误覆盖）</div>
                  ${pushGroups.sameName.map((e) => renderPushRowHtml(e, 'sameName')).join('')}
                </div>`
              : ''
          }
          ${
            pushGroups.synced.length
              ? `<div class="cj-pm-hub-group cj-pm-hub-group--synced">
                  <button type="button" class="cj-pm-hub-group__toggle" data-pm-modal-act="toggle-hub-synced" data-side="push">
                    <span>${expandSyncedPush ? '▾' : '▸'} 已一致（${pushGroups.synced.length}${relinkPushCount ? ` · 含 ${relinkPushCount} 项未关联可一键补连` : ''}）</span>
                  </button>
                  ${expandSyncedPush ? pushGroups.synced.map((e) => renderPushRowHtml(e, 'synced')).join('') : ''}
                </div>`
              : ''
          }
        </div>`;

    footActionHtml = `<button type="button" class="menu_button cj-pm-btn cj-pm-btn--primary" data-pm-modal-act="execute-cj-push" ${hasAnyPush ? '' : 'disabled'}>确认收入藏笺</button>`;
  } else {
    const hasAnyPull = cjList.length > 0;
    tabBodyHtml = !hasAnyPull
      ? `<div class="cj-pm-empty">藏笺人设卷暂无藏品，可先在「将酒馆收入藏笺」页签归档。</div>`
      : `
        <div class="cj-pm-cj-conflict-bar">
          <span>藏笺有更新 <b>${pullGroups.updated.length}</b> · 未入酒馆 <b>${pullGroups.notInTavern.length}</b> · 同名未关联 <b>${pullGroups.sameName.length}</b> · 已一致 <b>${pullGroups.synced.length}</b></span>
          <span style="display:inline-flex; gap:8px;">
            <button type="button" class="cj-pm-link-btn" data-pm-modal-act="cj-pull-select-all">全选</button>
            <button type="button" class="cj-pm-link-btn" data-pm-modal-act="cj-pull-all-new">全部另存独立项</button>
          </span>
        </div>
        <div class="cj-pm-cj-list">
          ${
            pullGroups.updated.length
              ? `<div class="cj-pm-hub-group">
                  <div class="cj-pm-hub-group__head">藏笺有更新（${pullGroups.updated.length} · 原位更新并完好保留绑定、副题与世界书）</div>
                  ${pullGroups.updated.map((e) => renderPullRowHtml(e, 'updated')).join('')}
                </div>`
              : ''
          }
          ${
            pullGroups.notInTavern.length
              ? `<div class="cj-pm-hub-group">
                  <div class="cj-pm-hub-group__head">未入酒馆（${pullGroups.notInTavern.length} · 默认勾选）</div>
                  ${pullGroups.notInTavern.map((e) => renderPullRowHtml(e, 'notInTavern')).join('')}
                </div>`
              : ''
          }
          ${
            pullGroups.sameName.length
              ? `<div class="cj-pm-hub-group">
                  <div class="cj-pm-hub-group__head">酒馆已有同名（${pullGroups.sameName.length} · 默认另存新独立人设）</div>
                  ${pullGroups.sameName.map((e) => renderPullRowHtml(e, 'sameName')).join('')}
                </div>`
              : ''
          }
          ${
            pullGroups.synced.length
              ? `<div class="cj-pm-hub-group cj-pm-hub-group--synced">
                  <button type="button" class="cj-pm-hub-group__toggle" data-pm-modal-act="toggle-hub-synced" data-side="pull">
                    <span>${expandSyncedPull ? '▾' : '▸'} 已一致（${pullGroups.synced.length}）</span>
                  </button>
                  ${expandSyncedPull ? pullGroups.synced.map((e) => renderPullRowHtml(e, 'synced')).join('') : ''}
                </div>`
              : ''
          }
        </div>`;

    footActionHtml = `<button type="button" class="menu_button cj-pm-btn cj-pm-btn--primary" data-pm-modal-act="execute-cj-pull" ${hasAnyPull ? '' : 'disabled'}>取入酒馆</button>`;
  }

  showModalHtml(
    `
      <div class="cj-pm-modal-head">
        <h4>⇄ 藏笺人设互通（酒馆 ${localAll.length} · 藏笺 ${cjList.length}）</h4>
        <button type="button" class="cj-pm-modal-close" data-pm-modal-act="close" aria-label="关闭" title="关闭">×</button>
      </div>
      <div class="cj-pm-hub-tabs" role="tablist">
        <button type="button" class="cj-pm-hub-tab ${tab === 'push' ? 'is-active' : ''}" data-pm-modal-act="switch-hub-tab" data-hub-tab="push">
          将酒馆收入藏笺${pushActionCount ? ` <em>${pushActionCount}</em>` : ''}
        </button>
        <button type="button" class="cj-pm-hub-tab ${tab === 'pull' ? 'is-active' : ''}" data-pm-modal-act="switch-hub-tab" data-hub-tab="pull">
          从藏笺取入酒馆${pullActionCount ? ` <em>${pullActionCount}</em>` : ''}
        </button>
      </div>
      <div class="cj-pm-modal-body">
        ${tabBodyHtml}
        <label class="cj-pm-meta-protect-opt">
          <input id="cj-pm-overwrite-empty-meta" type="checkbox" ${overwriteEmptyMeta ? 'checked' : ''} />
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
    {
      type: 'cj-hub',
      tab,
      cjList,
      subsetAvatarIds,
      overwriteEmptyMeta,
      expandSyncedPush,
      expandSyncedPull,
      localTargets,
      localByCjId: analysis.localByCjId,
      localByAvatarId: analysis.localByAvatarId,
      localByNameList: analysis.localByNameList,
      retryIds: null,
      running: false,
    }
  );
}

export async function openCangjianHubModal(initialTab = 'push') {
  if (!checkCangjianConfigured()) return;

  showModalHtml(
    `
      <div class="cj-pm-modal-head">
        <h4>⇄ 与藏笺「人设卷」双向互通</h4>
        <button type="button" class="cj-pm-modal-close" data-pm-modal-act="close" aria-label="关闭" title="关闭">×</button>
      </div>
      <div class="cj-pm-modal-body">
        <div class="cj-pm-muted">正在扫描酒馆与藏笺人设卷差异…</div>
      </div>
    `,
    { type: 'cj-loading' }
  );

  try {
    const cjList = await fetchCangjianPersonas();
    renderSyncHubModal(cjList, { tab: initialTab });
  } catch (err) {
    showModalHtml(
      `
        <div class="cj-pm-modal-head">
          <h4>⇄ 与藏笺「人设卷」双向互通</h4>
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

function shortSnippet(text, maxLen = 48) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  return [...s].length > maxLen ? [...s].slice(0, maxLen).join('') + '…' : s;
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

export async function pullSingleCangjianPersonaToTavern(cjPer) {
  const { items: localItems } = buildAllPersonaItems();
  const { localByCjId, localByAvatarId, localByNameList } = buildUniqueLocalMaps(localItems);
  const exactMatch =
    localByCjId.get(String(cjPer.id)) ||
    (cjPer.linkedTavernAvatarId && localByAvatarId.get(String(cjPer.linkedTavernAvatarId))) ||
    null;
  const nameMatches = (localByNameList.get(String(cjPer.name || '').trim().toLowerCase()) || []).filter(
    (x) => !exactMatch || x.avatarId !== exactMatch.avatarId
  );

  if (!exactMatch && nameMatches.length === 0) {
    const avatarBlob = await tryFetchCangjianPersonaAvatar(cjPer);
    const newId = await createIndependentTavernPersona({
      name: cjPer.name,
      description: getCjPersonaRawText(cjPer),
      series: String(cjPer.series || '').trim(),
      shortTags: Array.isArray(cjPer.impressionTags) ? cjPer.impressionTags : [],
      cangjianId: String(cjPer.id || ''),
      avatarBlob,
    });
    await selectPersonaPreservingBindings(newId);
    schedulePersonaPanelRender(20);
    bridge?.onTavernPersonasChanged?.();
    notifyToast(`已将「${cjPer.name}」取入酒馆人设并选中`);
    return;
  }

  const candidates = exactMatch ? [exactMatch, ...nameMatches] : nameMatches;
  const descLine = exactMatch
    ? `检测到已关联的酒馆人设「${exactMatch.name}」${nameMatches.length ? `（另有 ${nameMatches.length} 个同名未关联项）` : ''}，请选择操作：`
    : `酒馆中已有 ${nameMatches.length} 个同名但尚未关联的人设。为防互相顶替，请核对内容后决定另存或指定更新哪一份：`;

  showModalHtml(
    `
      <div class="cj-pm-modal-head">
        <h4>${exactMatch ? `同步人设「${escapeHtml(cjPer.name)}」` : `酒馆已有同名「${escapeHtml(cjPer.name)}」`}</h4>
        <button type="button" class="cj-pm-modal-close" data-pm-modal-act="close" aria-label="关闭" title="关闭">×</button>
      </div>
      <div class="cj-pm-modal-body">
        <p class="cj-pm-modal-desc">${escapeHtml(descLine)}</p>
        <div class="cj-pm-cj-list">
          ${candidates
            .map((cand, idx) => {
              const isExact = exactMatch && cand.avatarId === exactMatch.avatarId;
              const snip = shortSnippet(cand.description, 60);
              return `
                <label class="cj-pm-cj-row">
                  <input type="radio" name="cj-single-pull-target" value="${escapeHtml(cand.avatarId)}" ${idx === 0 ? 'checked' : ''} />
                  <div class="cj-pm-cj-row__main">
                    <div class="cj-pm-cj-row__top">
                      <b>${escapeHtml(cand.name)}</b>
                      ${cand.series ? `<span class="cj-pm-series-badge">${escapeHtml(cand.series)}</span>` : ''}
                      <span class="cj-pm-pill ${isExact ? 'cj-pm-pill--active' : ''}">${isExact ? '已关联' : '同名未关联'}</span>
                    </div>
                    ${snip ? `<div class="cj-pm-muted">${escapeHtml(snip)}</div>` : ''}
                  </div>
                </label>
              `;
            })
            .join('')}
        </div>
        <label class="cj-pm-meta-protect-opt">
          <input id="cj-pm-overwrite-empty-meta" type="checkbox" />
          <span>空值也覆盖（默认不清空酒馆已有系列/短签；酒馆原生副题、世界书与角色绑定始终保留）</span>
        </label>
      </div>
      <div class="cj-pm-modal-foot">
        <button type="button" class="menu_button cj-pm-btn" data-pm-modal-act="close">取消</button>
        <button type="button" class="menu_button cj-pm-btn ${!exactMatch ? 'cj-pm-btn--primary' : ''}" data-pm-modal-act="single-pull-new">作为新独立人设取入</button>
        <button type="button" class="menu_button cj-pm-btn ${exactMatch ? 'cj-pm-btn--primary' : ''}" data-pm-modal-act="single-pull-overwrite">更新所选人设（保绑定）</button>
      </div>
    `,
    { type: 'single-pull-choice', cjPer, candidates, hasExactLink: Boolean(exactMatch) },
    { host: 'global' }
  );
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

export async function openPushToCangjianModal(targetAvatarIds) {
  if (!checkCangjianConfigured()) return;
  const ids = Array.isArray(targetAvatarIds) ? targetAvatarIds.filter(Boolean) : [];
  if (!ids.length) {
    return openCangjianHubModal('push');
  }

  showModalHtml(
    `
      <div class="cj-pm-modal-head">
        <h4>↑ 收入藏笺「人设卷」</h4>
        <button type="button" class="cj-pm-modal-close" data-pm-modal-act="close" aria-label="关闭" title="关闭">×</button>
      </div>
      <div class="cj-pm-modal-body"><div class="cj-pm-muted">正在核对藏笺人设卷已有藏品…</div></div>
    `,
    { type: 'cj-loading' }
  );

  try {
    const cjList = await fetchCangjianPersonas();
    renderSyncHubModal(cjList, { tab: 'push', subsetAvatarIds: ids });
  } catch (err) {
    showModalHtml(
      `
        <div class="cj-pm-modal-head">
          <h4>↑ 收入藏笺「人设卷」</h4>
          <button type="button" class="cj-pm-modal-close" data-pm-modal-act="close" aria-label="关闭" title="关闭">×</button>
        </div>
        <div class="cj-pm-modal-body">
          <div class="cj-pm-alert cj-pm-alert--warn">${escapeHtml(err?.message || '连接藏笺未成功')}</div>
        </div>
        <div class="cj-pm-modal-foot">
          <button type="button" class="menu_button cj-pm-btn" data-pm-modal-act="close">关闭</button>
        </div>
      `,
      { type: 'cj-error' }
    );
  }
}

async function readAvatarDataUrlIfCustom(item) {
  if (item.isDummyAvatar) return null;
  try {
    const r = await fetch(`/User Avatars/${encodeURIComponent(item.avatarId)}`, { credentials: 'same-origin' });
    if (!r.ok) return null;
    const blob = await r.blob();
    if (!blob || blob.size > 4 * 1024 * 1024) return null;
    return await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  } catch (_) {
    return null;
  }
}

// ============================================================================
// 模态框交互事件委托
// ============================================================================
async function onModalClick(e) {
  e.stopPropagation();
  const actEl = e.target.closest('[data-pm-modal-act]');
  if (!actEl) return;
  const act = actEl.dataset.pmModalAct;
  const ctx = uiState.modal;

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
    triggerJsonDownload(payload, `酒馆待删人设备份-${stamp}.json`);
    notifyToast(`已下载 ${payload.personas.length} 个待删人设的本地备份`);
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
    bridge?.onTavernPersonasChanged?.();
    renderPersonaPanel();
    notifyToast(
      failed.length
        ? `已删除 ${deleted} 个人设，${failed.length} 个未成功`
        : `已干净删除 ${deleted} 个旧人设`
    );
    return;
  }

  const hostEl = activeModalHostEl || modalRootEl;

  if (act === 'open-drawer-conn') {
    closeModal();
    bridge?.openDrawerSettings?.();
    return;
  }

  if (act === 'switch-hub-tab' && ctx?.type === 'cj-hub') {
    if (ctx.running) return;
    const nextTab = actEl.dataset.hubTab === 'pull' ? 'pull' : 'push';
    const overwriteEmptyMeta = Boolean(hostEl?.querySelector('#cj-pm-overwrite-empty-meta')?.checked);
    renderSyncHubModal(ctx.cjList, {
      tab: nextTab,
      subsetAvatarIds: nextTab === 'push' ? ctx.subsetAvatarIds : null,
      overwriteEmptyMeta,
      expandSyncedPush: ctx.expandSyncedPush,
      expandSyncedPull: ctx.expandSyncedPull,
    });
    return;
  }

  if (act === 'hub-scan-all' && ctx?.type === 'cj-hub') {
    if (ctx.running) return;
    const overwriteEmptyMeta = Boolean(hostEl?.querySelector('#cj-pm-overwrite-empty-meta')?.checked);
    renderSyncHubModal(ctx.cjList, {
      tab: 'push',
      subsetAvatarIds: null,
      overwriteEmptyMeta,
      expandSyncedPush: ctx.expandSyncedPush,
      expandSyncedPull: ctx.expandSyncedPull,
    });
    return;
  }

  if (act === 'toggle-hub-synced' && ctx?.type === 'cj-hub') {
    if (ctx.running) return;
    const side = actEl.dataset.side;
    const overwriteEmptyMeta = Boolean(hostEl?.querySelector('#cj-pm-overwrite-empty-meta')?.checked);
    renderSyncHubModal(ctx.cjList, {
      tab: ctx.tab,
      subsetAvatarIds: ctx.subsetAvatarIds,
      overwriteEmptyMeta,
      expandSyncedPush: side === 'push' ? !ctx.expandSyncedPush : ctx.expandSyncedPush,
      expandSyncedPull: side === 'pull' ? !ctx.expandSyncedPull : ctx.expandSyncedPull,
    });
    return;
  }

  if (act === 'quick-relink-persona' && ctx?.type === 'cj-hub') {
    if (ctx.running) return;
    const avatarId = actEl.dataset.avatarId;
    const cjId = actEl.dataset.cjId;
    if (!avatarId || !cjId) return;
    actEl.disabled = true;
    try {
      const { items: localAll } = buildAllPersonaItems();
      const loc = localAll.find((x) => x.avatarId === avatarId);
      const cjTarget = (ctx.cjList || []).find((p) => String(p.id) === String(cjId));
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
      updatePersonaMeta(loc.avatarId, { cangjianId: String(cjTarget.id), relink: true });
      cjTarget.linkedTavernAvatarId = loc.avatarId;
      notifyToast(`已为「${loc.name}」一键补连藏笺关联`);
      renderPersonaPanel();
      bridge?.onTavernPersonasChanged?.();
      renderSyncHubModal(ctx.cjList, {
        tab: ctx.tab,
        subsetAvatarIds: ctx.subsetAvatarIds,
        overwriteEmptyMeta: Boolean(hostEl?.querySelector('#cj-pm-overwrite-empty-meta')?.checked),
        expandSyncedPush: ctx.expandSyncedPush,
        expandSyncedPull: ctx.expandSyncedPull,
      });
    } catch (err) {
      actEl.disabled = false;
      notifyToast(err?.message || '补连关联未成功');
    }
    return;
  }

  if (act === 'cj-pull-select-all') {
    hostEl?.querySelectorAll('.cj-pm-cj-pull-cb').forEach((cb) => {
      cb.checked = true;
    });
    return;
  }

  if (act === 'cj-pull-all-new' && ctx?.type === 'cj-hub') {
    hostEl?.querySelectorAll('.cj-pm-pull-row-act').forEach((sel) => {
      if (Array.from(sel.options).some((o) => o.value === 'create_new')) sel.value = 'create_new';
    });
    return;
  }

  if (act === 'cj-push-all-new' && ctx?.type === 'cj-hub') {
    hostEl?.querySelectorAll('.cj-pm-push-row-act').forEach((sel) => {
      if (Array.from(sel.options).some((o) => o.value === 'create_new')) sel.value = 'create_new';
    });
    return;
  }

  if ((act === 'single-pull-new' || act === 'single-pull-overwrite') && ctx?.type === 'single-pull-choice') {
    actEl.disabled = true;
    try {
      const { cjPer, candidates, hasExactLink } = ctx;
      const pickedAvatar = hostEl?.querySelector('input[name="cj-single-pull-target"]:checked')?.value || '';
      const overwriteEmptyMeta = Boolean(hostEl?.querySelector('#cj-pm-overwrite-empty-meta')?.checked);
      const match = (candidates || []).find((c) => c.avatarId === pickedAvatar) || candidates?.[0] || null;
      const avatarBlob = await tryFetchCangjianPersonaAvatar(cjPer);
      const incomingSeries = String(cjPer.series || '').trim();
      const incomingTags = Array.isArray(cjPer.impressionTags) ? cjPer.impressionTags.filter(Boolean) : [];
      if (act === 'single-pull-overwrite' && match) {
        await updateExistingTavernPersona(match.avatarId, {
          name: cjPer.name,
          description: getCjPersonaRawText(cjPer),
          series: incomingSeries ? incomingSeries : overwriteEmptyMeta ? '' : match.series,
          shortTags: incomingTags.length ? incomingTags : overwriteEmptyMeta ? [] : match.shortTags,
          cangjianId: String(cjPer.id || ''),
          avatarBlob,
        });
        updatePersonaMeta(match.avatarId, { cangjianId: String(cjPer.id || ''), relink: true });
        await selectPersonaPreservingBindings(match.avatarId);
        notifyToast(`已更新酒馆人设「${cjPer.name}」（原有绑定、副题与世界书完好保留）`);
      } else {
        const newId = await createIndependentTavernPersona({
          name: cjPer.name,
          description: getCjPersonaRawText(cjPer),
          series: incomingSeries,
          shortTags: incomingTags,
          cangjianId: hasExactLink ? '' : String(cjPer.id || ''),
          avatarBlob,
        });
        await selectPersonaPreservingBindings(newId);
        notifyToast(`已另存为新独立人设「${cjPer.name}」`);
      }
      closeModal();
      bridge?.onTavernPersonasChanged?.();
      renderPersonaPanel();
    } catch (err) {
      actEl.disabled = false;
      notifyToast(err?.message || '取入人设未成功');
    }
    return;
  }

  if (act === 'execute-cj-pull' && ctx?.type === 'cj-hub') {
    if (ctx.running) return;
    const overwriteEmptyMeta = Boolean(hostEl?.querySelector('#cj-pm-overwrite-empty-meta')?.checked);
    const checkedIds =
      Array.isArray(ctx.retryIds) && ctx.retryIds.length
        ? ctx.retryIds.slice()
        : Array.from(hostEl?.querySelectorAll('.cj-pm-cj-pull-cb:checked') || []).map((el) => el.value);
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
    let skipped = 0;
    let lastTargetAvatarId = '';
    const failedIds = [];
    const logs = [];

    try {
      for (let i = 0; i < checkedIds.length; i += 1) {
        const pid = String(checkedIds[i]);
        const p = cjMap.get(pid);
        if (!p) continue;
        if (prog) prog.textContent = `正在取入酒馆 (${i + 1}/${checkedIds.length})：${p.name}…`;

        const rowSel = hostEl?.querySelector(`.cj-pm-pull-row-act[data-cj-id="${CSS.escape(pid)}"]`);
        const choice = rowSel?.value || 'create_new';

        if (choice === 'skip') {
          skipped += 1;
          logs.push({ name: p.name, ok: true, label: '已跳过' });
          continue;
        }

        try {
          const avatarBlob = await tryFetchCangjianPersonaAvatar(p);
          const incomingSeries = String(p.series || '').trim();
          const incomingTags = Array.isArray(p.impressionTags) ? p.impressionTags.filter(Boolean) : [];
          if (choice.startsWith('overwrite:')) {
            const targetAv = choice.slice('overwrite:'.length);
            const match = ctx.localByAvatarId?.get(targetAv);
            if (!match) throw new Error('目标酒馆人设已不存在');
            await updateExistingTavernPersona(match.avatarId, {
              name: p.name,
              description: getCjPersonaRawText(p),
              series: incomingSeries ? incomingSeries : overwriteEmptyMeta ? '' : match.series,
              shortTags: incomingTags.length ? incomingTags : overwriteEmptyMeta ? [] : match.shortTags,
              cangjianId: String(p.id || ''),
              avatarBlob,
            });
            updatePersonaMeta(match.avatarId, { cangjianId: String(p.id || ''), relink: true });
            lastTargetAvatarId = match.avatarId;
            updated += 1;
            logs.push({ name: p.name, ok: true, label: `已更新「${match.name}」` });
          } else {
            const alreadyLinked = Boolean(ctx.localByCjId?.has(pid));
            lastTargetAvatarId = await createIndependentTavernPersona({
              name: p.name,
              description: getCjPersonaRawText(p),
              series: incomingSeries,
              shortTags: incomingTags,
              cangjianId: alreadyLinked ? '' : String(p.id || ''),
              avatarBlob,
            });
            created += 1;
            logs.push({ name: p.name, ok: true, label: '已新建独立人设' });
          }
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
      bridge?.onTavernPersonasChanged?.();
      renderPersonaPanel();
    }

    if (failedIds.length === 0) {
      closeModal();
      notifyToast(`已完成取入：新增 ${created} 个 · 更新 ${updated} 个${skipped ? ` · 跳过 ${skipped} 个` : ''}`);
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

  if (act === 'execute-cj-push' && ctx?.type === 'cj-hub') {
    if (ctx.running) return;
    const overwriteEmptyMeta = Boolean(hostEl?.querySelector('#cj-pm-overwrite-empty-meta')?.checked);
    const checkedAvIds =
      Array.isArray(ctx.retryIds) && ctx.retryIds.length
        ? ctx.retryIds.slice()
        : Array.from(hostEl?.querySelectorAll('.cj-pm-cj-push-cb:checked') || []).map((el) => el.value);
    const targetMap = new Map((ctx.localTargets || []).map((it) => [it.avatarId, it]));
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

        const rowSel = hostEl?.querySelector(`.cj-pm-push-row-act[data-avatar-id="${CSS.escape(it.avatarId)}"]`);
        const choice = rowSel?.value || 'create_new';
        const isOverwrite = choice.startsWith('overwrite:') || choice.startsWith('relink:');
        const targetCjId = isOverwrite ? choice.slice(choice.indexOf(':') + 1) : '';
        const forceRelink = choice.startsWith('relink:');

        try {
          const avatarDataUrl = await readAvatarDataUrlIfCustom(it);
          const lorebookName = String(it.lorebook || '').trim();
          const lorebookData = lorebookName ? await fetchTavernLorebookJson(lorebookName) : null;
          const boundCharacters = (it.boundValid || [])
            .filter((b) => b.type === 'character')
            .map((b) => ({ avatar: b.id, name: b.name }));
          const body = {
            cangjianId: targetCjId,
            tavernAvatarId: it.avatarId,
            mode: isOverwrite ? 'overwrite' : 'create_new',
            forceRelink,
            overwriteEmptyMeta,
            name: it.name,
            title: it.title || '',
            rawText: it.description || `${it.name}`,
            series: it.series || '',
            impressionTags: it.shortTags || [],
            boundCharacters,
            lorebookName,
            lorebookData,
            avatarDataUrl,
          };

          const res = await bridge.drawerPostJson('/api/v1/tavern/drawer/personas/upsert', body);
          const saved = res?.data;
          if (saved?.id) {
            updatePersonaMeta(it.avatarId, { cangjianId: String(saved.id), relink: true });
          }
          if (saved?.action === 'updated') {
            updated += 1;
            logs.push({ name: it.name, ok: true, label: '已更新（原版已留底快照）' });
          } else {
            created += 1;
            logs.push({ name: it.name, ok: true, label: '已新收入藏' });
          }
        } catch (err) {
          failedIds.push(it.avatarId);
          logs.push({ name: it.name, ok: false, label: err?.message || '写入失败' });
        }
      }
    } finally {
      ctx.running = false;
      await bridge?.refreshDrawerLibrary?.().catch(() => {});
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
  if (e.target.id === 'cj-pm-del-include-bound' && uiState.modal?.type === 'batch-delete') {
    const includeBound = Boolean(e.target.checked);
    const total = uiState.modal.safeIds.length + (includeBound ? uiState.modal.warnBoundIds.length : 0);
    const headTitle = hostEl?.querySelector('.cj-pm-modal-head h4');
    if (headTitle) headTitle.textContent = `核对待删除的人设（可删 ${total} 个）`;
  } else if (e.target.id === 'cj-pm-overwrite-empty-meta' && uiState.modal?.type === 'cj-hub' && !uiState.modal.running) {
    renderSyncHubModal(uiState.modal.cjList, {
      tab: uiState.modal.tab,
      subsetAvatarIds: uiState.modal.subsetAvatarIds,
      overwriteEmptyMeta: Boolean(e.target.checked),
      expandSyncedPush: uiState.modal.expandSyncedPush,
      expandSyncedPull: uiState.modal.expandSyncedPull,
    });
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
// 宿主事件监听：抽屉展开、切换聊天/角色、原生改名/复制/换头像/绑角色实时同步
// ============================================================================
function attachHostListeners() {
  if (mounted) return;
  mounted = true;

  // 1. 监听酒馆事件总线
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

  // 2. 监听右侧原生控件点击与头像上传（改名、锁默认、锁角色、锁聊天、删人设、换头像）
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
        setTimeout(() => {
          invalidateAvatarDummyCache(getActiveUserAvatar());
          schedulePersonaPanelRender(120);
        }, 600);
      } else if (e.target.id === 'personas_restore_input') {
        setTimeout(() => schedulePersonaPanelRender(400), 400);
      }
    },
    true
  );

  // 3. 监听 #PersonaManagement 开关与 #user_avatar_block 原生列表变化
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
        if (uiState.tagPopoverOpen) {
          uiState.tagPopoverOpen = false;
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
      if (uiState.tagPopoverOpen && !e.target?.closest?.('.cj-pm-tag-filter-wrap')) {
        uiState.tagPopoverOpen = false;
        renderPersonaPanel();
      }
    });
  }
  ensureStModules().finally(() => {
    attachHostListeners();
  });
}
