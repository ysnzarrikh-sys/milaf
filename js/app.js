/* مِلَف — app.js
   كل شي كيوقع ف هاد الصفحة: ما كاين حتى طلب شبكة، حتى تحليلة، حتى حساب. */

import * as PD from './pdfdoc.js';
import * as OPS from './ops.js';
import * as CT from './canvastext.js';
import { zipStore } from './zip.js';

const $ = (s, r = document) => r.querySelector(s);
let hasDraft = false;
const TEST = new URLSearchParams(location.search).has('test');

/* ------------------------------------------------------------------ */
/*  الحالة                                                             */
/* ------------------------------------------------------------------ */

const S = { files: [], curId: null };
const cur = () => S.files.find(f => f.id === S.curId) || null;
let uid = 0;
const nid = () => 'f' + Date.now().toString(36) + '-' + (++uid).toString(36).padStart(5, '0') + '-' + Math.random().toString(36).slice(2);

const fmtSize = n => (n < 1024 ? n + ' B' : n < 1048576 ? Math.round(n / 1024) + ' KB' : (n / 1048576).toFixed(2) + ' MB');

function ltr(text) {
  const s = document.createElement('span');
  s.dir = 'ltr';
  s.style.unicodeBidi = 'isolate';
  s.textContent = text;
  return s;
}

function pagesWord(n) { return n === 1 ? 'صفحة' : 'صفحات'; }

function metaLine(pages, size) {
  const s = document.createElement('span');
  s.className = 'meta';
  s.append(document.createTextNode(`${pages} ${pagesWord(pages)} · `), ltr(size));
  return s;
}

function mk(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

/* ------------------------------------------------------------------ */
/*  انتظار / تنبيه                                                     */
/* ------------------------------------------------------------------ */

let busyDepth = 0;
function busy(on, text) {
  busyDepth = Math.max(0, busyDepth + (on ? 1 : -1));
  const b = $('#busy');
  if (busyDepth) { $('#busyText').textContent = text || 'كنخدم…'; b.hidden = false; }
  else b.hidden = true;
}
function busyText(text) { if (busyDepth) $('#busyText').textContent = text; }

let toastTimer = 0;
function toast(msg, ms = 2800) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.toggle('over-sheet', !$('#sheet').hidden);
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}

/* ------------------------------------------------------------------ */
/*  الملفات                                                            */
/* ------------------------------------------------------------------ */

// Store the actual PDF bytes, not PDF.js handles or just file names. No uploads.
let workspaceDB = null;
let pendingWrites = 0;
const unsaved = new Set();

function storageWarning() {
  toast('ما قدرناش نحفظو التغييرات فهاد المتصفح. حمّل الملف قبل ما تسد الصفحة.', 7000);
}

function openWorkspace() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('milaf-workspace', 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('files', { keyPath: 'id' });
      req.result.createObjectStore('meta');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function restoreWorkspace() {
  workspaceDB = await openWorkspace();
  const tx = workspaceDB.transaction(['files', 'meta'], 'readonly');
  const filesReq = tx.objectStore('files').getAll();
  const selectedReq = tx.objectStore('meta').get('current');
  await new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error);
  });
  let failed = false;
  for (const record of filesReq.result.sort((a, b) => a.id.localeCompare(b.id))) {
    try {
      const js = await PD.openPdf(record.bytes);
      S.files.push({ ...record, size: record.bytes.length, pageCount: js.numPages, js });
    } catch (_) { failed = true; }
  }
  S.curId = S.files.some(f => f.id === selectedReq.result) ? selectedReq.result : S.files.at(-1)?.id ?? null;
  if (failed) toast('بعض الملفات المحفوظة ما تحلوش.', 5500);
}

async function saveWorkspace(file = null, removedId = null) {
  const key = file?.id ?? removedId ?? 'current';
  pendingWrites++;
  try {
    if (!workspaceDB) throw new Error('Local storage unavailable');
    const tx = workspaceDB.transaction(['files', 'meta'], 'readwrite');
    const done = new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
    });
    const files = tx.objectStore('files');
    if (removedId) files.delete(removedId);
    if (file) {
      const { id, name, bytes, pageCount, size, history } = file;
      files.put({ id, name, bytes, pageCount, size, history });
    }
    tx.objectStore('meta').put(S.curId, 'current');
    await done;
    unsaved.delete(key);
    return true;
  } catch (_) {
    unsaved.add(key);
    storageWarning();
    return false;
  } finally { pendingWrites--; }
}

/* مفتاح/قيمة فمخزن meta: للتوقيع المحفوظ و أي حاجة صغيرة خرى */
function metaGet(key) {
  return new Promise((resolve) => {
    try {
      if (!workspaceDB) return resolve(null);
      const tx = workspaceDB.transaction('meta', 'readonly');
      const req = tx.objectStore('meta').get(key);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => resolve(null);
    } catch (_) { resolve(null); }
  });
}
function metaPut(key, value) {
  return new Promise((resolve) => {
    try {
      if (!workspaceDB) return resolve(false);
      const tx = workspaceDB.transaction('meta', 'readwrite');
      if (value === null || value === undefined) tx.objectStore('meta').delete(key);
      else tx.objectStore('meta').put(value, key);
      tx.oncomplete = () => resolve(true);
      tx.onabort = () => resolve(false);
    } catch (_) { resolve(false); }
  });
}

async function addPdfs(fileList) {
  const arr = Array.from(fileList).filter(f => /\.pdf$/i.test(f.name) || f.type === 'application/pdf');
  if (!arr.length) return toast('ما لقيت حتى PDF ف اللي ختاريتي');
  busy(true, 'كنقرا الملفات…');
  let added = 0;
  try {
    for (const f of arr) {
      const bytes = new Uint8Array(await f.arrayBuffer());
      let js;
      try { js = await PD.openPdf(bytes); }
      catch (e) { toast(`${f.name}: ${PD.errText(e)}`, 4200); continue; }
      const file = {
        id: nid(), name: f.name.replace(/\.pdf$/i, ''), bytes, size: bytes.length,
        pageCount: js.numPages, js, history: [],
      };
      S.files.push(file);
      S.curId = file.id;
      added++;
      await saveWorkspace(file);
    }
    if (added) render();
  } finally { busy(false); }
}

function removeFile(id) {
  const i = S.files.findIndex(f => f.id === id);
  if (i < 0) return;
  const f = S.files[i];
  try { f.js && f.js.destroy && f.js.destroy(); } catch (_) {}
  S.files.splice(i, 1);
  if (S.curId === id) S.curId = S.files.length ? S.files[Math.min(i, S.files.length - 1)].id : null;
  render();
  saveWorkspace(null, id);
}

function setCurrent(id) { S.curId = id; render(); saveWorkspace(); }

/** كتطبق عملية على الملف الحالي، و كتسجل نسخة للتراجع. */
async function applyOp(label, producer) {
  const f = cur();
  if (!f) return false;
  busy(true, 'كنخدم…');
  try {
    const out = await producer(f.bytes);
    const bytes = out instanceof Uint8Array ? out : new Uint8Array(out);
    const js = await PD.openPdf(bytes);
    f.history.push({ bytes: f.bytes, size: f.size, pageCount: f.pageCount, label });
    if (f.history.length > 6) f.history.shift();
    try { f.js && f.js.destroy && f.js.destroy(); } catch (_) {}
    f.bytes = bytes; f.size = bytes.length; f.pageCount = js.numPages; f.js = js;
    render();
    if (await saveWorkspace(f)) toast(label + ' ✓');
    return true;
  } catch (e) {
    console.error(e);
    toast('ما قدرتش: ' + (e && e.message ? e.message : e), 4000);
    return false;
  } finally { busy(false); }
}

async function undo() {
  const f = cur();
  if (!f || !f.history.length) return;
  const h = f.history[f.history.length - 1];
  busy(true, 'كنرجع…');
  try {
    const js = await PD.openPdf(h.bytes);
    try { f.js && f.js.destroy && f.js.destroy(); } catch (_) {}
    f.history.pop();
    f.bytes = h.bytes; f.size = h.size; f.pageCount = h.pageCount; f.js = js;
    render();
    if (await saveWorkspace(f)) toast('رجعت للنسخة اللي قبل');
  } catch (e) {
    toast(PD.errText(e), 4000);
  } finally { busy(false); }
}

/* ------------------------------------------------------------------ */
/*  الرسم                                                              */
/* ------------------------------------------------------------------ */

function render() {
  const files = S.files;
  const f = cur();

  $('#filesCard').hidden = files.length === 0;
  $('#filesMeta').textContent = files.length ? `${files.length} ملف` : '';
  const list = $('#fileList');
  list.innerHTML = '';
  for (const file of files) {
    const li = mk('li', 'fileitem' + (file.id === S.curId ? ' on' : ''));
    const main = mk('button', 'fi-main');
    main.type = 'button';
    const fiMeta = metaLine(file.pageCount, fmtSize(file.size));
    fiMeta.classList.add('fi-meta');
    main.append(mk('span', 'fi-name', file.name + '.pdf'), fiMeta);
    main.onclick = () => setCurrent(file.id);
    const del = mk('button', 'fi-del');
    del.type = 'button';
    del.setAttribute('aria-label', 'حيد الملف');
    del.innerHTML = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M5 7h14M10 7V5h4v2M7 7l1 13h8l1-13"/></svg>';
    del.onclick = (e) => { e.stopPropagation(); removeFile(file.id); };
    li.append(main, del);
    list.append(li);
  }

  $('#currentCard').hidden = !f;
  $('#tools').hidden = !f;
  $('#btnUndo').hidden = !(f && f.history.length);
  $('#btnShare').hidden = !canShare();

  if (f) {
    $('#curName').textContent = f.name + '.pdf';
    const cm = metaLine(f.pageCount, fmtSize(f.size));
    cm.id = 'curMeta';
    const oldMeta = $('#curMeta');
    oldMeta.replaceWith(cm);
    renderStrip(f);
  }
}

let stripToken = 0;
async function renderStrip(f) {
  const token = ++stripToken;
  const strip = $('#pageStrip');
  strip.innerHTML = '';
  const note = mk('div', 'loading', 'كنحضر الصفحات…');
  strip.append(note);
  const max = Math.min(f.pageCount, 30);
  for (let p = 1; p <= max; p++) {
    if (token !== stripToken) return;
    try {
      const { canvas } = await PD.renderPage(f.js, p, 300);
      if (token !== stripToken) return;
      const box = mk('div', 'pthumb');
      canvas.style.width = '100%';
      box.append(canvas, mk('span', 'num', String(p)));
      strip.insertBefore(box, note);
    } catch (_) { /* صفحة خايبة: كنكملو */ }
  }
  note.remove();
  if (f.pageCount > max) strip.append(mk('div', 'loading', `+${f.pageCount - max} صفحة`));
}

/* ------------------------------------------------------------------ */
/*  الطبقة السفلية (sheet)                                             */
/* ------------------------------------------------------------------ */

let sheetCloser = null;
let sheetTimer = 0;
function openSheet(title, body, foot, onClose) {
  clearTimeout(sheetTimer);
  $('#sheetTitle').textContent = title;
  const b = $('#sheetBody');
  b.innerHTML = '';
  (Array.isArray(body) ? body : [body]).forEach(n => n && b.append(n));
  const ft = $('#sheetFoot');
  ft.innerHTML = '';
  const footNodes = (Array.isArray(foot) ? foot : [foot]).filter(Boolean);
  footNodes.forEach(n => ft.append(n));
  ft.hidden = footNodes.length === 0;
  sheetCloser = onClose || null;
  $('#scrim').hidden = false;
  $('#sheet').hidden = false;
  requestAnimationFrame(() => {
    $('#scrim').classList.add('on');
    $('#sheet').classList.add('on');
  });
  b.scrollTop = 0;
}

function closeSheet() {
  $('#scrim').classList.remove('on');
  $('#sheet').classList.remove('on');
  const done = () => {
    if ($('#sheet').classList.contains('on')) return;
    $('#sheet').hidden = true;
    $('#scrim').hidden = true;
    $('#sheetBody').innerHTML = '';
  };
  clearTimeout(sheetTimer);
  sheetTimer = setTimeout(done, 240);
  if (sheetCloser) { const fn = sheetCloser; sheetCloser = null; try { fn(); } catch (_) {} }
}

/* --- عناصر النماذج --- */
function btn(label, cls, onClick) {
  const b = mk('button', 'btn ' + (cls || 'primary'), label);
  b.type = 'button';
  b.onclick = onClick;
  return b;
}

function field(label, node, hint) {
  const d = mk('div', 'field');
  if (label) d.append(mk('label', null, label));
  d.append(node);
  if (hint) d.append(mk('div', 'hint', hint));
  return d;
}

function seg(options, value, onChange) {
  const wrap = mk('div', 'seg');
  const btns = options.map(o => {
    const b = mk('button', null, o.label);
    b.type = 'button';
    if (o.value === value) b.classList.add('on');
    b.onclick = () => {
      btns.forEach(x => x.classList.remove('on'));
      b.classList.add('on');
      onChange(o.value);
    };
    wrap.append(b);
    return b;
  });
  return wrap;
}

function slider(min, max, step, value, onInput, fmt) {
  const wrap = mk('div', 'slider');
  const inp = document.createElement('input');
  inp.type = 'range'; inp.min = min; inp.max = max; inp.step = step; inp.value = value;
  const out = mk('output', null, fmt ? fmt(value) : String(value));
  inp.oninput = () => { out.textContent = fmt ? fmt(inp.value) : inp.value; onInput(parseFloat(inp.value)); };
  wrap.append(inp, out);
  return wrap;
}

function swatches(list, value, onChange) {
  const wrap = mk('div', 'swatches');
  list.forEach(c => {
    const b = mk('button', 'sw' + (c === value ? ' on' : ''));
    b.type = 'button';
    b.style.background = c;
    b.onclick = () => {
      Array.from(wrap.children).forEach(x => x.classList.remove('on'));
      b.classList.add('on');
      onChange(c);
    };
    wrap.append(b);
  });
  return wrap;
}

const INK_COLORS = ['#c0392b', '#1b3a63', '#111111', '#1f7a56', '#b9761a'];

/* ------------------------------------------------------------------ */
/*  الأدوات                                                            */
/* ------------------------------------------------------------------ */

const TOOLS = [
  {
    id: 'organize', label: 'ترتيب الصفحات',
    icon: '<rect x="3" y="3" width="7.5" height="7.5" rx="1.6"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="1.6"/><rect x="3" y="13.5" width="7.5" height="7.5" rx="1.6"/><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.6"/>',
    open: openOrganize,
  },
  {
    id: 'merge', label: 'ضم ملفات',
    icon: '<path d="M8 3.5h8a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2H8"/><path d="M3.5 12h9"/><path d="M9 8.5l3.5 3.5L9 15.5"/>',
    open: openMerge,
  },
  {
    id: 'split', label: 'تقسيم و استخراج',
    icon: '<path d="M12 3v18"/><path d="M7 7l-4 5 4 5"/><path d="M17 7l4 5-4 5"/>',
    open: openSplit,
  },
  {
    id: 'edit', label: 'تعليق، نص، توقيع',
    icon: '<path d="M4 20l4.2-1 10-10a2.2 2.2 0 0 0-3.1-3.1l-10 10z"/><path d="M13.5 7.5l3 3"/>',
    open: openEditor,
  },
  {
    id: 'compress', label: 'ضغط الحجم',
    icon: '<path d="M12 3v6"/><path d="M9 6l3 3 3-3"/><path d="M12 21v-6"/><path d="M9 18l3-3 3 3"/><path d="M4 12h16"/>',
    open: openCompress,
  },
  {
    id: 'watermark', label: 'علامة مائية',
    icon: '<path d="M4.5 6.5h15v11h-15z"/><path d="M8 14.5c2.5-4 5.5-4 8 0"/>',
    open: openWatermark,
  },
  {
    id: 'numbers', label: 'أرقام الصفحات',
    icon: '<path d="M5 4.5h14v15H5z"/><path d="M8.5 15.5h2l1-5-2 .5"/><path d="M14 10.5h1.6v5"/>',
    open: openNumbers,
  },
  {
    id: 'images', label: 'صور إلى PDF',
    icon: '<rect x="3" y="4.5" width="18" height="15" rx="2.5"/><circle cx="8.5" cy="10" r="1.6"/><path d="M4 17l5-4.5 4 3.5 3-2.5 4 3.5"/>',
    open: () => openImages([]),
  },
];

function renderTools() {
  const g = $('#toolGrid');
  if (g.childElementCount) return;
  for (const t of TOOLS) {
    const b = mk('button', 'tool');
    b.type = 'button';
    b.innerHTML = `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${t.icon}</svg><span>${t.label}</span>`;
    b.onclick = () => t.open();
    g.append(b);
  }
}

/* ------------------------------------------------------------------ */
/*  1) ترتيب / حذف / تدوير الصفحات                                     */
/* ------------------------------------------------------------------ */

async function openOrganize() {
  const f = cur();
  if (!f) return;
  const total = f.pageCount;
  const order = Array.from({ length: total }, (_, i) => i);
  const rotations = {};
  const deleted = new Set();

  const body = [];
  body.push(mk('div', 'hint', 'دوز الصفحات بالأسهم، دوّرها، ولا حيدها. من بعد طبّق.'));
  const grid = mk('div', 'ogrid');
  body.push(grid);

  const head = mk('div', 'hint');
  const updateHead = () => {
    head.textContent = `${total - deleted.size} صفحة غادي تبقى من ${total}`;
  };
  body.push(head);

  const cards = new Map();

  async function paintCard(idx) {
    const card = cards.get(idx);
    if (!card) return;
    const holder = card.querySelector('.thumb-slot');
    try {
      const { canvas } = await PD.renderPage(f.js, idx + 1, 280);
      canvas.style.width = '100%';
      holder.innerHTML = '';
      holder.append(canvas);
    } catch (_) {}
  }

  for (const idx of order) {
    const card = mk('div', 'ocard');
    card.dataset.idx = String(idx);
    const slot = mk('div', 'thumb-slot');
    slot.style.minHeight = '60px';
    card.append(slot, mk('span', 'onum', String(idx + 1)));
    const bar = mk('div', 'obar');

    const bRot = mk('button', null, '↻');
    bRot.title = 'دوّر';
    bRot.onclick = () => {
      rotations[idx] = ((rotations[idx] || 0) + 90) % 360;
      const img = card.querySelector('canvas');
      if (img) img.style.transform = `rotate(${rotations[idx]}deg)`;
    };

    const bDel = mk('button', null, '✕');
    bDel.title = 'حيد';
    bDel.onclick = () => {
      if (deleted.has(idx)) { deleted.delete(idx); card.classList.remove('del'); }
      else { deleted.add(idx); card.classList.add('del'); }
      updateHead();
    };

    const bPrev = mk('button', null, '›');
    bPrev.title = 'قدم';
    bPrev.onclick = () => move(idx, -1);

    const bNext = mk('button', null, '‹');
    bNext.title = 'خلف';
    bNext.onclick = () => move(idx, 1);

    bar.append(bRot, bPrev, bNext, bDel);
    card.append(bar);
    grid.append(card);
    cards.set(idx, card);
  }

  function move(idx, dir) {
    const pos = order.indexOf(idx);
    const target = pos + dir;
    if (target < 0 || target >= order.length) return;
    order.splice(pos, 1);
    order.splice(target, 0, idx);
    // رتّب DOM حسب الترتيب الجديد
    for (const i of order) grid.append(cards.get(i));
  }

  updateHead();

  openSheet('ترتيب الصفحات', body, [
    btn('طبّق', 'primary', async () => {
      if (deleted.size === total) return toast('ما خليتي حتى صفحة');
      const ok = await applyOp('ترتيب الصفحات', b => OPS.organizeBytes(b, {
        order, rotations, deleted: Array.from(deleted),
      }));
      if (ok) closeSheet();
    }),
  ]);

  // مصغرات تدريجية
  let i = 0;
  for (const idx of order) {
    await paintCard(idx);
    if (++i % 6 === 0) await new Promise(r => setTimeout(r, 0));
  }
}

/* ------------------------------------------------------------------ */
/*  2) ضم                                                              */
/* ------------------------------------------------------------------ */

function openMerge() {
  if (S.files.length < 2) {
    return toast('خاصك على الأقل جوج ملفات. زيد واحد آخر من فوق.');
  }
  const chosen = new Set(S.files.map(f => f.id));
  const order = S.files.map(f => f.id);
  const body = [];
  body.push(mk('div', 'hint', 'ختار الملفات و رتّبهم: من فوق لتحت هو ترتيب الصفحات ف الملف الجديد.'));

  const list = mk('div', 'filelist');
  list.style.display = 'flex';
  body.push(list);

  const rows = new Map();
  for (const id of order) {
    const f = S.files.find(x => x.id === id);
    const row = mk('div', 'fileitem');
    const cb = document.createElement('input');
    cb.type = 'checkbox'; cb.checked = true;
    cb.style.width = '20px'; cb.style.height = '20px'; cb.style.flex = 'none';
    cb.onchange = () => { cb.checked ? chosen.add(id) : chosen.delete(id); };
    const main = mk('div', 'fi-main');
    const mm = metaLine(f.pageCount, fmtSize(f.size));
    mm.classList.add('fi-meta');
    main.append(mk('span', 'fi-name', f.name + '.pdf'), mm);
    const up = mk('button', 'fi-del', '›');
    up.onclick = () => moveRow(id, -1);
    const dn = mk('button', 'fi-del', '‹');
    dn.onclick = () => moveRow(id, 1);
    row.append(cb, main, up, dn);
    list.append(row);
    rows.set(id, row);
  }

  function moveRow(id, dir) {
    const i = order.indexOf(id);
    const t = i + dir;
    if (t < 0 || t >= order.length) return;
    order.splice(i, 1); order.splice(t, 0, id);
    for (const oid of order) list.append(rows.get(oid));
  }

  openSheet('ضم ملفات', body, [
    btn('ضم', 'primary', async () => {
      const ids = order.filter(id => chosen.has(id));
      if (ids.length < 2) return toast('ختار على الأقل جوج ملفات');
      const bytesList = ids.map(id => S.files.find(f => f.id === id).bytes);
      const out = await OPS.mergeBytes(bytesList);
      await addBytesAsFile(out, 'مدموج');
      closeSheet();
      toast('تضمّن الملفات ✓');
    }),
  ]);
}

async function addBytesAsFile(bytes, name) {
  busy(true, 'كنوجد الملف…');
  try {
    const js = await PD.openPdf(bytes);
    const base = name;
    let n = 1, nm = base;
    while (S.files.some(f => f.name === nm)) nm = `${base} ${++n}`;
    const file = { id: nid(), name: nm, bytes, size: bytes.length, pageCount: js.numPages, js, history: [] };
    S.files.push(file);
    S.curId = file.id;
    render();
    await saveWorkspace(file);
    return file;
  } finally { busy(false); }
}

/* ------------------------------------------------------------------ */
/*  3) تقسيم                                                           */
/* ------------------------------------------------------------------ */

function openSplit() {
  const f = cur();
  if (!f) return;
  const inp = document.createElement('input');
  inp.className = 'inp';
  inp.placeholder = 'مثال: 1-3, 5, 7-9';
  inp.dir = 'ltr';
  let mode = 'one';

  const body = [];
  body.push(field('أي صفحات؟', inp, `الملف فيه ${f.pageCount} صفحة. كتب المجالات و افصل بينهم بفاصلة.`));
  body.push(field('كيفاش؟', seg([
    { label: 'ملف واحد', value: 'one' },
    { label: 'كل صفحة فملف (ZIP)', value: 'each' },
  ], 'one', v => { mode = v; })));

  openSheet('تقسيم و استخراج', body, [
    btn('نفّذ', 'primary', async () => {
      let ranges;
      try { ranges = OPS.parseRanges(inp.value || `1-${f.pageCount}`, f.pageCount); }
      catch (e) { return toast(e.message, 3600); }
      if (mode === 'one') {
        const ok = await applyOp('استخراج الصفحات', b => OPS.extractBytes(b, ranges));
        if (ok) closeSheet();
      } else {
        busy(true, 'كنفرق الصفحات…');
        try {
          const parts = await OPS.splitEveryPage(f.bytes);
          const entries = [];
          for (let i = 0; i < parts.length; i++) {
            entries.push({ name: `${f.name}-${String(i + 1).padStart(2, '0')}.pdf`, data: parts[i] });
          }
          const zip = zipStore(entries);
          await saveBlob(zip, `${f.name}-صفحات.zip`);
          toast(`صاوبت ${parts.length} ملف ف ZIP`);
          closeSheet();
        } catch (e) {
          console.error(e);
          toast('ما قدرتش: ' + (e.message || e));
        } finally { busy(false); }
      }
    }),
  ]);
}

/* ------------------------------------------------------------------ */
/*  4) محرر: تعليق، نص، توقيع                                          */
/* ------------------------------------------------------------------ */

async function openEditor() {
  const f = cur();
  if (!f) return;

  let pageNo = 1;
  const layers = new Map(); // pageNo -> {strokes:[], texts:[], sigs:[]}
  const getLayer = p => {
    if (!layers.has(p)) layers.set(p, { strokes: [], texts: [], sigs: [] });
    return layers.get(p);
  };
  const layerCount = () => {
    let n = 0;
    for (const l of layers.values()) n += l.strokes.length + l.texts.length + l.sigs.length;
    hasDraft = n > 0;
    return n;
  };

  let mode = 'draw';
  let ink = INK_COLORS[0];
  let strokeW = 0.006;   // نسبة من عرض الصفحة
  let textSize = 0.03;   // نسبة من عرض الصفحة
  let textColor = '#111111';
  let sig = null;        // {url, w, h}
  let savedSig = null;   // التوقيع المحفوظ فالهاتف
  let drawRect = null;   // آخر canvas مرسوم
  let drawing = null;

  const body = [];
  const nav = mk('div', 'pagenav');
  const prev = mk('button', null, '›');
  const next = mk('button', null, '‹');
  const navLabel = mk('span', null, '');
  navLabel.dir = 'ltr';
  nav.append(prev, navLabel, next);
  body.push(nav);

  const wrap = mk('div', 'edwrap');
  const baseCv = document.createElement('canvas');
  const ovCv = document.createElement('canvas');
  ovCv.className = 'ov';
  wrap.append(baseCv, ovCv);
  body.push(wrap);

  const bar = mk('div', 'edbar');
  const modeSeg = seg([
    { label: 'رسم', value: 'draw' },
    { label: 'نص', value: 'text' },
    { label: 'توقيع', value: 'sign' },
  ], 'draw', v => { mode = v; refreshBar(); });
  bar.append(modeSeg);
  body.push(bar);

  const controls = mk('div');
  body.push(controls);

  const hint = mk('div', 'hint');
  body.push(hint);

  /* --- الرسم على الطبقة --- */
  function fitCanvas(cv, w, h) {
    cv.width = w; cv.height = h;
  }

  function paintOverlay() {
    const ctx = ovCv.getContext('2d');
    ctx.clearRect(0, 0, ovCv.width, ovCv.height);
    const L = layers.get(pageNo);
    if (!L) return;
    const W = ovCv.width, H = ovCv.height;
    for (const s of L.strokes) {
      if (!s.points.length) continue;
      ctx.beginPath();
      ctx.lineWidth = Math.max(1, s.w * W);
      ctx.strokeStyle = s.color;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      s.points.forEach((pt, i) => {
        const x = pt.x * W, y = pt.y * H;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      });
      if (s.points.length === 1) {
        const pt = s.points[0];
        ctx.arc(pt.x * W, pt.y * H, Math.max(1, (s.w * W) / 2), 0, Math.PI * 2);
        ctx.fillStyle = s.color;
        ctx.fill();
      } else ctx.stroke();
    }
    for (const t of L.texts) {
      paintAnnotationText(ctx, t, W, H);
    }
    for (const g of L.sigs) {
      const img = g._img;
      if (!img) continue;
      const wPx = g.w * W;
      const hPx = wPx * (img.height / img.width);
      ctx.drawImage(img, g.x * W, g.y * H, wPx, hPx);
    }
  }

  function relPos(ev) {
    const r = ovCv.getBoundingClientRect();
    const cx = (ev.clientX - r.left) / r.width;
    const cy = (ev.clientY - r.top) / r.height;
    return { x: Math.min(1, Math.max(0, cx)), y: Math.min(1, Math.max(0, cy)) };
  }

  ovCv.addEventListener('pointerdown', async (ev) => {
    if (mode === 'draw') {
      ovCv.setPointerCapture(ev.pointerId);
      const p = relPos(ev);
      drawing = { points: [p], color: ink, w: strokeW };
      getLayer(pageNo).strokes.push(drawing);
      hasDraft = true;
      paintOverlay();
    } else if (mode === 'text') {
      const p = relPos(ev), targetPage = pageNo, size = textSize, color = textColor;
      const txt = await askText();
      if (!txt) return;
      await CT.ensureFonts();
      if ($('#sheet').hidden || !wrap.isConnected) return;
      const rtl = CT.dirOf(txt.match(/\p{L}/u)?.[0] || txt) === 'rtl';
      // Keep font size tied to page width, not the total height of the text image.
      // Give Arabic ascenders, descenders and marks room, and wrap on the page.
      const img = CT.textImage(annotationLines(txt, rtl, 96 * 0.86 / size), {
        size: 96, color, dir: rtl ? 'rtl' : 'ltr', lineHeight: rtl ? 1.75 : 1.55,
      });
      if (!img) return;
      getLayer(targetPage).texts.push({ x: p.x, y: p.y, size, rtl, _img: img.canvas });
      paintOverlay();
      refreshBar();
    } else if (mode === 'sign') {
      if (!sig) return toast('ارسم التوقيع الأول من فوق');
      const p = relPos(ev);
      const imgEl = new Image();
      imgEl.src = sig.url;
      await imgEl.decode().catch(() => {});
      getLayer(pageNo).sigs.push({ x: p.x, y: p.y, w: 0.4, _img: imgEl });
      paintOverlay();
      refreshBar();
    }
  });

  ovCv.addEventListener('pointermove', (ev) => {
    if (!drawing) return;
    const p = relPos(ev);
    drawing.points.push(p);
    paintOverlay();
  });
  const endStroke = () => { drawing = null; };
  ovCv.addEventListener('pointerup', endStroke);
  ovCv.addEventListener('pointercancel', endStroke);
  ovCv.addEventListener('pointerleave', endStroke);

  function askText() {
    return new Promise(resolve => {
      const d = document.createElement('div');
      d.style.cssText = 'position:fixed;inset:0;z-index:80;background:rgba(10,15,24,.5);display:grid;place-items:center;padding:18px';
      const box = mk('div');
      box.style.cssText = 'background:var(--card);border-radius:16px;padding:14px;width:100%;max-width:420px';
      box.append(mk('div', 'sectitle', 'النص اللي بغيت'));
      const ta = document.createElement('textarea');
      ta.className = 'inp';
      ta.rows = 3;
      ta.placeholder = 'كتب هنا… (عربية ولا فرنسية)';
      ta.dir = 'auto';
      box.append(ta);
      const row = mk('div', 'row');
      row.style.marginTop = '10px';
      const cancel = btn('لا', 'line', () => { d.remove(); resolve(null); });
      cancel.id = 'textCancel';
      const ok = btn('زيد', 'primary', () => { const v = ta.value.trim(); d.remove(); resolve(v || null); });
      ok.id = 'textOk';
      row.append(cancel, ok);
      box.append(row);
      d.append(box);
      document.body.append(d);
      setTimeout(() => ta.focus(), 50);
    });
  }

  /* --- شريط الأدوات حسب النمط --- */
  function refreshBar() {
    controls.innerHTML = '';
    hint.textContent = '';

    if (mode === 'draw') {
      const row1 = mk('div', 'field');
      row1.append(swatches(INK_COLORS, ink, c => { ink = c; }));
      controls.append(row1);
      const row2 = mk('div', 'field');
      row2.append(seg([
        { label: 'رفيع', value: 0.003 },
        { label: 'متوسط', value: 0.006 },
        { label: 'عريض', value: 0.011 },
      ], strokeW, v => { strokeW = v; }));
      controls.append(row2);
      const row3 = mk('div', 'row');
      const u = btn('تراجع', 'line', () => {
        const L = layers.get(pageNo);
        if (!L || !L.strokes.length) return;
        L.strokes.pop();
        paintOverlay();
      });
      const clr = btn('مسح الصفحة', 'line', () => {
        layers.delete(pageNo);
        paintOverlay();
      });
      row3.append(u, clr);
      controls.append(row3);
      hint.textContent = 'رسم بإصبعك فوق الصفحة.';
    }

    if (mode === 'text') {
      const c = mk('div', 'field');
      c.append(swatches(INK_COLORS.slice(0, 4).concat(['#111111']), textColor, v => { textColor = v; }));
      controls.append(c);
      const s = mk('div', 'field');
      s.append(seg([
        { label: 'صغير', value: 0.018 },
        { label: 'متوسط', value: 0.028 },
        { label: 'كبير', value: 0.04 },
      ], textSize, v => { textSize = v; }));
      controls.append(s);
      const u = btn('تراجع على آخر نص', 'line', () => {
        const L = layers.get(pageNo);
        if (!L || !L.texts.length) return;
        L.texts.pop();
        paintOverlay();
      });
      controls.append(u);
      hint.textContent = 'دق فالصفحة فين بغيت النص، و كتب. الحجم ف المعاينة صغير حيت الصفحة كاملة مصغرة؛ ف الملف غادي يبان بالحجم الحقيقي.';
    }

    if (mode === 'sign') {
      const savedBox = mk('div');
      savedBox.hidden = true;
      const padBox = mk('div');
      controls.append(savedBox, padBox);
      const padWrap = mk('div', 'sigpad-wrap');
      const pad = document.createElement('canvas');
      pad.className = 'sigpad';
      padWrap.append(pad);
      padBox.append(padWrap);
      const row = mk('div', 'row');
      row.style.marginTop = '8px';
      row.append(
        btn('مسح', 'line', () => clearPad()),
        btn('استعمل التوقيع', 'ghost', () => usePad()),
      );
      padBox.append(row);
      hint.textContent = 'ارسم التوقيع فالمربع الأبيض، من بعد دق فالصفحة فين تحطو. كيتحفظ فالهاتف باش ما تعاودش ترسمو.';

      let padCtx = null;
      let padDrawing = false;
      function initPad() {
        const r = pad.getBoundingClientRect();
        pad.width = Math.max(200, Math.round(r.width * 2));
        pad.height = Math.max(120, Math.round(r.height * 2));
        padCtx = pad.getContext('2d');
        padCtx.lineWidth = 5;
        padCtx.lineCap = 'round';
        padCtx.lineJoin = 'round';
        padCtx.strokeStyle = '#111';
      }
      function clearPad() { if (padCtx) padCtx.clearRect(0, 0, pad.width, pad.height); }
      const pp = ev => {
        const r = pad.getBoundingClientRect();
        return { x: (ev.clientX - r.left) * (pad.width / r.width), y: (ev.clientY - r.top) * (pad.height / r.height) };
      };
      pad.addEventListener('pointerdown', ev => {
        if (!padCtx) initPad();
        pad.setPointerCapture(ev.pointerId);
        padDrawing = true;
        const p = pp(ev);
        padCtx.beginPath(); padCtx.moveTo(p.x, p.y);
      });
      pad.addEventListener('pointermove', ev => {
        if (!padDrawing) return;
        const p = pp(ev);
        padCtx.lineTo(p.x, p.y);
        padCtx.stroke();
      });
      pad.addEventListener('pointerup', () => { padDrawing = false; });
      pad.addEventListener('pointercancel', () => { padDrawing = false; });
      setTimeout(initPad, 60);
      window.__usePad = usePad;
      function usePad() {
        if (!padCtx) return;
        const crop = CT.cropToAlpha(pad, 6);
        if (!crop) return toast('ارسم التوقيع الأول');
        sig = { url: crop.canvas.toDataURL(), w: crop.w, h: crop.h };
        savedSig = sig;
        metaPut('signature', sig);
        paintSaved();
        toast('تسجل فالهاتف: دق فالصفحة باش تحطو');
      }
      function paintSaved() {
        savedBox.innerHTML = '';
        if (!savedSig) {
          savedBox.hidden = true;
          padBox.hidden = false;
          return;
        }
        const box = mk('div', 'sigpad');
        box.style.display = 'grid';
        box.style.placeItems = 'center';
        box.style.height = 'auto';
        box.style.minHeight = '104px';
        box.style.padding = '8px';
        box.style.borderStyle = 'solid';
        const img = document.createElement('img');
        img.src = savedSig.url;
        img.alt = 'التوقيع المحفوظ';
        img.style.maxWidth = '100%';
        img.style.maxHeight = '110px';
        img.style.display = 'block';
        box.append(img);
        const cap = mk('div', 'hint', 'هادا التوقيع المحفوظ فالهاتف. دق فالصفحة فين بغيت تحطو.');
        const acts = mk('div', 'row');
        acts.style.marginTop = '8px';
        acts.append(
          btn('بدّل التوقيع', 'line', () => { savedSig = null; sig = null; paintSaved(); clearPad(); }),
          btn('حيّد المحفوظ', 'line', async () => { await metaPut('signature', null); savedSig = null; sig = null; paintSaved(); clearPad(); toast('تحيّد التوقيع المحفوظ'); }),
        );
        savedBox.append(box, cap, acts);
        savedBox.hidden = false;
        padBox.hidden = true;
        hint.textContent = 'التوقيع المحفوظ واجد: دق فالصفحة فين تحطو.';
      }
      metaGet('signature').then(v => {
        if (v && v.url) { savedSig = v; sig = v; }
        paintSaved();
      });
    }
  }

  /* --- عرض الصفحة --- */
  async function showPage() {
    delete wrap.dataset.ready;
    const size = await PD.pageSize(f.js, pageNo);
    const rot = size.rotation || 0;
    const dispW = rot % 180 === 0 ? size.w : size.h;
    const dispH = rot % 180 === 0 ? size.h : size.w;
    const maxH = Math.max(220, Math.min(window.innerHeight * 0.46, 560));
    const maxW = Math.min(($('#sheetBody').clientWidth || 340) - 4, 900);
    const cssW = Math.max(180, Math.round(Math.min(maxW, maxH * (dispW / dispH))));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const r = await PD.renderPage(f.js, pageNo, Math.round(cssW * dpr));
    drawRect = r;
    fitCanvas(baseCv, r.canvas.width, r.canvas.height);
    fitCanvas(ovCv, r.canvas.width, r.canvas.height);
    baseCv.getContext('2d').drawImage(r.canvas, 0, 0);
    wrap.style.width = cssW + 'px';
    navLabel.textContent = `${pageNo} / ${f.pageCount}`;
    prev.disabled = pageNo <= 1;
    next.disabled = pageNo >= f.pageCount;
    paintOverlay();
    wrap.dataset.ready = '1';
  }

  prev.onclick = async () => { if (pageNo > 1) { pageNo--; await showPage(); refreshBar(); } };
  next.onclick = async () => { if (pageNo < f.pageCount) { pageNo++; await showPage(); refreshBar(); } };

  refreshBar();
  openSheet('تعليق، نص، توقيع', body, [
    btn('طبّق على الملف', 'primary', async () => {
      if (!layerCount()) return toast('ما زدتي حتى حاجة');
      const ok = await applyOp('تعليق و توقيع', async b => {
        const list = [];
        for (const [p, L] of layers) {
          const layer = await buildCommitCanvas(f, p, L);
          if (layer) list.push({ pageIndex: p - 1, canvas: layer });
        }
        return OPS.commitLayers(b, list);
      });
      if (ok) closeSheet();
    }),
  ], () => { window.__usePad = null; hasDraft = false; });

  await showPage();
}

function annotationLines(text, rtl, maxWidth) {
  const ctx = CT.canvas(1, 1).getContext('2d');
  ctx.font = `400 96px ${CT.FONT_STACK}`;
  ctx.direction = rtl ? 'rtl' : 'ltr';
  return text.replace(/\r\n?/g, '\n').split('\n').map(paragraph => {
    // Keep digit groups like 1 250 or 26/12/2026 in reading order and on one line.
    const shaped = rtl ? paragraph.replace(/\p{Nd}+(?:[ .,/:%\u00a0\u202f\u066b\u066c-]\p{Nd}+)*/gu,
      group => '\u2066' + group.replace(/ /g, '\u202f') + '\u2069') : paragraph;
    const words = shaped.trim().split(/[ \t]+/);
    const lines = [];
    let line = '';
    for (const word of words) {
      const next = line ? line + ' ' + word : word;
      if (line && ctx.measureText(next).width > maxWidth) { lines.push(line); line = word; }
      else line = next;
    }
    lines.push(line);
    return lines.join('\n');
  }).join('\n');
}

function paintAnnotationText(ctx, t, W, H) {
  const img = t._img;
  if (!img) return;
  const pad = W * 0.015;
  const scale = Math.min(t.size * W / 96, (W - 2 * pad) / img.width, (H - 2 * pad) / img.height);
  const w = img.width * scale, h = img.height * scale;
  const x = Math.max(pad, Math.min(t.x * W - (t.rtl ? w : 0), W - w - pad));
  const y = Math.max(pad, Math.min(t.y * H, H - h - pad));
  ctx.drawImage(img, x, y, w, h);
}

/** كيبني canvas ديال الطبقة ف اتجاه الصفحة غير المدوّر، بدقة عالية. */
async function buildCommitCanvas(f, pageNo, L) {
  const size = await PD.pageSize(f.js, pageNo);
  const dispW = size.rotation % 180 === 0 ? size.w : size.h;
  const dispH = size.rotation % 180 === 0 ? size.h : size.w;
  const W = Math.min(2400, Math.max(900, Math.round(dispW * 2.2)));
  const H = Math.round(W * (dispH / dispW));
  const cv = CT.canvas(W, H);
  const ctx = cv.getContext('2d');

  for (const s of L.strokes) {
    if (!s.points.length) continue;
    ctx.beginPath();
    ctx.lineWidth = Math.max(1, s.w * W);
    ctx.strokeStyle = s.color;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    s.points.forEach((pt, i) => {
      const x = pt.x * W, y = pt.y * H;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    if (s.points.length === 1) {
      const pt = s.points[0];
      ctx.arc(pt.x * W, pt.y * H, Math.max(1, (s.w * W) / 2), 0, Math.PI * 2);
      ctx.fillStyle = s.color;
      ctx.fill();
    } else ctx.stroke();
  }
  for (const t of L.texts) {
    paintAnnotationText(ctx, t, W, H);
  }
  for (const g of L.sigs) {
    if (!g._img) continue;
    const wPx = g.w * W;
    const hPx = wPx * (g._img.height / g._img.width);
    ctx.drawImage(g._img, g.x * W, g.y * H, wPx, hPx);
  }

  if (!size.rotation) return cv;
  // نرجعو للاتجاه غير المدوّر باش نلصقو فوق الصفحة الأصلية
  return CT.rotateCanvas(cv, -size.rotation);
}

/* ------------------------------------------------------------------ */
/*  5) ضغط                                                             */
/* ------------------------------------------------------------------ */

function openCompress() {
  const f = cur();
  if (!f) return;
  let dpi = 130, quality = 0.68;
  const body = [];
  body.push(mk('div', 'hint', `الحجم دابا: ${fmtSize(f.size)} · ${f.pageCount} صفحة`));
  body.push(field('مستوى الضغط', seg([
    { label: 'خفيف', value: 'light' },
    { label: 'متوسط', value: 'mid' },
    { label: 'قوي', value: 'strong' },
  ], 'mid', v => {
    if (v === 'light') { dpi = 170; quality = 0.82; }
    if (v === 'mid') { dpi = 130; quality = 0.68; }
    if (v === 'strong') { dpi = 96; quality = 0.5; }
  })));
  body.push(mk('div', 'hint warn', 'الضغط كيحول كل صفحة لصورة: الملف كيولي خفيف، و لكن النص ما يبقاش قابل للتحديد ولا للبحث. خليك فالملف الأصلي إلا كان خاصك النص.'));

  openSheet('ضغط الحجم', body, [
    btn('ضغط', 'primary', async () => {
      const ok = await applyOp('ضغط', b => OPS.compressBytes(b, {
        dpi, quality,
        onProgress: (i, n) => busyText(`كنضغط الصفحة ${i} من ${n}`),
      }));
      if (ok) closeSheet();
    }),
  ]);
}

/* ------------------------------------------------------------------ */
/*  6) علامة مائية                                                      */
/* ------------------------------------------------------------------ */

function openWatermark() {
  const f = cur();
  if (!f) return;
  let text = 'نسخة';
  let size = 34, opacity = 0.22, angle = -30, color = '#46536b', tiled = false;

  const inp = document.createElement('input');
  inp.className = 'inp';
  inp.value = text;
  inp.dir = 'auto';
  inp.oninput = () => { text = inp.value; };

  const body = [];
  body.push(field('النص', inp, 'كيقبل العربية: الحروف كتلتحم مزيان.'));
  body.push(field('الحجم', slider(10, 90, 1, size, v => { size = v; }, v => v + 'pt')));
  body.push(field('الشفافية', slider(4, 70, 1, Math.round(opacity * 100), v => { opacity = v / 100; }, v => v + '%')));
  body.push(field('الميلان', slider(-90, 90, 5, angle, v => { angle = v; }, v => v + '°')));
  body.push(field('اللون', swatches(['#5b6675', '#c0392b', '#1b3a63', '#1f7a56'], color, c => { color = c; })));
  body.push(field('فين؟', seg([
    { label: 'فالوسط', value: false },
    { label: 'متكررة', value: true },
  ], false, v => { tiled = v; })));

  openSheet('علامة مائية', body, [
    btn('طبّق', 'primary', async () => {
      if (!inp.value.trim()) return toast('كتب شي حاجة');
      const ok = await applyOp('علامة مائية', b => OPS.watermarkBytes(b, {
        text: inp.value, size, opacity, angle, color, tiled,
      }));
      if (ok) closeSheet();
    }),
  ]);
}

/* ------------------------------------------------------------------ */
/*  7) أرقام الصفحات                                                   */
/* ------------------------------------------------------------------ */

function openNumbers() {
  const f = cur();
  if (!f) return;
  let pos = 'bottom-center', start = 1, size = 11, showTotal = true;

  const startInp = document.createElement('input');
  startInp.className = 'inp';
  startInp.type = 'number';
  startInp.min = '0';
  startInp.value = '1';
  startInp.oninput = () => { start = Math.max(0, parseInt(startInp.value || '1', 10)); };

  const body = [];
  body.push(field('فين؟', seg([
    { label: 'تحت فالوسط', value: 'bottom-center' },
    { label: 'تحت يمين', value: 'bottom-right' },
    { label: 'تحت يسار', value: 'bottom-left' },
    { label: 'فوق فالوسط', value: 'top-center' },
  ], pos, v => { pos = v; })));
  body.push(field('رقم البداية', startInp));
  body.push(field('الحجم', slider(7, 20, 1, size, v => { size = v; }, v => v + 'pt')));
  const chk = document.createElement('input');
  chk.type = 'checkbox';
  chk.checked = true;
  chk.onchange = () => { showTotal = chk.checked; };
  const line = mk('label', 'checkline');
  line.append(chk, mk('span', null, 'زيد المجموع (12 / 1)'));
  body.push(line);

  openSheet('أرقام الصفحات', body, [
    btn('طبّق', 'primary', async () => {
      const ok = await applyOp('أرقام الصفحات', b => OPS.pageNumbersBytes(b, {
        pos, start, size, showTotal,
      }));
      if (ok) closeSheet();
    }),
  ]);
}

/* ------------------------------------------------------------------ */
/*  8) صور ← PDF                                                       */
/* ------------------------------------------------------------------ */

async function openImages(initialFiles) {
  const items = [];
  let mode = 'a4';
  let margin = 0;

  const body = [];
  const note = mk('div', 'hint', 'ختار الصور من التيليفون، رتّبهم، و صاوب PDF.');
  body.push(note);
  const grid = mk('div', 'ogrid');
  body.push(grid);
  const addBtn = btn('زيد صور', 'ghost', () => pickImages());
  body.push(addBtn);

  const body2 = mk('div');
  body2.append(field('حجم الصفحة', seg([
    { label: 'A4', value: 'a4' },
    { label: 'على قد الصورة', value: 'auto' },
  ], 'a4', v => { mode = v; })));
  body2.append(field('الهامش', slider(0, 48, 2, 0, v => { margin = v; }, v => v + 'pt')));
  body.push(body2);

  async function addFiles(files) {
    busy(true, 'كنوجد الصور…');
    try {
      for (const file of files) {
        if (!/^image\//.test(file.type)) continue;
        try {
          const bmp = await createImageBitmap(file);
          const maxDim = 2200;
          const s = Math.min(1, maxDim / Math.max(bmp.width, bmp.height));
          const w = Math.round(bmp.width * s), h = Math.round(bmp.height * s);
          const cv = CT.canvas(w, h);
          const ctx = cv.getContext('2d');
          ctx.fillStyle = '#fff';
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(bmp, 0, 0, w, h);
          const bytes = await CT.toBytes(cv, 'image/jpeg', 0.9);
          items.push({ bytes, w, h, name: file.name, url: URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' })) });
        } catch (_) { toast(`ما قدرتش نقرا ${file.name}`, 3200); }
      }
      drawGrid();
    } finally { busy(false); }
  }

  function drawGrid() {
    grid.innerHTML = '';
    items.forEach((it, i) => {
      const card = mk('div', 'ocard');
      const img = document.createElement('img');
      img.src = it.url;
      img.style.cssText = 'display:block;width:100%;height:auto';
      card.append(img);
      const bar = mk('div', 'obar');
      const del = mk('button', null, '✕');
      del.onclick = () => { items.splice(i, 1); drawGrid(); };
      bar.append(del);
      card.append(bar);
      grid.append(card);
    });
    note.textContent = items.length ? `${items.length} صورة` : 'ما زال ما كاين حتى صورة';
  }

  function pickImages() {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = 'image/*';
    inp.multiple = true;
    inp.onchange = () => { if (inp.files && inp.files.length) addFiles(Array.from(inp.files)); };
    inp.click();
  }

  drawGrid();
  openSheet('صور ← PDF', body, [
    btn('صاوب PDF', 'primary', async () => {
      if (!items.length) return toast('زيد شي صورة الأول');
      busy(true, 'كنصاوب PDF…');
      try {
        const bytes = await OPS.imagesToPdf(items, { mode, margin });
        await addBytesAsFile(bytes, 'صور');
        toast('PDF واجد ✓');
        closeSheet();
      } catch (e) {
        console.error(e);
        toast('ما قدرتش: ' + (e.message || e), 4000);
      } finally { busy(false); }
    }),
  ], () => items.forEach(it => URL.revokeObjectURL(it.url)));

  if (initialFiles && initialFiles.length) await addFiles(initialFiles);
}

/* ------------------------------------------------------------------ */
/*  التحميل و المشاركة                                                 */
/* ------------------------------------------------------------------ */

async function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.rel = 'noopener';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

function canShare() {
  try {
    return !!(navigator.canShare && navigator.canShare({ files: [new File([new Uint8Array([1])], 'a.pdf', { type: 'application/pdf' })] }));
  } catch (_) { return false; }
}

async function saveCurrent() {
  const f = cur();
  if (!f) return;
  await saveBlob(new Blob([f.bytes], { type: 'application/pdf' }), f.name + '.pdf');
  toast('تحمّل: ' + f.name + '.pdf');
}

async function shareCurrent() {
  const f = cur();
  if (!f) return;
  try {
    const file = new File([new Blob([f.bytes], { type: 'application/pdf' })], f.name + '.pdf', { type: 'application/pdf' });
    await navigator.share({ files: [file], title: f.name });
  } catch (e) {
    if (e && e.name !== 'AbortError') toast('ما قدرتش نشارك');
  }
}

/* ------------------------------------------------------------------ */
/*  التشغيل                                                            */
/* ------------------------------------------------------------------ */

async function init() {
  // Register before the await so the document's load event cannot be missed.
  if ('serviceWorker' in navigator && !location.search.includes('nosw')) {
    const register = () => navigator.serviceWorker.register('./sw.js').catch(() => {});
    if (document.readyState === 'complete') register();
    else window.addEventListener('load', register, { once: true });
  }
  renderTools();
  busy(true, 'كنسترجعو الملفات…');
  try { await restoreWorkspace(); }
  catch (_) { storageWarning(); }
  finally { busy(false); }
  render();

  $('#btnAddPdf').onclick = () => $('#filePdf').click();
  $('#filePdf').onchange = e => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length) addPdfs(files);
  };

  $('#btnAddImages').onclick = () => {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = 'image/*';
    inp.multiple = true;
    inp.onchange = () => { if (inp.files && inp.files.length) openImages(Array.from(inp.files)); };
    inp.click();
  };

  $('#btnSave').onclick = saveCurrent;
  $('#btnShare').onclick = shareCurrent;
  $('#btnUndo').onclick = undo;

  $('#sheetClose').onclick = closeSheet;
  $('#scrim').onclick = closeSheet;

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !$('#sheet').hidden) closeSheet();
  });

  // منع فقدان الشغل بلا قصد
  window.addEventListener('beforeunload', e => {
    if (pendingWrites || unsaved.size || hasDraft) { e.preventDefault(); e.returnValue = ''; }
  });

  if (TEST) {
    window.__milaf = {
      S, addPdfs, applyOp, openOrganize, openMerge, openSplit, openEditor,
      openCompress, openWatermark, openNumbers, openImages, OPS, PD, CT, zipStore,
      setCurrent, saveCurrent, undo, addBytesAsFile,
      bytesOf: () => (cur() ? cur().bytes : null),
      state: () => S.files.map(f => ({ id: f.id, name: f.name, pageCount: f.pageCount, size: f.size, cur: f.id === S.curId })),
    };
  }
}

init();

