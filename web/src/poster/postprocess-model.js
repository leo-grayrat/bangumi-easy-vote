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
    scale: clamp(finite(input?.scale, POSTPROCESS_DEFAULTS.background.scale), 0.1, 8),
    x: Math.round(clamp(finite(input?.x, POSTPROCESS_DEFAULTS.background.x), -20000, 20000)),
    y: Math.round(clamp(finite(input?.y, POSTPROCESS_DEFAULTS.background.y), -20000, 20000)),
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

function rgbToHsv(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const delta = max - min;
  let h = 0;
  if (delta > 1e-6) {
    if (max === rn) h = ((gn - bn) / delta) % 6;
    else if (max === gn) h = (bn - rn) / delta + 2;
    else h = (rn - gn) / delta + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const s = max <= 1e-6 ? 0 : delta / max;
  return {h, s, v: max};
}

function hsvToHex(h, s, v) {
  const hn = ((h % 360) + 360) % 360;
  const sn = clamp(s, 0, 1);
  const vn = clamp(v, 0, 1);
  const c = vn * sn;
  const x = c * (1 - Math.abs(((hn / 60) % 2) - 1));
  const m = vn - c;
  let r = 0;
  let g = 0;
  let b = 0;
  if (hn < 60) [r, g, b] = [c, x, 0];
  else if (hn < 120) [r, g, b] = [x, c, 0];
  else if (hn < 180) [r, g, b] = [0, c, x];
  else if (hn < 240) [r, g, b] = [0, x, c];
  else if (hn < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  const hex = (channel) => Math.round(clamp((channel + m) * 255, 0, 255)).toString(16).padStart(2, '0');
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

function hexRgb(hex) {
  const clean = normalizeHexColor(hex, '#000000');
  return [
    Number.parseInt(clean.slice(1, 3), 16),
    Number.parseInt(clean.slice(3, 5), 16),
    Number.parseInt(clean.slice(5, 7), 16),
  ];
}

function wcagLuminance(r, g, b) {
  const lin = [r, g, b].map((channel) => {
    const s = channel / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}

function contrastWithWhite(hex) {
  const [r, g, b] = hexRgb(hex);
  return 1.05 / (wcagLuminance(r, g, b) + 0.05);
}

function colorDistance(hexA, hexB) {
  const [r1, g1, b1] = hexRgb(hexA);
  const [r2, g2, b2] = hexRgb(hexB);
  return Math.hypot(r1 - r2, g1 - g2, b1 - b2);
}

function isDisallowedHeaderColor(hex) {
  const [r, g, b] = hexRgb(hex);
  const {h, s, v} = rgbToHsv(r, g, b);
  if (colorDistance(hex, '#b86f3a') <= 48 || colorDistance(hex, '#b87a3c') <= 48) return true;
  if (h >= 24 && h <= 66 && s > 0.14) return true;
  if (colorDistance(hex, '#ff6671') <= 78) return true;
  if ((h >= 340 || h <= 6) && s >= 0.35 && v >= 0.55) return true;
  if (contrastWithWhite(hex) < 4.0) return true;
  return false;
}

function tuneCleanHeaderHex(h, s, v) {
  const hue = ((h % 360) + 360) % 360;
  if (hue >= 24 && hue <= 66) return null;

  let sat = clamp(s, 0.24, 0.76);
  let val = clamp(v, 0.24, 0.68);
  let hex = hsvToHex(hue, sat, val);

  let guard = 0;
  while (contrastWithWhite(hex) < 4.5 && val > 0.18 && guard < 18) {
    val = Math.max(0.18, val - 0.035);
    sat = clamp(sat * 1.03, 0.24, 0.78);
    hex = hsvToHex(hue, sat, val);
    guard += 1;
  }

  if (isDisallowedHeaderColor(hex)) return null;
  return hex;
}

export function extractHeaderColorSuggestions(imageData, {maxColors = 5} = {}) {
  const width = Number(imageData?.width) || 0;
  const height = Number(imageData?.height) || 0;
  const data = imageData?.data;
  if (!width || !height || !data || data.length < width * height * 4) return [];

  const targetCount = clamp(Math.round(finite(maxColors, 5)), 4, 6);
  const buckets = new Map();
  const sampleBottom = Math.max(1, Math.floor(height * 0.76));
  const stepX = Math.max(1, Math.floor(width / 64));
  const stepY = Math.max(1, Math.floor(sampleBottom / 48));

  let totalWeight = 0;
  let totalR = 0;
  let totalG = 0;
  let totalB = 0;

  for (let y = 0; y < sampleBottom; y += stepY) {
    const upperBoost = y < height * 0.35 ? 1.8 : 1;
    for (let x = 0; x < width; x += stepX) {
      const idx = (y * width + x) * 4;
      if (data[idx + 3] < 180) continue;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      totalWeight += upperBoost;
      totalR += r * upperBoost;
      totalG += g * upperBoost;
      totalB += b * upperBoost;

      const {h, s, v} = rgbToHsv(r, g, b);
      if (v < 0.1 || s < 0.08) continue;

      const hueBin = Math.floor(h / 18) % 20;
      const entry = buckets.get(hueBin) || {weight: 0, rSum: 0, gSum: 0, bSum: 0};
      const satWeight = (0.35 + s) * upperBoost;
      entry.weight += satWeight;
      entry.rSum += r * satWeight;
      entry.gSum += g * satWeight;
      entry.bSum += b * satWeight;
      buckets.set(hueBin, entry);
    }
  }

  if (totalWeight <= 0) return [];

  const suggestions = [];
  const tryPush = (hex, minDist = 42) => {
    if (!hex || suggestions.length >= targetCount) return false;
    if (isDisallowedHeaderColor(hex)) return false;
    if (suggestions.some((existing) => existing === hex || colorDistance(existing, hex) < minDist)) {
      return false;
    }
    suggestions.push(hex);
    return true;
  };

  const ranked = [...buckets.values()].sort((a, b) => b.weight - a.weight);
  let primaryHue = null;
  for (const bucket of ranked) {
    const avgR = bucket.rSum / bucket.weight;
    const avgG = bucket.gSum / bucket.weight;
    const avgB = bucket.bSum / bucket.weight;
    const rawHex = hsvToHex(...Object.values(rgbToHsv(avgR, avgG, avgB)));
    if (
      colorDistance(rawHex, '#b86f3a') <= 48
      || colorDistance(rawHex, '#b87a3c') <= 48
      || colorDistance(rawHex, '#ff6671') <= 78
    ) {
      continue;
    }
    const {h, s, v} = rgbToHsv(avgR, avgG, avgB);
    if (h >= 24 && h <= 66) continue;
    const tuned = tuneCleanHeaderHex(h, Math.max(s, 0.34), clamp(v, 0.34, 0.66));
    if (tuned) {
      if (primaryHue === null) primaryHue = h;
      tryPush(tuned, 44);
    }
  }

  const avgHsv = rgbToHsv(totalR / totalWeight, totalG / totalWeight, totalB / totalWeight);
  const baseHue = primaryHue !== null
    ? primaryHue
    : (avgHsv.s >= 0.03 && !(avgHsv.h >= 24 && avgHsv.h <= 66) ? avgHsv.h : 210);

  const warmEchoHue = (baseHue >= 350 || baseHue <= 24) ? 285 : 10;
  const coolContrastHue = (baseHue >= 150 && baseHue <= 200) ? 224 : 172;
  const harmonicCandidates = [
    tuneCleanHeaderHex(baseHue, 0.42, 0.54),
    tuneCleanHeaderHex(baseHue, 0.36, 0.34),
    tuneCleanHeaderHex(coolContrastHue, 0.48, 0.40),
    tuneCleanHeaderHex(warmEchoHue, 0.62, 0.54),
    tuneCleanHeaderHex(222, 0.46, 0.46),
    tuneCleanHeaderHex(316, 0.44, 0.40),
    tuneCleanHeaderHex(baseHue, 0.22, 0.28),
    '#4e6b8a',
    '#2d5a4c',
    '#8f3b2e',
    '#3b4754',
    '#5c3b66',
  ];

  for (const hex of harmonicCandidates) {
    if (suggestions.length >= targetCount) break;
    tryPush(hex, 42);
  }
  if (suggestions.length < 4) {
    for (const hex of harmonicCandidates) {
      if (suggestions.length >= targetCount) break;
      tryPush(hex, 30);
    }
  }

  return suggestions;
}

export function suggestFootnoteStrokeColor(imageData) {
  const width = Number(imageData?.width) || 0;
  const height = Number(imageData?.height) || 0;
  const data = imageData?.data;
  if (!width || !height || !data || data.length < width * height * 4) {
    return DEFAULT_FOOTNOTE_STYLE.strokeColor;
  }
  const yStart = Math.max(0, Math.floor(height * 0.90));
  const xStart = Math.floor(width * 0.30);
  const stepX = Math.max(1, Math.floor((width - xStart) / 48));
  const stepY = Math.max(1, Math.floor((height - yStart) / 16));
  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  let count = 0;
  for (let y = yStart; y < height; y += stepY) {
    for (let x = xStart; x < width; x += stepX) {
      const idx = (y * width + x) * 4;
      if (data[idx + 3] < 180) continue;
      rSum += data[idx];
      gSum += data[idx + 1];
      bSum += data[idx + 2];
      count += 1;
    }
  }
  if (!count) return DEFAULT_FOOTNOTE_STYLE.strokeColor;
  const {h, s, v} = rgbToHsv(rSum / count, gSum / count, bSum / count);
  return hsvToHex(h, clamp(Math.max(s, 0.28), 0.28, 0.56), clamp(v * 0.84, 0.56, 0.72));
}
