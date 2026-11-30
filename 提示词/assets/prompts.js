'use strict';
// 常用提示词：分类、标签、编辑、复制、删除、下载，按分类摊开看
(() => {
  const KEY = 'pm-prompts-v1';
  const DATA_FILE = 'data.js';
  const DIR_NAME = '数据';
  const COLORS = ['167,139,250', '45,212,191', '251,146,60', '96,165,250', '244,114,182', '250,204,21', '52,211,153'];
  const root = document.getElementById('prompts');
  if (!root) return;

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  function normalize(d) {
    if (!d || typeof d !== 'object') return null;
    if (!Array.isArray(d.cats) && !Array.isArray(d.prompts)) return null;
    d.cats = Array.isArray(d.cats) ? d.cats : [];
    d.prompts = Array.isArray(d.prompts) ? d.prompts : [];
    d.savedAt = d.savedAt || 0;
    return d;
  }
  function readLocal() {
    try { return normalize(JSON.parse(localStorage.getItem(KEY))); } catch { return null; }
  }
  const fileData = normalize(window.__PROMPTS__);
  const localData = readLocal();
  let db = [fileData, localData].filter(Boolean).sort((a, b) => b.savedAt - a.savedAt)[0] || { cats: [], prompts: [], savedAt: 0 };
  let dir = null;
  let connState = 'none';
  let dirty = !!(localData && (!fileData || localData.savedAt > fileData.savedAt));
  const ui = { q: '', tag: '', read: null, mode: 'edit' };
  let boardScroll = 0;
  let press = null;

  function persist() {
    db.savedAt = Date.now();
    localStorage.setItem(KEY, JSON.stringify(db));
    dirty = true;
    clearTimeout(persist._t);
    persist._t = setTimeout(writeDataFile, 400);
  }
  async function writeDataFile() {
    if (!dir || connState !== 'ok') { renderConn(); return; }
    try {
      const fh = await dir.getFileHandle(DATA_FILE, { create: true });
      const w = await fh.createWritable();
      await w.write(`window.__PROMPTS__ = ${JSON.stringify(db, null, 1)};\n`);
      await w.close();
      dirty = false;
    } catch (err) {
      connState = 'err';
      toast(`保存到提示词文件夹失败：${err.message}`);
    }
    renderConn();
  }

  const fsSupported = 'showDirectoryPicker' in window;
  let idbConn;
  function openIdb() {
    idbConn ||= new Promise((resolve, reject) => {
      const open = indexedDB.open('paywall-prompts', 1);
      open.onupgradeneeded = () => {
        if (!open.result.objectStoreNames.contains('kv')) open.result.createObjectStore('kv');
      };
      open.onerror = () => reject(open.error);
      open.onsuccess = () => resolve(open.result);
    });
    return idbConn;
  }
  function idb(mode, fn) {
    return openIdb().then((d) => new Promise((resolve, reject) => {
      const tx = d.transaction('kv', mode);
      const req = fn(tx.objectStore('kv'));
      tx.oncomplete = () => resolve(req?.result);
      tx.onerror = () => reject(tx.error);
    }));
  }
  async function afterConnected() {
    try {
      const fh = await dir.getFileHandle(DATA_FILE);
      const text = await (await fh.getFile()).text();
      const fromDisk = normalize(JSON.parse(text.replace(/^window\.__PROMPTS__\s*=\s*/, '').replace(/;\s*$/, '')));
      if (fromDisk && fromDisk.savedAt > db.savedAt) {
        db = fromDisk;
        localStorage.setItem(KEY, JSON.stringify(db));
        dirty = false;
        ui.read = null;
        render();
      }
    } catch { /* 文件夹里还没有 data.js */ }
    if (dirty || !db.savedAt) { db.savedAt ||= Date.now(); await writeDataFile(); }
  }
  async function connect() {
    if (!fsSupported) { toast('当前浏览器不支持写入文件夹，请用 Chrome 或 Edge 打开'); return; }
    try {
      if (dir && connState !== 'ok') {
        const perm = await dir.requestPermission({ mode: 'readwrite' });
        if (perm === 'granted') { connState = 'ok'; await afterConnected(); renderConn(); return; }
      }
      let h = await window.showDirectoryPicker({ id: 'paywall-prompts', mode: 'readwrite' });
      if (h.name !== DIR_NAME) {
        try { h = await h.getDirectoryHandle(DIR_NAME); }
        catch {
          if (!confirm(`你选的是「${h.name}」，不是「${DIR_NAME}」文件夹。\n建议选择 提示词/${DIR_NAME}。仍然把提示词存到「${h.name}」吗？`)) return;
        }
      }
      dir = h;
      connState = 'ok';
      await idb('readwrite', (s) => s.put(h, 'dir'));
      await afterConnected();
      renderConn();
      toast(`已连接提示词文件夹「${h.name}」`);
    } catch (err) {
      if (err.name !== 'AbortError') toast(`连接失败：${err.message}`);
    }
  }
  async function restoreConnection() {
    if (!fsSupported) { connState = 'unsupported'; renderConn(); return; }
    const h = await idb('readonly', (s) => s.get('dir')).catch(() => null);
    if (!h) { connState = 'none'; renderConn(); return; }
    dir = h;
    const perm = await h.queryPermission({ mode: 'readwrite' });
    connState = perm === 'granted' ? 'ok' : 'prompt';
    if (connState === 'ok') await afterConnected();
    renderConn();
  }
  function renderConn() {
    const el = document.getElementById('pmConn');
    if (!el) return;
    const map = {
      ok: ['ok', dirty ? '备份中…' : '已备份到提示词文件夹'],
      prompt: ['idle', '继续备份到提示词文件夹'],
      none: ['idle', '备份到提示词文件夹（可选）'],
      err: ['err', '备份失败，点此重连'],
    };
    el.hidden = connState === 'unsupported';
    if (el.hidden) return;
    const [cls, text] = map[connState];
    el.className = `conn ${cls}`;
    el.textContent = text;
    el.title = connState === 'ok'
      ? `提示词已同步一份到「${dir?.name}」文件夹`
      : '提示词已经保存在本机浏览器里。想在硬盘上也留一份（方便备份、让 AI 读取），可以连接 提示词/数据 文件夹';
  }
  function toast(msg) {
    const el = document.getElementById('toast');
    if (!el) return;
    el.hidden = false;
    el.textContent = msg;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { el.hidden = true; }, 1600);
  }
  function catOf(id) { return db.cats.find((c) => c.id === id); }
  function allTags() {
    return [...new Set(db.prompts.flatMap((p) => p.tags || []))].sort();
  }
  function visible() {
    const q = ui.q.trim().toLowerCase();
    return db.prompts.filter((p) => {
      if (ui.tag && !(p.tags || []).includes(ui.tag)) return false;
      if (!q) return true;
      const cat = catOf(p.cat);
      const hay = [p.title, p.body, ...(p.tags || []), cat?.name].join(' ').toLowerCase();
      return hay.includes(q);
    });
  }
  function download(name, text, type) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name;
    a.click();
    URL.revokeObjectURL(a.href);
  }
  function mdOf(list) {
    const groups = new Map();
    list.forEach((p) => {
      const name = catOf(p.cat)?.name || '未分类';
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push(p);
    });
    return [...groups].map(([name, items]) => `# ${name}\n\n` + items.map((p) =>
      `## ${p.title || '未命名'}\n${(p.tags || []).length ? `标签：${p.tags.join('、')}\n\n` : '\n'}${p.body || ''}\n`
    ).join('\n')).join('\n');
  }
  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text || '');
      toast('已复制');
    } catch {
      toast('复制失败');
    }
  }

  function columns(list) {
    const map = new Map(db.cats.map((c) => [c.id, []]));
    map.set('', []);
    list.forEach((p) => {
      const id = map.has(p.cat) ? p.cat : '';
      map.get(id).push(p);
    });
    const cols = db.cats.map((c) => ({ cat: c, items: map.get(c.id) }));
    if (map.get('').length || !db.cats.length) cols.push({ cat: null, items: map.get('') });
    return ui.q || ui.tag ? cols.filter((c) => c.items.length) : cols;
  }

  function card(p) {
    return `<article class="pm-card" tabindex="-1" data-read="${p.id}">
      <h3>${esc(p.title || '未命名')}</h3>
      <pre>${esc(p.body || '')}</pre>
      ${(p.tags || []).length ? `<div class="pm-tags">${p.tags.map((t) => `<span>${esc(t)}</span>`).join('')}</div>` : ''}
      <div class="pm-card-actions">
        <button type="button" data-copy="${p.id}">复制</button>
        <button type="button" data-down="${p.id}">下载</button>
        <button type="button" data-edit="${p.id}">编辑</button>
        <button type="button" class="danger" data-del="${p.id}">删除</button>
      </div>
    </article>`;
  }

  function renderBoard() {
    const list = visible();
    if (!db.prompts.length) {
      return `<div class="pm-empty"><b>还没有提示词</b>用底部的「新建」写第一条。分类和标签都在编辑时加。</div>`;
    }
    if (!list.length) return `<div class="pm-empty"><b>没有符合条件的提示词</b>换个标签或清空搜索。</div>`;
    return `<div class="pm-board">${columns(list).map(({ cat, items }) => `
      <section class="pm-col" style="--c:${cat?.color || '148,163,184'}">
        <div class="pm-col-h"><i></i><b>${esc(cat?.name || '未分类')}</b><small>${items.length}</small></div>
        ${items.map(card).join('') || '<p class="pm-empty" style="padding:12px 0">这一类还是空的</p>'}
      </section>`).join('')}</div>`;
  }

  function renderRead() {
    const p = db.prompts.find((x) => x.id === ui.read);
    if (!p) { ui.read = null; return renderBoard(); }
    const cat = catOf(p.cat);
    return `<article class="pm-read">
      <div class="pm-read-h">
        <div><b>${esc(p.title || '未命名')}</b>
          <p>${esc(cat?.name || '未分类')}${(p.tags || []).length ? ' · ' + esc(p.tags.join('、')) : ''} · ${(p.body || '').length} 字</p>
        </div>
      </div>
      <div class="pm-read-actions">
        <button type="button" class="primary" data-copy="${p.id}">复制</button>
        <button type="button" data-down="${p.id}">下载</button>
        <button type="button" data-edit="${p.id}">编辑</button>
        <button type="button" class="danger" data-del="${p.id}">删除</button>
      </div>
      <pre>${esc(p.body || '')}</pre>
    </article>`;
  }

  function openRead(id) {
    if (!ui.read) boardScroll = window.scrollY;
    ui.read = id;
    render();
    document.getElementById('pmBack')?.focus({ preventScroll: true });
  }
  function showBoard(restore) {
    const backTo = ui.read;
    ui.read = null;
    render();
    if (!restore || !backTo) return;
    const prev = document.documentElement.style.scrollBehavior;
    document.documentElement.style.scrollBehavior = 'auto';
    window.scrollTo(0, boardScroll);
    document.documentElement.style.scrollBehavior = prev;
    root.querySelector(`[data-read="${CSS.escape(backTo)}"]`)?.focus({ preventScroll: true });
  }

  function render() {
    const tags = allTags();
    const view = document.getElementById('pmView');
    if (!view) {
      root.innerHTML = `
        <div class="panel-head">
          <span class="tab-icon"><svg viewBox="0 0 24 24"><path d="M5 5h9l5 5v9a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z"/><path d="M14 5v5h5M8 13h8M8 17h5"/></svg></span>
          <div class="pm-head-copy">
            <div class="pm-head-row">
              <h2>提示词</h2>
              <button type="button" class="pm-back" id="pmBack" data-back hidden title="返回分类看板（Esc）"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14.5 6 8.5 12l6 6"/></svg>返回看板</button>
            </div>
            <p id="pmLead">按分类摊开看。点卡片看全文，复制、下载、编辑和删除都在卡片上。</p>
          </div>
        </div>
        <div class="pm-tools">
          <input id="pmSearch" class="search" type="search" placeholder="搜索标题、正文、标签、分类" value="${esc(ui.q)}" />
          <span class="count" id="pmCount"></span>
        </div>
        <div id="pmView"></div>
        <div class="pm-dock">
          <div class="pm-dock-tags" id="pmDockTags"></div>
          <div class="pm-dock-actions">
            <button type="button" id="pmConn" class="conn" data-backup></button>
            <button type="button" class="pill-btn" data-cats>管理分类</button>
            <button type="button" class="pill-btn" data-export title="把当前列表导出为 Markdown">导出</button>
            <button type="button" class="pill-btn primary" data-new>新建</button>
          </div>
        </div>`;
      document.getElementById('pmSearch').addEventListener('input', (e) => {
        ui.q = e.target.value;
        if (ui.read) showBoard(false);
        else render();
      });
    }
    document.getElementById('pmView').innerHTML = ui.read ? renderRead() : renderBoard();
    const reading = !!ui.read;
    root.classList.toggle('is-read', reading);
    const back = document.getElementById('pmBack');
    if (back) back.hidden = !reading;
    const lead = document.getElementById('pmLead');
    if (lead) lead.textContent = reading
      ? '正在看全文。右上角返回看板，Esc 同样可以。'
      : '按分类摊开看。点卡片看全文，复制、下载、编辑和删除都在卡片上。';
    document.getElementById('pmCount').textContent = `${visible().length} / ${db.prompts.length}`;
    document.getElementById('pmDockTags').innerHTML = tags.length
      ? tags.map((t) => `<button type="button" class="pm-chip${ui.tag === t ? ' on' : ''}" data-tag="${esc(t)}">${esc(t)}</button>`).join('')
      : '<span class="muted" style="font-size:12px">还没有标签</span>';
    renderConn();
  }

  function openDlg(html) {
    let dlg = document.getElementById('pmDlg');
    if (!dlg) {
      dlg = document.createElement('dialog');
      dlg.id = 'pmDlg';
      dlg.className = 'xb-dlg';
      document.body.appendChild(dlg);
      dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
      dlg.addEventListener('close', () => {
        document.documentElement.classList.remove('dlg-lock');
        const fn = dlg._onClose;
        dlg._onClose = null;
        fn?.();
      });
    }
    dlg._onClose = null;
    dlg.innerHTML = html;
    document.documentElement.classList.add('dlg-lock');
    if (!dlg.open) dlg.showModal();
    return dlg;
  }

  function editPrompt(id) {
    const p = id ? db.prompts.find((x) => x.id === id) : { id: uid(), title: '', body: '', cat: db.cats[0]?.id || '', tags: [] };
    if (!p) return;
    const draft = { ...p, tags: [...(p.tags || [])] };
    const isNew = !id;
    const paint = () => {
      const dlg = openDlg(`
        <div class="dlg-head"><b>${isNew ? '新建提示词' : '编辑提示词'}</b><button type="button" class="dlg-x" data-close>×</button></div>
        <label>标题</label>
        <input id="pmTitle" value="${esc(draft.title)}" placeholder="这条提示词叫什么" />
        <label>正文</label>
        <textarea id="pmBody" placeholder="把提示词写在这里">${esc(draft.body)}</textarea>
        <label>分类</label>
        <div class="pm-row">
          <select id="pmCat">
            <option value="">未分类</option>
            ${db.cats.map((c) => `<option value="${c.id}"${c.id === draft.cat ? ' selected' : ''}>${esc(c.name)}</option>`).join('')}
          </select>
          <input id="pmNewCat" placeholder="或新建一个分类" />
        </div>
        <label>标签</label>
        <input id="pmTag" placeholder="输入后回车，一条可以有多个标签" />
        <div class="pm-edit-tags">${draft.tags.map((t) => `<button type="button" class="pm-chip" data-untag="${esc(t)}">${esc(t)} ×</button>`).join('')}</div>
        <div class="dlg-foot"><button type="button" class="run ghost" data-close>取消</button><button type="button" class="run" id="pmSave">保存</button></div>`);
      dlg.querySelector('#pmTitle').oninput = (e) => { draft.title = e.target.value; };
      dlg.querySelector('#pmBody').oninput = (e) => { draft.body = e.target.value; };
      dlg.querySelector('#pmCat').onchange = (e) => { draft.cat = e.target.value; };
      dlg.querySelector('#pmTag').onkeydown = (e) => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        const name = e.target.value.trim();
        if (name && !draft.tags.includes(name)) draft.tags.push(name);
        e.target.value = '';
        paint();
      };
      dlg.onclick = (e) => {
        if (e.target.closest('[data-close]')) { dlg.close(); return; }
        const un = e.target.closest('[data-untag]');
        if (un) { draft.tags = draft.tags.filter((t) => t !== un.dataset.untag); paint(); }
      };
      dlg.querySelector('#pmSave').onclick = () => {
        const newer = dlg.querySelector('#pmNewCat').value.trim();
        if (newer) {
          let cat = db.cats.find((c) => c.name === newer);
          if (!cat) {
            cat = { id: uid(), name: newer, color: COLORS[db.cats.length % COLORS.length] };
            db.cats.push(cat);
          }
          draft.cat = cat.id;
        } else draft.cat = dlg.querySelector('#pmCat').value;
        draft.title = dlg.querySelector('#pmTitle').value.trim();
        draft.body = dlg.querySelector('#pmBody').value;
        draft.updated = new Date().toISOString();
        if (!draft.title && !draft.body.trim()) { toast('先写标题或正文'); return; }
        const i = db.prompts.findIndex((x) => x.id === draft.id);
        if (i >= 0) db.prompts[i] = draft; else db.prompts.unshift(draft);
        persist();
        dlg.close();
        render();
      };
    };
    paint();
  }

  function manageCats() {
    const paint = () => {
      const dlg = openDlg(`
        <div class="dlg-head"><b>管理分类</b><button type="button" class="dlg-x" data-close>×</button></div>
        ${db.cats.map((c) => `<div class="pm-cat-row" style="--c:${c.color}"><i></i><input data-rename="${c.id}" value="${esc(c.name)}" /><button type="button" class="pill-btn" data-rmcat="${c.id}">删除</button></div>`).join('') || '<p class="muted">还没有分类。新建提示词时可以顺手建。</p>'}
        <div class="pm-row" style="margin-top:12px"><input id="pmAddCat" placeholder="新分类名称" /><button type="button" class="pill-btn primary" id="pmAddCatBtn">添加</button></div>
        <div class="dlg-foot"><button type="button" class="run" data-close>完成</button></div>`);
      const commit = () => {
        dlg.querySelectorAll('[data-rename]').forEach((input) => {
          const cat = catOf(input.dataset.rename);
          if (cat) cat.name = input.value.trim() || cat.name;
        });
      };
      dlg._onClose = () => { commit(); persist(); render(); };
      dlg.onclick = (e) => {
        if (e.target.closest('[data-close]')) { dlg.close(); return; }
        const rm = e.target.closest('[data-rmcat]');
        if (!rm) return;
        const cat = catOf(rm.dataset.rmcat);
        const n = db.prompts.filter((p) => p.cat === rm.dataset.rmcat).length;
        const tip = n ? `其中 ${n} 条会变成未分类。` : '这个分类下还没有提示词。';
        if (!confirm(`删除分类「${cat?.name || '未命名'}」？${tip}`)) return;
        commit();
        db.cats = db.cats.filter((c) => c.id !== rm.dataset.rmcat);
        db.prompts.forEach((p) => { if (p.cat === rm.dataset.rmcat) p.cat = ''; });
        persist();
        paint();
      };
      const addCat = () => {
        commit();
        const name = dlg.querySelector('#pmAddCat').value.trim();
        if (!name) return;
        if (!db.cats.some((c) => c.name === name)) db.cats.push({ id: uid(), name, color: COLORS[db.cats.length % COLORS.length] });
        persist();
        paint();
      };
      dlg.querySelector('#pmAddCatBtn').onclick = addCat;
      dlg.querySelector('#pmAddCat').onkeydown = (e) => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        addCat();
      };
    };
    paint();
  }

  root.addEventListener('click', (e) => {
    const copy = e.target.closest('[data-copy]');
    const down = e.target.closest('[data-down]');
    const edit = e.target.closest('[data-edit]');
    const del = e.target.closest('[data-del]');
    const read = e.target.closest('[data-read]');
    if (copy || down || edit || del) e.stopPropagation();
    if (e.target.closest('[data-backup]')) {
      if (connState !== 'ok' || dirty) connect();
      else toast('已经备份在提示词文件夹里');
      return;
    }
    if (e.target.closest('[data-new]')) { editPrompt(null); return; }
    if (e.target.closest('[data-cats]')) { manageCats(); return; }
    if (e.target.closest('[data-export]')) {
      const list = visible();
      if (!list.length) { toast('没有可下载的提示词'); return; }
      download(`常用提示词.md`, mdOf(list), 'text/markdown');
      return;
    }
    if (e.target.closest('[data-back]')) { showBoard(true); return; }
    const tag = e.target.closest('[data-tag]');
    if (tag) {
      ui.tag = ui.tag === tag.dataset.tag ? '' : tag.dataset.tag;
      if (ui.read) showBoard(false);
      else render();
      return;
    }
    const id = (copy || down || edit || del || read)?.dataset && (copy?.dataset.copy || down?.dataset.down || edit?.dataset.edit || del?.dataset.del || read?.dataset.read);
    const p = db.prompts.find((x) => x.id === id);
    if (!p) return;
    if (copy) copyText(p.body);
    else if (down) download(`${(p.title || '提示词').replace(/[\\/:*?"<>|]/g, '_')}.txt`, p.body || '', 'text/plain');
    else if (edit) editPrompt(p.id);
    else if (del) {
      if (!confirm(`删除「${p.title || '未命名'}」？`)) return;
      db.prompts = db.prompts.filter((x) => x.id !== p.id);
      persist();
      if (ui.read === p.id) showBoard(true);
      else render();
    } else if (read && !e.target.closest('button')) {
      const moved = press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 6;
      const sel = window.getSelection?.();
      const selecting = !!(sel && String(sel).trim() && read.contains(sel.anchorNode));
      press = null;
      if (moved || selecting) return;
      openRead(p.id);
    }
  });

  root.addEventListener('pointerdown', (e) => {
    const card = e.target.closest('.pm-card');
    press = card && !e.target.closest('button') ? { x: e.clientX, y: e.clientY } : null;
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !ui.read || !root.classList.contains('active')) return;
    if (document.querySelector('dialog[open]')) return;
    e.preventDefault();
    showBoard(true);
  });

  if (!db.savedAt) localStorage.setItem(KEY, JSON.stringify(db));
  window.addEventListener('beforeunload', (e) => {
    if (dirty && connState === 'ok') { writeDataFile(); e.preventDefault(); }
  });
  render();
  restoreConnection();
})();
