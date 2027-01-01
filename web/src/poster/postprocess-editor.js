import {recentProjectId, updateProjectLinks} from '../project-context.js';
import {
  POSTER_MODES,
  materializePosterProject,
  normalizePosterVisual,
  normalizePosterWorkspace,
} from './model.js';
import {loadTrendIcons} from './assets.js';
import {POSTER_LAYOUT, normalizeHexColor} from './renderer.js';
import {
  cachePosterImage,
  loadPosterPostprocess,
  loadPosterVisuals,
  loadPosterWorkspace,
  posterAssetUrl,
  savePosterPostprocess,
} from './persistence.js';
import {
  DEFAULT_FOOTNOTE_STYLE,
  POSTPROCESS_DEFAULTS,
  extractHeaderColorSuggestions,
  formatThresholdNumber,
  normalizePosterPostprocess,
  resetModeFootnoteToPreset,
  resolveFootnoteText,
  serializePosterPostprocess,
  setModeFootnoteText,
  suggestFootnoteStrokeColor,
} from './postprocess-model.js';
import {
  activePostprocessLayers,
  buildLayeredPsd,
  computeBackgroundDrawRect,
  computeDecorationPlacement,
  renderPostprocessPreview,
} from './psd-export.js';
import {buildZipArchive} from './zip-builder.js';

const LAST_MODE_KEY = 'bangumi-easy-vote:poster-mode';
const MAIN_RANKING_MODES = Object.freeze(['red', 'black', 'controversy', 'favorite', 'bgm-deviation']);
const SAMPLE_PATHS = Object.freeze({
  red: 'samples/sample.json',
  black: 'samples/sample-black.json',
  controversy: 'samples/sample-controversy.json',
  favorite: 'samples/sample-favorite.json',
  'midseason-change': 'samples/sample-midseason-change.json',
  'bgm-deviation': 'samples/sample-bgm-deviation.json',
});
const FIT_LABELS = Object.freeze({
  cover: '铺满裁切',
  contain: '完整适应',
  original: '原始尺寸',
});
const ALIGN_LABELS = Object.freeze({
  'left-block': '左对齐块',
  right: '右对齐',
});

const elements = {
  batchDialog: document.querySelector('#batch-export-dialog'),
  batchIncludePsd: document.querySelector('#batch-include-psd'),
  batchModeList: document.querySelector('#batch-export-mode-list'),
  batchNote: document.querySelector('#batch-export-note'),
  bgFileInput: document.querySelector('#bg-file-input'),
  bgFit: document.querySelector('#bg-fit'),
  bgFitLabel: document.querySelector('#bg-fit-label'),
  bgFramingBar: document.querySelector('#bg-framing-bar'),
  bgOpacity: document.querySelector('#bg-opacity'),
  bgOpacityValue: document.querySelector('#bg-opacity-value'),
  bgResetPosition: document.querySelector('#bg-reset-position'),
  bgScale: document.querySelector('#bg-scale'),
  bgStatus: document.querySelector('#bg-status'),
  bgX: document.querySelector('#bg-x'),
  bgY: document.querySelector('#bg-y'),
  bgZoomIn: document.querySelector('#bg-zoom-in'),
  bgZoomOut: document.querySelector('#bg-zoom-out'),
  cancelBatchExport: document.querySelector('#cancel-batch-export'),
  canvas: document.querySelector('#postprocess-canvas'),
  clearBg: document.querySelector('#clear-bg'),
  clearDecoration: document.querySelector('#clear-decoration'),
  clearDecorationTr: document.querySelector('#clear-decoration-tr'),
  clearLogo: document.querySelector('#clear-logo'),
  collisionBadge: document.querySelector('#five-ranking-collision-badge'),
  collisionGrid: document.querySelector('#five-ranking-collision-grid'),
  collisionPanel: document.querySelector('#five-ranking-collision-panel'),
  confirmBatchExport: document.querySelector('#confirm-batch-export'),
  decorationEnabled: document.querySelector('#decoration-enabled'),
  decorationFileInput: document.querySelector('#decoration-file-input'),
  decorationOpacity: document.querySelector('#decoration-opacity'),
  decorationOpacityValue: document.querySelector('#decoration-opacity-value'),
  decorationScale: document.querySelector('#decoration-scale'),
  decorationShadow: document.querySelector('#decoration-shadow'),
  decorationStatus: document.querySelector('#decoration-status'),
  decorationTrEnabled: document.querySelector('#decoration-tr-enabled'),
  decorationTrFileInput: document.querySelector('#decoration-tr-file-input'),
  decorationTrOpacity: document.querySelector('#decoration-tr-opacity'),
  decorationTrOpacityValue: document.querySelector('#decoration-tr-opacity-value'),
  decorationTrScale: document.querySelector('#decoration-tr-scale'),
  decorationTrShadow: document.querySelector('#decoration-tr-shadow'),
  decorationTrStatus: document.querySelector('#decoration-tr-status'),
  decorationTrX: document.querySelector('#decoration-tr-x'),
  decorationTrY: document.querySelector('#decoration-tr-y'),
  decorationX: document.querySelector('#decoration-x'),
  decorationY: document.querySelector('#decoration-y'),
  downloadBatchPng: document.querySelector('#download-postprocess-batch-png'),
  downloadPng: document.querySelector('#download-postprocess-png'),
  downloadPsd: document.querySelector('#download-postprocess-psd'),
  entryCount: document.querySelector('#postprocess-entry-count'),
  footnote: document.querySelector('#postprocess-footnote'),
  footnoteAlign: document.querySelector('#footnote-align'),
  footnoteAlignLabel: document.querySelector('#footnote-align-label'),
  footnoteBottomY: document.querySelector('#footnote-bottom-y'),
  footnoteColor: document.querySelector('#footnote-color'),
  footnoteColorDark: document.querySelector('#footnote-color-dark'),
  footnoteColorHex: document.querySelector('#footnote-color-hex'),
  footnoteColorWhite: document.querySelector('#footnote-color-white'),
  footnoteFieldLabel: document.querySelector('#footnote-field-label'),
  footnoteFontSize: document.querySelector('#footnote-font-size'),
  footnoteLineHeight: document.querySelector('#footnote-line-height'),
  footnotePsFont: document.querySelector('#footnote-ps-font'),
  footnotePsFontLabel: document.querySelector('#footnote-ps-font-label'),
  footnoteRightX: document.querySelector('#footnote-right-x'),
  footnoteStateBadge: document.querySelector('#footnote-state-badge'),
  footnoteStrokeAuto: document.querySelector('#footnote-stroke-auto'),
  footnoteStrokeAutoDot: document.querySelector('#footnote-stroke-auto-dot'),
  footnoteStrokeColor: document.querySelector('#footnote-stroke-color'),
  footnoteStrokeEnabled: document.querySelector('#footnote-stroke-enabled'),
  footnoteStrokeHex: document.querySelector('#footnote-stroke-hex'),
  footnoteStrokeWidth: document.querySelector('#footnote-stroke-width'),
  footnoteTracking: document.querySelector('#footnote-tracking'),
  headerBgColor: document.querySelector('#header-bg-color'),
  headerBgHex: document.querySelector('#header-bg-hex'),
  headerBgSuggestions: document.querySelector('#header-bg-suggestions'),
  headerBgSuggestionsWrap: document.querySelector('#header-bg-suggestions-wrap'),
  layerStack: document.querySelector('#psd-layer-stack'),
  loadError: document.querySelector('#load-error'),
  logoClipBrand: document.querySelector('#logo-clip-brand'),
  logoFileInput: document.querySelector('#logo-file-input'),
  logoOpacity: document.querySelector('#logo-opacity'),
  logoOpacityValue: document.querySelector('#logo-opacity-value'),
  logoPosBrandTop: document.querySelector('#logo-pos-brand-top'),
  logoPosFooterLeft: document.querySelector('#logo-pos-footer-left'),
  logoStatus: document.querySelector('#logo-status'),
  logoWidth: document.querySelector('#logo-width'),
  logoX: document.querySelector('#logo-x'),
  logoY: document.querySelector('#logo-y'),
  modeButtons: [...document.querySelectorAll('[data-postprocess-mode]')],
  outputMessage: document.querySelector('#postprocess-output-message'),
  rankingMessage: document.querySelector('#postprocess-ranking-message'),
  rankingSource: document.querySelector('#postprocess-ranking-source'),
  rankingSummary: document.querySelector('#postprocess-ranking-summary'),
  refreshCollisionPreviews: document.querySelector('#refresh-collision-previews'),
  reloadRanking: document.querySelector('#reload-ranking-data'),
  resetFootnotePreset: document.querySelector('#reset-footnote-preset'),
  resetHeaderBg: document.querySelector('#reset-header-bg'),
  saveStatus: document.querySelector('#save-status'),
  toggleSafeZones: document.querySelector('#toggle-safe-zones'),
  workspace: document.querySelector('#postprocess-workspace'),
};

const media = {
  rankingImages: new Map(),
  trendIcons: {},
  backgroundImage: null,
  logoImage: null,
  decorationImage: null,
  decorationTopRightImage: null,
};

const opaqueBoundsCache = new WeakMap();
let collisionProjectsCache = null;
let collisionTimer = null;
let suggestionTimer = null;
let currentMode = 'red';
let currentRankingFromDisk = false;
let project = normalizePosterWorkspace({mode: 'red'});
let visualPlans = [];
let postprocess = normalizePosterPostprocess();
let persistenceReady = false;
let dirty = false;
let saveTimer = null;
let savingPromise = null;
let statusTimer = null;
let switchingMode = false;
let uploadingAsset = false;
let batchExporting = false;
let showSafeZones = false;
let bgDragState = null;

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function modeLabel(mode) {
  if (mode === 'black') return '黑榜';
  if (mode === 'controversy') return '争议 / 一致榜';
  if (mode === 'favorite') return '喜爱榜';
  if (mode === 'midseason-change') return '中期 → 完结';
  if (mode === 'bgm-deviation') return 'BGM 偏差';
  return '红榜';
}

function validMode(value) {
  return POSTER_MODES.includes(value) ? value : 'red';
}

function readLastMode() {
  try {
    return validMode(localStorage.getItem(LAST_MODE_KEY) || 'red');
  } catch {
    return 'red';
  }
}

function rememberMode(mode) {
  try {
    localStorage.setItem(LAST_MODE_KEY, validMode(mode));
  } catch {
    // Local mode preference is optional.
  }
}

function setStatus(message, reset = false) {
  elements.saveStatus.textContent = message;
  if (statusTimer) window.clearTimeout(statusTimer);
  if (reset) {
    statusTimer = window.setTimeout(() => {
      elements.saveStatus.textContent = '本地编辑';
    }, 2200);
  }
}

function setMessage(element, message, warning = false) {
  element.textContent = message;
  element.classList.toggle('field-message--warning', warning);
}

async function decodeImageUrl(url) {
  const image = new Image();
  const loaded = new Promise((resolve, reject) => {
    image.onload = resolve;
    image.onerror = () => reject(new Error('浏览器无法解码该图片'));
  });
  image.src = url;
  await loaded;
  if (image.decode) {
    try {
      await image.decode();
    } catch {
      // Image already loaded via onload; safe to proceed.
    }
  }
  return image;
}

async function decodeAsset(asset) {
  const url = posterAssetUrl(asset);
  if (!url) return null;
  return decodeImageUrl(url);
}

function thresholdSummaryText(targetProject) {
  const t = targetProject.thresholds;
  if (targetProject.mode === 'red' || targetProject.mode === 'black' || targetProject.mode === 'bgm-deviation') {
    return `BGM 差值阈值：↓ ${formatThresholdNumber(t.scoreBgmDown)} ／ ↑ ${formatThresholdNumber(t.scoreBgmUp)}`;
  }
  if (targetProject.mode === 'controversy') {
    return `SD 差值阈值：↓ ${formatThresholdNumber(t.controversyDown)} ／ ↑ ${formatThresholdNumber(t.controversyUp)}`;
  }
  if (targetProject.mode === 'favorite') {
    return `排名差阈值：↓ ${formatThresholdNumber(t.favoriteDown)} ／ ↑ ${formatThresholdNumber(t.favoriteUp)}`;
  }
  return `中期变化阈值：↓ ${formatThresholdNumber(t.midseasonDown)} ／ ↑ ${formatThresholdNumber(t.midseasonUp)}`;
}

async function loadMaterializedMode(targetMode, visuals) {
  const mode = validMode(targetMode);
  const saved = await loadPosterWorkspace(mode);
  let rawProject = saved;
  const fromDisk = Boolean(saved);
  if (!rawProject) {
    const response = await fetch(SAMPLE_PATHS[mode], {cache: 'no-store'});
    if (!response.ok) throw new Error(`内置榜单读取失败（HTTP ${response.status}）`);
    rawProject = await response.json();
  }
  const workspace = normalizePosterWorkspace({...rawProject, mode});
  const materialized = materializePosterProject(workspace, visuals);
  return {project: materialized, fromDisk};
}

async function loadRankingForMode(mode) {
  const targetMode = validMode(mode);
  visualPlans = (await loadPosterVisuals()).map(normalizePosterVisual);
  const {project: materialized, fromDisk} = await loadMaterializedMode(targetMode, visualPlans);
  currentRankingFromDisk = fromDisk;
  media.rankingImages.clear();
  const missing = [];
  for (const item of materialized.items) {
    if (!item.imageAsset?.assetId) continue;
    try {
      media.rankingImages.set(item.id, await decodeAsset(item.imageAsset));
    } catch {
      missing.push(item.title || item.id);
    }
  }
  project = materialized;
  currentMode = targetMode;
  rememberMode(targetMode);
  if (collisionProjectsCache) {
    collisionProjectsCache.set(targetMode, {project: materialized, fromDisk});
  }
  return missing;
}

async function restorePostprocessImages() {
  const missingSlots = [];
  for (const [slot, targetKey] of [
    ['background', 'backgroundImage'],
    ['logo', 'logoImage'],
    ['decoration', 'decorationImage'],
    ['decorationTopRight', 'decorationTopRightImage'],
  ]) {
    const asset = postprocess[slot]?.asset;
    if (!asset) {
      media[targetKey] = null;
      continue;
    }
    try {
      media[targetKey] = await decodeAsset(asset);
    } catch {
      media[targetKey] = null;
      missingSlots.push(slot);
    }
  }
  return missingSlots;
}

function assetStatusText(slot, emptyText) {
  const asset = postprocess[slot]?.asset;
  const imageKey = `${slot}Image`;
  if (!asset) return emptyText;
  const name = asset.fileName || asset.assetId;
  if (!media[imageKey]) return `本地缓存图片缺失：${name}（请重新选择图片）`;
  const dim = `${media[imageKey].naturalWidth || media[imageKey].width}×${media[imageKey].naturalHeight || media[imageKey].height}`;
  if ((slot === 'decoration' || slot === 'decorationTopRight') && !postprocess[slot].enabled) {
    return `已暂停显示：${name}（${dim}）`;
  }
  return `已载入：${name}（${dim}）`;
}

function sampleCurrentBackgroundImageData() {
  if (!postprocess.background.asset || !media.backgroundImage) return null;
  const iw = media.backgroundImage.naturalWidth || media.backgroundImage.width;
  const ih = media.backgroundImage.naturalHeight || media.backgroundImage.height;
  if (!iw || !ih) return null;
  const sw = 240;
  const sh = 360;
  const sampleCanvas = document.createElement('canvas');
  sampleCanvas.width = sw;
  sampleCanvas.height = sh;
  const ctx = sampleCanvas.getContext('2d');
  if (!ctx) return null;
  const rect = computeBackgroundDrawRect(postprocess.background, iw, ih, POSTER_LAYOUT.width, POSTER_LAYOUT.height);
  const scaleX = sw / POSTER_LAYOUT.width;
  const scaleY = sh / POSTER_LAYOUT.height;
  ctx.drawImage(media.backgroundImage, rect.left * scaleX, rect.top * scaleY, rect.width * scaleX, rect.height * scaleY);
  return ctx.getImageData(0, 0, sw, sh);
}

function refreshColorSuggestions() {
  if (suggestionTimer !== null) {
    window.clearTimeout(suggestionTimer);
    suggestionTimer = null;
  }
  const imageData = sampleCurrentBackgroundImageData();
  const colors = imageData ? extractHeaderColorSuggestions(imageData, {maxColors: 5}) : [];
  elements.headerBgSuggestions.replaceChildren();
  elements.headerBgSuggestionsWrap.hidden = colors.length === 0;
  for (const hex of colors) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'postprocess-swatch-chip';
    button.dataset.suggestedHex = hex;
    button.dataset.hex = hex;
    button.dataset.color = hex;
    const dot = document.createElement('span');
    dot.className = 'postprocess-swatch-dot';
    dot.style.backgroundColor = hex;
    const label = document.createElement('span');
    label.textContent = hex.toUpperCase();
    button.append(dot, label);
    button.addEventListener('click', () => {
      postprocess.headerBackgroundColor = hex;
      elements.headerBgColor.value = hex;
      elements.headerBgHex.value = hex;
      renderNow();
    });
    elements.headerBgSuggestions.append(button);
  }

  if (imageData) {
    const suggestedStroke = suggestFootnoteStrokeColor(imageData);
    elements.footnoteStrokeAutoDot.style.backgroundColor = suggestedStroke;
    elements.footnoteStrokeAutoDot.hidden = false;
    elements.footnoteStrokeAuto.title = `推荐底栏柔彩描边：${suggestedStroke.toUpperCase()}`;
  } else {
    elements.footnoteStrokeAutoDot.hidden = true;
    elements.footnoteStrokeAuto.removeAttribute('title');
  }
}

function scheduleRefreshColorSuggestions(delay = 180) {
  if (suggestionTimer !== null) window.clearTimeout(suggestionTimer);
  suggestionTimer = window.setTimeout(() => {
    suggestionTimer = null;
    refreshColorSuggestions();
  }, delay);
}

function getOpaqueImageBounds(image) {
  if (!image) return null;
  if (opaqueBoundsCache.has(image)) return opaqueBoundsCache.get(image);
  const iw = image.naturalWidth || image.width || 0;
  const ih = image.naturalHeight || image.height || 0;
  if (!iw || !ih) return null;
  const maxDim = 256;
  const scale = Math.min(1, maxDim / Math.max(iw, ih));
  const sw = Math.max(1, Math.round(iw * scale));
  const sh = Math.max(1, Math.round(ih * scale));
  const c = document.createElement('canvas');
  c.width = sw;
  c.height = sh;
  const ctx = c.getContext('2d');
  if (!ctx) return {x0: 0, y0: 0, x1: 1, y1: 1};
  ctx.drawImage(image, 0, 0, sw, sh);
  const {data} = ctx.getImageData(0, 0, sw, sh);
  let minX = sw;
  let minY = sh;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < sh; y += 1) {
    for (let x = 0; x < sw; x += 1) {
      if (data[(y * sw + x) * 4 + 3] > 24) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  const result = maxX >= minX && maxY >= minY
    ? {x0: minX / sw, y0: minY / sh, x1: (maxX + 1) / sw, y1: (maxY + 1) / sh}
    : null;
  opaqueBoundsCache.set(image, result);
  return result;
}

function rectsOverlap(a, b) {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

function activeDecorationCanvasBoxes() {
  const boxes = [];
  for (const [slot, image] of [
    ['decoration', media.decorationImage],
    ['decorationTopRight', media.decorationTopRightImage],
  ]) {
    const cfg = postprocess[slot];
    if (!cfg?.enabled || !cfg?.asset || !image) continue;
    const iw = image.naturalWidth || image.width || 0;
    const ih = image.naturalHeight || image.height || 0;
    if (!iw || !ih) continue;
    const rect = computeDecorationPlacement(cfg, iw, ih);
    const opaque = getOpaqueImageBounds(image) || {x0: 0, y0: 0, x1: 1, y1: 1};
    boxes.push({
      left: rect.left + rect.width * opaque.x0,
      top: rect.top + rect.height * opaque.y0,
      right: rect.left + rect.width * opaque.x1,
      bottom: rect.top + rect.height * opaque.y1,
    });
  }
  return boxes;
}

function detectRankingCollisions(targetProject, measureCtx) {
  const decBoxes = activeDecorationCanvasBoxes();
  if (!decBoxes.length) return [];
  const style = targetProject.style;
  measureCtx.font = `900 ${Math.round(style.fontSizes.headerSubtitle)}px ${style.fontFamilies.headerSubtitle}`;
  const subW = Math.ceil(measureCtx.measureText(targetProject.subtitle || '').width);
  const zones = [
    {name: '副标题', left: 365, top: 88, right: Math.min(1190, 365 + subW), bottom: 138},
    {name: `右列头(${targetProject.comparisonLabel || 'VS BANGUMI'})`, left: 989, top: 146, right: 1176, bottom: 168},
    {name: '首行数据', left: 1054, top: 170, right: 1176, bottom: 304},
  ];
  const hits = [];
  for (const zone of zones) {
    if (decBoxes.some((box) => rectsOverlap(box, zone))) {
      hits.push(zone.name);
    }
  }
  return hits;
}

async function ensureCollisionProjects(forceReload = false) {
  if (collisionProjectsCache && !forceReload) return collisionProjectsCache;
  const latestVisuals = visualPlans.length ? visualPlans : (await loadPosterVisuals()).map(normalizePosterVisual);
  const map = new Map();
  for (const mode of MAIN_RANKING_MODES) {
    if (mode === currentMode && !forceReload) {
      map.set(mode, {project, fromDisk: currentRankingFromDisk});
    } else {
      map.set(mode, await loadMaterializedMode(mode, latestVisuals));
    }
  }
  collisionProjectsCache = map;
  return map;
}

async function renderCollisionPreviews({forceReload = false} = {}) {
  if (!elements.collisionPanel?.open) return;
  const map = await ensureCollisionProjects(forceReload);
  const cropX = 760;
  const cropY = 0;
  const cropW = 440;
  const cropH = 264;
  const fullCanvas = document.createElement('canvas');
  fullCanvas.width = POSTER_LAYOUT.width;
  fullCanvas.height = POSTER_LAYOUT.height;
  const fullCtx = fullCanvas.getContext('2d');
  if (!fullCtx) return;

  elements.collisionGrid.replaceChildren();
  let conflictCount = 0;

  for (const mode of MAIN_RANKING_MODES) {
    const entry = map.get(mode);
    if (!entry) continue;
    const targetProject = entry.project;
    renderPostprocessPreview(
      fullCanvas,
      targetProject,
      postprocess,
      {
        ...media,
        rankingImages: mode === currentMode ? media.rankingImages : new Map(),
      },
      {showSafeZones: false},
    );
    const hits = detectRankingCollisions(targetProject, fullCtx);
    if (hits.length) conflictCount += 1;

    const card = document.createElement('figure');
    card.className = 'postprocess-collision-card';
    card.dataset.mode = mode;
    if (mode === currentMode) card.classList.add('postprocess-collision-card--active');

    const head = document.createElement('figcaption');
    head.className = 'postprocess-collision-card__head';
    const title = document.createElement('span');
    const detailSuffix = mode === 'bgm-deviation'
      ? ' · MOST ABOVE BANGUMI'
      : mode === 'favorite'
        ? ' · VS SCORE RANK'
        : '';
    title.textContent = `${modeLabel(mode)}${detailSuffix}`;
    const status = document.createElement('span');
    status.className = `postprocess-badge ${hits.length ? 'postprocess-badge--warn' : 'postprocess-badge--ok'}`;
    status.textContent = hits.length ? `撞${hits[0]}` : '未撞字';
    if (hits.length) status.title = `检测到遮挡：${hits.join('、')}`;
    head.append(title, status);

    const thumb = document.createElement('canvas');
    thumb.width = 360;
    thumb.height = 216;
    thumb.dataset.collisionMode = mode;
    const tctx = thumb.getContext('2d');
    if (tctx) {
      tctx.drawImage(fullCanvas, cropX, cropY, cropW, cropH, 0, 0, thumb.width, thumb.height);
    }

    card.append(head, thumb);
    card.addEventListener('click', () => {
      switchMode(mode).catch(() => {});
    });
    elements.collisionGrid.append(card);
  }

  elements.collisionBadge.textContent = conflictCount > 0 ? `${conflictCount} 榜可能撞字` : '五榜安全';
  elements.collisionBadge.classList.toggle('postprocess-badge--warn', conflictCount > 0);
  elements.collisionBadge.classList.toggle('postprocess-badge--ok', conflictCount === 0);
}

function scheduleCollisionPreviews(delay = 160) {
  if (!elements.collisionPanel?.open) return;
  if (collisionTimer !== null) window.clearTimeout(collisionTimer);
  collisionTimer = window.setTimeout(() => {
    collisionTimer = null;
    void renderCollisionPreviews().catch(() => {});
  }, delay);
}

function syncControls() {
  for (const button of elements.modeButtons) {
    const active = button.dataset.postprocessMode === currentMode;
    button.setAttribute('aria-pressed', String(active));
    button.classList.toggle('bgm-button--primary', active);
    button.classList.toggle('bgm-button--secondary', !active);
  }

  const sourceTag = currentRankingFromDisk ? '已读取本地海报存档' : '未找到本地存档，当前展示内置样例';
  elements.rankingSource.textContent = `${modeLabel(currentMode)} · ${sourceTag}（后处理不重新计算榜单）`;
  elements.entryCount.textContent = `${project.items.length} 项`;
  elements.rankingSummary.textContent = `${project.title} · ${thresholdSummaryText(project)}`;

  elements.headerBgColor.value = postprocess.headerBackgroundColor;
  elements.headerBgHex.value = postprocess.headerBackgroundColor;

  const hasBg = Boolean(postprocess.background.asset && media.backgroundImage);
  elements.bgStatus.textContent = assetStatusText('background', '未上传背景（保持透明底层）');
  elements.bgFramingBar.hidden = !hasBg;
  elements.canvas.classList.toggle('is-bg-draggable', hasBg);
  elements.bgFit.value = postprocess.background.fit;
  elements.bgFitLabel.textContent = FIT_LABELS[postprocess.background.fit] || FIT_LABELS.cover;
  elements.bgScale.value = String(postprocess.background.scale);
  elements.bgX.value = String(postprocess.background.x);
  elements.bgY.value = String(postprocess.background.y);
  elements.bgOpacity.value = String(postprocess.background.opacity);
  elements.bgOpacityValue.textContent = `${Math.round(postprocess.background.opacity * 100)}%`;
  elements.clearBg.disabled = !postprocess.background.asset;

  elements.logoStatus.textContent = assetStatusText('logo', '未上传社团 Logo');
  elements.logoClipBrand.checked = postprocess.logo.clipToBrand;
  elements.logoWidth.value = String(postprocess.logo.width);
  elements.logoX.value = String(postprocess.logo.x);
  elements.logoY.value = String(postprocess.logo.y);
  elements.logoOpacity.value = String(postprocess.logo.opacity);
  elements.logoOpacityValue.textContent = `${Math.round(postprocess.logo.opacity * 100)}%`;
  elements.clearLogo.disabled = !postprocess.logo.asset;

  elements.decorationStatus.textContent = assetStatusText('decoration', '未上传前景装饰（导出 PSD 时不生成该图层）');
  elements.decorationEnabled.checked = postprocess.decoration.enabled;
  elements.decorationShadow.checked = postprocess.decoration.shadow;
  elements.decorationScale.value = String(postprocess.decoration.scale);
  elements.decorationX.value = String(postprocess.decoration.x);
  elements.decorationY.value = String(postprocess.decoration.y);
  elements.decorationOpacity.value = String(postprocess.decoration.opacity);
  elements.decorationOpacityValue.textContent = `${Math.round(postprocess.decoration.opacity * 100)}%`;
  elements.clearDecoration.disabled = !postprocess.decoration.asset;

  elements.decorationTrStatus.textContent = assetStatusText('decorationTopRight', '未上传右上角点缀（导出 PSD 时不生成该图层）');
  elements.decorationTrEnabled.checked = postprocess.decorationTopRight.enabled;
  elements.decorationTrShadow.checked = postprocess.decorationTopRight.shadow;
  elements.decorationTrScale.value = String(postprocess.decorationTopRight.scale);
  elements.decorationTrX.value = String(postprocess.decorationTopRight.x);
  elements.decorationTrY.value = String(postprocess.decorationTopRight.y);
  elements.decorationTrOpacity.value = String(postprocess.decorationTopRight.opacity);
  elements.decorationTrOpacityValue.textContent = `${Math.round(postprocess.decorationTopRight.opacity * 100)}%`;
  elements.clearDecorationTr.disabled = !postprocess.decorationTopRight.asset;

  const footnoteEntry = postprocess.footnotes[currentMode] ?? {usePreset: true, customText: ''};
  const resolvedFootnote = resolveFootnoteText(postprocess, project);
  elements.footnoteFieldLabel.textContent = `${modeLabel(currentMode)}右下描述文案`;
  if (elements.footnote.value !== resolvedFootnote) {
    elements.footnote.value = resolvedFootnote;
  }
  elements.footnoteStateBadge.textContent = footnoteEntry.usePreset ? '预设初稿' : '已手动编辑';
  elements.footnoteStateBadge.classList.toggle('postprocess-badge--custom', !footnoteEntry.usePreset);
  elements.resetFootnotePreset.disabled = footnoteEntry.usePreset;

  elements.footnoteColor.value = postprocess.footnoteStyle.color;
  elements.footnoteColorHex.value = postprocess.footnoteStyle.color;
  elements.footnoteStrokeEnabled.checked = postprocess.footnoteStyle.strokeEnabled;
  elements.footnoteStrokeColor.value = postprocess.footnoteStyle.strokeColor;
  elements.footnoteStrokeHex.value = postprocess.footnoteStyle.strokeColor;
  elements.footnoteStrokeWidth.value = String(postprocess.footnoteStyle.strokeWidth);
  elements.footnoteFontSize.value = String(postprocess.footnoteStyle.fontSize);
  elements.footnoteLineHeight.value = String(postprocess.footnoteStyle.lineHeight);
  elements.footnoteTracking.value = String(postprocess.footnoteStyle.tracking);
  elements.footnoteAlign.value = postprocess.footnoteStyle.align;
  elements.footnoteAlignLabel.textContent = ALIGN_LABELS[postprocess.footnoteStyle.align] || ALIGN_LABELS['left-block'];
  elements.footnoteRightX.value = String(postprocess.footnoteStyle.rightX);
  elements.footnoteBottomY.value = String(postprocess.footnoteStyle.bottomY);
  elements.footnotePsFont.value = postprocess.footnoteStyle.psFontName;
  elements.footnotePsFontLabel.textContent = postprocess.footnoteStyle.psFontName;
  elements.toggleSafeZones.checked = showSafeZones;

  const layers = activePostprocessLayers(project, postprocess, media);
  elements.layerStack.textContent = `PSD 图层（底 → 顶）：${layers.join(' → ')}`;
}

async function persistPostprocess({silent = true} = {}) {
  if (!persistenceReady) return;
  dirty = true;
  const snapshot = serializePosterPostprocess(postprocess);
  const request = savePosterPostprocess(snapshot);
  savingPromise = request;
  try {
    await request;
    if (savingPromise === request && JSON.stringify(snapshot) === JSON.stringify(serializePosterPostprocess(postprocess))) {
      dirty = false;
    }
    if (!silent) setStatus('已保存', true);
  } catch (error) {
    setMessage(elements.outputMessage, `后处理配置保存失败：${error.message}`, true);
    throw error;
  } finally {
    if (savingPromise === request) savingPromise = null;
  }
}

function scheduleSave(delay = 180) {
  if (!persistenceReady) return;
  dirty = true;
  if (saveTimer) window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    saveTimer = null;
    persistPostprocess().catch(() => {});
  }, delay);
}

async function flushPending(allowUpload = false) {
  if (!persistenceReady) return;
  if (uploadingAsset && !allowUpload) throw new Error('素材正在上传保存，请稍候。');
  if (saveTimer !== null) {
    window.clearTimeout(saveTimer);
    saveTimer = null;
  }
  if (savingPromise) await savingPromise;
  if (dirty) await persistPostprocess();
}

function renderNow(save = true) {
  renderPostprocessPreview(elements.canvas, project, postprocess, media, {showSafeZones});
  const layers = activePostprocessLayers(project, postprocess, media);
  elements.layerStack.textContent = `PSD 图层（底 → 顶）：${layers.join(' → ')}`;
  if (save) scheduleSave();
  scheduleCollisionPreviews();
}

async function uploadSlotImage(slot, file) {
  if (!file.type.startsWith('image/')) throw new Error('请选择图片文件。');
  if (switchingMode || uploadingAsset) throw new Error('正在切换榜单或保存素材，请稍候。');
  uploadingAsset = true;
  elements.workspace.inert = true;
  try {
    setStatus('正在缓存素材');
    await flushPending(true);
    const asset = await cachePosterImage(file, 'local');
    const image = await decodeAsset(asset);
    postprocess[slot].asset = asset;
    if (slot === 'decoration' || slot === 'decorationTopRight') postprocess[slot].enabled = true;
    media[`${slot}Image`] = image;
    await persistPostprocess({silent: true});
    syncControls();
    if (slot === 'background') refreshColorSuggestions();
    renderNow(false);
    setMessage(elements.outputMessage, '');
    setStatus('素材已更新', true);
  } finally {
    uploadingAsset = false;
    elements.workspace.inert = false;
  }
}

function clearSlotImage(slot) {
  postprocess[slot].asset = null;
  media[`${slot}Image`] = null;
  syncControls();
  if (slot === 'background') refreshColorSuggestions();
  renderNow(true);
  setStatus('已移除素材', true);
}

async function switchMode(targetMode, {forceReload = false} = {}) {
  const mode = validMode(targetMode);
  if (switchingMode || (!forceReload && mode === currentMode)) {
    syncControls();
    return;
  }
  if (uploadingAsset) throw new Error('素材正在保存，请稍后再切换榜单。');
  switchingMode = true;
  elements.workspace.inert = true;
  for (const button of elements.modeButtons) button.disabled = true;
  setStatus(`正在读取${modeLabel(mode)}`);
  try {
    await flushPending();
    const missingVisuals = await loadRankingForMode(mode);
    syncControls();
    renderNow(false);
    setMessage(
      elements.rankingMessage,
      missingVisuals.length ? `${missingVisuals.length} 个条目的本地缓存视觉图缺失，已使用占位图显示。` : '',
      missingVisuals.length > 0,
    );
    setStatus('已切换榜单', true);
  } catch (error) {
    setMessage(elements.rankingMessage, `读取榜单失败：${error.message}`, true);
    setStatus('切换失败', true);
  } finally {
    switchingMode = false;
    elements.workspace.inert = false;
    for (const button of elements.modeButtons) button.disabled = false;
    syncControls();
  }
}

function safeExportFilename(suffix, extension, targetProject = project, targetMode = currentMode) {
  const base = (targetProject.title || modeLabel(targetMode))
    .replace(/[\\/:*?"<>|]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
  return `${base || '排行榜海报'}-${suffix}.${extension}`;
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60000);
}

async function exportLayeredPsd() {
  try {
    setStatus('正在生成分层 PSD');
    await flushPending().catch(() => {});
    const {bytes, psd} = buildLayeredPsd(project, postprocess, media);
    const blob = new Blob([bytes], {type: 'application/vnd.adobe.photoshop'});
    const filename = safeExportFilename('分层后处理', 'psd');
    downloadBlob(blob, filename);
    const layerNames = psd.children.map((layer) => layer.name).join('、');
    setMessage(elements.outputMessage, `已导出 ${filename}（包含图层：${layerNames}）。`);
    setStatus('分层 PSD 已导出', true);
  } catch (error) {
    setMessage(elements.outputMessage, `导出 PSD 失败：${error.message}`, true);
    setStatus('导出失败', true);
  }
}

async function exportCompositePng() {
  await flushPending().catch(() => {});
  const exportCanvas = document.createElement('canvas');
  exportCanvas.width = POSTER_LAYOUT.width;
  exportCanvas.height = POSTER_LAYOUT.height;
  renderPostprocessPreview(exportCanvas, project, postprocess, media, {showSafeZones: false});
  const blob = await new Promise((resolve) => exportCanvas.toBlob(resolve, 'image/png'));
  if (!blob) {
    setMessage(elements.outputMessage, '浏览器未能生成合成 PNG。', true);
    return;
  }
  const filename = safeExportFilename('合成预览', 'png');
  downloadBlob(blob, filename);
  setStatus('合成 PNG 已导出', true);
}

let batchSavedCache = new Map();

async function preloadSavedModesCache() {
  const entries = await Promise.all(
    POSTER_MODES.map(async (mode) => [mode, await loadPosterWorkspace(mode).catch(() => null)]),
  );
  const next = new Map();
  for (const [mode, saved] of entries) {
    if (saved) next.set(mode, saved);
  }
  batchSavedCache = next;
  return next;
}

function renderBatchDialogOptions() {
  elements.batchModeList.replaceChildren();
  let savedCount = 0;
  for (const mode of POSTER_MODES) {
    const saved = batchSavedCache.get(mode) || null;
    const isSaved = Boolean(saved);
    if (isSaved) savedCount += 1;

    const row = document.createElement('label');
    row.className = `postprocess-batch-item${isSaved ? '' : ' postprocess-batch-item--disabled'}`;

    const left = document.createElement('span');
    left.className = 'postprocess-checkbox';
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.name = 'batch-mode';
    checkbox.value = mode;
    const defaultChecked = isSaved && (MAIN_RANKING_MODES.includes(mode) || savedCount === 1);
    checkbox.checked = defaultChecked;
    checkbox.disabled = !isSaved;
    const text = document.createElement('span');
    text.textContent = modeLabel(mode);
    left.append(checkbox, text);

    const badge = document.createElement('span');
    badge.className = `postprocess-badge${isSaved ? ' postprocess-badge--ok' : ''}`;
    badge.textContent = isSaved ? (saved.title ? `已保存 · ${saved.title.slice(0, 14)}` : '已保存') : '未保存';
    row.append(left, badge);
    elements.batchModeList.append(row);
  }

  elements.confirmBatchExport.disabled = savedCount === 0;
  elements.batchNote.textContent = savedCount > 0
    ? `已检测到 ${savedCount} 张本地保存的榜单；默认勾选已保存主榜，将打包为单个 .zip 文件。`
    : '尚未检测到已保存到本地的榜单存档，请先在「排行榜海报」页保存至少一张榜单。';
}

function openBatchExportDialog() {
  if (batchExporting || switchingMode || uploadingAsset) {
    setMessage(elements.outputMessage, '当前有其他任务正在进行，请稍候。', true);
    return;
  }
  renderBatchDialogOptions();
  elements.batchIncludePsd.checked = false;
  if (!elements.batchDialog.open) {
    elements.batchDialog.showModal();
  }
  void flushPending().catch(() => {});
  void preloadSavedModesCache().then(() => {
    if (elements.batchDialog.open) {
      const checked = new Set(
        [...elements.batchModeList.querySelectorAll('input[name="batch-mode"]:checked')].map((el) => el.value),
      );
      renderBatchDialogOptions();
      if (checked.size) {
        for (const cb of elements.batchModeList.querySelectorAll('input[name="batch-mode"]')) {
          if (!cb.disabled) cb.checked = checked.has(cb.value);
        }
      }
    }
  }).catch(() => {});
}

async function executeBatchZipExport() {
  if (batchExporting || switchingMode || uploadingAsset) return;
  const selectedModes = [...elements.batchModeList.querySelectorAll('input[name="batch-mode"]:checked')]
    .map((el) => validMode(el.value));
  const includePsd = Boolean(elements.batchIncludePsd.checked);
  if (elements.batchDialog.open) elements.batchDialog.close();

  if (!selectedModes.length) {
    setMessage(elements.outputMessage, '请至少勾选一张已保存的榜单。', true);
    return;
  }

  batchExporting = true;
  elements.workspace.inert = true;
  try {
    setStatus('正在打包整套榜单 ZIP');
    await flushPending();
    const latestVisuals = (await loadPosterVisuals()).map(normalizePosterVisual);
    const exportCanvas = document.createElement('canvas');
    exportCanvas.width = POSTER_LAYOUT.width;
    exportCanvas.height = POSTER_LAYOUT.height;
    const zipEntries = [];
    const exportedNames = [];

    for (const mode of selectedModes) {
      const saved = batchSavedCache.get(mode) || await loadPosterWorkspace(mode);
      if (!saved) continue;
      const workspace = normalizePosterWorkspace({...saved, mode});
      const materialized = materializePosterProject(workspace, latestVisuals);
      const rankingImages = new Map();
      for (const item of materialized.items) {
        if (!item.imageAsset?.assetId) continue;
        try {
          rankingImages.set(item.id, await decodeAsset(item.imageAsset));
        } catch {
          // Missing image falls back to placeholder in renderer.
        }
      }
      const modeMedia = {...media, rankingImages};
      renderPostprocessPreview(exportCanvas, materialized, postprocess, modeMedia, {showSafeZones: false});
      const pngBlob = await new Promise((resolve) => exportCanvas.toBlob(resolve, 'image/png'));
      if (!pngBlob) continue;
      const indexPrefix = String(exportedNames.length + 1).padStart(2, '0');
      const pngName = `${indexPrefix}-${safeExportFilename('成品', 'png', materialized, mode)}`;
      zipEntries.push({name: pngName, data: new Uint8Array(await pngBlob.arrayBuffer())});

      if (includePsd) {
        const {bytes} = buildLayeredPsd(materialized, postprocess, modeMedia);
        const psdName = `${indexPrefix}-${safeExportFilename('分层后处理', 'psd', materialized, mode)}`;
        zipEntries.push({name: psdName, data: bytes});
      }
      exportedNames.push(modeLabel(mode));
    }

    if (!zipEntries.length) {
      setMessage(elements.outputMessage, '没有可导出的已保存榜单。', true);
      setStatus('无可导出榜单', true);
      return;
    }

    const zipBytes = buildZipArchive(zipEntries);
    const zipBlob = new Blob([zipBytes], {type: 'application/zip'});
    const zipFilename = includePsd ? '番组排行榜-整套成品与PSD.zip' : '番组排行榜-整套成品.zip';
    downloadBlob(zipBlob, zipFilename);
    setMessage(
      elements.outputMessage,
      `已打包导出 ${zipFilename}（包含 ${exportedNames.length} 张榜单：${exportedNames.join('、')}${includePsd ? '，含分层 PSD' : ''}）。`,
    );
    setStatus(`已导出 ${exportedNames.length} 张 ZIP`, true);
  } catch (error) {
    setMessage(elements.outputMessage, `批量导出失败：${error.message}`, true);
    setStatus('批量导出失败', true);
  } finally {
    batchExporting = false;
    elements.workspace.inert = false;
  }
}

function applyBackgroundScale(nextScale) {
  const clamped = Number(clamp(nextScale, 0.1, 8).toFixed(2));
  postprocess.background.scale = clamped;
  elements.bgScale.value = String(clamped);
  renderNow();
  scheduleRefreshColorSuggestions();
}

function bindCanvasBackgroundFraming() {
  elements.canvas.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || !postprocess.background.asset || !media.backgroundImage) return;
    const rect = elements.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    event.preventDefault();
    bgDragState = {
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startBgX: postprocess.background.x,
      startBgY: postprocess.background.y,
      scaleX: POSTER_LAYOUT.width / rect.width,
      scaleY: POSTER_LAYOUT.height / rect.height,
    };
    elements.canvas.classList.add('is-bg-dragging');
    try {
      elements.canvas.setPointerCapture(event.pointerId);
    } catch {
      // Synthetic mouse events in headless browsers may not require pointer capture.
    }
  });

  window.addEventListener('pointermove', (event) => {
    if (!bgDragState) return;
    const dx = Math.round((event.clientX - bgDragState.startClientX) * bgDragState.scaleX);
    const dy = Math.round((event.clientY - bgDragState.startClientY) * bgDragState.scaleY);
    postprocess.background.x = clamp(bgDragState.startBgX + dx, -20000, 20000);
    postprocess.background.y = clamp(bgDragState.startBgY + dy, -20000, 20000);
    elements.bgX.value = String(postprocess.background.x);
    elements.bgY.value = String(postprocess.background.y);
    renderNow();
    scheduleRefreshColorSuggestions(220);
  });

  const finishDrag = () => {
    if (!bgDragState) return;
    bgDragState = null;
    elements.canvas.classList.remove('is-bg-dragging');
    scheduleRefreshColorSuggestions(120);
  };
  window.addEventListener('pointerup', finishDrag);
  window.addEventListener('pointercancel', finishDrag);

  elements.canvas.addEventListener('wheel', (event) => {
    if (!postprocess.background.asset || !media.backgroundImage) return;
    event.preventDefault();
    const factor = event.deltaY < 0 ? 1.15 : 1 / 1.15;
    applyBackgroundScale(postprocess.background.scale * factor);
  }, {passive: false});
}

function applyHexInput(raw, applyColor) {
  const candidate = raw.trim().startsWith('#') ? raw.trim() : `#${raw.trim()}`;
  if (/^#[0-9a-fA-F]{6}$/.test(candidate) || /^#[0-9a-fA-F]{3}$/.test(candidate)) {
    const normalized = normalizeHexColor(candidate);
    applyColor(normalized);
  }
}

function bindControls() {
  for (const button of elements.modeButtons) {
    button.addEventListener('click', () => {
      switchMode(button.dataset.postprocessMode).catch(() => {});
    });
  }
  elements.reloadRanking.addEventListener('click', () => {
    collisionProjectsCache = null;
    switchMode(currentMode, {forceReload: true}).catch(() => {});
  });

  // Header title bar background color
  elements.headerBgColor.addEventListener('input', () => {
    postprocess.headerBackgroundColor = normalizeHexColor(elements.headerBgColor.value, '#000000');
    elements.headerBgHex.value = postprocess.headerBackgroundColor;
    renderNow();
  });
  elements.headerBgHex.addEventListener('input', () => {
    applyHexInput(elements.headerBgHex.value, (hex) => {
      postprocess.headerBackgroundColor = hex;
      elements.headerBgColor.value = hex;
      renderNow();
    });
  });
  elements.headerBgHex.addEventListener('blur', () => {
    elements.headerBgHex.value = postprocess.headerBackgroundColor;
  });
  elements.resetHeaderBg.addEventListener('click', () => {
    postprocess.headerBackgroundColor = POSTPROCESS_DEFAULTS.headerBackgroundColor;
    syncControls();
    renderNow();
  });

  // Background layer controls
  elements.bgFileInput.addEventListener('change', async () => {
    const file = elements.bgFileInput.files?.[0];
    if (!file) return;
    try {
      await uploadSlotImage('background', file);
    } catch (error) {
      setMessage(elements.outputMessage, `背景图片导入失败：${error.message}`, true);
      setStatus('导入失败', true);
    } finally {
      elements.bgFileInput.value = '';
    }
  });
  elements.clearBg.addEventListener('click', () => clearSlotImage('background'));
  elements.bgZoomIn.addEventListener('click', () => applyBackgroundScale(postprocess.background.scale * 1.15));
  elements.bgZoomOut.addEventListener('click', () => applyBackgroundScale(postprocess.background.scale / 1.15));
  elements.bgResetPosition.addEventListener('click', () => {
    postprocess.background.scale = POSTPROCESS_DEFAULTS.background.scale;
    postprocess.background.x = POSTPROCESS_DEFAULTS.background.x;
    postprocess.background.y = POSTPROCESS_DEFAULTS.background.y;
    syncControls();
    renderNow();
    scheduleRefreshColorSuggestions(100);
  });
  elements.bgFit.addEventListener('change', () => {
    postprocess.background.fit = elements.bgFit.value;
    elements.bgFitLabel.textContent = FIT_LABELS[postprocess.background.fit] || FIT_LABELS.cover;
    scheduleRefreshColorSuggestions(100);
    renderNow();
  });
  elements.bgScale.addEventListener('input', () => {
    const num = Number(elements.bgScale.value);
    if (Number.isFinite(num) && num > 0) {
      postprocess.background.scale = clamp(num, 0.1, 8);
      scheduleRefreshColorSuggestions();
      renderNow();
    }
  });
  elements.bgX.addEventListener('input', () => {
    const num = Number(elements.bgX.value);
    if (Number.isFinite(num)) {
      postprocess.background.x = clamp(Math.round(num), -20000, 20000);
      scheduleRefreshColorSuggestions();
      renderNow();
    }
  });
  elements.bgY.addEventListener('input', () => {
    const num = Number(elements.bgY.value);
    if (Number.isFinite(num)) {
      postprocess.background.y = clamp(Math.round(num), -20000, 20000);
      scheduleRefreshColorSuggestions();
      renderNow();
    }
  });
  elements.bgOpacity.addEventListener('input', () => {
    postprocess.background.opacity = Number(elements.bgOpacity.value);
    elements.bgOpacityValue.textContent = `${Math.round(postprocess.background.opacity * 100)}%`;
    renderNow();
  });
  bindCanvasBackgroundFraming();

  // Logo layer controls
  elements.logoFileInput.addEventListener('change', async () => {
    const file = elements.logoFileInput.files?.[0];
    if (!file) return;
    try {
      await uploadSlotImage('logo', file);
    } catch (error) {
      setMessage(elements.outputMessage, `Logo 导入失败：${error.message}`, true);
      setStatus('导入失败', true);
    } finally {
      elements.logoFileInput.value = '';
    }
  });
  elements.clearLogo.addEventListener('click', () => clearSlotImage('logo'));
  elements.logoPosFooterLeft.addEventListener('click', () => {
    postprocess.logo.x = 28;
    postprocess.logo.y = 1666;
    postprocess.logo.width = 220;
    postprocess.logo.clipToBrand = false;
    syncControls();
    renderNow();
  });
  elements.logoPosBrandTop.addEventListener('click', () => {
    postprocess.logo.x = 0;
    postprocess.logo.y = 0;
    postprocess.logo.width = POSTER_LAYOUT.brandWidth;
    postprocess.logo.clipToBrand = true;
    syncControls();
    renderNow();
  });
  elements.logoClipBrand.addEventListener('change', () => {
    postprocess.logo.clipToBrand = elements.logoClipBrand.checked;
    renderNow();
  });
  elements.logoWidth.addEventListener('input', () => {
    const num = Number(elements.logoWidth.value);
    if (Number.isFinite(num) && num >= 16) {
      postprocess.logo.width = Math.min(1200, Math.round(num));
      renderNow();
    }
  });
  elements.logoX.addEventListener('input', () => {
    const num = Number(elements.logoX.value);
    if (Number.isFinite(num)) {
      postprocess.logo.x = Math.round(num);
      renderNow();
    }
  });
  elements.logoY.addEventListener('input', () => {
    const num = Number(elements.logoY.value);
    if (Number.isFinite(num)) {
      postprocess.logo.y = Math.round(num);
      renderNow();
    }
  });
  elements.logoOpacity.addEventListener('input', () => {
    postprocess.logo.opacity = Number(elements.logoOpacity.value);
    elements.logoOpacityValue.textContent = `${Math.round(postprocess.logo.opacity * 100)}%`;
    renderNow();
  });

  // Bottom-left foreground decoration layer controls
  elements.decorationFileInput.addEventListener('change', async () => {
    const file = elements.decorationFileInput.files?.[0];
    if (!file) return;
    try {
      await uploadSlotImage('decoration', file);
    } catch (error) {
      setMessage(elements.outputMessage, `前景装饰导入失败：${error.message}`, true);
      setStatus('导入失败', true);
    } finally {
      elements.decorationFileInput.value = '';
    }
  });
  elements.clearDecoration.addEventListener('click', () => clearSlotImage('decoration'));
  elements.decorationEnabled.addEventListener('change', () => {
    postprocess.decoration.enabled = elements.decorationEnabled.checked;
    syncControls();
    renderNow();
  });
  elements.decorationShadow.addEventListener('change', () => {
    postprocess.decoration.shadow = elements.decorationShadow.checked;
    renderNow();
  });
  elements.decorationScale.addEventListener('input', () => {
    const num = Number(elements.decorationScale.value);
    if (Number.isFinite(num) && num >= 0.05) {
      postprocess.decoration.scale = Math.min(6, num);
      renderNow();
    }
  });
  elements.decorationX.addEventListener('input', () => {
    const num = Number(elements.decorationX.value);
    if (Number.isFinite(num)) {
      postprocess.decoration.x = Math.round(num);
      renderNow();
    }
  });
  elements.decorationY.addEventListener('input', () => {
    const num = Number(elements.decorationY.value);
    if (Number.isFinite(num)) {
      postprocess.decoration.y = Math.round(num);
      renderNow();
    }
  });
  elements.decorationOpacity.addEventListener('input', () => {
    postprocess.decoration.opacity = Number(elements.decorationOpacity.value);
    elements.decorationOpacityValue.textContent = `${Math.round(postprocess.decoration.opacity * 100)}%`;
    renderNow();
  });

  // Top-right accent foreground decoration layer controls
  elements.decorationTrFileInput.addEventListener('change', async () => {
    const file = elements.decorationTrFileInput.files?.[0];
    if (!file) return;
    try {
      await uploadSlotImage('decorationTopRight', file);
    } catch (error) {
      setMessage(elements.outputMessage, `右上角点缀导入失败：${error.message}`, true);
      setStatus('导入失败', true);
    } finally {
      elements.decorationTrFileInput.value = '';
    }
  });
  elements.clearDecorationTr.addEventListener('click', () => clearSlotImage('decorationTopRight'));
  elements.decorationTrEnabled.addEventListener('change', () => {
    postprocess.decorationTopRight.enabled = elements.decorationTrEnabled.checked;
    syncControls();
    renderNow();
  });
  elements.decorationTrShadow.addEventListener('change', () => {
    postprocess.decorationTopRight.shadow = elements.decorationTrShadow.checked;
    renderNow();
  });
  elements.decorationTrScale.addEventListener('input', () => {
    const num = Number(elements.decorationTrScale.value);
    if (Number.isFinite(num) && num >= 0.05) {
      postprocess.decorationTopRight.scale = Math.min(6, num);
      renderNow();
    }
  });
  elements.decorationTrX.addEventListener('input', () => {
    const num = Number(elements.decorationTrX.value);
    if (Number.isFinite(num)) {
      postprocess.decorationTopRight.x = Math.round(num);
      renderNow();
    }
  });
  elements.decorationTrY.addEventListener('input', () => {
    const num = Number(elements.decorationTrY.value);
    if (Number.isFinite(num)) {
      postprocess.decorationTopRight.y = Math.round(num);
      renderNow();
    }
  });
  elements.decorationTrOpacity.addEventListener('input', () => {
    postprocess.decorationTopRight.opacity = Number(elements.decorationTrOpacity.value);
    elements.decorationTrOpacityValue.textContent = `${Math.round(postprocess.decorationTopRight.opacity * 100)}%`;
    renderNow();
  });

  // Per-mode footnote controls
  elements.footnote.addEventListener('input', () => {
    postprocess = setModeFootnoteText(postprocess, currentMode, elements.footnote.value);
    elements.footnoteStateBadge.textContent = '已手动编辑';
    elements.footnoteStateBadge.classList.add('postprocess-badge--custom');
    elements.resetFootnotePreset.disabled = false;
    renderNow();
  });
  elements.resetFootnotePreset.addEventListener('click', () => {
    postprocess = resetModeFootnoteToPreset(postprocess, currentMode);
    syncControls();
    renderNow();
  });

  elements.footnoteColor.addEventListener('input', () => {
    postprocess.footnoteStyle.color = normalizeHexColor(elements.footnoteColor.value, DEFAULT_FOOTNOTE_STYLE.color);
    elements.footnoteColorHex.value = postprocess.footnoteStyle.color;
    renderNow();
  });
  elements.footnoteColorHex.addEventListener('input', () => {
    applyHexInput(elements.footnoteColorHex.value, (hex) => {
      postprocess.footnoteStyle.color = hex;
      elements.footnoteColor.value = hex;
      renderNow();
    });
  });
  elements.footnoteColorHex.addEventListener('blur', () => {
    elements.footnoteColorHex.value = postprocess.footnoteStyle.color;
  });
  elements.footnoteColorDark.addEventListener('click', () => {
    postprocess.footnoteStyle.color = '#1f1c1c';
    postprocess.footnoteStyle.strokeEnabled = false;
    syncControls();
    renderNow();
  });
  elements.footnoteColorWhite.addEventListener('click', () => {
    postprocess.footnoteStyle.color = '#ffffff';
    postprocess.footnoteStyle.strokeEnabled = true;
    postprocess.footnoteStyle.strokeWidth = Math.max(1, postprocess.footnoteStyle.strokeWidth || DEFAULT_FOOTNOTE_STYLE.strokeWidth);
    syncControls();
    renderNow();
  });
  elements.footnoteStrokeEnabled.addEventListener('change', () => {
    postprocess.footnoteStyle.strokeEnabled = elements.footnoteStrokeEnabled.checked;
    renderNow();
  });
  elements.footnoteStrokeColor.addEventListener('input', () => {
    postprocess.footnoteStyle.strokeColor = normalizeHexColor(elements.footnoteStrokeColor.value, DEFAULT_FOOTNOTE_STYLE.strokeColor);
    elements.footnoteStrokeHex.value = postprocess.footnoteStyle.strokeColor;
    renderNow();
  });
  elements.footnoteStrokeHex.addEventListener('input', () => {
    applyHexInput(elements.footnoteStrokeHex.value, (hex) => {
      postprocess.footnoteStyle.strokeColor = hex;
      elements.footnoteStrokeColor.value = hex;
      renderNow();
    });
  });
  elements.footnoteStrokeHex.addEventListener('blur', () => {
    elements.footnoteStrokeHex.value = postprocess.footnoteStyle.strokeColor;
  });
  elements.footnoteStrokeWidth.addEventListener('input', () => {
    const num = Number(elements.footnoteStrokeWidth.value);
    if (Number.isFinite(num) && num >= 0) {
      postprocess.footnoteStyle.strokeWidth = Math.min(12, Math.round(num));
      renderNow();
    }
  });
  elements.footnoteStrokeAuto.addEventListener('click', () => {
    const imageData = sampleCurrentBackgroundImageData();
    const suggested = suggestFootnoteStrokeColor(imageData);
    postprocess.footnoteStyle.strokeEnabled = true;
    postprocess.footnoteStyle.strokeColor = suggested;
    syncControls();
    renderNow();
  });
  elements.footnoteFontSize.addEventListener('input', () => {
    const num = Number(elements.footnoteFontSize.value);
    if (Number.isFinite(num) && num >= 10) {
      postprocess.footnoteStyle.fontSize = Math.min(48, Math.round(num));
      if (postprocess.footnoteStyle.lineHeight < postprocess.footnoteStyle.fontSize) {
        postprocess.footnoteStyle.lineHeight = postprocess.footnoteStyle.fontSize;
        elements.footnoteLineHeight.value = String(postprocess.footnoteStyle.lineHeight);
      }
      renderNow();
    }
  });
  elements.footnoteLineHeight.addEventListener('input', () => {
    const num = Number(elements.footnoteLineHeight.value);
    if (Number.isFinite(num) && num >= 10) {
      postprocess.footnoteStyle.lineHeight = Math.min(80, Math.max(postprocess.footnoteStyle.fontSize, Math.round(num)));
      renderNow();
    }
  });
  elements.footnoteTracking.addEventListener('input', () => {
    const num = Number(elements.footnoteTracking.value);
    if (Number.isFinite(num)) {
      postprocess.footnoteStyle.tracking = Math.min(400, Math.max(-100, Math.round(num)));
      renderNow();
    }
  });
  elements.footnoteAlign.addEventListener('change', () => {
    postprocess.footnoteStyle.align = elements.footnoteAlign.value === 'right' ? 'right' : 'left-block';
    elements.footnoteAlignLabel.textContent = ALIGN_LABELS[postprocess.footnoteStyle.align] || ALIGN_LABELS['left-block'];
    renderNow();
  });
  elements.footnoteRightX.addEventListener('input', () => {
    const num = Number(elements.footnoteRightX.value);
    if (Number.isFinite(num) && num >= 120) {
      postprocess.footnoteStyle.rightX = Math.min(1200, Math.round(num));
      renderNow();
    }
  });
  elements.footnoteBottomY.addEventListener('input', () => {
    const num = Number(elements.footnoteBottomY.value);
    if (Number.isFinite(num) && num >= 60) {
      postprocess.footnoteStyle.bottomY = Math.min(1800, Math.round(num));
      renderNow();
    }
  });
  elements.footnotePsFont.addEventListener('change', () => {
    postprocess.footnoteStyle.psFontName = elements.footnotePsFont.value === 'MicrosoftYaHei'
      ? 'MicrosoftYaHei'
      : 'NotoSansSC-Bold';
    postprocess.footnoteStyle.fontFamily = postprocess.footnoteStyle.psFontName === 'MicrosoftYaHei'
      ? '"Microsoft YaHei", "Noto Sans SC", sans-serif'
      : DEFAULT_FOOTNOTE_STYLE.fontFamily;
    elements.footnotePsFontLabel.textContent = postprocess.footnoteStyle.psFontName;
    renderNow();
  });

  elements.toggleSafeZones.addEventListener('change', () => {
    showSafeZones = elements.toggleSafeZones.checked;
    renderNow(false);
  });

  elements.collisionPanel.addEventListener('toggle', () => {
    if (elements.collisionPanel.open) {
      void renderCollisionPreviews().catch(() => {});
    }
  });
  elements.refreshCollisionPreviews.addEventListener('click', () => {
    void renderCollisionPreviews({forceReload: true}).catch(() => {});
  });

  elements.downloadPsd.addEventListener('click', () => { void exportLayeredPsd(); });
  elements.downloadPng.addEventListener('click', () => { void exportCompositePng(); });
  elements.downloadBatchPng.addEventListener('click', () => { openBatchExportDialog(); });
  elements.confirmBatchExport.addEventListener('click', () => { void executeBatchZipExport(); });
  elements.cancelBatchExport.addEventListener('click', () => {
    if (elements.batchDialog.open) elements.batchDialog.close();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      void flushPending().catch((error) => setMessage(elements.outputMessage, error.message, true));
    }
  });
  document.querySelectorAll('[data-project-link]').forEach((link) => {
    link.addEventListener('click', async (event) => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      try {
        if (switchingMode) return;
        await flushPending();
        window.location.href = link.href;
      } catch (error) {
        setMessage(elements.outputMessage, error.message, true);
      }
    });
  });
  window.addEventListener('beforeunload', (event) => {
    if (dirty || savingPromise || uploadingAsset) {
      void flushPending().catch(() => {});
      event.preventDefault();
      event.returnValue = '';
    }
  });
}

async function init() {
  try {
    const projectId = new URLSearchParams(window.location.search).get('project')?.trim() || recentProjectId();
    updateProjectLinks(projectId);
    bindControls();
    media.trendIcons = await loadTrendIcons();

    const savedPostprocess = await loadPosterPostprocess();
    postprocess = normalizePosterPostprocess(savedPostprocess ?? {});
    const missingPackSlots = await restorePostprocessImages();
    const initialMode = readLastMode();
    const [missingVisuals] = await Promise.all([
      loadRankingForMode(initialMode),
      preloadSavedModesCache(),
    ]);
    persistenceReady = true;

    syncControls();
    refreshColorSuggestions();
    renderNow(false);
    elements.workspace.hidden = false;
    elements.loadError.hidden = true;

    const warnings = [];
    if (missingPackSlots.length) warnings.push(`共享素材有 ${missingPackSlots.length} 个本地缓存图片缺失，请重新选择。`);
    if (missingVisuals.length) warnings.push(`当前榜单有 ${missingVisuals.length} 个条目的本地缓存视觉图缺失。`);
    setMessage(elements.rankingMessage, warnings.join(' '), warnings.length > 0);
    setStatus('本地编辑');
  } catch (error) {
    elements.workspace.hidden = true;
    elements.loadError.hidden = false;
    elements.loadError.textContent = `无法读取海报后处理工作台：${error.message}`;
    setStatus('载入失败');
  }
}

void init();
