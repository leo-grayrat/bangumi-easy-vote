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
  fontFamily: '"Microsoft YaHei", "Noto Sans SC", sans-serif',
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
    y: 24,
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
    fontFamily: DEFAULT_FOOTNOTE_STYLE.fontFamily,
    psFontName: DEFAULT_FOOTNOTE_STYLE.psFontName,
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

function scoreFootnotePreset(thresholds) {
  const down = thresholds.scoreBgmDown;
  const up = thresholds.scoreBgmUp;
  const fmt = formatThresholdNumber;
  const high = up > 0 ? `高出 ${fmt(up)} 分及以上`
    : up < 0 ? `低出不超过 ${fmt(-up)} 分或高出` : '不低于';
  const low = down > 0 ? `高出不到 ${fmt(down)} 分或低于`
    : down < 0 ? `低出超过 ${fmt(-down)} 分` : '低于';
  let middle = `分差达到 ${fmt(down)} 分但不到 ${fmt(up)} 分`;
  if (down >= 0 && down < up) middle = `高出 ${fmt(down)} 分及以上但不到 ${fmt(up)} 分`;
  if (up <= 0 && down < up) middle = `低出超过 ${fmt(-up)} 分且不超过 ${fmt(-down)} 分`;
  if (down === 0 && up > 0) middle = `不低于且高出不到 ${fmt(up)} 分`;
  if (down > up) {
    // The existing renderer checks the upper threshold first.
    return scoreFootnotePreset({...thresholds, scoreBgmDown: up});
  }
  return '仅计入有显著评分数的作品。社内评分与 Bangumi 平台评分作比较，'
    + `${high}记为↑，${down === up ? '' : middle + '记为→，'}${low}记为↓`;
}

export function presetFootnoteForProject(rawProject = {}) {
  const project = normalizePosterProject(rawProject);
  if (project.mode === 'red' || project.mode === 'black') return scoreFootnotePreset(project.thresholds);
  if (project.mode === 'controversy') {
    return '仅计入有显著评分数的作品。展示的是社内评分和 Bangumi 平台评分各自的标准差';
  }
  if (project.mode === 'favorite') {
    return '为前五喜欢动画投票的计算结果，以排名第一~第五分别赋分 5~1 分计分';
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
