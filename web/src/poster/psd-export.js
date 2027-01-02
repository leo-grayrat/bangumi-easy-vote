import {initializeCanvas, writePsdUint8Array} from '../vendor/ag-psd/ag-psd.mjs';
import {normalizePosterProject} from './model.js';
import {POSTER_LAYOUT, measureHeaderTextLayout, normalizeHexColor, renderPoster} from './renderer.js';
import {normalizePosterPostprocess, resolveFootnoteText} from './postprocess-model.js';

export const PSD_LAYER_NAMES = Object.freeze({
  background: '背景',
  ranking: '榜单',
  logo: 'Logo',
  decoration: '前景装饰',
  decorationTopRight: '右上前景装饰',
  footnote: '右下描述文案',
});

export const SAFE_ZONE_RECTS = Object.freeze([
  Object.freeze({id: 'subtitle', label: '最长副标题区', x: 360, y: 94, width: 814, height: 42}),
  Object.freeze({id: 'right-header', label: '右列头区（VS SCORE RANK）', x: 989, y: 146, width: 187, height: 22}),
  Object.freeze({id: 'row1-stats', label: '首行数据区', x: 1054, y: 170, width: 122, height: 134}),
  Object.freeze({id: 'footnote', label: '右下脚注区', x: 340, y: 1664, width: 836, height: 100}),
]);

export function hexToRgb(hexColor) {
  const normalized = normalizeHexColor(hexColor, '#000000');
  return {
    r: Number.parseInt(normalized.slice(1, 3), 16),
    g: Number.parseInt(normalized.slice(3, 5), 16),
    b: Number.parseInt(normalized.slice(5, 7), 16),
  };
}

function imageDimensions(image) {
  if (!image) return {width: 0, height: 0};
  const width = Number(image.naturalWidth || image.width || 0);
  const height = Number(image.naturalHeight || image.height || 0);
  return {
    width: width > 0 ? Math.round(width) : 0,
    height: height > 0 ? Math.round(height) : 0,
  };
}

export function computeBackgroundDrawRect(config, imageWidth, imageHeight, canvasWidth = POSTER_LAYOUT.width, canvasHeight = POSTER_LAYOUT.height) {
  const iw = Math.max(1, imageWidth);
  const ih = Math.max(1, imageHeight);
  const scaleFactor = Math.max(0.1, Number(config?.scale) || 1);
  let baseScale = 1;
  if (config?.fit === 'cover') {
    baseScale = Math.max(canvasWidth / iw, canvasHeight / ih);
  } else if (config?.fit === 'contain') {
    baseScale = Math.min(canvasWidth / iw, canvasHeight / ih);
  }
  const finalScale = baseScale * scaleFactor;
  const width = Math.max(1, Math.round(iw * finalScale));
  const height = Math.max(1, Math.round(ih * finalScale));
  const centeredLeft = config?.fit === 'original' ? 0 : Math.round((canvasWidth - width) / 2);
  const centeredTop = config?.fit === 'original' ? 0 : Math.round((canvasHeight - height) / 2);
  return {
    left: centeredLeft + Math.round(Number(config?.x) || 0),
    top: centeredTop + Math.round(Number(config?.y) || 0),
    width,
    height,
  };
}

export function computeLogoPlacement(config, imageWidth, imageHeight) {
  const iw = Math.max(1, imageWidth);
  const ih = Math.max(1, imageHeight);
  const width = Math.max(1, Math.round(Number(config?.width) || POSTER_LAYOUT.brandWidth));
  const height = Math.max(1, Math.round(ih * (width / iw)));
  const left = Math.round(Number(config?.x) || 0);
  const top = Math.round(Number(config?.y) || 0);
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
  };
}

export function computeClippedLogoBounds(rect) {
  const left = Math.max(0, rect.left);
  const top = Math.max(0, rect.top);
  const right = Math.min(POSTER_LAYOUT.brandWidth, rect.right);
  const bottom = Math.min(POSTER_LAYOUT.headerHeight, rect.bottom);
  if (right <= left || bottom <= top) return null;
  return {
    left,
    top,
    right,
    bottom,
    width: right - left,
    height: bottom - top,
  };
}

export function computeDecorationPlacement(config, imageWidth, imageHeight) {
  const iw = Math.max(1, imageWidth);
  const ih = Math.max(1, imageHeight);
  const scale = Math.max(0.05, Number(config?.scale) || 1);
  const width = Math.max(1, Math.round(iw * scale));
  const height = Math.max(1, Math.round(ih * scale));
  const left = Math.round(Number(config?.x) || 0);
  const top = Math.round(Number(config?.y) || 0);
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
  };
}

function rectsOverlap(a, b) {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

export function computeActiveDecorationBoxes(postprocess, media = {}, getOpaqueBounds = null) {
  const boxes = [];
  for (const [slot, image] of [
    ['decoration', media.decorationImage],
    ['decorationTopRight', media.decorationTopRightImage],
  ]) {
    const cfg = postprocess?.[slot];
    if (!cfg?.enabled || !cfg?.asset || !(Number(cfg.opacity) > 0) || !image) continue;
    const {width: iw, height: ih} = imageDimensions(image);
    if (!iw || !ih) continue;
    const rect = computeDecorationPlacement(cfg, iw, ih);
    const opaque = (typeof getOpaqueBounds === 'function' ? getOpaqueBounds(image) : null)
      || {x0: 0, y0: 0, x1: 1, y1: 1};
    boxes.push({
      slot,
      left: rect.left + rect.width * opaque.x0,
      top: rect.top + rect.height * opaque.y0,
      right: rect.left + rect.width * opaque.x1,
      bottom: rect.top + rect.height * opaque.y1,
    });
  }
  return boxes;
}

export function detectRankingCollisions(rawProject, decorationBoxes, measureCtx) {
  if (!Array.isArray(decorationBoxes) || !decorationBoxes.length) return [];
  const project = normalizePosterProject(rawProject);
  const headerLayout = measureHeaderTextLayout(measureCtx, project);
  const zones = [];
  if (project.subtitle && headerLayout.subtitle.width > 0 && headerLayout.subtitle.height > 0) {
    zones.push({
      name: '副标题',
      left: headerLayout.subtitle.left,
      top: headerLayout.subtitle.top,
      right: Math.min(POSTER_LAYOUT.width, headerLayout.subtitle.right),
      bottom: headerLayout.subtitle.bottom,
    });
  }
  zones.push(
    {name: `右列头(${project.comparisonLabel || 'VS BANGUMI'})`, left: 989, top: 146, right: 1176, bottom: 168},
    {name: '首行数据', left: 1054, top: 170, right: 1176, bottom: 304},
  );
  const hits = [];
  for (const zone of zones) {
    if (decorationBoxes.some((box) => rectsOverlap(box, zone))) {
      hits.push(zone.name);
    }
  }
  return hits;
}

function defaultCreateCanvas(width, height) {
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas;
  }
  if (typeof OffscreenCanvas === 'function') {
    return new OffscreenCanvas(width, height);
  }
  throw new Error('当前运行环境缺少可用的 Canvas 实现。');
}

function measureCharWidth(ctx, ch, fontSize) {
  if (ctx && typeof ctx.measureText === 'function') {
    const measured = Number(ctx.measureText(ch).width);
    if (Number.isFinite(measured) && measured > 0) return measured;
  }
  return (ch.charCodeAt(0) > 0xff ? 1 : 0.56) * fontSize;
}

function measureLineWidth(ctx, line, fontSize, trackingPx = 0) {
  const chars = [...line];
  if (!chars.length) return 0;
  if (Math.abs(trackingPx) < 0.01 && ctx && typeof ctx.measureText === 'function') {
    const measured = Number(ctx.measureText(line).width);
    if (Number.isFinite(measured) && measured > 0) return measured;
  }
  let width = 0;
  for (let i = 0; i < chars.length; i += 1) {
    width += measureCharWidth(ctx, chars[i], fontSize);
    if (i < chars.length - 1) width += trackingPx;
  }
  return width;
}

function wrapSingleParagraph(ctx, paragraph, maxWidth, fontSize, trackingPx = 0) {
  if (!paragraph) return [''];
  const lines = [];
  let current = '';
  for (const ch of paragraph) {
    const trial = current + ch;
    if (!current || measureLineWidth(ctx, trial, fontSize, trackingPx) <= maxWidth) {
      current = trial;
    } else {
      lines.push(current);
      current = ch;
    }
  }
  if (current) lines.push(current);
  return lines.length ? lines : [''];
}

export function layoutFootnoteText(ctx, rawText, footnoteStyle) {
  const normalizedText = String(rawText ?? '').replace(/\r\n?/g, '\n').trim();
  if (!normalizedText) return null;

  const fontSize = Math.round(Number(footnoteStyle?.fontSize) || 30);
  const lineHeight = Math.round(Number(footnoteStyle?.lineHeight) || Math.round(fontSize * 1.2));
  const tracking = Math.round(Number(footnoteStyle?.tracking ?? 100));
  const trackingPx = (tracking / 1000) * fontSize;
  const align = footnoteStyle?.align === 'right' ? 'right' : 'left-block';
  const strokeEnabled = footnoteStyle?.strokeEnabled !== false;
  const strokeWidth = strokeEnabled ? Math.max(0, Math.round(Number(footnoteStyle?.strokeWidth ?? 4))) : 0;
  const strokeColor = normalizeHexColor(footnoteStyle?.strokeColor, '#a87656');
  const rightX = Math.round(Number(footnoteStyle?.rightX) || 1168);
  const bottomY = Math.round(Number(footnoteStyle?.bottomY) || 1744);
  const maxWidth = Math.round(Number(footnoteStyle?.maxWidth) || 880);
  const psFontName = footnoteStyle?.psFontName || 'NotoSansSC-Bold';
  const weight = psFontName.includes('Bold') ? 700 : 400;
  const fontFamily = footnoteStyle?.fontFamily || '"Noto Sans SC", "Microsoft YaHei", sans-serif';
  const font = `${weight} ${fontSize}px ${fontFamily}`;

  if (ctx) ctx.font = font;
  const paragraphs = normalizedText.split('\n');
  const lines = paragraphs.flatMap((line) => wrapSingleParagraph(ctx, line, maxWidth, fontSize, trackingPx));

  const lineWidths = lines.map((line) => Math.ceil(measureLineWidth(ctx, line, fontSize, trackingPx)));
  const widest = Math.max(1, ...lineWidths);

  const ascent = Math.ceil(fontSize * 0.88);
  const descent = Math.ceil(fontSize * 0.26);
  const lastBaselineY = bottomY - descent;
  const firstBaselineY = lastBaselineY - (lines.length - 1) * lineHeight;
  const pad = 4 + strokeWidth;
  const blockLeftX = rightX - widest;
  const left = blockLeftX - pad;
  const top = firstBaselineY - ascent - pad;
  const right = rightX + pad;
  const bottom = lastBaselineY + descent + pad;

  return {
    lines,
    lineWidths,
    joinedText: lines.join('\n'),
    font,
    fontSize,
    lineHeight,
    tracking,
    trackingPx,
    align,
    strokeEnabled: strokeWidth > 0,
    strokeWidth,
    strokeColor,
    psFontName,
    blockLeftX,
    rightX,
    bottomY,
    firstBaselineY,
    bounds: {
      left,
      top,
      right,
      bottom,
      width: Math.max(1, right - left),
      height: Math.max(1, bottom - top),
    },
  };
}

function drawTextLineWithTracking(ctx, line, startX, baselineY, fontSize, trackingPx, stroke) {
  const chars = [...line];
  if (Math.abs(trackingPx) < 0.01) {
    if (stroke) ctx.strokeText(line, startX, baselineY);
    else ctx.fillText(line, startX, baselineY);
    return;
  }
  let x = startX;
  for (const ch of chars) {
    if (stroke) ctx.strokeText(ch, x, baselineY);
    else ctx.fillText(ch, x, baselineY);
    x += measureCharWidth(ctx, ch, fontSize) + trackingPx;
  }
}

function drawFootnoteOnContext(ctx, layout, color, offsetX = 0, offsetY = 0) {
  ctx.save();
  ctx.font = layout.font;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  const fill = normalizeHexColor(color, '#ffffff');

  const drawPass = (isStroke) => {
    if (isStroke) {
      ctx.strokeStyle = layout.strokeColor;
      ctx.lineWidth = layout.strokeWidth * 2;
      ctx.lineJoin = 'round';
      ctx.miterLimit = 2;
    } else {
      ctx.fillStyle = fill;
    }
    layout.lines.forEach((line, index) => {
      const baselineY = layout.firstBaselineY + index * layout.lineHeight - offsetY;
      const lineStartX = layout.align === 'right'
        ? layout.rightX - layout.lineWidths[index] - offsetX
        : layout.blockLeftX - offsetX;
      if (isStroke && layout.lines.length > 1) {
        const metrics = typeof ctx.measureText === 'function' ? ctx.measureText(line) : null;
        const asc = Number(metrics?.actualBoundingBoxAscent) > 0
          ? metrics.actualBoundingBoxAscent
          : layout.fontSize * 0.8;
        const desc = Number(metrics?.actualBoundingBoxDescent) > 0
          ? metrics.actualBoundingBoxDescent
          : layout.fontSize * 0.16;
        const clipTop = index === 0
          ? -1e5
          : Math.ceil((baselineY - layout.lineHeight + desc + baselineY - asc) / 2) + 1;
        const clipBottom = index === layout.lines.length - 1
          ? 1e5
          : Math.floor((baselineY + desc + baselineY + layout.lineHeight - asc) / 2) - 1;
        if (clipBottom > clipTop) {
          ctx.save();
          ctx.beginPath();
          ctx.rect(-1e5, clipTop, 2e5, clipBottom - clipTop);
          ctx.clip();
          drawTextLineWithTracking(ctx, line, lineStartX, baselineY, layout.fontSize, layout.trackingPx, true);
          ctx.restore();
          return;
        }
      }
      drawTextLineWithTracking(ctx, line, lineStartX, baselineY, layout.fontSize, layout.trackingPx, isStroke);
    });
  };

  if (layout.strokeEnabled && layout.strokeWidth > 0) drawPass(true);
  drawPass(false);
  ctx.restore();
}

function drawBackgroundOnCanvas(ctx, config, image) {
  const {width: iw, height: ih} = imageDimensions(image);
  if (!iw || !ih) return false;
  const rect = computeBackgroundDrawRect(config, iw, ih, POSTER_LAYOUT.width, POSTER_LAYOUT.height);
  ctx.save();
  ctx.globalAlpha = config.opacity;
  ctx.drawImage(image, rect.left, rect.top, rect.width, rect.height);
  ctx.restore();
  return true;
}

function drawDecorationOnCanvas(ctx, config, image, createCanvas = defaultCreateCanvas) {
  const {width: iw, height: ih} = imageDimensions(image);
  if (!config?.enabled || !config?.asset || !iw || !ih) return false;
  const rect = computeDecorationPlacement(config, iw, ih);
  ctx.save();
  ctx.globalAlpha = config.opacity;
  if (config.shadow) {
    // Render shadow-only passes by shifting the source outside the scratch canvas, then composite
    // the original artwork exactly once so semi-transparent alpha stays consistent with PSD.
    const pad = 10;
    const tempW = rect.width + pad * 2;
    const tempH = rect.height + pad * 2;
    if (tempW <= 4096 && tempH <= 4096) {
      const scratch = createCanvas(tempW, tempH);
      const sctx = scratch.getContext('2d');
      if (sctx) {
        const shiftX = tempW + pad * 2;
        sctx.shadowColor = 'rgba(20, 12, 8, 0.45)';
        sctx.shadowOffsetX = -shiftX;
        sctx.shadowOffsetY = 0;
        sctx.shadowBlur = 3;
        sctx.drawImage(image, pad + shiftX, pad, rect.width, rect.height);
        sctx.shadowBlur = 2;
        sctx.drawImage(image, pad + shiftX, pad, rect.width, rect.height);
        sctx.shadowColor = 'rgba(0, 0, 0, 0)';
        sctx.shadowBlur = 0;
        sctx.shadowOffsetX = 0;
        sctx.shadowOffsetY = 0;
        sctx.drawImage(image, pad, pad, rect.width, rect.height);
        ctx.drawImage(scratch, rect.left - pad, rect.top - pad, tempW, tempH);
        ctx.restore();
        return true;
      }
    }
    ctx.shadowColor = 'rgba(20, 12, 8, 0.45)';
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 0;
    ctx.shadowBlur = 3;
    ctx.drawImage(image, rect.left, rect.top, rect.width, rect.height);
  } else {
    ctx.drawImage(image, rect.left, rect.top, rect.width, rect.height);
  }
  ctx.restore();
  return true;
}

function drawSafeZonesOverlay(ctx) {
  ctx.save();
  ctx.strokeStyle = 'rgba(255, 224, 102, 0.94)';
  ctx.fillStyle = 'rgba(255, 224, 102, 0.14)';
  ctx.lineWidth = 2;
  ctx.setLineDash([8, 6]);
  ctx.font = '600 15px "Noto Sans SC", "Microsoft YaHei", sans-serif';
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';

  for (const zone of SAFE_ZONE_RECTS) {
    ctx.fillRect(zone.x, zone.y, zone.width, zone.height);
    ctx.strokeRect(zone.x, zone.y, zone.width, zone.height);
    ctx.save();
    ctx.setLineDash([]);
    const textW = Math.ceil(ctx.measureText(zone.label).width) + 12;
    const pillH = 22;
    let labelX = zone.x;
    let labelY = zone.y - pillH - 2;
    if (zone.id === 'right-header') {
      labelX = Math.max(8, zone.x - textW - 6);
      labelY = zone.y;
    } else if (zone.id === 'row1-stats') {
      labelX = Math.min(POSTER_LAYOUT.width - textW - 8, zone.x);
      labelY = zone.y + zone.height + 3;
    } else if (labelY < 4) {
      labelY = zone.y + zone.height + 3;
    }
    ctx.fillStyle = 'rgba(20, 20, 20, 0.84)';
    ctx.fillRect(labelX, labelY, textW, pillH);
    ctx.fillStyle = '#ffe066';
    ctx.fillText(zone.label, labelX + 6, labelY + 4);
    ctx.restore();
  }
  ctx.restore();
}

export function activePostprocessLayers(rawProject, rawPostprocess, media = {}) {
  const project = normalizePosterProject(rawProject);
  const postprocess = normalizePosterPostprocess(rawPostprocess);
  const footnoteText = resolveFootnoteText(postprocess, project);
  const names = [];
  const bgDim = imageDimensions(media.backgroundImage);
  if (postprocess.background.asset && bgDim.width > 0 && bgDim.height > 0) names.push(PSD_LAYER_NAMES.background);
  names.push(PSD_LAYER_NAMES.ranking);
  const logoDim = imageDimensions(media.logoImage);
  if (postprocess.logo.asset && logoDim.width > 0 && logoDim.height > 0) names.push(PSD_LAYER_NAMES.logo);
  const decDim = imageDimensions(media.decorationImage);
  if (postprocess.decoration.enabled && postprocess.decoration.asset && decDim.width > 0 && decDim.height > 0) {
    names.push(PSD_LAYER_NAMES.decoration);
  }
  const decTrDim = imageDimensions(media.decorationTopRightImage);
  if (
    postprocess.decorationTopRight.enabled
    && postprocess.decorationTopRight.asset
    && decTrDim.width > 0
    && decTrDim.height > 0
  ) {
    names.push(PSD_LAYER_NAMES.decorationTopRight);
  }
  if (footnoteText.trim()) names.push(PSD_LAYER_NAMES.footnote);
  return names;
}

export function renderPostprocessPreview(
  canvas,
  rawProject,
  rawPostprocess,
  media = {},
  {createCanvas = defaultCreateCanvas, showSafeZones = false} = {},
) {
  const project = normalizePosterProject(rawProject);
  const postprocess = normalizePosterPostprocess(rawPostprocess);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable');
  if (canvas.width !== POSTER_LAYOUT.width) canvas.width = POSTER_LAYOUT.width;
  if (canvas.height !== POSTER_LAYOUT.height) canvas.height = POSTER_LAYOUT.height;
  ctx.clearRect(0, 0, POSTER_LAYOUT.width, POSTER_LAYOUT.height);

  if (postprocess.background.asset && media.backgroundImage) {
    drawBackgroundOnCanvas(ctx, postprocess.background, media.backgroundImage);
  }

  const rankingCanvas = createCanvas(POSTER_LAYOUT.width, POSTER_LAYOUT.height);
  renderPoster(rankingCanvas, project, {
    images: media.rankingImages,
    trendIcons: media.trendIcons,
    headerBackgroundColor: postprocess.headerBackgroundColor,
  });
  ctx.drawImage(rankingCanvas, 0, 0);

  const logoDim = imageDimensions(media.logoImage);
  if (postprocess.logo.asset && logoDim.width > 0 && logoDim.height > 0) {
    const rect = computeLogoPlacement(postprocess.logo, logoDim.width, logoDim.height);
    ctx.save();
    if (postprocess.logo.clipToBrand) {
      ctx.beginPath();
      ctx.rect(0, 0, POSTER_LAYOUT.brandWidth, POSTER_LAYOUT.headerHeight);
      ctx.clip();
    }
    ctx.globalAlpha = postprocess.logo.opacity;
    ctx.drawImage(media.logoImage, rect.left, rect.top, rect.width, rect.height);
    ctx.restore();
  }

  drawDecorationOnCanvas(ctx, postprocess.decoration, media.decorationImage, createCanvas);
  drawDecorationOnCanvas(ctx, postprocess.decorationTopRight, media.decorationTopRightImage, createCanvas);

  const footnoteText = resolveFootnoteText(postprocess, project);
  const footnoteLayout = layoutFootnoteText(ctx, footnoteText, postprocess.footnoteStyle);
  if (footnoteLayout) {
    drawFootnoteOnContext(ctx, footnoteLayout, postprocess.footnoteStyle.color, 0, 0);
  }

  if (showSafeZones) {
    drawSafeZonesOverlay(ctx);
  }

  return {rankingCanvas, footnoteLayout};
}

function createExportLayerCanvas(createCanvas, width, height) {
  if (width > 16384 || height > 16384 || width * height > 32_000_000) {
    throw new Error('素材缩放后的图层过大，请缩小素材后再导出 PSD。');
  }
  return createCanvas(width, height);
}

function extractImageData(canvas) {
  const ctx = canvas.getContext('2d');
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}

function psdDropShadowEffect() {
  return {
    dropShadow: [{
      enabled: true,
      present: true,
      showInDialog: true,
      blendMode: 'normal',
      color: {r: 20, g: 12, b: 8},
      opacity: 0.45,
      useGlobalLight: false,
      angle: 30,
      distance: {units: 'Pixels', value: 0},
      choke: {units: 'Pixels', value: 2},
      size: {units: 'Pixels', value: 3},
      antialiased: true,
    }],
  };
}

function appendDecorationPsdLayer(children, layerName, config, image, createCanvas) {
  const dim = imageDimensions(image);
  if (!config?.enabled || !config?.asset || !dim.width || !dim.height) return;
  const rect = computeDecorationPlacement(config, dim.width, dim.height);
  const decCanvas = createExportLayerCanvas(createCanvas, rect.width, rect.height);
  const decCtx = decCanvas.getContext('2d');
  decCtx.drawImage(image, 0, 0, rect.width, rect.height);
  const layer = {
    name: layerName,
    left: rect.left,
    top: rect.top,
    right: rect.right,
    bottom: rect.bottom,
    opacity: config.opacity,
    blendMode: 'normal',
    hidden: false,
    imageData: extractImageData(decCanvas),
  };
  if (config.shadow) layer.effects = psdDropShadowEffect();
  children.push(layer);
}

export function buildLayeredPsd(rawProject, rawPostprocess, media = {}, {createCanvas = defaultCreateCanvas} = {}) {
  if (typeof document === 'undefined') {
    initializeCanvas(
      createCanvas,
      (width, height) => ({width, height, data: new Uint8ClampedArray(width * height * 4)}),
    );
  }
  const project = normalizePosterProject(rawProject);
  const postprocess = normalizePosterPostprocess(rawPostprocess);
  const children = [];

  // 1. Keep the complete positioned background, including pixels outside the PSD canvas.
  const bgDim = imageDimensions(media.backgroundImage);
  if (postprocess.background.asset && bgDim.width > 0 && bgDim.height > 0) {
    const rect = computeBackgroundDrawRect(postprocess.background, bgDim.width, bgDim.height, POSTER_LAYOUT.width, POSTER_LAYOUT.height);
    const bgCanvas = createExportLayerCanvas(createCanvas, rect.width, rect.height);
    const bgCtx = bgCanvas.getContext('2d');
    bgCtx.drawImage(media.backgroundImage, 0, 0, rect.width, rect.height);
    children.push({
      name: PSD_LAYER_NAMES.background,
      left: rect.left,
      top: rect.top,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
      opacity: postprocess.background.opacity,
      blendMode: 'normal',
      hidden: false,
      imageData: extractImageData(bgCanvas),
    });
  }

  // 2. Whole ranking pixel layer (1200x1800 RGBA with configured headerBackgroundColor).
  const rankingCanvas = createCanvas(POSTER_LAYOUT.width, POSTER_LAYOUT.height);
  renderPoster(rankingCanvas, project, {
    images: media.rankingImages,
    trendIcons: media.trendIcons,
    headerBackgroundColor: postprocess.headerBackgroundColor,
  });
  children.push({
    name: PSD_LAYER_NAMES.ranking,
    left: 0,
    top: 0,
    right: POSTER_LAYOUT.width,
    bottom: POSTER_LAYOUT.height,
    opacity: 1,
    blendMode: 'normal',
    hidden: false,
    imageData: extractImageData(rankingCanvas),
  });

  // 3. Club Logo layer with non-destructive 344x146 brand-block layer mask when clipToBrand is enabled.
  const logoDim = imageDimensions(media.logoImage);
  if (postprocess.logo.asset && logoDim.width > 0 && logoDim.height > 0) {
    const rect = computeLogoPlacement(postprocess.logo, logoDim.width, logoDim.height);
    const logoCanvas = createExportLayerCanvas(createCanvas, rect.width, rect.height);
    const logoCtx = logoCanvas.getContext('2d');
    logoCtx.drawImage(media.logoImage, 0, 0, rect.width, rect.height);
    const logoLayer = {
      name: PSD_LAYER_NAMES.logo,
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
      opacity: postprocess.logo.opacity,
      blendMode: 'normal',
      hidden: false,
      imageData: extractImageData(logoCanvas),
    };
    if (postprocess.logo.clipToBrand) {
      const maskCanvas = createCanvas(POSTER_LAYOUT.brandWidth, POSTER_LAYOUT.headerHeight);
      const maskCtx = maskCanvas.getContext('2d');
      maskCtx.fillStyle = '#ffffff';
      maskCtx.fillRect(0, 0, POSTER_LAYOUT.brandWidth, POSTER_LAYOUT.headerHeight);
      logoLayer.mask = {
        top: 0,
        left: 0,
        bottom: POSTER_LAYOUT.headerHeight,
        right: POSTER_LAYOUT.brandWidth,
        defaultColor: 0,
        positionRelativeToLayer: false,
        imageData: extractImageData(maskCanvas),
      };
    }
    children.push(logoLayer);
  }

  // 4. Optional dual foreground decoration layers (bottom-left main + top-right accent) with tight drop shadow.
  appendDecorationPsdLayer(children, PSD_LAYER_NAMES.decoration, postprocess.decoration, media.decorationImage, createCanvas);
  appendDecorationPsdLayer(
    children,
    PSD_LAYER_NAMES.decorationTopRight,
    postprocess.decorationTopRight,
    media.decorationTopRightImage,
    createCanvas,
  );

  // 5. Editable Photoshop TySh text layer for bottom-right footnote + aligned raster preview & outside stroke.
  const compositeCanvas = createCanvas(POSTER_LAYOUT.width, POSTER_LAYOUT.height);
  const {footnoteLayout} = renderPostprocessPreview(compositeCanvas, project, postprocess, media, {createCanvas, showSafeZones: false});
  if (footnoteLayout) {
    const {bounds} = footnoteLayout;
    const textCanvas = createCanvas(bounds.width, bounds.height);
    const textCtx = textCanvas.getContext('2d');
    drawFootnoteOnContext(textCtx, footnoteLayout, postprocess.footnoteStyle.color, bounds.left, bounds.top);
    const fillColor = hexToRgb(postprocess.footnoteStyle.color);
    const anchorX = footnoteLayout.align === 'right' ? footnoteLayout.rightX : footnoteLayout.blockLeftX;
    const psdJustification = footnoteLayout.align === 'right' ? 'right' : 'left';

    const textLayer = {
      name: PSD_LAYER_NAMES.footnote,
      left: bounds.left,
      top: bounds.top,
      right: bounds.right,
      bottom: bounds.bottom,
      opacity: 1,
      blendMode: 'normal',
      hidden: false,
      imageData: extractImageData(textCanvas),
      text: {
        text: footnoteLayout.joinedText,
        transform: [1, 0, 0, 1, anchorX, footnoteLayout.firstBaselineY],
        antiAlias: 'sharp',
        style: {
          font: {name: footnoteLayout.psFontName},
          fontSize: footnoteLayout.fontSize,
          leading: footnoteLayout.lineHeight,
          autoLeading: false,
          tracking: footnoteLayout.tracking,
          fillColor,
        },
        paragraphStyle: {
          justification: psdJustification,
        },
      },
    };
    if (footnoteLayout.strokeEnabled && footnoteLayout.strokeWidth > 0) {
      textLayer.effects = {
        stroke: [{
          enabled: true,
          present: true,
          showInDialog: true,
          position: 'outside',
          fillType: 'color',
          blendMode: 'normal',
          opacity: 1,
          size: {units: 'Pixels', value: footnoteLayout.strokeWidth},
          color: hexToRgb(footnoteLayout.strokeColor),
        }],
      };
    }
    children.push(textLayer);
  }

  const psd = {
    width: POSTER_LAYOUT.width,
    height: POSTER_LAYOUT.height,
    channels: 4,
    bitsPerChannel: 8,
    colorMode: 3,
    imageResources: {
      resolutionInfo: {
        horizontalResolution: 72,
        horizontalResolutionUnit: 'PPI',
        widthUnit: 'Pixels',
        verticalResolution: 72,
        verticalResolutionUnit: 'PPI',
        heightUnit: 'Pixels',
      },
    },
    imageData: extractImageData(compositeCanvas),
    children,
  };

  const bytes = writePsdUint8Array(psd, {
    invalidateTextLayers: true,
    noBackground: true,
    trimImageData: false,
  });

  return {bytes, psd, footnoteLayout};
}
