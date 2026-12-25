/* canvastext.js — رسم النص (بالعربية) على canvas و تحويله لصورة.
   pdf-lib ما كيلحمش الحروف العربية، دونك كل نص كنرسمه هنا فالـcanvas
   (اللي كيدير shaping و bidi بوحدو) و كنحطو فالصفحة كصورة شفافة. */

export const FONT_STACK = '"Milaf Arabic","Noto Naskh Arabic","Noto Sans Arabic","Geeza Pro",Tahoma,Arial,sans-serif';

let fontsReady = false;
export async function ensureFonts() {
  if (fontsReady) return;
  try {
    if (document.fonts && document.fonts.load) {
      await Promise.all([
        document.fonts.load('400 48px "Milaf Arabic"'),
        document.fonts.load('600 48px "Milaf Arabic"'),
      ]);
    }
  } catch (_) { /* الخط النظامي كيبقى كافي */ }
  fontsReady = true;
}

const RTL_RE = /[\u0590-\u05FF\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
export function dirOf(text) { return RTL_RE.test(text) ? 'rtl' : 'ltr'; }

export function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.ceil(w));
  c.height = Math.max(1, Math.ceil(h));
  return c;
}

export function toBytes(cv, type = 'image/png', quality) {
  return new Promise((resolve, reject) => {
    cv.toBlob(b => {
      if (!b) return reject(new Error('ما قدرتش نحول الصورة'));
      b.arrayBuffer().then(buf => resolve(new Uint8Array(buf)), reject);
    }, type, quality);
  });
}

/** يحيد الحواف الفارغة (شفافة) و يرجع canvas مقصوص مع موقع القص. */
export function cropToAlpha(src, pad = 0) {
  const W = src.width, H = src.height;
  const data = src.getContext('2d').getImageData(0, 0, W, H).data;
  let minX = W, minY = H, maxX = -1, maxY = -1;
  for (let y = 0; y < H; y++) {
    const row = y * W * 4;
    for (let x = 0; x < W; x++) {
      if (data[row + x * 4 + 3] > 6) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return null;
  minX = Math.max(0, minX - pad); minY = Math.max(0, minY - pad);
  maxX = Math.min(W - 1, maxX + pad); maxY = Math.min(H - 1, maxY + pad);
  const w = maxX - minX + 1, h = maxY - minY + 1;
  const out = canvas(w, h);
  out.getContext('2d').drawImage(src, minX, minY, w, h, 0, 0, w, h);
  return { canvas: out, x: minX, y: minY, w, h };
}

export function rotateCanvas(src, angleDeg) {
  if (!angleDeg) return src;
  const a = (angleDeg * Math.PI) / 180;
  const c = Math.abs(Math.cos(a)), s = Math.abs(Math.sin(a));
  const W = Math.ceil(src.width * c + src.height * s);
  const H = Math.ceil(src.width * s + src.height * c);
  const out = canvas(W, H);
  const ctx = out.getContext('2d');
  ctx.translate(W / 2, H / 2);
  ctx.rotate(a);
  ctx.drawImage(src, -src.width / 2, -src.height / 2);
  return out;
}

function wrapLines(ctx, text, maxWidth) {
  const paragraphs = String(text).split('\n');
  if (!maxWidth) return paragraphs;
  const out = [];
  for (const p of paragraphs) {
    const words = p.split(/\s+/).filter(Boolean);
    if (!words.length) { out.push(''); continue; }
    let line = words[0];
    for (let i = 1; i < words.length; i++) {
      const test = line + ' ' + words[i];
      if (ctx.measureText(test).width <= maxWidth) line = test;
      else { out.push(line); line = words[i]; }
    }
    out.push(line);
  }
  return out;
}

/**
 * يرسم نص على canvas شفاف و يرجعه مقصوص على الحبر.
 * @returns {{canvas:HTMLCanvasElement, dx:number, dy:number, w:number, h:number}|null}
 *   dx/dy = موقع الحبر داخل صندوق النص (بالبكسل)، باش نقدرو نحطوه فين ما تأشر.
 */
export function textImage(text, opts = {}) {
  const {
    size = 64, color = '#111111', weight = 400,
    lineHeight = 1.55, maxWidth = 0, angle = 0, padding = 0.12,
  } = opts;
  const str = String(text ?? '');
  if (!str.trim()) return null;

  const dir = opts.dir || dirOf(str);
  const pad = Math.round(size * padding) + 4;

  const probe = canvas(8, 8).getContext('2d');
  probe.font = `${weight} ${size}px ${FONT_STACK}`;
  const lines = wrapLines(probe, str, maxWidth);
  const lineH = size * lineHeight;
  let maxW = 1;
  for (const l of lines) maxW = Math.max(maxW, probe.measureText(l).width);

  const box = canvas(maxW + pad * 2, lineH * lines.length + pad * 2);
  const ctx = box.getContext('2d');
  ctx.font = `${weight} ${size}px ${FONT_STACK}`;
  ctx.fillStyle = color;
  ctx.textBaseline = 'middle';
  ctx.direction = dir;
  ctx.textAlign = dir === 'rtl' ? 'right' : 'left';
  const x = dir === 'rtl' ? box.width - pad : pad;

  lines.forEach((l, i) => {
    const y = pad + lineH * i + lineH / 2;
    ctx.fillText(l, x, y);
  });

  const cropped = cropToAlpha(box, 2);
  if (!cropped) return null;

  if (angle) {
    const rot = rotateCanvas(cropped.canvas, angle);
    const c2 = cropToAlpha(rot, 2) || { canvas: rot, w: rot.width, h: rot.height, x: 0, y: 0 };
    // baseW/baseH: قياس النص قبل الميلان، باش الحجم ف الـPDF يبقى صحيح
    return { canvas: c2.canvas, dx: 0, dy: 0, w: c2.w, h: c2.h, baseW: cropped.w, baseH: cropped.h };
  }
  return cropped;
}

/** نص للـPDF: صورة شفافة جاهزة للـembed. */
export async function textPngBytes(text, opts = {}) {
  await ensureFonts();
  const img = textImage(text, opts);
  if (!img) return null;
  const bytes = await toBytes(img.canvas, 'image/png');
  return {
    bytes, w: img.w, h: img.h, canvas: img.canvas, dx: img.dx, dy: img.dy,
    baseW: img.baseW || img.w, baseH: img.baseH || img.h,
  };
}
