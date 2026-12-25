/* pdfdoc.js — pdf.js: فتح الملفات، رسم الصفحات و المصغرات. كل شي محلي. */

import * as pdfjsLib from '../vendor/pdfjs/pdf.min.js';

let workerSet = false;
function ensureWorker() {
  if (workerSet) return;
  try {
    const url = new URL('../vendor/pdfjs/pdf.worker.min.js', import.meta.url);
    pdfjsLib.GlobalWorkerOptions.workerPort = new Worker(url, { type: 'module' });
  } catch (_) { /* pdf.js كيدير fallback بلا worker */ }
  workerSet = true;
}

export function errText(e) {
  const name = e && (e.name || '');
  if (name === 'PasswordException') return 'الملف محمي بكلمة سر — ما كنقدرش نحلو بلا كلمة السر';
  if (name === 'InvalidPDFException') return 'هاد الملف ماشي PDF صحيح ولا خايب';
  return (e && e.message) ? e.message : 'خطأ ف قراية الملف';
}

export async function openPdf(bytes) {
  ensureWorker();
  const task = pdfjsLib.getDocument({
    data: new Uint8Array(bytes),
    isEvalSupported: false,
    disableAutoFetch: true,
    disableStream: true,
  });
  return task.promise;
}

export async function renderPage(jsDoc, pageNum, targetWidth) {
  const page = await jsDoc.getPage(pageNum);
  const base = page.getViewport({ scale: 1 });
  const scale = targetWidth / base.width;
  const vp = page.getViewport({ scale });
  const cv = document.createElement('canvas');
  cv.width = Math.max(1, Math.round(vp.width));
  cv.height = Math.max(1, Math.round(vp.height));
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, cv.width, cv.height);
  await page.render({ canvasContext: ctx, viewport: vp }).promise;
  return { canvas: cv, scale, rotation: page.rotate || 0, page };
}

export async function pageSize(jsDoc, pageNum) {
  const page = await jsDoc.getPage(pageNum);
  const vp = page.getViewport({ scale: 1 });
  return { w: vp.width, h: vp.height, rotation: page.rotate || 0 };
}
