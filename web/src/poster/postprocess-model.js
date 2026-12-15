import Decimal from '../vendor/decimal/decimal.mjs';
import {POSTER_MODES, normalizePosterProject} from './model.js';
import {POSTER_LAYOUT, normalizeHexColor} from './renderer.js';

export const BACKGROUND_FIT_MODES = Object.freeze(['cover', 'contain', 'original']);

export const DEFAULT_FOOTNOTE_STYLE = Object.freeze({
  color: '#1f1c1c',
  fontSize: 18,
  lineHeight: 26,
  rightX: POSTER_LAYOUT.right,
  bottomY: 1772,
  maxWidth: 760,
  fontFamily: '"Noto Sans SC", "Microsoft YaHei UI", sans-serif',
  psFontName: 'MicrosoftYaHei',
});

export const POSTPROCESS_DEFAULTS = Object.freeze({
  version: 1,
  headerBackgroundColor: '#000000',
  background: Object.freeze({
    asset: null,
    fit: 'cover',
    scale: 1,
    x: 0,
    y: 0,
    opacity: 1,
  }),
  logo: Object.freeze({
    asset: null,
    x: 28,
    y: 1666,
    width: 220,
    opacity: 1,
  }),
  decoration: Object.freeze({
    asset: null,
    enabled: true,
    scale: 1,
    x: 0,
    y: 0,
    opacity: 1,
  }),
  footnoteStyle: DEFAULT_FOOTNOTE_STYLE,
});

function finite(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function normalizeImageAsset(input) {
  if (!input || typeof input !== 'object') return null;
  const assetId = String(input.assetId ?? input.asset_id ?? '').trim();
  if (!assetId) return null;
  return {
    assetId,
    fileName: String(input.fileName ?? input.filename ?? '').trim(),
    source: input.source === 'tmdb' ? 'tmdb' : 'local',
    contentType: String(input.contentType ?? input.content_type ?? '').trim(),
  };
}

function normalizeBackgroundLayer(input = {}) {
  const requestedFit = String(input?.fit ?? '').trim();
  return {
    asset: normalizeImageAsset(input?.asset),
    fit: BACKGROUND_FIT_MODES.includes(requestedFit) ? requestedFit : POSTPROCESS_DEFAULTS.background.fit,
    scale: clamp(finite(input?.scale, POSTPROCESS_DEFAULTS.background.scale), 0.1, 6),
    x: Math.round(clamp(finite(input?.x, POSTPROCESS_DEFAULTS.background.x), -2400, 2400)),
    y: Math.round(clamp(finite(input?.y, POSTPROCESS_DEFAULTS.background.y), -2400, 2400)),
    opacity: clamp(finite(input?.opacity, POSTPROCESS_DEFAULTS.background.opacity), 0, 1),
  };
}

function normalizeLogoLayer(input = {}) {
  return {
    asset: normalizeImageAsset(input?.asset),
    x: Math.round(clamp(finite(input?.x, POSTPROCESS_DEFAULTS.logo.x), -1200, 2400)),
    y: Math.round(clamp(finite(input?.y, POSTPROCESS_DEFAULTS.logo.y), -1200, 2400)),
    width: Math.round(clamp(finite(input?.width, POSTPROCESS_DEFAULTS.logo.width), 16, 1200)),
    opacity: clamp(finite(input?.opacity, POSTPROCESS_DEFAULTS.logo.opacity), 0, 1),
  };
}

function normalizeDecorationLayer(input = {}) {
  return {
    asset: normalizeImageAsset(input?.asset),
    enabled: input?.enabled !== false,
    scale: clamp(finite(input?.scale, POSTPROCESS_DEFAULTS.decoration.scale), 0.05, 6),
    x: Math.round(clamp(finite(input?.x, POSTPROCESS_DEFAULTS.decoration.x), -2400, 2400)),
    y: Math.round(clamp(finite(input?.y, POSTPROCESS_DEFAULTS.decoration.y), -2400, 2400)),
    opacity: clamp(finite(input?.opacity, POSTPROCESS_DEFAULTS.decoration.opacity), 0, 1),
  };
}

function normalizeFootnoteStyle(input = {}) {
  const fontSize = Math.round(clamp(finite(input?.fontSize, DEFAULT_FOOTNOTE_STYLE.fontSize), 10, 48));
  const lineHeight = Math.round(clamp(finite(input?.lineHeight, Math.round(fontSize * 1.44)), fontSize, 80));
  return {
    color: normalizeHexColor(input?.color, DEFAULT_FOOTNOTE_STYLE.color),
    fontSize,
    lineHeight,
    rightX: Math.round(clamp(finite(input?.rightX, DEFAULT_FOOTNOTE_STYLE.rightX), 120, POSTER_LAYOUT.width)),
    bottomY: Math.round(clamp(finite(input?.bottomY, DEFAULT_FOOTNOTE_STYLE.bottomY), 60, POSTER_LAYOUT.height)),
    maxWidth: Math.round(clamp(finite(input?.maxWidth, DEFAULT_FOOTNOTE_STYLE.maxWidth), 200, POSTER_LAYOUT.width - 44)),
    fontFamily: String(input?.fontFamily ?? DEFAULT_FOOTNOTE_STYLE.fontFamily).trim() || DEFAULT_FOOTNOTE_STYLE.fontFamily,
    psFontName: String(input?.psFontName ?? DEFAULT_FOOTNOTE_STYLE.psFontName).trim() || DEFAULT_FOOTNOTE_STYLE.psFontName,
  };
}

function normalizeFootnoteEntry(input = {}) {
  return {
    usePreset: input?.usePreset !== false,
    customText: String(input?.customText ?? '').replace(/\r\n?/g, '\n'),
  };
}

function normalizeFootnotesMap(input = {}) {
  const output = {};
  for (const mode of POSTER_MODES) {
    output[mode] = normalizeFootnoteEntry(input?.[mode]);
  }
  return output;
}

export function normalizePosterPostprocess(input = {}) {
  return {
    version: 1,
    headerBackgroundColor: normalizeHexColor(
      input?.headerBackgroundColor ?? input?.header_background_color,
      POSTPROCESS_DEFAULTS.headerBackgroundColor,
    ),
    background: normalizeBackgroundLayer(input?.background),
    logo: normalizeLogoLayer(input?.logo),
    decoration: normalizeDecorationLayer(input?.decoration),
    footnoteStyle: normalizeFootnoteStyle(input?.footnoteStyle ?? input?.footnote_style),
    footnotes: normalizeFootnotesMap(input?.footnotes),
  };
}

export function formatThresholdNumber(value) {
  const num = finite(value, 0);
  if (Object.is(num, -0) || num === 0) return '0';
  return new Decimal(num).toString();
}

function redFootnotePreset(thresholds) {
  const down = finite(thresholds?.scoreBgmDown, 0);
  const up = finite(thresholds?.scoreBgmUp, 0.7);
  const fmt = formatThresholdNumber;

  const upClause = up >= 0
    ? `高出 ${fmt(up)} 分及以上为上箭头（↑）`
    : `仅低于 Bangumi ${fmt(Math.abs(up))} 分以内或高出 Bangumi 为上箭头（↑）`;

  let flatClause;
  if (down > up) {
    flatClause = `差值介于 ${fmt(down)} 至 ${fmt(up)} 分为横箭头（→）`;
  } else if (down >= 0 && up >= 0) {
    flatClause = `高出 ${fmt(down)} 至 ${fmt(up)} 分为横箭头（→）`;
  } else if (down < 0 && up >= 0) {
    flatClause = `低于 Bangumi ${fmt(Math.abs(down))} 分以内至高出 ${fmt(up)} 分为横箭头（→）`;
  } else {
    flatClause = `低于 Bangumi ${fmt(Math.abs(up))} 至 ${fmt(Math.abs(down))} 分为横箭头（→）`;
  }

  let downClause;
  if (down > 0) {
    downClause = `高出不足 ${fmt(down)} 分或低于 Bangumi 为下箭头（↓）。`;
  } else if (down === 0) {
    downClause = '低于 Bangumi（差值 < 0 分）为下箭头（↓）。';
  } else {
    downClause = `低于 Bangumi 超过 ${fmt(Math.abs(down))} 分为下箭头（↓）。`;
  }

  return [
    '仅计入有显著评分数的作品。',
    `右侧对比社内评分与 Bangumi 均分：${upClause}，`,
    `${flatClause}，${downClause}`,
  ].join('\n');
}

function blackFootnotePreset(thresholds) {
  const down = finite(thresholds?.scoreBgmDown, 0);
  const up = finite(thresholds?.scoreBgmUp, 0.7);
  const fmt = formatThresholdNumber;

  if (down > up) {
    return [
      '仅计入有显著评分数的作品。',
      `右侧对比社内评分与 Bangumi 均分：分差低于 ${fmt(down)} 分为下箭头（↓），`,
      `分差介于 ${fmt(down)} 至 ${fmt(up)} 分为横箭头（→），达到 ${fmt(up)} 分及以上为上箭头（↑）。`,
    ].join('\n');
  }

  if (down < 0 && up < 0) {
    const lowFar = fmt(Math.abs(down));
    const lowNear = fmt(Math.abs(up));
    return [
      '仅计入有显著评分数的作品。',
      `右侧对比社内评分与 Bangumi 均分：社内评分比 Bangumi 低超过 ${lowFar} 分为下箭头（↓），`,
      `比 Bangumi 低 ${lowNear} 至 ${lowFar} 分为横箭头（→），低不足 ${lowNear} 分或高于 Bangumi 为上箭头（↑）。`,
    ].join('\n');
  }

  if (down < 0 && up === 0) {
    const lowFar = fmt(Math.abs(down));
    return [
      '仅计入有显著评分数的作品。',
      `右侧对比社内评分与 Bangumi 均分：社内评分比 Bangumi 低超过 ${lowFar} 分为下箭头（↓），`,
      `比 Bangumi 低 0 至 ${lowFar} 分为横箭头（→），不低于 Bangumi（差值 ≥ 0 分）为上箭头（↑）。`,
    ].join('\n');
  }

  if (down < 0 && up > 0) {
    const lowFar = fmt(Math.abs(down));
    const high = fmt(up);
    return [
      '仅计入有显著评分数的作品。',
      `右侧对比社内评分与 Bangumi 均分：社内评分比 Bangumi 低超过 ${lowFar} 分为下箭头（↓），`,
      `比 Bangumi 低 ${lowFar} 分以内至比 Bangumi 高 ${high} 分以内为横箭头（→），比 Bangumi 高 ${high} 分及以上为上箭头（↑）。`,
    ].join('\n');
  }

  if (down === 0) {
    const high = fmt(up);
    return [
      '仅计入有显著评分数的作品。',
      '右侧对比社内评分与 Bangumi 均分：社内评分比 Bangumi 低（差值 < 0 分）为下箭头（↓），',
      `不低于 Bangumi 且分差在 0 至 ${high} 分以内为横箭头（→），比 Bangumi 高 ${high} 分及以上为上箭头（↑）。`,
    ].join('\n');
  }

  return [
    '仅计入有显著评分数的作品。',
    `右侧对比社内评分与 Bangumi 均分：社内评分比 Bangumi 低或仅高不足 ${fmt(down)} 分为下箭头（↓），`,
    `分差在 +${fmt(down)} 至 +${fmt(up)} 分以内为横箭头（→），比 Bangumi 高 ${fmt(up)} 分及以上为上箭头（↑）。`,
  ].join('\n');
}

export function presetFootnoteForProject(rawProject = {}) {
  const project = normalizePosterProject(rawProject);
  if (project.mode === 'red') return redFootnotePreset(project.thresholds);
  if (project.mode === 'black') return blackFootnotePreset(project.thresholds);
  if (project.mode === 'controversy') {
    return '仅计入有显著评分数的作品，\n展示各作品在社内调查与 Bangumi 的评分标准差（SD）及其差值。';
  }
  if (project.mode === 'favorite') {
    return '按个人喜爱度前五名依次计 5、4、3、2、1 分累计总分排序，\n右侧对比作品在社内评分榜中的名次变化。';
  }
  return '';
}

export function resolveFootnoteText(postprocess, rawProject = {}) {
  const normalized = normalizePosterPostprocess(postprocess);
  const project = normalizePosterProject(rawProject);
  const entry = normalized.footnotes[project.mode] ?? {usePreset: true, customText: ''};
  if (entry.usePreset) return presetFootnoteForProject(project);
  return entry.customText;
}

export function setModeFootnoteText(postprocess, mode, text) {
  const normalized = normalizePosterPostprocess(postprocess);
  if (!POSTER_MODES.includes(mode)) throw new Error(`unknown poster mode: ${mode}`);
  normalized.footnotes[mode] = {
    usePreset: false,
    customText: String(text ?? '').replace(/\r\n?/g, '\n'),
  };
  return normalized;
}

export function resetModeFootnoteToPreset(postprocess, mode) {
  const normalized = normalizePosterPostprocess(postprocess);
  if (!POSTER_MODES.includes(mode)) throw new Error(`unknown poster mode: ${mode}`);
  normalized.footnotes[mode] = {
    usePreset: true,
    customText: '',
  };
  return normalized;
}

export function serializePosterPostprocess(postprocess) {
  return normalizePosterPostprocess(postprocess);
}
