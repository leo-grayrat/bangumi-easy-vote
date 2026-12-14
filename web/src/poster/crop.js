import Cropper from '../vendor/cropper/cropper.esm.js';
import {cropTransform} from './model.js';
import {POSTER_LAYOUT} from './renderer.js';

const width = POSTER_LAYOUT.visualWidth;
const height = POSTER_LAYOUT.rowHeight;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

// Translate the library's source-image rectangle to the existing saved crop format.
// The same rectangle is used by the poster renderer and the visual-plan preview.
export function cropFromRectangle(iw, ih, rect) {
  const base = cropTransform(iw, ih, width, height);
  const zoom = Math.max(1, base.sw / rect.width);
  const maxX = Math.max(0, iw - rect.width);
  const maxY = Math.max(0, ih - rect.height);
  return {
    zoom,
    offsetX: maxX > 1e-6 ? clamp(2 * rect.x / maxX - 1, -1, 1) : 0,
    offsetY: maxY > 1e-6 ? clamp(2 * rect.y / maxY - 1, -1, 1) : 0,
  };
}

export function mountPosterCrop(element, sourceImage, initialCrop, {ready, change}) {
  const iw = sourceImage.naturalWidth;
  const ih = sourceImage.naturalHeight;
  const maxZoom = Math.max(4, initialCrop.zoom);
  let cropper;
  let active = false;
  let destroyed = false;
  let applying = false;
  element.src = sourceImage.currentSrc || sourceImage.src;

  function publish() {
    if (!active || destroyed || applying) return;
    const rect = cropper.getData();
    if (rect.width > 0 && rect.height > 0) change(cropFromRectangle(iw, ih, rect));
  }

  function setCrop(crop,notify = true) {
    if (!active || destroyed) return;
    const rect = cropTransform(iw, ih, width, height, {
      ...crop, zoom: clamp(crop.zoom, 1, maxZoom),
    });
    const box = cropper.getCropBoxData();
    const ratio = box.width / rect.sw;
    applying = true;
    cropper.setCanvasData({
      width: iw * ratio,
      left: box.left - rect.sx * ratio,
      top: box.top - rect.sy * ratio,
    });
    applying = false;
    if (notify) publish();
  }

  cropper = new Cropper(element, {
    aspectRatio: width / height,
    viewMode: 3,
    dragMode: 'move',
    autoCropArea: 1,
    cropBoxMovable: false,
    cropBoxResizable: false,
    toggleDragModeOnDblclick: false,
    rotatable: false,
    scalable: false,
    checkOrientation: false,
    minContainerWidth: 0,
    minContainerHeight: 0,
    background: false,
    modal: false,
    center: false,
    highlight: false,
    ready() {
      queueMicrotask(() => {
        if (destroyed) return;
        const container = cropper.getContainerData();
        const boxWidth = Math.min(container.width, container.height * width / height);
        const boxHeight = boxWidth * height / width;
        cropper.setCropBoxData({
          left: (container.width - boxWidth) / 2,
          top: (container.height - boxHeight) / 2,
          width: boxWidth,
          height: boxHeight,
        });
        active = true;
        setCrop(initialCrop,false);
        ready();
      });
    },
    crop: publish,
    zoom(event) {
      if (!active) return;
      const box = cropper.getCropBoxData();
      const base = cropTransform(iw, ih, width, height);
      if (event.detail.ratio > box.width / base.sw * maxZoom) event.preventDefault();
    },
  });

  return {
    setCrop,
    destroy() {
      destroyed = true;
      cropper.destroy();
      element.removeAttribute('src');
    },
  };
}
