import test from 'node:test';
import assert from 'node:assert/strict';
import {HEADER_TITLE_BAR, POSTER_LAYOUT, renderPoster, rowAtCanvasPoint} from '../../web/src/poster/renderer.js';

function createPixelCanvas(width = 1200, height = 1800) {
  let w = width;
  let h = height;
  let data = new Uint8ClampedArray(w * h * 4);

  function parseColor(style) {
    const str = String(style ?? '').trim().toLowerCase();
    if (str.startsWith('#') && str.length === 7) {
      return [
        Number.parseInt(str.slice(1, 3), 16),
        Number.parseInt(str.slice(3, 5), 16),
        Number.parseInt(str.slice(5, 7), 16),
        255,
      ];
    }
    const rgba = str.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/);
    if (rgba) {
      return [
        Math.round(Number(rgba[1])),
        Math.round(Number(rgba[2])),
        Math.round(Number(rgba[3])),
        rgba[4] === undefined ? 255 : Math.round(Number(rgba[4]) * 255),
      ];
    }
    return [120, 120, 120, 255];
  }

  const ctx = {
    fillStyle: '#000000',
    strokeStyle: '#000000',
    globalAlpha: 1,
    filter: 'none',
    font: '16px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    lineWidth: 1,
    save() {},
    restore() {
      this.globalAlpha = 1;
      this.filter = 'none';
    },
    beginPath() {},
    rect() {},
    clip() {},
    moveTo() {},
    lineTo() {},
    closePath() {},
    fill() {},
    createLinearGradient() {
      return {addColorStop() {}};
    },
    measureText(text) {
      return {
        width: String(text ?? '').length * 14,
        actualBoundingBoxAscent: 14,
        actualBoundingBoxDescent: 4,
      };
    },
    clearRect(x, y, rw, rh) {
      const x0 = Math.max(0, Math.floor(x));
      const y0 = Math.max(0, Math.floor(y));
      const x1 = Math.min(w, Math.ceil(x + rw));
      const y1 = Math.min(h, Math.ceil(y + rh));
      for (let py = y0; py < y1; py += 1) {
        for (let px = x0; px < x1; px += 1) {
          const idx = (py * w + px) * 4;
          data[idx] = 0;
          data[idx + 1] = 0;
          data[idx + 2] = 0;
          data[idx + 3] = 0;
        }
      }
    },
    fillRect(x, y, rw, rh) {
      if (typeof this.fillStyle !== 'string') return;
      const [r, g, b, a] = parseColor(this.fillStyle);
      if (a === 0) return;
      const x0 = Math.max(0, Math.floor(x));
      const y0 = Math.max(0, Math.floor(y));
      const x1 = Math.min(w, Math.floor(x + rw));
      const y1 = Math.min(h, Math.floor(y + rh));
      for (let py = y0; py < y1; py += 1) {
        for (let px = x0; px < x1; px += 1) {
          const idx = (py * w + px) * 4;
          data[idx] = r;
          data[idx + 1] = g;
          data[idx + 2] = b;
          data[idx + 3] = a;
        }
      }
    },
    fillText() {},
    strokeText() {},
    drawImage() {},
    getImageData(sx, sy, sw, sh) {
      if (sx === 0 && sy === 0 && sw === w && sh === h) {
        return {width: w, height: h, data: new Uint8ClampedArray(data)};
      }
      const out = new Uint8ClampedArray(sw * sh * 4);
      for (let py = 0; py < sh; py += 1) {
        for (let px = 0; px < sw; px += 1) {
          const srcIdx = ((sy + py) * w + (sx + px)) * 4;
          const dstIdx = (py * sw + px) * 4;
          out[dstIdx] = data[srcIdx];
          out[dstIdx + 1] = data[srcIdx + 1];
          out[dstIdx + 2] = data[srcIdx + 2];
          out[dstIdx + 3] = data[srcIdx + 3];
        }
      }
      return {width: sw, height: sh, data: out};
    },
  };

  return {
    get width() { return w; },
    set width(next) { w = next; data = new Uint8ClampedArray(w * h * 4); },
    get height() { return h; },
    set height(next) { h = next; data = new Uint8ClampedArray(w * h * 4); },
    getContext(kind) { return kind === '2d' ? ctx : null; },
    pixelAt(x, y) {
      const idx = (y * w + x) * 4;
      return [data[idx], data[idx + 1], data[idx + 2], data[idx + 3]];
    },
  };
}

test('renderer geometry matches calibrated reference layout', () => {
  assert.equal(POSTER_LAYOUT.width, 1200);
  assert.equal(POSTER_LAYOUT.height, 1800);
  assert.equal(POSTER_LAYOUT.visualWidth, 699);
  assert.equal(POSTER_LAYOUT.rowHeight, 136);
  assert.deepEqual(POSTER_LAYOUT.rowY, [168,317,467,616,766,915,1065,1214,1364,1514]);
  assert.equal(POSTER_LAYOUT.statsX, 831);
  assert.equal(POSTER_LAYOUT.right, 1176);
  assert.deepEqual(HEADER_TITLE_BAR, {x: 344, y: 0, width: 856, height: 146});
});

test('rowAtCanvasPoint maps rank, visual and stats area to same row', () => {
  assert.equal(rowAtCanvasPoint(30, 170), 0);
  assert.equal(rowAtCanvasPoint(500, 170), 0);
  assert.equal(rowAtCanvasPoint(1000, 170), 0);
  assert.equal(rowAtCanvasPoint(1000, 1520), 9);
  assert.equal(rowAtCanvasPoint(10, 170), null);
  assert.equal(rowAtCanvasPoint(1000, 310), null);
});

test('headerBackgroundColor recolors only the 856x146 title bar and keeps brand, rows, stats, and footer intact', () => {
  const sampleProject = {
    mode: 'red',
    title: '7月新番完结评分 TOP 10',
    subtitle: 'SEASON FINALE TOP 10 ANIME',
    comparisonLabel: 'VS BANGUMI',
    thresholds: {scoreBgmDown: 0, scoreBgmUp: 0.7},
    style: {
      fontFamilies: {
        headerTitle: 'sans-serif',
        headerSubtitle: 'sans-serif',
        anime: 'sans-serif',
        rank: 'sans-serif',
        label: 'sans-serif',
        metric: 'sans-serif',
        trendDelta: 'sans-serif',
        aux: 'sans-serif',
      },
      fontSizes: {
        headerTitle: 60,
        headerSubtitle: 34,
        anime: 36,
        animeSmall: 31,
        rank: 74,
        label: 14,
        metric: 46,
        trendDelta: 34,
        aux: 14,
      },
      headerLineGap: 18,
      deltaMinusYOffset: 4,
    },
    items: [
      {id: '1', title: '作品 A', score: 8.8, voters: 20, bgmScore: 7.9, brightness: 0.78, crop: {zoom: 1, offsetX: 0, offsetY: 0}},
      {id: '4', title: '作品 D', score: 8.1, voters: 16, bgmScore: 7.8, brightness: 0.78, crop: {zoom: 1, offsetX: 0, offsetY: 0}},
    ],
  };

  const baseline = createPixelCanvas();
  const recolored = createPixelCanvas();
  renderPoster(baseline, sampleProject);
  renderPoster(recolored, sampleProject, {headerBackgroundColor: '#1d4e89'});

  // Left brand block (0..343 x 0..145) stays coral #ff6671.
  assert.deepEqual(baseline.pixelAt(100, 50), [255, 102, 113, 255]);
  assert.deepEqual(recolored.pixelAt(100, 50), [255, 102, 113, 255]);
  assert.deepEqual(recolored.pixelAt(343, 145), [255, 102, 113, 255]);

  // Right title bar (344..1199 x 0..145 = 856x146) changes from #000000 to #1d4e89.
  assert.deepEqual(baseline.pixelAt(344, 0), [0, 0, 0, 255]);
  assert.deepEqual(recolored.pixelAt(344, 0), [29, 78, 137, 255]);
  assert.deepEqual(recolored.pixelAt(1199, 145), [29, 78, 137, 255]);

  // Every single pixel outside x: 344..1199, y: 0..145 is byte-for-byte identical.
  const basePixels = baseline.getContext('2d').getImageData(0, 0, 1200, 1800).data;
  const newPixels = recolored.getContext('2d').getImageData(0, 0, 1200, 1800).data;
  for (let y = 0; y < 1800; y += 1) {
    for (let x = 0; x < 1200; x += 1) {
      const inTitleBar = x >= 344 && x < 1200 && y >= 0 && y < 146;
      const idx = (y * 1200 + x) * 4;
      if (inTitleBar) {
        assert.deepEqual([newPixels[idx], newPixels[idx + 1], newPixels[idx + 2], newPixels[idx + 3]], [29, 78, 137, 255]);
      } else {
        assert.equal(newPixels[idx], basePixels[idx]);
        assert.equal(newPixels[idx + 1], basePixels[idx + 1]);
        assert.equal(newPixels[idx + 2], basePixels[idx + 2]);
        assert.equal(newPixels[idx + 3], basePixels[idx + 3]);
      }
    }
  }
});
