import Decimal from '../vendor/decimal/decimal.mjs';
import {POSTER_MODES, normalizePosterProject} from './model.js';
import {POSTER_LAYOUT, normalizeHexColor} from './renderer.js';

export const BACKGROUND_FIT_MODES = Object.freeze(['cover', 'contain', 'original']);
export const FOOTNOTE_ALIGNS = Object.freeze(['left-block', 'right']);
export const FOOTNOTE_PS_FONTS = Object.freeze(['NotoSansSC-Bold', 'MicrosoftYaHei']);

export const DEFAULT_FOOTNOTE_STYLE = Object.freeze({
  color: '#ffffff',
  strokeEnabled: true,
  strokeColor: '#a87656',
  strokeWidth: 4,
  fontSize: 30,
  lineHeight: 36,
  tracking: 100,
  align: 'left-block',
  rightX: 1168,
  bottomY: 1744,
  maxWidth: 880,
  fontFamily: '"Noto Sans SC", "Microsoft YaHei", sans-serif',
  psFontName: 'NotoSansSC-Bold',
});

const LEGACY_FOOTNOTE_DEFAULTS = Object.freeze({
  strokeEnabled: false,
  tracking: 0,
  align: 'right',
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
    x: 0,
    y: 0,
    width: POSTER_LAYOUT.brandWidth,
    opacity: 1,
    clipToBrand: true,
  }),
  decoration: Object.freeze({
    asset: null,
    enabled: true,
    scale: 1,
    x: 18,
    y: 1600,
    opacity: 1,
    shadow: true,
  }),
  decorationTopRight: Object.freeze({
    asset: null,
    enabled: true,
    scale: 1,
    x: 1110,
    y: 8,
    opacity: 1,
    shadow: true,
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

function normalizeLogoLayer(input) {
  const hasExisting = Boolean(input && typeof input === 'object' && Object.keys(input).length > 0);
  return {
    asset: normalizeImageAsset(input?.asset),
    x: Math.round(clamp(finite(input?.x, POSTPROCESS_DEFAULTS.logo.x), -1200, 2400)),
    y: Math.round(clamp(finite(input?.y, POSTPROCESS_DEFAULTS.logo.y), -1200, 2400)),
    width: Math.round(clamp(finite(input?.width, POSTPROCESS_DEFAULTS.logo.width), 16, 1200)),
    opacity: clamp(finite(input?.opacity, POSTPROCESS_DEFAULTS.logo.opacity), 0, 1),
    clipToBrand: input?.clipToBrand !== undefined
      ? Boolean(input.clipToBrand)
      : (hasExisting ? false : POSTPROCESS_DEFAULTS.logo.clipToBrand),
  };
}

function normalizeDecorationLayer(input, defaults = POSTPROCESS_DEFAULTS.decoration, {legacyShadowFallback = false} = {}) {
  const hasExisting = Boolean(input && typeof input === 'object' && Object.keys(input).length > 0);
  return {
    asset: normalizeImageAsset(input?.asset),
    enabled: input?.enabled !== false,
    scale: clamp(finite(input?.scale, defaults.scale), 0.05, 6),
    x: Math.round(clamp(finite(input?.x, defaults.x), -2400, 2400)),
    y: Math.round(clamp(finite(input?.y, defaults.y), -2400, 2400)),
    opacity: clamp(finite(input?.opacity, defaults.opacity), 0, 1),
    shadow: input?.shadow !== undefined
      ? Boolean(input.shadow)
      : (legacyShadowFallback && hasExisting ? false : defaults.shadow),
  };
}

function normalizeFootnoteStyle(input) {
  const hasExisting = Boolean(input && typeof input === 'object' && Object.keys(input).length > 0);
  const fontSize = Math.round(clamp(finite(input?.fontSize, DEFAULT_FOOTNOTE_STYLE.fontSize), 10, 48));
  const lineHeight = Math.round(clamp(finite(input?.lineHeight, Math.round(fontSize * 1.2)), fontSize, 80));
  const requestedAlign = String(input?.align ?? '').trim();
  const requestedPsFont = String(input?.psFontName ?? '').trim();
  const isLegacyOnly = hasExisting
    && input?.strokeEnabled === undefined
    && input?.tracking === undefined
    && input?.align === undefined;
  const psFontName = FOOTNOTE_PS_FONTS.includes(requestedPsFont)
    ? requestedPsFont
    : (isLegacyOnly ? LEGACY_FOOTNOTE_DEFAULTS.psFontName : DEFAULT_FOOTNOTE_STYLE.psFontName);
  const fontFamily = psFontName === 'MicrosoftYaHei'
    ? '"Microsoft YaHei", "Noto Sans SC", sans-serif'
    : DEFAULT_FOOTNOTE_STYLE.fontFamily;
  return {
    color: normalizeHexColor(input?.color, DEFAULT_FOOTNOTE_STYLE.color),
    strokeEnabled: input?.strokeEnabled !== undefined
      ? Boolean(input.strokeEnabled)
      : (hasExisting ? LEGACY_FOOTNOTE_DEFAULTS.strokeEnabled : DEFAULT_FOOTNOTE_STYLE.strokeEnabled),
    strokeColor: normalizeHexColor(input?.strokeColor, DEFAULT_FOOTNOTE_STYLE.strokeColor),
    strokeWidth: Math.round(clamp(finite(input?.strokeWidth, DEFAULT_FOOTNOTE_STYLE.strokeWidth), 0, 12)),
    fontSize,
    lineHeight,
    tracking: input?.tracking !== undefined
      ? Math.round(clamp(finite(input.tracking, DEFAULT_FOOTNOTE_STYLE.tracking), -100, 400))
      : (hasExisting ? LEGACY_FOOTNOTE_DEFAULTS.tracking : DEFAULT_FOOTNOTE_STYLE.tracking),
    align: FOOTNOTE_ALIGNS.includes(requestedAlign)
      ? requestedAlign
      : (hasExisting ? LEGACY_FOOTNOTE_DEFAULTS.align : DEFAULT_FOOTNOTE_STYLE.align),
    rightX: Math.round(clamp(finite(input?.rightX, DEFAULT_FOOTNOTE_STYLE.rightX), 120, POSTER_LAYOUT.width)),
    bottomY: Math.round(clamp(finite(input?.bottomY, DEFAULT_FOOTNOTE_STYLE.bottomY), 60, POSTER_LAYOUT.height)),
    maxWidth: Math.round(clamp(finite(input?.maxWidth, DEFAULT_FOOTNOTE_STYLE.maxWidth), 200, POSTER_LAYOUT.width - 44)),
    fontFamily,
    psFontName,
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

export function createDefaultPostprocess() {
  return normalizePosterPostprocess({
    version: 1,
    headerBackgroundColor: POSTPROCESS_DEFAULTS.headerBackgroundColor,
    background: {...POSTPROCESS_DEFAULTS.background},
    logo: {...POSTPROCESS_DEFAULTS.logo},
    decoration: {...POSTPROCESS_DEFAULTS.decoration},
    decorationTopRight: {...POSTPROCESS_DEFAULTS.decorationTopRight},
    footnoteStyle: {...DEFAULT_FOOTNOTE_STYLE},
    footnotes: {},
  });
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
    decoration: normalizeDecorationLayer(input?.decoration, POSTPROCESS_DEFAULTS.decoration, {legacyShadowFallback: true}),
    decorationTopRight: normalizeDecorationLayer(
      input?.decorationTopRight ?? input?.decoration_top_right,
      POSTPROCESS_DEFAULTS.decorationTopRight,
    ),
    footnoteStyle: normalizeFootnoteStyle(input?.footnoteStyle ?? input?.footnote_style),
    footnotes: normalizeFootnotesMap(input?.footnotes),
  };
}

export function formatThresholdNumber(value) {
  const num = finite(value, 0);
  if (Object.is(num, -0) || num === 0) return '0';
  return new Decimal(num).toString();
}

function formatSignedThreshold(value) {
  const num = finite(value, 0);
  if (Object.is(num, -0) || num === 0) return '0';
  const text = new Decimal(num).toString();
  return num > 0 ? `+${text}` : text;
}

function cleanInt(value) {
  return Object.is(value, -0) ? 0 : value;
}

function scoreThresholdLine(thresholds) {
  const down = finite(thresholds?.scoreBgmDown, 0);
  const up = finite(thresholds?.scoreBgmUp, 0.7);
  if (down > up) {
    return scoreThresholdLine({...thresholds, scoreBgmDown: up});
  }
  const fmt = formatThresholdNumber;

  const upText = up > 0
    ? `高出≥${fmt(up)}分↑`
    : up < 0
      ? `低≤${fmt(-up)}分或高↑`
      : '不低于BGM↑';

  const downText = down > 0
    ? `不足${fmt(down)}分↓`
    : down < 0
      ? `低>${fmt(-down)}分↓`
      : '低于BGM↓';

  if (down === up) return `${upText}，${downText}`;

  let midText;
  if (down >= 0 && up > 0) {
    midText = `高${fmt(down)}~${fmt(up)}分→`;
  } else if (up <= 0) {
    midText = `低${fmt(-up)}~${fmt(-down)}分→`;
  } else {
    midText = `${formatSignedThreshold(down)}~${formatSignedThreshold(up)}分→`;
  }
  return `${upText}，${midText}，${downText}`;
}

function favoriteThresholdLine(thresholds) {
  // Rank delta (scoreRank - favoriteRank) is always an integer, so exact integer
  // boundaries matching favoriteTrendState (delta >= up, delta < down) are ceil(up) and ceil(down).
  const up = cleanInt(Math.ceil(finite(thresholds?.favoriteUp, 5)));
  const down = Math.min(up, cleanInt(Math.ceil(finite(thresholds?.favoriteDown, 0))));
  const upText = up > 0
    ? `名次高出≥${up}位↑`
    : up < 0
      ? `低≤${-up}位或高↑`
      : '不低于评分榜↑';
  const downText = down > 0
    ? `不足${down}位↓`
    : down < 0
      ? `低>${-down}位↓`
      : '低于评分榜↓';
  if (down === up) return `${upText}，${downText}`;

  const highFlat = up - 1;
  let midText;
  if (down === highFlat) {
    if (down === 0) midText = '持平→';
    else if (down > 0) midText = `高${down}位→`;
    else midText = `低${-down}位→`;
  } else if (down >= 0 && highFlat > down) {
    midText = `高${down}~${highFlat}位→`;
  } else if (highFlat < 0) {
    midText = `低${-highFlat}~${-down}位→`;
  } else {
    midText = `${formatSignedThreshold(down)}~${formatSignedThreshold(highFlat)}位→`;
  }
  return `${upText}，${midText}，${downText}`;
}

export function presetFootnoteForProject(rawProject = {}) {
  const project = normalizePosterProject(rawProject);
  if (project.mode === 'red' || project.mode === 'black') {
    return `仅计入有显著评分数的作品，右侧对比Bangumi均分\n${scoreThresholdLine(project.thresholds)}`;
  }
  if (project.mode === 'bgm-deviation') {
    return `仅计入有显著评分数的作品，按社内与Bangumi均分差排序\n${scoreThresholdLine(project.thresholds)}`;
  }
  if (project.mode === 'favorite') {
    return `喜爱度按前五名赋5~1分累计，右侧对比评分榜名次\n${favoriteThresholdLine(project.thresholds)}`;
  }
  if (project.mode === 'controversy') {
    return '仅计入有显著评分数的作品，对比社内与Bangumi标准差\n标准差（SD）越大表示作品评价分歧越明显';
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
