import {writePsdUint8Array} from '../vendor/ag-psd/ag-psd.mjs';
import {normalizePosterProject} from './model.js';
import {POSTER_LAYOUT, normalizeHexColor, renderPoster} from './renderer.js';
import {normalizePosterPostprocess, resolveFootnoteText} from './postprocess-model.js';

export const PSD_LAYER_NAMES = Object.freeze({
  background: '背景',
  ranking: '榜单',
  logo: 'Logo',
  decoration: '前景装饰',
  footnote: '右下描述文案',
});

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
  const width = Math.max(1, Math.round(Number(config?.width) || 220));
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

function measureLineWidth(ctx, line, fontSize) {
  if (ctx && typeof ctx.measureText === 'function') {
    const measured = Number(ctx.measureText(line).width);
    if (Number.isFinite(measured) && measured > 0) return measured;
  }
  let units = 0;
  for (const ch of line) {
    units += ch.charCodeAt(0) > 0xff ? 1 : 0.56;
  }
  return Math.ceil(units * fontSize);
}

function wrapSingleParagraph(ctx, paragraph, maxWidth, fontSize) {
  if (!paragraph) return [''];
  const lines = [];
  let current = '';
  for (const ch of paragraph) {
    const trial = current + ch;
    if (!current || measureLineWidth(ctx, trial, fontSize) <= maxWidth) {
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

  const fontSize = Math.round(Number(footnoteStyle?.fontSize) || 18);
  const lineHeight = Math.round(Number(footnoteStyle?.lineHeight) || Math.round(fontSize * 1.44));
  const rightX = Math.round(Number(footnoteStyle?.rightX) || POSTER_LAYOUT.right);
  const bottomY = Math.round(Number(footnoteStyle?.bottomY) || 1772);
  const maxWidth = Math.round(Number(footnoteStyle?.maxWidth) || 760);
  const fontFamily = footnoteStyle?.fontFamily || '"Microsoft YaHei", "Noto Sans SC", sans-serif';
  const font = `400 ${fontSize}px ${fontFamily}`;

  if (ctx) ctx.font = font;
  const paragraphs = normalizedText.split('\n');
  const lines = paragraphs.flatMap((line) => wrapSingleParagraph(ctx, line, maxWidth, fontSize));

  let widest = 0;
  for (const line of lines) {
    widest = Math.max(widest, Math.ceil(measureLineWidth(ctx, line, fontSize)));
  }
  widest = Math.max(1, widest);

  const ascent = Math.ceil(fontSize * 0.84);
  const descent = Math.ceil(fontSize * 0.26);
  const lastBaselineY = bottomY - descent;
  const firstBaselineY = lastBaselineY - (lines.length - 1) * lineHeight;
  const pad = 4;
  const left = rightX - widest - pad;
  const top = firstBaselineY - ascent - pad;
  const right = rightX + pad;
  const bottom = lastBaselineY + descent + pad;

  return {
    lines,
    joinedText: lines.join('\n'),
    font,
    fontSize,
    lineHeight,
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

function drawFootnoteOnContext(ctx, layout, color, offsetX = 0, offsetY = 0) {
  ctx.save();
  ctx.font = layout.font;
  ctx.fillStyle = normalizeHexColor(color, '#1f1c1c');
  ctx.textAlign = 'right';
  ctx.textBaseline = 'alphabetic';
  layout.lines.forEach((line, index) => {
    const baselineY = layout.firstBaselineY + index * layout.lineHeight - offsetY;
    ctx.fillText(line, layout.rightX - offsetX, baselineY);
  });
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
  if (footnoteText.trim()) names.push(PSD_LAYER_NAMES.footnote);
  return names;
}

export function renderPostprocessPreview(canvas, rawProject, rawPostprocess, media = {}, {createCanvas = defaultCreateCanvas} = {}) {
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
    ctx.globalAlpha = postprocess.logo.opacity;
    ctx.drawImage(media.logoImage, rect.left, rect.top, rect.width, rect.height);
    ctx.restore();
  }

  const decDim = imageDimensions(media.decorationImage);
  if (postprocess.decoration.enabled && postprocess.decoration.asset && decDim.width > 0 && decDim.height > 0) {
    const rect = computeDecorationPlacement(postprocess.decoration, decDim.width, decDim.height);
    ctx.save();
    ctx.globalAlpha = postprocess.decoration.opacity;
    ctx.drawImage(media.decorationImage, rect.left, rect.top, rect.width, rect.height);
    ctx.restore();
  }

  const footnoteText = resolveFootnoteText(postprocess, project);
  const footnoteLayout = layoutFootnoteText(ctx, footnoteText, postprocess.footnoteStyle);
  if (footnoteLayout) {
    drawFootnoteOnContext(ctx, footnoteLayout, postprocess.footnoteStyle.color, 0, 0);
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

export function buildLayeredPsd(rawProject, rawPostprocess, media = {}, {createCanvas = defaultCreateCanvas} = {}) {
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

  // 3. Club Logo layer (tight positioned RGBA bounds preserving transparent edges).
  const logoDim = imageDimensions(media.logoImage);
  if (postprocess.logo.asset && logoDim.width > 0 && logoDim.height > 0) {
    const rect = computeLogoPlacement(postprocess.logo, logoDim.width, logoDim.height);
    const logoCanvas = createExportLayerCanvas(createCanvas, rect.width, rect.height);
    const logoCtx = logoCanvas.getContext('2d');
    logoCtx.drawImage(media.logoImage, 0, 0, rect.width, rect.height);
    children.push({
      name: PSD_LAYER_NAMES.logo,
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
      opacity: postprocess.logo.opacity,
      blendMode: 'normal',
      hidden: false,
      imageData: extractImageData(logoCanvas),
    });
  }

  // 4. Optional foreground decoration layer (included only when uploaded and enabled).
  const decDim = imageDimensions(media.decorationImage);
  if (postprocess.decoration.enabled && postprocess.decoration.asset && decDim.width > 0 && decDim.height > 0) {
    const rect = computeDecorationPlacement(postprocess.decoration, decDim.width, decDim.height);
    const decCanvas = createExportLayerCanvas(createCanvas, rect.width, rect.height);
    const decCtx = decCanvas.getContext('2d');
    decCtx.drawImage(media.decorationImage, 0, 0, rect.width, rect.height);
    children.push({
      name: PSD_LAYER_NAMES.decoration,
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
      opacity: postprocess.decoration.opacity,
      blendMode: 'normal',
      hidden: false,
      imageData: extractImageData(decCanvas),
    });
  }

  // 5. Editable Photoshop TySh text layer for bottom-right footnote + aligned raster preview.
  const compositeCanvas = createCanvas(POSTER_LAYOUT.width, POSTER_LAYOUT.height);
  const {footnoteLayout} = renderPostprocessPreview(compositeCanvas, project, postprocess, media, {createCanvas});
  if (footnoteLayout) {
    const {bounds} = footnoteLayout;
    const textCanvas = createCanvas(bounds.width, bounds.height);
    const textCtx = textCanvas.getContext('2d');
    drawFootnoteOnContext(textCtx, footnoteLayout, postprocess.footnoteStyle.color, bounds.left, bounds.top);
    const fillColor = hexToRgb(postprocess.footnoteStyle.color);

    children.push({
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
        transform: [1, 0, 0, 1, footnoteLayout.rightX, footnoteLayout.firstBaselineY],
        antiAlias: 'sharp',
        style: {
          font: {name: postprocess.footnoteStyle.psFontName || 'MicrosoftYaHei'},
          fontSize: footnoteLayout.fontSize,
          leading: footnoteLayout.lineHeight,
          autoLeading: false,
          fillColor,
        },
        paragraphStyle: {
          justification: 'right',
        },
      },
    });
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
