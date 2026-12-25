/* ops.js — العمليات على PDF. كلها كتخدم فالميموري، ما كاين حتى طلب شبكة. */

import { PDFDocument, degrees, rgb, StandardFonts } from '../vendor/pdf-lib.esm.min.js';
import * as CT from './canvastext.js';
import * as PD from './pdfdoc.js';

export async function loadLib(bytes) {
  return PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
}

/* ---------------- ضم ---------------- */
export async function mergeBytes(list) {
  const out = await PDFDocument.create();
  for (const bytes of list) {
    const src = await loadLib(bytes);
    const pages = await out.copyPages(src, src.getPageIndices());
    for (const p of pages) out.addPage(p);
  }
  return out.save();
}

/* ---------------- تقسيم / استخراج ---------------- */
export function parseRanges(input, max) {
  const out = [];
  const clean = String(input).replace(/[،؛]/g, ',');
  for (const part of clean.split(',')) {
    const t = part.trim();
    if (!t) continue;
    const m = t.match(/^(\d+)\s*(?:[-–—]\s*(\d+))?$/);
    if (!m) throw new Error(`«${t}» ماشي رقم صفحة`);
    let a = parseInt(m[1], 10);
    let b = m[2] ? parseInt(m[2], 10) : a;
    if (a > b) [a, b] = [b, a];
    a = Math.max(1, a); b = Math.min(max, b);
    if (a > max || b < 1) continue;
    out.push([a, b]);
  }
  if (!out.length) throw new Error('ما كاين حتى صفحة ف هاد المجال');
  return out;
}

export async function extractBytes(bytes, ranges) {
  const src = await loadLib(bytes);
  const total = src.getPageCount();
  const idx = [];
  for (const [a, b] of ranges) {
    for (let i = a; i <= b; i++) if (i >= 1 && i <= total) idx.push(i - 1);
  }
  const out = await PDFDocument.create();
  const pages = await out.copyPages(src, idx);
  pages.forEach(p => out.addPage(p));
  return out.save();
}

export async function splitEveryPage(bytes) {
  const src = await loadLib(bytes);
  const total = src.getPageCount();
  const out = [];
  for (let i = 0; i < total; i++) {
    const d = await PDFDocument.create();
    const [p] = await d.copyPages(src, [i]);
    d.addPage(p);
    out.push(await d.save());
  }
  return out;
}

/* ---------------- ترتيب / حذف / تدوير ---------------- */
export async function organizeBytes(bytes, { order, rotations = {}, deleted = [] }) {
  const src = await loadLib(bytes);
  const srcPages = src.getPages();
  const keep = order.filter(i => !deleted.includes(i));
  if (!keep.length) throw new Error('ما خليتي حتى صفحة');
  const out = await PDFDocument.create();
  const pages = await out.copyPages(src, keep);
  keep.forEach((srcIdx, k) => {
    const p = pages[k];
    const extra = rotations[srcIdx] || 0;
    if (extra) {
      const base = srcPages[srcIdx].getRotation().angle || 0;
      p.setRotation(degrees(((base + extra) % 360 + 360) % 360));
    }
    out.addPage(p);
  });
  return out.save();
}

/* ---------------- صور ← PDF ---------------- */
const A4 = [595.28, 841.89];
export async function imagesToPdf(items, { mode = 'a4', margin = 0 } = {}) {
  const out = await PDFDocument.create();
  for (const it of items) {
    let img;
    try { img = await out.embedJpg(it.bytes); }
    catch (_) { img = await out.embedPng(it.bytes); }
    const m = Math.max(0, margin);
    if (mode === 'auto') {
      const w = (it.w * 72) / 96, h = (it.h * 72) / 96;
      const page = out.addPage([w + m * 2, h + m * 2]);
      page.drawImage(img, { x: m, y: m, width: w, height: h });
    } else {
      const page = out.addPage(A4);
      const availW = A4[0] - m * 2, availH = A4[1] - m * 2;
      const s = Math.min(availW / it.w, availH / it.h);
      const w = it.w * s, h = it.h * s;
      page.drawImage(img, { x: (A4[0] - w) / 2, y: (A4[1] - h) / 2, width: w, height: h });
    }
  }
  return out.save();
}

/* ---------------- علامة مائية ---------------- */
export async function watermarkBytes(bytes, {
  text, size = 34, opacity = 0.16, angle = -30, color = '#5b6675', tiled = false,
}) {
  const png = await CT.textPngBytes(text, { size: size * 3, color, angle });
  if (!png) throw new Error('كتب شي حاجة ف العلامة المائية');
  const doc = await loadLib(bytes);
  const img = await doc.embedPng(png.bytes);
  // نقطة لكل بكسل: كنسندو على علو النص قبل الميلان
  const k = (size * 1.5) / png.baseH;

  for (const page of doc.getPages()) {
    const pw = page.getWidth(), ph = page.getHeight();
    let hPt = png.h * k;
    let wPt = png.w * k;
    // ما تخليش العلامة تفوت 80% من العرض و 40% من الطول
    if (wPt > pw * 0.8) { const k = (pw * 0.8) / wPt; wPt *= k; hPt *= k; }
    if (hPt > ph * 0.4) { const k = (ph * 0.4) / hPt; wPt *= k; hPt *= k; }

    if (!tiled) {
      page.drawImage(img, {
        x: (pw - wPt) / 2, y: (ph - hPt) / 2, width: wPt, height: hPt, opacity,
      });
    } else {
      const stepX = wPt * 1.45, stepY = hPt * 2.1;
      let row = 0;
      for (let y = -hPt; y < ph + hPt; y += stepY, row++) {
        const shift = row % 2 ? stepX / 2 : 0;
        for (let x = -wPt + shift; x < pw + wPt; x += stepX) {
          page.drawImage(img, { x, y, width: wPt, height: hPt, opacity });
        }
      }
    }
  }
  return doc.save();
}

/* ---------------- أرقام الصفحات ---------------- */
export async function pageNumbersBytes(bytes, {
  pos = 'bottom-center', start = 1, size = 11, color = [0.16, 0.18, 0.22], showTotal = false,
} = {}) {
  const doc = await loadLib(bytes);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const pages = doc.getPages();
  const last = start + pages.length - 1;
  const m = 26;

  pages.forEach((page, i) => {
    const n = start + i;
    const label = showTotal ? `${n} / ${last}` : `${n}`;
    const w = font.widthOfTextAtSize(label, size);
    const pw = page.getWidth(), ph = page.getHeight();
    let x, y;
    if (pos === 'bottom-right') { x = pw - m - w; y = m; }
    else if (pos === 'bottom-left') { x = m; y = m; }
    else if (pos === 'top-center') { x = (pw - w) / 2; y = ph - m - size; }
    else { x = (pw - w) / 2; y = m; }
    page.drawText(label, { x, y, size, font, color: rgb(color[0], color[1], color[2]) });
  });
  return doc.save();
}

/* ---------------- ضغط ---------------- */
export async function compressBytes(bytes, { dpi = 130, quality = 0.68, onProgress } = {}) {
  const js = await PD.openPdf(bytes);
  const out = await PDFDocument.create();
  try {
    for (let i = 1; i <= js.numPages; i++) {
      const { canvas } = await PD.renderPage(js, i, (595.28 / 72) * dpi);
      const blobBytes = await CT.toBytes(canvas, 'image/jpeg', quality);
      const img = await out.embedJpg(blobBytes);
      const w = (canvas.width / dpi) * 72;
      const h = (canvas.height / dpi) * 72;
      const page = out.addPage([w, h]);
      page.drawImage(img, { x: 0, y: 0, width: w, height: h });
      if (onProgress) onProgress(i, js.numPages);
      canvas.width = canvas.height = 0;
    }
  } finally {
    try { js.destroy(); } catch (_) {}
  }
  return out.save();
}

/* ---------------- لصق طبقة التعليق/النص/التوقيع ---------------- */
/**
 * @param {Uint8Array} bytes
 * @param {{pageIndex:number, canvas:HTMLCanvasElement}[]} layers
 *   canvas بالاتجاه غير المدوّر ديال الصفحة (التحويل كيتدار قبل).
 */
export async function commitLayers(bytes, layers) {
  const doc = await loadLib(bytes);
  const pages = doc.getPages();
  for (const layer of layers) {
    const page = pages[layer.pageIndex];
    if (!page) continue;
    const crop = CT.cropToAlpha(layer.canvas, 3);
    if (!crop) continue;
    const png = await doc.embedPng(await CT.toBytes(crop.canvas, 'image/png'));
    const pw = page.getWidth(), ph = page.getHeight();
    const cw = layer.canvas.width, ch = layer.canvas.height;
    const w = (crop.w / cw) * pw;
    const h = (crop.h / ch) * ph;
    const x = (crop.x / cw) * pw;
    const y = ph - ((crop.y + crop.h) / ch) * ph;
    page.drawImage(png, { x, y, width: w, height: h });
  }
  return doc.save();
}
