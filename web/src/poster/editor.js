import {recentProjectId, updateProjectLinks} from '../project-context.js';
import {
  POSTER_DEFAULTS,
  POSTER_MODES,
  createExportSnapshot,
  cropTransform,
  normalizePosterWorkspace,
  materializePosterProject,
  serializePosterWorkspace,
  normalizePosterVisual,
  posterDisplayRows,
  posterExportDivergence,
  posterVisualMatchesItem,
  serializePosterProject,
} from './model.js';
import {buildZip} from './zip.js';
import {mountPosterCrop} from './crop.js';
import {loadTrendIcons} from './assets.js';
import {POSTER_LAYOUT, renderPoster, rowAtCanvasPoint} from './renderer.js';
import {createTmdbPicker} from './tmdb-picker.js';
import {
  cachePosterImage,
  createPosterWorkspaceStore,
  loadPosterVisuals,
  loadPosterWorkspace,
  posterAssetUrl,
  posterWorkspaceRevision,
  savePosterVisual,
  savePosterWorkspace,
  syncPosterWorkspaceRevision,
} from './persistence.js';

const LAST_MODE_KEY = 'bangumi-easy-vote:poster-mode';
const DUAL_SECTION_MODES = new Set(['controversy', 'midseason-change', 'bgm-deviation']);
const SAMPLE_PATHS = {
  red: 'samples/sample.json',
  black: 'samples/sample-black.json',
  controversy: 'samples/sample-controversy.json',
  favorite: 'samples/sample-favorite.json',
  'midseason-change': 'samples/sample-midseason-change.json',
  'bgm-deviation': 'samples/sample-bgm-deviation.json',
};
const STYLE_ROLES = [
  ['headerTitle', 'headerTitle', '主标题'],
  ['headerSubtitle', 'headerSubtitle', '英文副标题'],
  ['anime', 'anime', '动画标题'],
  ['rank', 'rank', '排名数字'],
  ['label', 'label', '栏目标记'],
  ['metric', 'metric', '主数值（均分 / SD / 喜爱分）'],
  ['trendDelta', 'trendDelta', '差值'],
  ['aux', 'aux', '底部小字'],
];
const THRESHOLD_CONFIG = Object.freeze({
  red: {
    downKey: 'scoreBgmDown',
    upKey: 'scoreBgmUp',
    downLabel: '↓ BGM 差值阈值',
    upLabel: '↑ BGM 差值阈值',
    help: 'Δ = 社内均分 − BGM。低于 ↓ 阈值为下降箭头；达到 ↑ 阈值为上升箭头。',
  },
  black: {
    downKey: 'scoreBgmDown',
    upKey: 'scoreBgmUp',
    downLabel: '↓ BGM 差值阈值',
    upLabel: '↑ BGM 差值阈值',
    help: 'Δ = 社内均分 − BGM。红榜、黑榜和 BGM 偏差榜共用这一组阈值。',
  },
  'bgm-deviation': {
    downKey: 'scoreBgmDown',
    upKey: 'scoreBgmUp',
    downLabel: '↓ BGM 差值阈值',
    upLabel: '↑ BGM 差值阈值',
    help: 'Δ = 社内均分 − BGM。红榜、黑榜和 BGM 偏差榜共用这一组阈值。',
  },
  favorite: {
    downKey: 'favoriteDown',
    upKey: 'favoriteUp',
    downLabel: '↓ 排名差阈值',
    upLabel: '↑ 排名差阈值',
    help: '排名差 = 社内评分排名 − 喜爱排名。',
  },
  controversy: {
    downKey: 'controversyDown',
    upKey: 'controversyUp',
    downLabel: '↓ SD 差值阈值',
    upLabel: '↑ SD 差值阈值',
    help: 'ΔSD = 社内标准差 − BGM 标准差；上下两个分区使用同一组阈值。',
  },
  'midseason-change': {
    downKey: 'midseasonDown',
    upKey: 'midseasonUp',
    downLabel: '↓ 中期变化阈值',
    upLabel: '↑ 中期变化阈值',
    help: 'Δ = 完结均分 − 中期均分。默认 0 / 0 时，正数 ↑、负数 ↓、不变 →。',
  },
});

const elements = {
  canvas: document.querySelector('#poster-canvas'),
  cropImage: document.querySelector('#poster-crop-image'),
  cropDialog: document.querySelector('#poster-crop-dialog'),
  cropItemTitle: document.querySelector('#crop-item-title'),
  cropZoom: document.querySelector('#crop-zoom'),
  dataMessage: document.querySelector('#poster-data-message'),
  downloadArchive: document.querySelector('#download-poster-archive'),
  downloadPoster: document.querySelector('#download-poster'),
  downloadProject: document.querySelector('#download-poster-project'),
  entryCount: document.querySelector('#poster-entry-count'),
  entryList: document.querySelector('#poster-entry-list'),
  exportStatus: document.querySelector('#poster-export-status'),
  exportStatusDetail: document.querySelector('#poster-export-status-detail'),
  exportStatusTitle: document.querySelector('#poster-export-status-title'),
  headerLineGap: document.querySelector('#header-line-gap'),
  loadError: document.querySelector('#load-error'),
  minusYOffset: document.querySelector('#minus-y-offset'),
  modeButtons: [...document.querySelectorAll('[data-poster-mode]')],
  outputMessage: document.querySelector('#poster-output-message'),
  projectFile: document.querySelector('#poster-project-file'),
  resetCrop: document.querySelector('#reset-crop'),
  saveStatus: document.querySelector('#save-status'),
  sourceProjectName: document.querySelector('#source-project-name'),
  styleList: document.querySelector('#poster-style-list'),
  subtitle: document.querySelector('#poster-subtitle'),
  thresholdDown: document.querySelector('#threshold-down'),
  thresholdDownLabel: document.querySelector('#threshold-down-label'),
  thresholdHelp: document.querySelector('#threshold-help'),
  thresholdUp: document.querySelector('#threshold-up'),
  thresholdUpLabel: document.querySelector('#threshold-up-label'),
  title: document.querySelector('#poster-title'),
  visualClose: document.querySelector('#poster-visual-close'),
  visualDialog: document.querySelector('#poster-visual-dialog'),
  visualEmpty: document.querySelector('#poster-visual-empty'),
  visualGrid: document.querySelector('#poster-visual-grid'),
  visualTitle: document.querySelector('#poster-visual-title'),
  workspace: document.querySelector('#poster-workspace'),
};

const resources = {
  images: new Map(),
  trendIcons: {},
};

let project = normalizePosterWorkspace();
let visualPlans = [];
let selectedItemId = '';
let cropItemId = '';
let visualItemId = '';
let cropSession = null;
let statusTimer = null;
let tmdbPicker = null;
let stateSaveTimer = null;
let visualSaveTimer = null;
let stateDirty = false;
let stateSaving = null;
let visualSaving = null;
const dirtyVisuals = new Map();
let selectingVisual = false;
let persistenceReady = false;
let switchingMode = false;
let exporting = false;
let exportingPromise = null;
let projectEditVersion = 0;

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
    // Local mode preference is optional; mode state itself still lives on disk.
  }
}

function loadSourceProjectContext() {
  const projectId = new URLSearchParams(window.location.search).get('project')?.trim() || recentProjectId();
  updateProjectLinks(projectId);
  elements.sourceProjectName.textContent = '六种榜单独立保存，所有榜单共用视觉方案库。';
}

function clearImageResources() {
  resources.images.clear();
}

function displayRows() {
  return posterDisplayRows(project.items, project.mode).slice(0, 10);
}

function syncThresholdControls() {
  const config = THRESHOLD_CONFIG[project.mode] || THRESHOLD_CONFIG.red;
  elements.thresholdDownLabel.textContent = config.downLabel;
  elements.thresholdUpLabel.textContent = config.upLabel;
  elements.thresholdHelp.textContent = config.help;
  elements.thresholdDown.value = String(project.thresholds[config.downKey]);
  elements.thresholdUp.value = String(project.thresholds[config.upKey]);
}

function formatExportTime(iso) {
  if (!iso) return '未知时间';
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return iso;
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function syncExportStatus() {
  if (!elements.exportStatus) return;
  const divergence = posterExportDivergence(project);
  const config = THRESHOLD_CONFIG[project.mode] || THRESHOLD_CONFIG.red;
  elements.exportStatus.classList.remove('poster-export-status--synced', 'poster-export-status--diverged');
  if (!divergence.hasSnapshot) {
    elements.exportStatus.dataset.exportState = 'none';
    elements.exportStatusTitle.textContent = '尚未导出 PNG';
    elements.exportStatusDetail.textContent = '导出 PNG 时会自动保存当前榜单并记录导出快照。';
    return;
  }
  const snap = divergence.snapshot;
  const downVal = snap.thresholds[config.downKey];
  const upVal = snap.thresholds[config.upKey];
  const timeText = formatExportTime(snap.exportedAt);
  if (divergence.diverged) {
    elements.exportStatus.dataset.exportState = 'diverged';
    elements.exportStatus.classList.add('poster-export-status--diverged');
    elements.exportStatusTitle.textContent = '已偏离上次导出';
    elements.exportStatusDetail.textContent = `已改动：${divergence.reasons.join('、')}；上次导出 ${timeText}（${snap.title}，阈值 ${downVal} / ${upVal}），请重新导出 PNG 同步。`;
  } else {
    elements.exportStatus.dataset.exportState = 'synced';
    elements.exportStatus.classList.add('poster-export-status--synced');
    elements.exportStatusTitle.textContent = '导出快照已同步';
    elements.exportStatusDetail.textContent = `上次导出：${timeText} · ${snap.title}（阈值 ${downVal} / ${upVal}）`;
  }
}

function syncProjectControls() {
  for (const button of elements.modeButtons) {
    const active = button.dataset.posterMode === project.mode;
    button.setAttribute('aria-pressed', String(active));
    button.classList.toggle('bgm-button--primary', active);
    button.classList.toggle('bgm-button--secondary', !active);
  }
  elements.title.value = project.title;
  elements.subtitle.value = project.subtitle;
  elements.headerLineGap.value = String(project.style.headerLineGap);
  elements.minusYOffset.value = String(project.style.deltaMinusYOffset);
  elements.entryCount.textContent = `${project.items.length} 项`;
  syncThresholdControls();
  syncExportStatus();
}

function serializableProjectObject() {
  return serializePosterWorkspace(project);
}

async function persistProjectState({
  silent = true,
  snapshotOverride = null,
  onCommitted = null,
  onlyIfDirty = false,
} = {}) {
  if (!persistenceReady) return;
  if (!snapshotOverride && exportingPromise) {
    await exportingPromise.catch(() => {});
    if (onlyIfDirty && !stateDirty) return;
  }
  const previous = stateSaving;
  const transaction = (async () => {
    if (previous) {
      await previous.catch(() => {});
    }
    if (onlyIfDirty && !stateDirty) return;
    const startEditVersion = projectEditVersion;
    const wasDirty = stateDirty;
    stateDirty = true;
    const snapshot = snapshotOverride || serializableProjectObject();
    try {
      await savePosterWorkspace(snapshot.mode, snapshot);
      if (onCommitted) onCommitted();
      if (projectEditVersion === startEditVersion
          && JSON.stringify(snapshot) === JSON.stringify(serializableProjectObject())) {
        stateDirty = false;
      }
      if (!silent) setStatus('已保存到本地', true);
    } catch (error) {
      if (snapshotOverride && projectEditVersion === startEditVersion) stateDirty = wasDirty;
      if (!silent) setMessage(elements.outputMessage, `本地海报保存失败：${error.message}`, true);
      throw error;
    }
  })();
  stateSaving = transaction;
  try {
    await transaction;
  } finally {
    if (stateSaving === transaction) stateSaving = null;
  }
}

function persistVisualPlans() {
  if (visualSaving) return visualSaving;
  if (!dirtyVisuals.size) return Promise.resolve();
  const save = async () => {
    while (dirtyVisuals.size) {
      const [id,visual] = dirtyVisuals.entries().next().value;
      const snapshot = JSON.stringify(visual);
      await savePosterVisual(JSON.parse(snapshot));
      if (JSON.stringify(dirtyVisuals.get(id)) === snapshot) dirtyVisuals.delete(id);
    }
  };
  visualSaving = save().finally(()=>{visualSaving = null;});
  return visualSaving;
}

function scheduleProjectSave(delay = 180) {
  if (!persistenceReady) return;
  projectEditVersion += 1;
  stateDirty = true;
  if (stateSaveTimer) window.clearTimeout(stateSaveTimer);
  stateSaveTimer = window.setTimeout(() => {
    stateSaveTimer = null;
    persistProjectState({onlyIfDirty: true}).catch(error=>setMessage(elements.outputMessage,`本地海报保存失败：${error.message}`,true));
  }, delay);
}

function scheduleVisualSave(visual,delay = 180) {
  dirtyVisuals.set(visual.visualId,visual);
  if (visualSaveTimer) window.clearTimeout(visualSaveTimer);
  visualSaveTimer = window.setTimeout(()=>{
    visualSaveTimer = null;
    persistVisualPlans().catch(error=>setMessage(elements.outputMessage,`视觉方案保存失败：${error.message}`,true));
  },delay);
}

async function flushPending(allowSelection = false) {
  if (!persistenceReady) return;
  if (selectingVisual && !allowSelection) throw new Error('图片正在保存，请完成后再切换页面。');
  if (exportingPromise) await exportingPromise.catch(() => {});
  if (visualSaveTimer !== null) window.clearTimeout(visualSaveTimer);
  if (stateSaveTimer !== null) window.clearTimeout(stateSaveTimer);
  visualSaveTimer = stateSaveTimer = null;
  await persistVisualPlans();
  if (stateSaving) await stateSaving;
  if (stateDirty) await persistProjectState({onlyIfDirty: true});
}

function renderNow(save = true) {
  renderPoster(elements.canvas, materializePosterProject(project,visualPlans), resources);
  elements.entryCount.textContent = `${project.items.length} 项`;
  syncExportStatus();
  if (save) scheduleProjectSave();
}

function inputField(labelText, value, onInput, options = {}) {
  const label = document.createElement('label');
  label.className = 'field';
  const caption = document.createElement('span');
  caption.className = 'field__label';
  caption.textContent = labelText;
  const wrapper = document.createElement('span');
  wrapper.className = 'bgm-input__wrapper bgm-input__wrapper--rounded';
  const input = document.createElement('input');
  input.className = 'bgm-input';
  input.type = options.type || 'text';
  input.value = value ?? '';
  if (options.step !== undefined) input.step = String(options.step);
  if (options.min !== undefined) input.min = String(options.min);
  if (options.max !== undefined) input.max = String(options.max);
  if (options.placeholder) input.placeholder = options.placeholder;
  input.addEventListener('input', () => onInput(input.value, input));
  wrapper.append(input);
  label.append(caption, wrapper);
  return {label, input};
}

function selectItem(itemId, {scroll = false} = {}) {
  selectedItemId = itemId;
  elements.entryList.querySelectorAll('.poster-entry-card').forEach((card) => {
    card.classList.toggle('poster-entry-card--selected', card.dataset.itemId === itemId);
  });
  if (scroll) {
    elements.entryList.querySelector(`[data-item-id="${CSS.escape(itemId)}"]`)?.scrollIntoView({block: 'center', behavior: 'smooth'});
  }
}

async function decodeImageUrl(url) {
  const image = new Image();
  image.src = url;
  if (image.decode) await image.decode();
  else await new Promise((resolve, reject) => {
    image.onload = resolve;
    image.onerror = () => reject(new Error('浏览器无法解码该图片'));
  });
  return image;
}

function visualById(visualId) {
  return visualPlans.find((visual) => visual.visualId === visualId) || null;
}

function matchingVisuals(item) {
  return visualPlans.filter((visual) => posterVisualMatchesItem(visual, item));
}

function activeVisual(item) {
  return item?.visualId ? visualById(item.visualId) : null;
}

function uniqueVisualLabel(item, requested) {
  const base = String(requested || '视觉方案').trim() || '视觉方案';
  const used = new Set(matchingVisuals(item).map((visual) => visual.label));
  if (!used.has(base)) return base;
  let suffix = 2;
  while (used.has(`${base} (${suffix})`)) suffix += 1;
  return `${base} (${suffix})`;
}

async function decodeCachedAsset(asset) {
  const url = posterAssetUrl(asset);
  if (!url) throw new Error('本地图片引用无效。');
  return decodeImageUrl(url);
}

function publishImage(item,image) {
  if (cropItemId === item.id && elements.cropDialog.open) elements.cropDialog.close();
  resources.images.set(item.id,image);
  selectedItemId = item.id;
}

async function restoreProjectImages() {
  const missing = [];
  for (const item of project.items) {
    if (!item.visualId) continue;
    try {
      const visual = activeVisual(item);
      if (!visual) throw new Error('视觉方案不存在');
      publishImage(item,await decodeCachedAsset(visual.asset));
    } catch {
      missing.push(item);
    }
  }
  return missing;
}

async function withVisualSelection(item,operation) {
  if (switchingMode || selectingVisual || exporting) throw new Error('正在切换榜单、导出或保存图片，请完成后再操作。');
  selectingVisual = true;
  elements.workspace.inert = true;
  try {
    await flushPending(true);
    if (!project.items.includes(item)) throw new Error('原榜单条目已切换。');
    return await operation();
  } finally {
    selectingVisual = false;
    elements.workspace.inert = false;
  }
}

async function commitVisualSelection(item,visual,image) {
  const snapshot = serializableProjectObject();
  const target = snapshot.items[project.items.indexOf(item)];
  if (!target) throw new Error('原榜单条目已切换。');
  target.visualId = visual.visualId;
  if (visual.providerIds?.tmdb) target.providerIds = {...visual.providerIds};
  await savePosterWorkspace(snapshot.mode,snapshot);
  item.visualId = target.visualId;
  item.providerIds = target.providerIds;
  publishImage(item,image);
}

async function attachImage(item,file,{source='local',label=''}={}) {
  if (!file.type.startsWith('image/')) throw new Error('请选择图片文件');
  return withVisualSelection(item,async()=>{
    const asset = await cachePosterImage(file,source);
    const image = await decodeCachedAsset(asset);
    const visual = normalizePosterVisual({
      animeTitle:item.title,providerIds:item.providerIds,
      label:uniqueVisualLabel(item,label || file.name || asset.fileName),asset,
    });
    await savePosterVisual(visual);
    visualPlans.push(visual);
    await commitVisualSelection(item,visual,image);
    return visual;
  });
}

async function useVisualPlan(item,visual) {
  if (!visual?.asset) throw new Error('这个视觉方案没有可用的本地图片。');
  await withVisualSelection(item,async()=>{
    const image = await decodeCachedAsset(visual.asset);
    await commitVisualSelection(item,visual,image);
  });
  renderEntryList();
  renderNow(false);
}

async function drawVisualPlanPreview(canvas, visual) {
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!visual?.asset) return;
  try {
    const image = await decodeImageUrl(posterAssetUrl(visual.asset));
    const source = cropTransform(
      image.naturalWidth || image.width,
      image.naturalHeight || image.height,
      canvas.width,
      canvas.height,
      visual.crop,
    );
    ctx.filter = `brightness(${Math.round((visual.brightness || 0.78) * 100)}%)`;
    ctx.drawImage(image, source.sx, source.sy, source.sw, source.sh, 0, 0, canvas.width, canvas.height);
    ctx.filter = 'none';
  } catch {
    ctx.filter = 'none';
    ctx.fillStyle = '#ddd';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#666';
    ctx.font = '24px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('本地图片缺失', canvas.width / 2, canvas.height / 2 + 8);
  }
}

function currentVisualItem() {
  return project.items.find((item) => item.id === visualItemId) || null;
}

function renderVisualLibrary() {
  elements.visualGrid.replaceChildren();
  const item = currentVisualItem();
  if (!item) return;
  const matches = matchingVisuals(item);
  elements.visualTitle.textContent = `${item.title} · ${matches.length} 个可复用方案`;
  elements.visualEmpty.hidden = matches.length > 0;

  for (const visual of matches) {
    const card = document.createElement('article');
    card.className = 'poster-visual-item';
    if (visual.visualId === item.visualId) card.classList.add('poster-visual-item--active');

    const frame = document.createElement('div');
    frame.className = 'poster-visual-preview-frame';
    const canvas = document.createElement('canvas');
    canvas.className = 'poster-visual-preview';
    canvas.width = 699;
    canvas.height = 136;
    frame.append(canvas);
    drawVisualPlanPreview(canvas, visual);

    const meta = document.createElement('div');
    meta.className = 'poster-visual-meta';
    const name = document.createElement('strong');
    name.textContent = visual.label;
    const source = document.createElement('small');
    const sourceLabel = visual.asset?.source === 'tmdb' ? 'TMDB' : '本地';
    source.textContent = `${sourceLabel} · ${visual.asset?.fileName || visual.asset?.assetId || '未知文件'}`;
    meta.append(name, source);

    const actions = document.createElement('div');
    actions.className = 'poster-visual-actions';
    const use = document.createElement('button');
    use.type = 'button';
    use.className = 'bgm-button bgm-button--primary';
    use.textContent = visual.visualId === item.visualId ? '当前使用' : '使用此方案';
    use.disabled = visual.visualId === item.visualId;
    use.addEventListener('click', async () => {
      try {
        setStatus('正在切换视觉方案');
        await useVisualPlan(item, visual);
        elements.visualDialog.close();
        setStatus('视觉方案已切换', true);
      } catch (error) {
        setMessage(elements.dataMessage, `视觉方案读取失败：${error.message}`, true);
        setStatus('视觉方案读取失败', true);
      }
    });

    const renameWrap = document.createElement('span');
    renameWrap.className = 'bgm-input__wrapper bgm-input__wrapper--rounded poster-visual-rename';
    const rename = document.createElement('input');
    rename.className = 'bgm-input';
    rename.value = visual.label;
    rename.placeholder = '视觉方案名称';
    renameWrap.append(rename);
    const saveName = document.createElement('button');
    saveName.type = 'button';
    saveName.className = 'bgm-button bgm-button--secondary';
    saveName.textContent = '改名';
    saveName.addEventListener('click', async () => {
      const next = rename.value.trim();
      if (!next || next === visual.label) return;
      if (selectingVisual) return;
      visual.label = next;
      dirtyVisuals.set(visual.visualId,visual);
      try {
        await persistVisualPlans();
        renderVisualLibrary();
        renderEntryList();
        setStatus('方案名称已保存', true);
      } catch (error) {
        setMessage(elements.dataMessage, `方案名称保存失败：${error.message}`, true);
      }
    });
    actions.append(use, renameWrap, saveName);
    card.append(frame, meta, actions);
    elements.visualGrid.append(card);
  }
}

function openVisualLibrary(item) {
  visualItemId = item.id;
  selectedItemId = item.id;
  renderVisualLibrary();
  elements.visualDialog.showModal();
  selectItem(item.id);
}

function imageStatusText(item) {
  const visual = activeVisual(item);
  if (visual?.asset) {
    const source = visual.asset.source === 'tmdb' ? 'TMDB' : '本地';
    if (!resources.images.has(item.id)) return `图片缺失：${visual.label}`;
    return `方案：${visual.label} · ${source} · ${visual.asset.fileName || visual.asset.assetId}`;
  }
  return '未导入图片';
}

function imageInputFor(item) {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.png,.jpg,.jpeg,.webp,.gif,.avif';
  input.className = 'poster-hidden-file';
  input.id = `poster-image-${item.id}`;
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    if (!file) return;
    try {
      setStatus('正在缓存图片');
      await attachImage(item, file, {source: 'local', label:file.name});
      setMessage(elements.dataMessage, '');
      renderEntryList();
      renderNow(false);
      setStatus('图片与视觉方案已缓存', true);
    } catch (error) {
      setMessage(elements.dataMessage, `图片读取或缓存失败：${error.message}`, true);
      setStatus('图片缓存失败', true);
    } finally {
      input.value = '';
    }
  });
  return input;
}

function appendSectionHeading(section) {
  const labels = {
    controversial: 'MOST CONTROVERSIAL · 社内标准差最高 5 部',
    consistent: 'MOST CONSISTENT · 社内标准差最低 5 部',
    improved: 'MOST IMPROVED · 中期→完结涨幅最高 5 部',
    declined: 'MOST DECLINED · 中期→完结跌幅最大 5 部',
    above: 'MOST ABOVE BANGUMI · 相对 BGM 偏高最多 5 部',
    below: 'MOST BELOW BANGUMI · 相对 BGM 偏低最多 5 部',
  };
  const heading = document.createElement('p');
  heading.className = 'poster-section-note';
  heading.textContent = labels[section] || section;
  elements.entryList.append(heading);
}

function renderEntryList() {
  elements.entryList.replaceChildren();
  const rows = displayRows();
  if (!rows.length) {
    const empty = document.createElement('p');
    empty.className = 'poster-section-note';
    empty.textContent = '当前没有榜单条目。请载入内置榜单或一个整理后的 JSON。';
    elements.entryList.append(empty);
    return;
  }

  let previousSection = '';
  rows.forEach((rowInfo) => {
    const {item, displayRank, section} = rowInfo;
    if (DUAL_SECTION_MODES.has(project.mode) && section !== previousSection) {
      appendSectionHeading(section);
      previousSection = section;
    }

    const card = document.createElement('article');
    card.className = 'poster-entry-card';
    card.dataset.itemId = item.id;
    if (item.id === selectedItemId) card.classList.add('poster-entry-card--selected');
    card.addEventListener('click', (event) => {
      if (!event.target.closest('input, button, label')) selectItem(item.id);
    });

    const rank = document.createElement('span');
    rank.className = 'poster-entry-rank';
    rank.textContent = String(displayRank);

    const body = document.createElement('div');
    body.className = 'poster-entry-body';

    const title = inputField('标题', item.title, (value) => {
      item.title = value;
      renderNow();
    });

    const manual = document.createElement('div');
    manual.className = 'poster-manual-lines';
    const lines = item.titleLines?.slice(0, 2) ?? [];
    let line2;
    const line1 = inputField('人工第 1 行', lines[0] ?? '', () => updateManualLines(item, line1.input.value, line2.input.value), {placeholder: '留空则自动换行'});
    line2 = inputField('人工第 2 行', lines[1] ?? '', () => updateManualLines(item, line1.input.value, line2.input.value), {placeholder: '可留空'});
    manual.append(line1.label, line2.label);

    const numeric = document.createElement('div');
    numeric.className = 'poster-entry-inline';

    if (project.mode === 'favorite') {
      const favoritePoints = inputField('喜爱分', item.favoritePoints, (value) => {
        item.favoritePoints = Math.max(0, Number(value) || 0);
        renderNow();
      }, {type: 'number', step: 1, min: 0});
      favoritePoints.input.addEventListener('change', renderEntryList);
      const top5Count = inputField('TOP5 人数', item.top5Count, (value) => {
        item.top5Count = Math.max(0, Math.round(Number(value) || 0));
        renderNow();
      }, {type: 'number', step: 1, min: 0});
      top5Count.input.addEventListener('change', renderEntryList);
      const scoreRank = inputField('社内评分排名', item.scoreRank ?? '', (value) => {
        const number = Math.round(Number(value) || 0);
        item.scoreRank = value === '' || number <= 0 ? null : number;
        renderNow();
      }, {type: 'number', step: 1, min: 1});
      numeric.append(favoritePoints.label, top5Count.label, scoreRank.label);
    } else if (project.mode === 'midseason-change') {
      const score = inputField('完结均分', item.score, (value) => {
        item.score = Number(value) || 0;
        renderNow();
      }, {type: 'number', step: 0.01});
      score.input.addEventListener('change', renderEntryList);
      const midseasonScore = inputField('中期均分', item.midseasonScore ?? '', (value) => {
        item.midseasonScore = value === '' ? null : Number(value);
        renderNow();
      }, {type: 'number', step: 0.0001});
      midseasonScore.input.addEventListener('change', renderEntryList);
      const midseasonVoters = inputField('中期评分人数', item.midseasonVoters ?? '', (value) => {
        const number = Math.round(Number(value) || 0);
        item.midseasonVoters = value === '' || number <= 0 ? null : number;
        renderNow();
      }, {type: 'number', step: 1, min: 1});
      midseasonVoters.input.addEventListener('change', renderEntryList);
      numeric.append(score.label, midseasonScore.label, midseasonVoters.label);
    } else {
      const score = inputField('社内均分', item.score, (value) => {
        item.score = Number(value) || 0;
        renderNow();
      }, {type: 'number', step: 0.01});
      score.input.addEventListener('change', renderEntryList);
      const voters = inputField('投票数', item.voters, (value) => {
        item.voters = Math.max(0, Math.round(Number(value) || 0));
        renderNow();
      }, {type: 'number', step: 1, min: 0});
      voters.input.addEventListener('change', renderEntryList);

      if (project.mode === 'controversy') {
        const stdDev = inputField('社内 SD', item.stdDev, (value) => {
          item.stdDev = Math.max(0, Number(value) || 0);
          renderNow();
        }, {type: 'number', step: 0.001, min: 0});
        stdDev.input.addEventListener('change', renderEntryList);
        const bgmStdDev = inputField('BGM SD', item.bgmStdDev ?? '', (value) => {
          item.bgmStdDev = value === '' ? null : Math.max(0, Number(value) || 0);
          renderNow();
        }, {type: 'number', step: 0.001, min: 0});
        numeric.append(score.label, voters.label, stdDev.label, bgmStdDev.label);
      } else {
        const bgm = inputField('BGM 分数', item.bgmScore ?? '', (value) => {
          item.bgmScore = value === '' ? null : Number(value);
          renderNow();
        }, {type: 'number', step: 0.0001});
        if (project.mode === 'bgm-deviation') bgm.input.addEventListener('change', renderEntryList);
        numeric.append(score.label, voters.label, bgm.label);
      }
    }

    const imageRow = document.createElement('div');
    imageRow.className = 'poster-entry-image-row';
    const existingVisuals = matchingVisuals(item);
    const visualButton = document.createElement('button');
    visualButton.className = 'bgm-button bgm-button--secondary';
    visualButton.type = 'button';
    visualButton.textContent = `已有视觉方案 (${existingVisuals.length})`;
    visualButton.addEventListener('click', () => openVisualLibrary(item));
    const tmdbButton = document.createElement('button');
    tmdbButton.className = 'bgm-button bgm-button--secondary';
    tmdbButton.type = 'button';
    tmdbButton.textContent = item.providerIds?.tmdb ? 'TMDB 选图' : '从 TMDB 获取';
    tmdbButton.addEventListener('click', () => tmdbPicker?.open(item));
    const fileLabel = document.createElement('label');
    fileLabel.className = 'bgm-button bgm-button--secondary bgm-button--color-blue poster-file-button';
    fileLabel.textContent = resources.images.has(item.id) ? '新增视觉图' : '导入视觉图';
    const cropButton = document.createElement('button');
    cropButton.className = 'bgm-button bgm-button--secondary';
    cropButton.type = 'button';
    cropButton.textContent = '调整裁切';
    cropButton.disabled = !resources.images.has(item.id);
    cropButton.addEventListener('click', () => openCrop(item));
    const imageName = document.createElement('span');
    imageName.className = 'poster-entry-image-name';
    imageName.textContent = imageStatusText(item);
    const imageInput = imageInputFor(item);
    fileLabel.htmlFor = imageInput.id;
    imageRow.append(visualButton, tmdbButton, fileLabel, imageInput, cropButton, imageName);

    body.append(title.label, manual, numeric, imageRow);
    card.append(rank, body);
    elements.entryList.append(card);
  });
}

function updateManualLines(item, first, second) {
  item.titleLines = [first.trim(), second.trim()].filter(Boolean).slice(0, 2);
  renderNow();
}

function renderStyleList() {
  elements.styleList.replaceChildren();
  STYLE_ROLES.forEach(([familyKey, sizeKey, labelText]) => {
    const row = document.createElement('div');
    row.className = 'poster-style-row';
    const role = document.createElement('div');
    role.className = 'poster-style-role';
    role.textContent = labelText;

    const picker = document.createElement('div');
    picker.className = 'poster-font-picker';
    const family = inputField('字体', project.style.fontFamilies[familyKey], (value) => {
      project.style.fontFamilies[familyKey] = value.trim() || POSTER_DEFAULTS.style.fontFamilies[familyKey];
      renderNow();
    });
    const localName = document.createElement('span');
    localName.className = 'poster-local-font-name';
    const stored = project.style.fontSources?.[familyKey];
    localName.textContent = stored?.filename ? `上次使用：${stored.filename}；重新打开后需再次载入字体文件。` : '';
    const fontFile = document.createElement('input');
    fontFile.className = 'poster-font-file';
    fontFile.type = 'file';
    fontFile.accept = '.ttf,.otf,.ttc,.woff,.woff2,font/*';
    fontFile.addEventListener('change', async () => {
      const file = fontFile.files?.[0];
      if (!file) return;
      try {
        await loadLocalFont(familyKey, file);
        family.input.value = project.style.fontFamilies[familyKey];
        localName.textContent = `已载入：${file.name}`;
        setMessage(elements.outputMessage, '');
        renderNow();
      } catch (error) {
        setMessage(elements.outputMessage, `字体载入失败：${error.message}`, true);
      } finally {
        fontFile.value = '';
      }
    });
    picker.append(family.label, fontFile, localName);

    const size = inputField('字号', project.style.fontSizes[sizeKey], (value) => {
      const number = Number(value);
      if (Number.isFinite(number) && number > 0) project.style.fontSizes[sizeKey] = number;
      renderNow();
    }, {type: 'number', min: 8, max: 120, step: 1});

    row.append(role, picker, size.label);
    elements.styleList.append(row);
  });
}

async function loadLocalFont(role, file) {
  if (typeof FontFace !== 'function' || !document.fonts) throw new Error('当前浏览器不支持本地字体载入');
  const safeRole = role.replace(/[^a-z0-9]/gi, '');
  const family = `PosterLocal_${safeRole}_${Date.now().toString(36)}`;
  const data = await file.arrayBuffer();
  const face = new FontFace(family, data);
  await face.load();
  document.fonts.add(face);
  const fallback = role === 'headerSubtitle' || ['rank', 'label', 'metric', 'trendDelta'].includes(role)
    ? '"Century Gothic", sans-serif'
    : '"Noto Sans SC", "Microsoft YaHei UI", sans-serif';
  project.style.fontFamilies[role] = `"${family}", ${fallback}`;
  project.style.fontSources = project.style.fontSources || {};
  project.style.fontSources[role] = {filename: file.name, family};
  await document.fonts.ready;
  return family;
}

function openCrop(item) {
  const image = resources.images.get(item.id);
  const visual = activeVisual(item);
  if (!image || !visual || cropSession) return;
  cropItemId = item.id;
  selectedItemId = item.id;
  elements.cropItemTitle.textContent = item.title;
  elements.cropZoom.value = String(visual.crop.zoom);
  elements.cropZoom.disabled = true;
  elements.resetCrop.disabled = true;
  elements.cropDialog.showModal();
  selectItem(item.id);
  cropSession = mountPosterCrop(elements.cropImage, image, visual.crop, {
    ready() {
      elements.cropZoom.disabled = false;
      elements.resetCrop.disabled = false;
    },
    change(crop) {
      if (!elements.cropDialog.open || cropItemId !== item.id || resources.images.get(item.id) !== image) return;
      visual.crop = crop;
      elements.cropZoom.value = String(crop.zoom);
      scheduleVisualSave(visual);
      renderNow(false);
    },
  });
}

async function applyProject(raw, message = '') {
  clearImageResources();
  project = normalizePosterWorkspace(raw);
  projectEditVersion += 1;
  stateDirty = false;
  selectedItemId = displayRows()[0]?.item.id || project.items[0]?.id || '';
  cropItemId = '';
  visualItemId = '';
  const missing = await restoreProjectImages();
  syncProjectControls();
  renderStyleList();
  renderEntryList();
  renderNow(false);
  const missingMessage = missing.length
    ? `${missing.length} 张本地缓存图片不存在；视觉方案和原文件名仍保留，可以重新导入替换。`
    : '';
  setMessage(elements.dataMessage, [message, missingMessage].filter(Boolean).join(' '), missing.length > 0);
}

async function loadBuiltin(mode, {saveCurrent = true} = {}) {
  const targetMode = validMode(mode);
  try {
    setStatus(`正在载入${modeLabel(targetMode)}`);
    if (saveCurrent && persistenceReady) {
      await flushPending();
    }
    const response = await fetch(SAMPLE_PATHS[targetMode], {cache: 'no-store'});
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    await applyProject(await response.json());
    rememberMode(targetMode);
    await persistProjectState({silent: true});
    setStatus('已载入', true);
  } catch (error) {
    setMessage(elements.dataMessage, `载入内置榜单失败：${error.message}`, true);
    setStatus('载入失败', true);
    throw error;
  }
}

async function switchMode(mode) {
  const targetMode = validMode(mode);
  if (switchingMode || exporting || targetMode === project.mode) {
    syncProjectControls();
    return;
  }
  if (selectingVisual) throw new Error('图片正在保存，请完成后再切换榜单。');
  switchingMode = true;
  elements.workspace.inert = true;
  for (const button of elements.modeButtons) button.disabled = true;
  setStatus(`正在切换到${modeLabel(targetMode)}`);
  try {
    await flushPending();
    const saved = await loadPosterWorkspace(targetMode);
    visualPlans = (await loadPosterVisuals()).map(normalizePosterVisual);
    if (saved) {
      await applyProject(saved, `已恢复${modeLabel(targetMode)}上次的完整编辑状态。`);
      rememberMode(targetMode);
      setStatus('榜单状态已恢复', true);
    } else {
      await loadBuiltin(targetMode, {saveCurrent:false});
    }
  } catch (error) {
    setMessage(elements.dataMessage, `榜单切换失败：${error.message}`, true);
    setStatus('榜单切换失败', true);
    throw error;
  } finally {
    switchingMode = false;
    elements.workspace.inert = false;
    for (const button of elements.modeButtons) button.disabled = false;
    syncProjectControls();
  }
}

async function importProjectFile(file) {
  if (switchingMode || selectingVisual || exporting) throw new Error('正在切换榜单、导出或保存图片。');
  switchingMode = true;
  elements.workspace.inert = true;
  try {
    const target = normalizePosterWorkspace(JSON.parse(await file.text()));
    if (target.items.some(item=>item.visualId && !activeVisual(item))) {
      throw new Error('导入文件引用了不存在的本地视觉方案。');
    }
    await flushPending();
    if (target.mode !== project.mode) await loadPosterWorkspace(target.mode);
    await applyProject(target, '已载入项目 JSON；同一台电脑上的视觉方案引用、图片、裁切和缩放会从本地库恢复。');
    rememberMode(project.mode);
    await persistProjectState({silent: true});
  } finally {
    switchingMode = false;
    elements.workspace.inert = false;
  }
}

function safeFilename(extension, title = project.title) {
  const base = String(title ?? '').replace(/[\\/:*?"<>|]/g, '-').replace(/\s+/g, ' ').trim().slice(0, 60);
  return `${base || '排行榜海报'}.${extension}`;
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

function setExporting(active) {
  exporting = active;
  elements.downloadPoster.disabled = active;
  elements.downloadProject.disabled = active;
  if (elements.downloadArchive) elements.downloadArchive.disabled = active;
}

function canvasToPngBlob(canvas) {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), 'image/png');
  });
}

async function downloadProjectJson() {
  if (exporting || switchingMode || selectingVisual) return;
  setExporting(true);
  try {
    let flushFailed = false;
    if (persistenceReady) {
      try {
        await flushPending();
      } catch (error) {
        flushFailed = true;
        setMessage(elements.outputMessage, `本地存档同步失败，已按当前内容导出 JSON：${error.message}`, true);
      }
    }
    const blob = new Blob([serializePosterProject(materializePosterProject(project,visualPlans))], {type: 'application/json;charset=utf-8'});
    downloadBlob(blob, safeFilename('json'));
    if (!flushFailed) setMessage(elements.outputMessage, '');
    setStatus('项目 JSON 已导出', true);
  } finally {
    setExporting(false);
  }
}

async function downloadPng() {
  if (exporting || switchingMode || selectingVisual) return;
  setExporting(true);
  setStatus('正在保存并导出 PNG…');
  const exportRun = (async () => {
    try {
      if (visualSaveTimer !== null) {
        window.clearTimeout(visualSaveTimer);
        visualSaveTimer = null;
      }
      if (stateSaveTimer !== null) {
        window.clearTimeout(stateSaveTimer);
        stateSaveTimer = null;
      }
      if (persistenceReady) {
        await persistVisualPlans();
        if (stateSaving) {
          await stateSaving;
        }
      }
      const frozenWorkspace = serializePosterWorkspace(project);
      const nextLastExported = createExportSnapshot(frozenWorkspace);
      const candidateWorkspace = serializePosterWorkspace({...frozenWorkspace, lastExported: nextLastExported});
      const candidateVisuals = visualPlans.map((visual) => normalizePosterVisual(visual));
      const candidateMaterialized = materializePosterProject(candidateWorkspace, candidateVisuals);
      const candidateImages = new Map(resources.images);
      const filename = safeFilename('png', candidateWorkspace.title);

      if (document.fonts?.ready) await document.fonts.ready;
      const offscreen = document.createElement('canvas');
      offscreen.width = POSTER_LAYOUT.width;
      offscreen.height = POSTER_LAYOUT.height;
      renderPoster(offscreen, candidateMaterialized, {trendIcons: resources.trendIcons, images: candidateImages});
      const blob = await canvasToPngBlob(offscreen);
      if (!blob || blob.size === 0) {
        setMessage(elements.outputMessage, '浏览器未能生成 PNG。', true);
        setStatus('PNG 导出失败', true);
        return;
      }

      if (persistenceReady) {
        await persistProjectState({
          silent: true,
          snapshotOverride: candidateWorkspace,
          onCommitted: () => {
            project.lastExported = nextLastExported;
            syncExportStatus();
          },
        });
      } else {
        project.lastExported = nextLastExported;
        syncExportStatus();
      }

      downloadBlob(blob, filename);
      setMessage(elements.outputMessage, '');
      setStatus('PNG 已导出并同步存档', true);
    } catch (error) {
      setMessage(elements.outputMessage, `PNG 导出失败，本地存档未同步：${error.message}`, true);
      setStatus('PNG 导出失败', true);
    } finally {
      setExporting(false);
    }
  })();
  exportingPromise = exportRun;
  try {
    await exportRun;
  } finally {
    if (exportingPromise === exportRun) exportingPromise = null;
  }
}

async function loadImagesForProject(materialized, visualById) {
  const images = new Map();
  for (const item of materialized.items) {
    const asset = item.imageAsset || visualById.get(item.visualId)?.asset;
    if (!asset) continue;
    try {
      images.set(item.id, await decodeCachedAsset(asset));
    } catch {
      // Missing local asset falls back to placeholder without aborting archive export.
    }
  }
  return images;
}

async function downloadArchiveZip() {
  if (exporting || switchingMode || selectingVisual) return;
  setExporting(true);
  setStatus('正在同步并打包全套归档…');
  try {
    if (persistenceReady) {
      await flushPending();
    }
    const exportRun = (async () => {
      const startEditVersion = projectEditVersion;
      const visuals = (await loadPosterVisuals()).map(normalizePosterVisual);
      visualPlans = visuals;
      const visualById = new Map(visuals.map((visual) => [visual.visualId, visual]));
      const archiveStore = createPosterWorkspaceStore();
      const currentModeRevisionBeforeArchive = posterWorkspaceRevision(project.mode);
      const savedWorkspaces = [];
      for (const mode of POSTER_MODES) {
        const raw = await archiveStore.load(mode);
        if (!raw || !Array.isArray(raw.items) || raw.items.length === 0) continue;
        savedWorkspaces.push({
          workspace: normalizePosterWorkspace(raw),
          loadedRevision: archiveStore.revision(mode),
        });
      }
      if (!savedWorkspaces.length) {
        setMessage(elements.outputMessage, '当前没有已保存且包含条目的榜单可打包。', true);
        setStatus('没有可打包的榜单', true);
        return;
      }
      if (document.fonts?.ready) await document.fonts.ready;

      const exportedAt = new Date().toISOString();
      const zipEntries = [];
      const staged = [];
      const offscreen = document.createElement('canvas');
      offscreen.width = POSTER_LAYOUT.width;
      offscreen.height = POSTER_LAYOUT.height;

      for (const {workspace, loadedRevision} of savedWorkspaces) {
        const snapshot = createExportSnapshot(workspace, exportedAt);
        const updatedWorkspace = serializePosterWorkspace({...workspace, lastExported: snapshot});
        const materialized = materializePosterProject(updatedWorkspace, visuals);
        const images = await loadImagesForProject(materialized, visualById);
        renderPoster(offscreen, materialized, {trendIcons: resources.trendIcons, images});
        const pngBlob = await canvasToPngBlob(offscreen);
        if (!pngBlob || pngBlob.size === 0) {
          throw new Error(`浏览器未能生成 ${modeLabel(workspace.mode)} 的 PNG。`);
        }
        const pngBytes = new Uint8Array(await pngBlob.arrayBuffer());
        const jsonText = serializePosterProject(materialized);
        zipEntries.push({name: `${workspace.mode}.png`, data: pngBytes});
        zipEntries.push({name: `${workspace.mode}.json`, data: jsonText});
        staged.push({
          mode: workspace.mode,
          original: serializePosterWorkspace(workspace),
          updated: updatedWorkspace,
          snapshot,
          matchesEditor: workspace.mode === project.mode
            && loadedRevision !== undefined
            && loadedRevision === currentModeRevisionBeforeArchive,
        });
      }

      const zipBytes = buildZip(zipEntries);

      const committed = [];
      try {
        for (const item of staged) {
          await archiveStore.save(item.mode, item.updated);
          committed.push(item);
        }
      } catch (error) {
        for (const item of committed.reverse()) {
          try {
            await archiveStore.save(item.mode, item.original);
          } catch {
            // Best-effort rollback of already-written modes.
          }
        }
        throw error;
      }

      const currentItem = staged.find((item) => item.matchesEditor && item.mode === project.mode);
      if (currentItem) {
        syncPosterWorkspaceRevision(currentItem.mode, archiveStore.revision(currentItem.mode));
        project.lastExported = currentItem.snapshot;
        if (projectEditVersion === startEditVersion
            && JSON.stringify(currentItem.updated) === JSON.stringify(serializableProjectObject())) {
          stateDirty = false;
        }
        syncExportStatus();
      }

      const dateStamp = exportedAt.slice(0, 10);
      downloadBlob(new Blob([zipBytes], {type: 'application/zip'}), `poster-archive-${dateStamp}.zip`);
      setMessage(elements.outputMessage, '');
      setStatus(`已导出 ${savedWorkspaces.length} 套榜单归档包`, true);
    })();
    exportingPromise = exportRun;
    try {
      await exportRun;
    } finally {
      if (exportingPromise === exportRun) exportingPromise = null;
    }
  } catch (error) {
    setMessage(elements.outputMessage, `全套归档包导出失败：${error.message}`, true);
    setStatus('归档导出失败', true);
  } finally {
    setExporting(false);
  }
}

function updateThreshold(direction, value) {
  const config = THRESHOLD_CONFIG[project.mode] || THRESHOLD_CONFIG.red;
  const key = direction === 'down' ? config.downKey : config.upKey;
  const number = Number(value);
  if (!Number.isFinite(number)) return;
  project.thresholds[key] = number;
  renderNow();
}

function bindControls() {
  for (const button of elements.modeButtons) {
    button.addEventListener('click', () => switchMode(button.dataset.posterMode).catch(() => {}));
  }
  elements.projectFile.addEventListener('change', async () => {
    const file = elements.projectFile.files?.[0];
    if (!file) return;
    try {
      await importProjectFile(file);
      setStatus('项目已载入', true);
    } catch (error) {
      setMessage(elements.dataMessage, `JSON 读取失败：${error.message}`, true);
    } finally {
      elements.projectFile.value = '';
    }
  });
  elements.title.addEventListener('input', () => {
    project.title = elements.title.value;
    renderNow();
  });
  elements.subtitle.addEventListener('input', () => {
    project.subtitle = elements.subtitle.value;
    renderNow();
  });
  elements.thresholdDown.addEventListener('input', () => updateThreshold('down', elements.thresholdDown.value));
  elements.thresholdUp.addEventListener('input', () => updateThreshold('up', elements.thresholdUp.value));
  elements.headerLineGap.addEventListener('input', () => {
    project.style.headerLineGap = Number(elements.headerLineGap.value) || 0;
    renderNow();
  });
  elements.minusYOffset.addEventListener('input', () => {
    project.style.deltaMinusYOffset = Number(elements.minusYOffset.value) || 0;
    renderNow();
  });
  elements.downloadPoster.addEventListener('click', () => void downloadPng());
  elements.downloadProject.addEventListener('click', () => void downloadProjectJson());
  elements.downloadArchive?.addEventListener('click', () => void downloadArchiveZip());
  elements.visualClose.addEventListener('click', () => elements.visualDialog.close());
  elements.visualDialog.addEventListener('close', () => { visualItemId = ''; });

  elements.canvas.addEventListener('click', (event) => {
    const rect = elements.canvas.getBoundingClientRect();
    const x = (event.clientX - rect.left) * elements.canvas.width / rect.width;
    const y = (event.clientY - rect.top) * elements.canvas.height / rect.height;
    const row = rowAtCanvasPoint(x, y);
    if (row === null) return;
    const item = displayRows()[row]?.item;
    if (item) selectItem(item.id, {scroll: true});
  });

  elements.cropZoom.addEventListener('input', () => {
    const item = project.items.find((candidate) => candidate.id === cropItemId);
    const visual = activeVisual(item);
    if (visual) cropSession?.setCrop({...visual.crop, zoom: Number(elements.cropZoom.value)});
  });
  elements.resetCrop.addEventListener('click', () => {
    cropSession?.setCrop({zoom: 1, offsetX: 0, offsetY: 0});
  });
  elements.cropDialog.addEventListener('close', () => {
    cropSession?.destroy();
    cropSession = null;
    cropItemId = '';
    if (dirtyVisuals.size) void persistVisualPlans().catch(error=>setMessage(elements.outputMessage,error.message,true));
  });

  document.addEventListener('visibilitychange',()=>{
    if (document.visibilityState === 'hidden') void flushPending().catch(error=>setMessage(elements.outputMessage,error.message,true));
  });
  document.querySelectorAll('[data-project-link]').forEach(link=>{
    link.addEventListener('click',async event=>{
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      try {
        if (switchingMode || exporting) return;
        await flushPending();
        window.location.href=link.href;
      } catch(error) {
        setMessage(elements.outputMessage,error.message,true);
      }
    });
  });
  window.addEventListener('beforeunload',event=>{
    if (stateDirty || stateSaving || dirtyVisuals.size || visualSaving || selectingVisual || exporting) {
      void flushPending().catch(()=>{});
      event.preventDefault();
      event.returnValue='';
    }
  });

}

async function init() {
  try {
    tmdbPicker = createTmdbPicker({
      onUseImage: async (item, file, metadata = {}) => {
        await attachImage(item, file, {source: 'tmdb', label:metadata.label || file.name});
        renderEntryList();
        renderNow(false);
        openCrop(item);
      },
      onMappingChange: (item) => {
        renderEntryList();
        scheduleProjectSave(0);
      },
    });
    bindControls();
    await loadSourceProjectContext();
    resources.trendIcons = await loadTrendIcons();

    const initialMode = readLastMode();
    const saved = await loadPosterWorkspace(initialMode);
    visualPlans = (await loadPosterVisuals()).map(normalizePosterVisual);
    persistenceReady = true;

    if (saved) {
      await applyProject(saved, `已恢复${modeLabel(initialMode)}上次的海报状态和视觉方案。`);
      rememberMode(project.mode);
      setStatus('已恢复本地海报', true);
    } else {
      await loadBuiltin(initialMode, {saveCurrent:false});
    }
    elements.workspace.hidden = false;
    elements.loadError.hidden = true;
  } catch (error) {
    persistenceReady = false;
    elements.loadError.hidden = false;
    elements.loadError.textContent = `排行榜海报编辑器启动失败：${error.message}`;
    setStatus('启动失败');
  }
}

init();
