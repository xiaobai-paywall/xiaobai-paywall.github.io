'use strict';
// 扫描机会：展示 scout.py 生成的 数据/latest.js（App Store，window.SCOUT_DATA）和 latest_gp.js（Google Play，window.SCOUT_DATA_GP）
(() => {
  const DATA = { ios: window.SCOUT_DATA, gp: window.SCOUT_DATA_GP };
  const STORE_NAMES = { ios: 'App Store', gp: 'Google Play' };
  const FILES = { ios: 'latest', gp: 'latest_gp' };
  // 每次打开都先看 iOS，不记住上次选的平台
  let store = DATA.ios || !DATA.gp ? 'ios' : 'gp';
  let D = DATA[store];
  const isGp = () => store === 'gp';
  const storeName = () => STORE_NAMES[store];
  const limit = () => D.chart_limit || 100;
  const overallLimit = () => (D && D.overall_limit) || limit();
  // 美国分类榜按档位：深 200、中 150、浅 50。总榜各国都是 200。
  const freeLimit = () => (D && D.free_limit) || limit();
  const depthNote = () => {
    const map = (D && D.filter && D.filter.genre_depth) || {};
    const grouped = {};
    Object.entries(map).forEach(([id, n]) => {
      const name = D.genres[id];
      if (!name) return;
      (grouped[n] ||= []).push(name);
    });
    const text = Object.entries(grouped).map(([n, names]) => `${names.join('、')}只看前 ${n}`).join('，');
    return text ? `（${text}）` : '';
  };
  const grossLimit = () => (D && D.grossing_limit) || limit();
  const dlName = () => (isGp() ? '日均新增安装' : '估算日下载');
  // 美国加上配置里的其他国家，不是全世界
  const countryN = () => (D && D.global ? D.global.countries.length + 1 : 0);
  const scopeDl = () => `${countryN()} 个主流国家估算日下载`;
  // 美国榜的下载用各国合计，没有多国数据（Google Play）时就是本国
  const gdl = (r) => r.global_dl ?? r.est_downloads;
  const root = document.getElementById('scan');
  const dlg = document.getElementById('scanDlg');
  const freshDlg = document.getElementById('scanFreshDlg');
  const potDlg = document.getElementById('scanPotDlg');
  // 功能二级页：地址是 #/scan/theme/<视图>/<功能名>，刷新和浏览器后退都能回到原处
  let themePage = '';
  let themeFromList = false;
  let listScroll = 0;
  const alertDlg = document.getElementById('scanAlertDlg');
  let freshRows = [];
  let potRows = [];
  let alertRows = [];
  const ALERT_INBOX = 'scan-alert-inbox-v1';
  const ALERT_KEEP_DAYS = 30;
  const PALETTE = ['250,204,21', '79,140,255', '52,211,153', '251,146,60', '236,72,153', '45,212,191', '167,139,250', '34,211,238', '163,230,53', '96,165,250', '248,113,113', '148,163,184', '244,114,182'];
  const COUNTRY_NAMES = {
    us: '美国', gb: '英国', de: '德国', fr: '法国', it: '意大利', es: '西班牙', nl: '荷兰', pl: '波兰', ca: '加拿大', au: '澳大利亚',
    jp: '日本', kr: '韩国', tw: '台湾', id: '印尼', ph: '菲律宾', vn: '越南', th: '泰国', my: '马来西亚',
    in: '印度', tr: '土耳其', sa: '沙特', br: '巴西', ru: '俄罗斯', mx: '墨西哥', co: '哥伦比亚',
  };
  const flag = (c) => String.fromCodePoint(...[...c.toUpperCase()].map((ch) => 0x1f1a5 + ch.charCodeAt(0)));
  const cname = (c) => COUNTRY_NAMES[c] || c.toUpperCase();
  // us = 美国榜（按美国分类榜筛选），abroad = 其他海外榜，其余是国家代码（按这个国家的榜单看）；不记住上次的选择
  let view = 'us';
  const hasGlobal = () => !!(D && D.global);
  // 7 日变化和 30 日走势要攒够一周数据，之前不占列
  const enoughHistory = () => D.history_days >= 8;
  const isCountry = () => view !== 'us' && view !== 'abroad';
  // 同一个应用的信息各国共用：美国榜、其他海外榜、其余应用信息，按这个顺序找
  const lookup = (id) => D.items.find((x) => x.app_id === id) || (D.overseas || []).find((x) => x.app_id === id) || (D.app_info || {})[id];
  const countryRows = (c) => ((D.by_country || {})[c] || []).map((x) => {
    const r = lookup(x.id);
    return r && { ...r, est_downloads: x.dl, grossing_rank: x.g, c_free: x.f, score: x.score, in_us: D.items.includes(r) };
  }).filter(Boolean);
  const heldWatch = (r) => !!(r && r.watch && r.watch.held);
  // 今天至少还在免费榜或畅销榜其中一个上，才算有最新数据
  const hasLatestRank = (r) => r.watch.free_date === D.date || r.watch.gross_date === D.date;
  const staleHeld = (r) => heldWatch(r) && !hasLatestRank(r);
  const promisingHeld = (r) => heldWatch(r) && hasLatestRank(r);
  // 和 scout.py 的 developer_blocked 同一份。著名大厂不进主列表、海外榜和下架通知。
  const BIG_FAMILIES = ['tiktok', 'bytedance', 'meta platforms', 'facebook', 'instagram', 'whatsapp', 'google', 'youtube', 'microsoft', 'github', 'adobe', 'openai', 'anthropic', 'bending spoons', 'lemon inc', 'amazon', 'netflix', 'spotify', 'samsung', 'nintendo', 'tencent', 'alibaba', 'alipay', 'baidu', 'huawei', 'xiaomi', 'netease', 'kuaishou', 'kling ai', 'meituan', 'pinduoduo', 'pinterest', 'linkedin', 'discord', 'salesforce', 'paypal', 'shopify', 'dropbox', 'nvidia', 'warner', 'hbo', 'nbcuniversal', 'peacock tv', 'fox digital', 'disney', 'meitu', 'snow corporation', 'webtoon entertainment', 'match group', 'univision', 'sonos', 'moonshot', '月之暗面', 'new leaf publishing', 'hello planet'];
  const BIG_WORDS = ['apple', 'sony', 'uber', 'ibm', 'nba'];
  const developerBlocked = (name) => {
    const n = String(name || '').toLowerCase().replace(/\s+/g, ' ').trim();
    if (!n) return false;
    if (BIG_FAMILIES.some((k) => n.includes(k))) return true;
    return BIG_WORDS.some((w) => new RegExp(`(^|[^a-z])${w}([^a-z]|$)`).test(n));
  };
  const candidates = () => (D.items || []).filter((r) => !staleHeld(r) && !developerBlocked(r.developer));
  // 没进美国名单的海外应用：其他海外榜，加上各国名单里美国没有的。海外功能聚合用它
  const abroadPool = () => {
    const us = new Set((D.items || []).map((r) => r.app_id));
    const seen = new Map();
    (D.overseas || []).forEach((r) => seen.set(r.app_id, r));
    Object.values(D.by_country || {}).forEach((rows) => rows.forEach((x) => {
      if (us.has(x.id) || seen.has(x.id)) return;
      const r = (D.app_info || {})[x.id];
      if (r && r.best_grossing) seen.set(x.id, r);
    }));
    return [...seen.values()].filter((r) => !developerBlocked(r.developer));
  };
  const list = () => (!hasGlobal() || view === 'us' ? candidates()
    : view === 'abroad' ? (D.overseas || []).filter((r) => !developerBlocked(r.developer))
    : countryRows(view).filter((r) => !developerBlocked(r.developer)));
  const volMin = () => (D.global ? D.global.min_country_downloads : 300);

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // BEGIN APP_ICON_LOADER
  // Keep the original CDN URL/cache key. Tiny theme icons are eager; large list images may stay lazy.
  const iconFallback = (name) => {
    const initial = String(name || '').match(/[\p{L}\p{N}]/u)?.[0] || '?';
    return 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="60" height="60" viewBox="0 0 60 60"><rect width="60" height="60" rx="12" fill="#243047"/><text x="30" y="32" dominant-baseline="middle" text-anchor="middle" font-family="system-ui,sans-serif" font-size="28" fill="#b8c7dd">${initial}</text></svg>`);
  };
  const iconHtml = (r, { lazy = false, size = 60, priority = 'auto' } = {}) => {
    const name = String(r.name || 'App'), fallback = iconFallback(name);
    const url = /^https:\/\//i.test(r.icon || '') ? r.icon : '';
    return `<img src="${esc(url || fallback)}" data-sc-icon="${esc(url)}" data-icon-name="${esc(name)}" alt="${esc(name)}" title="${esc(name)}" width="${size}" height="${size}" loading="${lazy ? 'lazy' : 'eager'}" decoding="async" fetchpriority="${priority}" style="background-image:url('${fallback}');background-size:cover" />`;
  };
  const iconUrls = (datasets) => {
    const seen = new Set(), urls = [];
    for (const data of datasets.filter(Boolean)) {
      const groups = [data.items, data.overseas, data.fresh_overall, data.potential_abroad, data.removed, data.top, Object.values(data.app_info || {})];
      for (const rows of groups) for (const row of rows || []) {
        const r = row?.r || row?.app || row, url = r?.icon;
        if (/^https:\/\//i.test(url || '') && !seen.has(url)) { seen.add(url); urls.push(url); }
      }
    }
    return urls;
  };
  const createIconWarmer = (limit = 4) => {
    const state = new Map(); let queue = [], active = 0, scheduled = false;
    const schedule = (delay = 25) => {
      if (scheduled) return;
      scheduled = true; setTimeout(() => { scheduled = false; pump(); }, delay);
    };
    const pump = () => {
      while (active < limit && queue.length) {
        const url = queue.shift(), entry = state.get(url);
        if (entry.status !== 'queued') continue;
        entry.status = 'loading'; entry.attempts++; active++;
        const image = new Image(); image.fetchPriority = 'low'; image.decoding = 'async';
        let finished = false, timeout;
        const done = (ok) => {
          if (finished) return;
          finished = true; clearTimeout(timeout); image.onload = image.onerror = null; active--;
          // A foreground request may already have loaded the same URL.
          if (ok || entry.status === 'loaded') entry.status = 'loaded';
          else {
            image.src = ''; entry.status = 'failed';
            if (entry.attempts < 2) setTimeout(() => { if (entry.status === 'failed') { entry.status = 'queued'; queue.push(url); schedule(); } }, 1000);
          }
          schedule();
        };
        timeout = setTimeout(() => done(false), 8000);
        image.onload = () => done(true); image.onerror = () => done(false); image.src = url;
      }
    };
    return {
      enqueue(urls) {
        const preferred = [];
        for (const url of new Set(urls)) {
          if (!/^https:\/\//i.test(url)) continue;
          if (!state.has(url)) state.set(url, { status: 'queued', attempts: 0 });
          if (state.get(url).status === 'queued') preferred.push(url);
        }
        const ahead = new Set(preferred);
        queue = [...preferred, ...queue.filter(url => !ahead.has(url))];
        if (queue.length && active < limit) schedule(200);
      },
      markLoaded(url) {
        if (state.has(url)) state.get(url).status = 'loaded';
        else state.set(url, { status: 'loaded', attempts: 0 });
      },
      stats() { return { active, queued: queue.filter(url => state.get(url).status === 'queued').length, loaded: [...state.values()].filter(x => x.status === 'loaded').length }; },
    };
  };
  const backgroundIcons = createIconWarmer();
  const iconRetries = new Map();
  const retryIcon = (url) => {
    if (iconRetries.has(url)) return iconRetries.get(url);
    const promise = new Promise((resolve) => {
      setTimeout(() => {
        const probe = new Image();
        let settled = false, timeout;
        const done = (ok) => {
          if (settled) return;
          settled = true; clearTimeout(timeout); probe.onload = probe.onerror = null;
          if (!ok) probe.src = '';
          resolve(ok);
        };
        timeout = setTimeout(() => done(false), 8000);
        probe.onload = () => done(true); probe.onerror = () => done(false);
        probe.src = url;
      }, 500);
    });
    iconRetries.set(url, promise);
    // Failed URLs can be retried after a later navigation; do not retry endlessly or bust HTTP caches.
    promise.then(() => setTimeout(() => iconRetries.delete(url), 60000));
    return promise;
  };
  document.addEventListener('error', (event) => {
    const img = event.target;
    if (img?.tagName !== 'IMG' || !img.hasAttribute('data-sc-icon') || img.src.startsWith('data:')) return;
    const url = img.dataset.scIcon, name = img.dataset.iconName || 'App';
    if (!url) return;
    const wasRetried = img.dataset.iconRetried === '1';
    img.dataset.iconState = 'fallback';
    img.title = `${name} · 图标暂未加载`;
    img.src = iconFallback(name);
    if (wasRetried) return;
    img.dataset.iconRetried = '1';
    retryIcon(url).then((ok) => {
      if (ok && img.isConnected && img.dataset.scIcon === url) img.src = url;
    });
  }, true);
  document.addEventListener('load', (event) => {
    const img = event.target;
    if (img?.tagName !== 'IMG' || !img.hasAttribute('data-sc-icon') || img.src.startsWith('data:')) return;
    backgroundIcons.markLoaded(img.dataset.scIcon);
    img.dataset.iconState = 'loaded';
    img.title = img.dataset.iconName || 'App';
    img.style.removeProperty('background-image');
  }, true);
  // END APP_ICON_LOADER

  // macOS 中国大陆地区设置下台湾旗帜 emoji 显示为方框，下拉菜单里改用代码
  const flagPre = (c) => (c === 'tw' ? '' : `${flag(c)} `);
  const flagIcon = (c) => (c === 'tw' ? `<b class="sc-dd-code">${c.toUpperCase()}</b>` : `<b class="sc-dd-flag">${flag(c)}</b>`);
  // 自绘下拉：原生 select 在 macOS 上是系统浅色菜单，长列表展开也慢
  const dropdown = (key, label, opts, val, cls, placeholder, tip) => {
    const cur = opts.find((o) => o.v === val);
    const num = (n) => (n == null ? '' : `<small>${n}</small>`);
    return `<div class="sc-dd" data-dd="${key}">
      <button type="button" class="sc-dd-btn ${cls}" aria-haspopup="listbox" aria-expanded="false"${tip ? ` title="${esc(tip)}"` : ''}>${label ? `<span class="sc-dd-lb">${label}</span>` : ''}<span class="sc-dd-val">${cur ? cur.t : placeholder}</span>${cur ? num(cur.n) : ''}<svg viewBox="0 0 24 24"><polyline points="6 9 12 15 18 9"/></svg></button>
      <div class="sc-dd-menu${opts.length > 10 ? ' cols' : ''}" role="listbox" hidden>${opts.map((o) =>
        `<button type="button" role="option" data-v="${esc(o.v)}" aria-selected="${o.v === val}" tabindex="-1"><span>${o.t}</span>${num(o.n)}</button>`).join('')}</div>
    </div>`;
  };
  const money = (n) => (n ? `$${n.toFixed(2)}` : '—');
  // 估算值只保留两位有效数字，避免看起来比实际更精确
  const approx = (n) => {
    const step = 10 ** Math.max(Math.floor(Math.log10(Math.max(n, 1))) - 1, 0);
    return `约 ${(Math.round(n / step) * step).toLocaleString()}`;
  };
  // 手机上内购列表先显示这么多个，其余点「展开全部」
  const IAP_PREVIEW = 5;
  // 机器翻译偶尔会留下 <g id="1"> 这类占位标签，展示前去掉
  const plain = (s) => String(s ?? '').replace(/<\/?[a-z][^>]*>/gi, '');
  // AppMagic 按 ID 定位应用，路径里的名称只是给人看的
  const slug = (name) => String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'app';
  const genreColor = (gid) => PALETTE[Object.keys(D.genres).indexOf(gid) % PALETTE.length] || PALETTE[11];

  // 从内购名称猜订阅周期
  function period(name) {
    const s = String(name).toLowerCase();
    if (/week|weekly|周/.test(s)) return '周';
    if (/month|monthly|月/.test(s)) return '月';
    if (/quarter|季/.test(s)) return '季';
    if (/year|yearly|annual|annually|年/.test(s)) return '年';
    if (/lifetime|forever|永久|终身/.test(s)) return '永久';
    return '';
  }

  // 内购里能确定的信息：最高价那一档的订阅周期、价位数、从名称看出的订阅周期
  function priceInfo(r) {
    const priceOf = (p) => parseFloat(String(p).replace(/[^\d.]/g, '')) || 0;
    const maxItem = r.items.find(([, p]) => priceOf(p) === r.max_price);
    const periods = [...new Set(r.items.map(([n]) => period(n)).filter(Boolean))];
    // 同一个内购名称出现多个价格，才说明可能在做价格实验或首购优惠
    const byName = {};
    r.items.forEach(([n, p]) => { (byName[n] ||= new Set()).add(p); });
    const multi = Object.values(byName).filter((s) => s.size > 1).length;
    return { maxPer: maxItem ? period(maxItem[0]) : '', tiers: new Set(r.items.map((x) => x[1])).size, periods, multi };
  }

  // 变现效率：同分类里同时上了免费榜和畅销榜的应用，按 免费榜名次 ÷ 畅销榜名次 排序
  const effPct = (r) => Math.max(1, Math.round(r.eff_pos / r.eff_n * 100));
  // 位置条：左端是本分类第 1 名，右端是最后一名
  const effBar = (r) => `<span class="sc-rankbar ${effLevel(r).cls}"><b style="left:${((r.eff_pos - 1) / Math.max(r.eff_n - 1, 1) * 100).toFixed(1)}%"></b></span>`;
  const effWin = () => (D.model.eff_days > 1 ? `近 ${D.model.eff_days} 日平均` : '今日榜单，攒满 7 天后改用 7 日平均');
  const effTip = (r) => `${esc(r.genre)}分类有 ${r.eff_n} 个应用同时上了免费榜和畅销榜，按「免费榜名次 ÷ 畅销榜名次」从高到低排，它排第 ${r.eff_pos}（${effWin()}）。` +
    (r.eff_us ? `已合并各国：每个国家各算一次，按各国下载加权，有下载没进畅销榜的国家会拉低；只看美国排第 ${r.eff_us[1]}。` : '') +
    '只是同分类内的粗略排序：假设下载和收入随名次下降的速度差不多，没有真实收入校准，只有排在最前、最后的比较可信，不代表真实付费能力';
  const effGeo = (r) => {
    if (!r.eff_us) return '';
    const vol = r.countries.filter((x) => x.dl >= volMin());
    const d = r.eff_us[1] - r.eff_pos;
    return `合并各国后排第 <b>${r.eff_pos}</b>，只看美国排第 ${r.eff_us[1]}${d > 0 ? `，海外变现比美国好` : d < 0 ? `，海外下载多但进畅销榜的少` : ''}；` +
      `有量的 ${vol.length} 个国家里 ${vol.filter((x) => x.g).length} 个进了畅销榜。`;
  };
  // 只分三档，中间的先后差几名没有意义
  const effLevel = (r) => {
    const p = r.eff_pos / r.eff_n;
    if (p <= 0.3) return { txt: `前 ${effPct(r)}%`, cls: 'hi' };
    if (p > 0.7) return { txt: '靠后', cls: 'lo' };
    return { txt: '中游', cls: 'mid' };
  };
  const genreSize = (g) => {
    const head = (D.model.genre_head || {})[g];
    const tip = head
      ? `本分类畅销第 1 名大约排畅销总榜第 ${head} 名（近 14 天实测）。同样的分类名次，体量大的分类收入高得多`
      : `本分类畅销第 1 名近 14 天都没进过畅销总榜前 ${overallLimit()}，同样的分类名次收入最少`;
    if (!head) return { txt: '很小', cls: 'xs', head, tip };
    if (head <= 5) return { txt: '大', cls: 'lg', head, tip };
    if (head <= 25) return { txt: '中', cls: 'md', head, tip };
    return { txt: '小', cls: 'sm', head, tip };
  };
  const sizeTag = (g) => {
    if (!D.model.genre_head) return '';
    const s = genreSize(g);
    return `<span class="sc-size ${s.cls}" title="${esc(s.tip)}">分类体量${s.txt}</span>`;
  };
  // 全球畅销：几个国家进了分类畅销榜前 10，说明产品本身在赚钱，和分类大小无关
  const grossTag = (r) => {
    const on = (r.countries || []).filter((x) => x.g).sort((a, b) => a.g - b.g);
    const top = on.filter((x) => x.g <= 10);
    if (top.length < 2) return '';
    const tip = `进了 ${on.length} 个国家的分类畅销榜：` + on.map((x) => `${cname(x.c)} #${x.g}`).join('、');
    return `<span class="sc-gross${top.length >= 5 ? ' hi' : ''}" title="${esc(tip)}">${top.length} 国畅销前 10</span>`;
  };
  // 名次必须写明榜单：分类榜、全部应用总榜（含游戏）、应用总榜（不含游戏）
  const chartWord = (overall, kind) => `${overall ? '总榜' : '分类'}${kind}`;
  const lastChart = (name) => {
    const c = name || '榜';
    return /^(分类|总榜|应用)/.test(c) ? c : `分类${c}`;
  };
  // 海外详情和列表：把「哪张榜、哪个国家、第几名、为什么写这个国家」连成一句
  const bestGrossText = (r) => {
    const b = r.best_grossing;
    if (!b || b.g == null) return { rank: '—', note: '没进分类畅销榜' };
    const country = cname(b.c || '');
    const n = r.gross_countries || 1;
    return {
      rank: `${esc(country)} · 分类 #${b.g}`,
      note: n <= 1 ? `今天只有${esc(country)}上榜` : `${n} 国里名次最靠前`,
    };
  };
  const rangeTip = (chart, maxK, rank) => maxK
    ? `本分类${chart}只能验证到前 ${maxK} 名（再往后的应用进不了全部应用总榜前 ${overallLimit()}），第 ${rank} 名超出范围，换算是外推的，可能差几倍到十倍`
    : `这个分类最近没有应用同时进入${chart}和全部应用总榜前 ${overallLimit()}，换算无法验证`;
  const guessTag = (r) => (r.fit_ok ? '' : `<span class="sc-guess" title="这个分类今天没有应用进入全部应用总榜前 ${overallLimit()}，换算系数是借另一个榜单推出来的，误差更大">推算</span>`);
  // Google Play 的日均新增：累计安装数相减得到的是实测，刚开始记录时只能用上线以来的平均
  const gpDlNote = (r) => (r.dl_src === 'delta' ? `近 ${r.dl_days} 天实测` : '上线以来日均');
  const gpDlTip = (r) => (r.dl_src === 'delta'
    ? `Google Play 公布的累计安装数，近 ${r.dl_days} 天增加的数量 ÷ ${r.dl_days}，现在累计 ${(r.installs || 0).toLocaleString()}`
    : `累计安装 ${(r.installs || 0).toLocaleString()} ÷ 上线 ${r.age} 天。刚开始记录，攒够 2 天后改用每天新增的实测值；新品增长快时会低估`);
  const usPct = (r) => (r.global_dl ? Math.round(r.est_downloads / r.global_dl * 100) : 100);
  const usDl = (r) => `美国占 ${usPct(r)}%`;
  const approxNum = (n) => approx(n).replace('约 ', '');
  const dlCell = (r) => (r.global_dl != null
    ? `<b>${approxNum(r.global_dl)}</b><span class="sc-sm" title="${esc(r.countries.filter((x) => x.dl).map((x) => `${cname(x.c)}：${approx(x.dl)}`).join('\n'))}"><span${usPct(r) < 40 ? ' class="sc-us-lo" title="美国占比不到 40%，海外比美国强"' : ''}>${usDl(r)}</span> · ${r.vol_countries} 国有量</span>`
    : isGp()
    ? `<b>${approxNum(r.est_downloads)}</b><span class="sc-sm" title="${esc(gpDlTip(r))}">${gpDlNote(r)}</span>`
    : `<b>${approxNum(r.est_downloads)}</b>${guessTag(r)}${r.free_checked ? `<span class="sc-sm" title="由分类免费榜名次换算成的全部应用总榜等效名次，含游戏">全部应用总榜 ≈ #${r.eq_free.toLocaleString()}</span>` : `<span class="sc-sm"><span class="sc-loose" title="${rangeTip('免费榜', r.free_max_k, r.free_rank)}">外推</span></span>`}`);

  function deltaBadge(r) {
    if (r.new_7) return '<span class="sc-d new">新进</span>';
    if (r.delta_7 == null) return '<span class="sc-d na">—</span>';
    if (r.delta_7 > 0) return `<span class="sc-d up">↑${r.delta_7}</span>`;
    if (r.delta_7 < 0) return `<span class="sc-d dn">↓${-r.delta_7}</span>`;
    return '<span class="sc-d na">持平</span>';
  }

  function spark(hist, w = 96, h = 26, label) {
    if (!hist || hist.length < 2) return '<span class="sc-spark-na">积累中</span>';
    const ranks = hist.map((x) => x[1]);
    // 横轴固定 30 天，按真实日期放点，数据不足时只占右侧一段
    const end = Date.parse(D.date);
    const px = (d) => (w - 3) * (1 - Math.min((end - Date.parse(d)) / 864e5, 29) / 29);
    // 纵轴至少 20 个名次的幅度，避免 #4→#5 也画成大起大落
    const lo0 = Math.min(...ranks), hi0 = Math.max(...ranks), span = Math.max(hi0 - lo0, 20);
    const lo = (lo0 + hi0) / 2 - span / 2;
    // 名次越小越好，靠前时画在上方
    const pts = hist.map(([d, r]) => `${px(d).toFixed(1)},${((r - lo) / span * (h - 6) + 3).toFixed(1)}`);
    const last = pts[pts.length - 1].split(',');
    const tip = `近 ${hist.length} 天${label || '分类畅销榜'}：#${ranks[0]} → #${ranks[ranks.length - 1]}（最好 #${lo0}，最差 #${hi0}）`;
    return `<svg class="sc-spark" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><title>${tip}</title>
      <line x1="0" x2="${w}" y1="${h - 1}" y2="${h - 1}" stroke="rgba(255,255,255,.08)" stroke-dasharray="2 3"/>
      <polyline fill="none" stroke="rgb(45,212,191)" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" points="${pts.join(' ')}"/>
      ${hist.length <= 12 ? `<text x="0" y="${h / 2 + 4}" font-size="11" fill="rgba(148,163,184,.75)">仅 ${hist.length} 天</text>` : ''}
      <circle cx="${last[0]}" cy="${last[1]}" r="2.6" fill="rgb(45,212,191)"/></svg>`;
  }

  // ---------- 渲染 ----------

  function renderBadge() {
    const badge = document.getElementById('hubBadge');
    const txt = document.getElementById('hubBadgeTxt');
    const count = document.getElementById('scanCount');
    if (!D) return;
    const days = Math.round((new Date(new Date().toDateString()) - new Date(D.date + 'T00:00:00')) / 864e5);
    const time = (D.generated_at || '').slice(11, 16);
    badge.className = 'brand-badge' + (days > 1 ? ' warn' : '');
    txt.textContent = time ? `扫描数据 · ${D.date} ${time}` : `扫描数据 · ${D.date}`;
    badge.title = `扫描数据生成于 ${D.date}${time ? ` ${time}` : ''}（北京时间）`;
    count.textContent = candidates().length;
  }

  function headLine() {
    if (!D) return `每天扫描 ${storeName()} 分类榜单，找出高价订阅新品`;
    const months = Math.round(D.filter.max_age_days / 30);
    const ageText = D.filter.min_release_date
      ? `不早于 ${D.filter.min_release_date.slice(0, 4)} 年`
      : (months >= 12 && months % 12 === 0 ? `${months / 12} 年内` : `${months} 个月内`);
    const genres = Object.keys(D.genres).length;
    const scope = hasGlobal()
      ? `汇总了美国等 ${countryN()} 个主流国家的数据`
      : `${D.country === 'us' ? '美国区' : D.country.toUpperCase() + ' 区'}`;
    return `${scope} · ${storeName()} · ${genres} 个分类 · 上线${ageText}的高价订阅新品`;
  }

  function renderShell() {
    const head = `
      <div class="panel-head">
        <span class="tab-icon"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><path d="M12 12l6-6"/><circle cx="12" cy="12" r="1" fill="currentColor"/></svg></span>
        <div>
          <h2>扫描机会</h2>
          <p>${headLine()}</p>
        </div>
        <div class="ph-right"><span class="seg sc-store">${Object.entries(STORE_NAMES).map(([k, name]) =>
          `<button class="seg-btn${k === store ? ' active' : ''}" data-store="${k}"${DATA[k] ? ` title="${esc(`${name} · ${DATA[k].items.length} 个候选`)}"` : ' disabled title="还没有扫描数据"'}>${k === 'ios' ? 'iOS' : 'GP'}${DATA[k] ? `<small>${k === store && D ? candidates().length : DATA[k].items.length}</small>` : ''}</button>`).join('')}</span></div>
      </div>`;
    if (!D) {
      root.innerHTML = head + `
        <div class="sc-empty">
          <b>还没有扫描数据</b>
          <p>在终端运行一次扫描脚本，大约 4 分钟。之后每天自动更新，这里会显示筛出来的高价订阅新品。</p>
          <code>python3 ~/Documents/cursor/商业变现/扫描机会/scout.py</code>
        </div>`;
      return;
    }
    root.innerHTML = head + `
      <div class="sc-kpis" id="scKpis"></div>
      <section class="sc-top" id="scTop"></section>
      ${hasGlobal() ? `<div class="sc-views sc-views-top" id="scViews"></div>` : ''}
      <section class="sc-themes" id="scThemes"></section>
      <details class="sc-note"><summary>数据怎么算：筛选规则、变现效率、下载估算</summary><p>
        <b>筛选规则</b>：${D.filter.min_release_date ? `上线不早于 ${D.filter.min_release_date}` : `上线 ≤ ${D.filter.max_age_days} 天`}；${D.filter.fresh_repeat_days ? `上架 ${D.filter.fresh_repeat_days} 天内、近 30 天两个榜都反复出现、今天还在其中一个榜上的新品，放在「有潜力的新单品」，不写进主列表。今天两个榜都没有的，不沿用旧名次；` : ''}${isGp() ? '' : `美国先收全部应用总榜前 ${overallLimit()} 里免费榜和畅销榜都能对上的；分类榜再补全部应用总榜没有、但进了本分类两个榜的。TikTok、Facebook、Meta、Google、Apple 这类大公司不收录。`}<b>有下载量</b>：进本分类免费榜前 ${freeLimit()}${depthNote()}，且${dlName()} ≥ ${D.filter.min_daily_downloads.toLocaleString()}；
        <b>有付费</b>：进本分类畅销榜前 ${grossLimit()}，并且有价格大于 0 的内购。付费强弱看畅销榜，不卡最贵档位。${isGp()
          ? 'Google Play 只公开内购单项的最低价和最高价，看不到逐项价格和订阅周期。'
          : '苹果没有公开内购列表的排序依据，所以不判断哪个内购“最热”，只看最高价和最低价。'}<br />
        <b>变现效率</b>：免费榜名次 ÷ 畅销榜名次，只和同一分类里同时上了两个榜的应用比，分「前 x%」（前 30%）、「中游」、「靠后」（后 30%）三档，名次和百分比越小越好（${effWin()}）。${hasGlobal() ? `美国榜里的变现效率合并了各国：每个国家各算一次这个比值，按各国估算日下载加权平均，在某国有下载却没进畅销榜按第 ${limit() + 1} 名算，所以海外下载多、但海外不赚钱的会被拉低；比较对象还是美国这个分类同时上两个榜的应用，上线早于 ${D.filter.min_release_date || (D.filter.max_age_days + ' 天前')} 的老应用没有各国数据，只用美国的值。` : ''}
        这是粗略排序：假设下载和收入随名次下降的速度差不多，没有真实收入校准，只用来排序，不参与筛选；能确定的付费信号是「进了本分类畅销榜前 ${grossLimit()}」和「有付费内购」。<br />
        ${hasGlobal() ? `<b>全球畅销</b>：列表里「N 国畅销前 10」是这个产品在几个国家进了分类畅销榜前 10，说明产品本身在赚钱，也参与综合得分；鼠标放上去看各国名次。<br />` : ''}<b>分类体量</b>（只在详情里显示）：本分类畅销第 1 名大约排畅销总榜第几（近 14 天实测）：前 5 为「大」，6–25 为「中」，26–${overallLimit()} 为「小」，进不了总榜前 ${overallLimit()} 为「很小」。同样是分类第 10 名，体量大的分类收入可能高几十倍；只说明分类大小，不换算单个应用的收入。<br />
        ${hasGlobal() ? `<b>多国</b>：另外抓 ${D.global.countries.length} 个国家。总榜前 200；日本、英国、德国、法国、加拿大、澳大利亚、韩国、俄罗斯、巴西的深档分类前 150，其余国家分类前 100，浅档分类各国前 50。用同一套方法按名次换算日下载，再乘各国的体量系数；估算日下载 ≥ ${volMin()} 的国家算「有量」。
        美国下载不够 ${D.filter.min_daily_downloads.toLocaleString()}、但 ${D.global.overseas_min_countries} 个以上国家有量且合计够了的，也进美国榜。
        <b>其他海外榜</b>：不在美国榜里，满足下面任一：${D.global.overseas_min_countries} 个以上国家有量、${D.global.overseas_min_grossing} 个以上国家进了分类畅销榜；或者只在一个国家，同一分类畅销榜前 ${D.global.solo_grossing || 30}、免费榜前 ${D.global.solo_free || 100}（标「单国」）。美国商店能查到价格大于 0 的内购。各国数字误差比美国大，适合比较哪个国家强，不适合当精确数字。<br />` : ''}
        ${isGp()
          ? `<b>日均新增安装</b>：Google Play 公布了每个应用的累计安装数，每天记一次，和近 7 天里最早的一次相减再除以天数，是实测值。
        刚开始记录、还没有更早的数时，先用「累计安装 ÷ 上线天数」，标「上线以来日均」，新品增长快时会低估。`
          : `<b>估算日下载</b>：先用每天同时出现在分类榜和「全部应用」总榜上的应用，把分类名次换算成总榜等效名次，再用 ${D.model.anchors} 个七麦真实日下载样本换算成日下载。
        只是量级参考，样本越多越准，在 config.toml 的 [calibration] 里添加。标「推算」的分类今天没有应用进总榜，误差更大。
        总榜收到前 ${overallLimit()} 名，每个分类只有排进这个范围的名次能验证换算，超出时不显示总榜名次，标「外推估算」。`}
        ${D.history_days < 8 ? `排名变化需要积累 7 天以上数据，目前已积累 <b>${D.history_days} 天</b>。` : ''}
      </p></details>`;
  }

  // ---------- 今日跟进 Top 3 ----------

  function trendText(r) {
    const t = r.trend;
    if (!t) return '';
    const span = `近 ${t.days} 天`;
    if (t.new) return `${span}<b>新冲进</b>分类畅销榜前 ${grossLimit()}，现在第 ${r.grossing_rank} 名`;
    if (t.delta > 0) return `${span}分类畅销榜 #${t.rank} → #${r.grossing_rank}，<b>上升 ${t.delta} 名</b>`;
    if (t.delta < 0) return `${span}分类畅销榜 #${t.rank} → #${r.grossing_rank}，下降 ${-t.delta} 名`;
    return `${span}分类畅销榜稳定在第 ${r.grossing_rank} 名`;
  }

  function pricingText(r) {
    const { tiers, periods, maxPer, multi } = priceInfo(r);
    if (!r.items.length) return '';
    const subs = periods.filter((p) => p !== '永久');
    const parts = [];
    if (subs.length) parts.push(`<b>${subs.join('、')}</b>订阅`);
    if (periods.includes('永久')) parts.push('<b>永久</b>买断');
    let s = `${parts.length ? parts.join(' + ') + '，' : ''}最贵 <b>${money(r.max_price)}</b>${maxPer ? `（${maxPer}）` : ''}，最低 ${money(r.min_price)}`;
    s += `，共 ${tiers} 个价位`;
    if (multi) s += `；${multi} 个内购同名不同价，可能在做价格实验或首购优惠`;
    return s;
  }

  function unmet(r) {
    const rule = D.top_rule, out = [];
    if (r.eff_pos > Math.max(1, Math.ceil(r.eff_n * rule.eff_top))) out.push(`变现效率不在本分类前 ${Math.round(rule.eff_top * 100)}%`);
    if (r.max_price < rule.min_max_price) out.push(`最贵内购低于 $${rule.min_max_price}`);
    if (!r.trend || !(r.trend.new || r.trend.delta > 0)) out.push('分类畅销榜没有上升');
    return out;
  }

  function renderTop() {
    const box = document.getElementById('scTop');
    const picks = (D.top || []).map((p) => ({ ...p, r: D.items.find((x) => x.app_id === p.app_id) })).filter((p) => p.r && !heldWatch(p.r) && !developerBlocked(p.r.developer));
    if (!picks.length) { box.hidden = true; return; }
    const rule = D.top_rule;
    box.innerHTML = `
      <div class="sc-top-h">
        <div><b>今日跟进 Top ${picks.length}</b><span>${+D.date.slice(5, 7)} 月 ${+D.date.slice(8)} 日 · 每个分类最多一个</span></div>
        <em title="同时满足三条的按综合得分排；不够 ${rule.n} 个时按得分补齐，并标「放宽」">挑选条件：本分类变现效率前 ${Math.round(rule.eff_top * 100)}% · 最贵内购 ≥ $${rule.min_max_price} · 分类畅销榜上升或新进榜</em>
      </div>
      <div class="sc-top-list">${picks.map(({ r, strict }, i) => {
        const miss = strict ? [] : unmet(r);
        const why = [
          `变现效率本分类第 <b>${r.eff_pos}/${r.eff_n}</b>（${effLevel(r).txt}，粗略）：${chartWord(r.gross_overall, '畅销')} #${r.grossing_rank}、${chartWord(r.free_overall, '免费')} #${r.free_rank}`,
          trendText(r),
          pricingText(r),
          r.global_dl != null ? `上线 <b>${r.age}</b> 天，${scopeDl()}${approx(r.global_dl)}（${usDl(r)}）` : `上线 <b>${r.age}</b> 天，估算日下载${approx(r.est_downloads)}${r.free_checked ? '' : '（外推）'}`,
        ].filter(Boolean);
        return `<article class="sc-top-card" data-open="${r.app_id}" tabindex="0">
          <div class="sc-top-app"><i>${i + 1}</i>${iconHtml(r, { size: 42, priority: 'high' })}
            <div><b>${esc(r.name)}</b><span><span class="sc-tag" style="--g:${genreColor(r.genre_id)}">${esc(r.genre)}</span>${r.theme ? `<span class="sc-loose sc-theme-tag" data-theme="${esc(r.theme)}" title="点击查看同功能的候选">${esc(r.theme)}</span>` : ''}${strict ? '' : `<span class="sc-loose" title="${esc(miss.join('；'))}">放宽</span>`}</span></div>
          </div>
          ${r.intro ? `<p class="sc-top-intro">${esc(r.intro)}</p>` : ''}
          <ul class="sc-why">${why.map((s) => `<li><span>${s}</span></li>`).join('')}</ul>
          <div class="sc-top-do">
            <span>怎么跟进</span>
            <a href="https://appgrowing-global.youcloud.com/app" target="_blank" rel="noopener" data-copy-open="${esc(r.name)}" title="会先复制应用名称，到 AppGrowing 粘贴搜索">AppGrowing 看素材</a>
            <a href="${esc(r.url)}" target="_blank" rel="noopener" title="装上后截付费墙，上传到「收集素材」">装上截付费墙</a>
            <a href="https://appmagic.rocks/iphone/${slug(r.name)}/${r.app_id}" target="_blank" rel="noopener">AppMagic</a>
          </div>
        </article>`;
      }).join('')}</div>`;
  }

  // ---------- 功能聚合 ----------

  const THEME_PREVIEW = 4;
  const NONE = '__none';
  let themesOpen = true;
  let themeDir = '';
  // 没归进功能类的按大方向分桶：__none:学习教育，显示为「学习教育 · 其他」
  const isNone = (name) => name === NONE || name.startsWith(`${NONE}:`);
  const themeLabel = (name) => {
    if (!isNone(name)) return name;
    const dir = name.slice(NONE.length + 1);
    return !dir || dir === '其他' ? '未归类' : `${dir} · 其他`;
  };

  // 功能聚合跟着视图：美国榜看美国候选，其他海外榜看没进美国名单的海外应用，某个国家看这个国家的名单
  const themeSource = () => (!hasGlobal() || view === 'us' ? candidates() : view === 'abroad' ? abroadPool() : list());
  const usThemes = () => new Set(candidates().map((r) => r.theme).filter(Boolean));

  function themeGroups() {
    const map = {};
    themeSource().forEach((r) => { (map[r.theme || `${NONE}:${r.direction || '其他'}`] ||= []).push(r); });
    const abroad = hasGlobal() && view === 'abroad';
    // 海外池里每个应用取它最好的畅销国家；按国家看时名次就是这个国家的
    const grossOf = (r) => (abroad ? r.best_grossing : { c: isCountry() ? view : 'us', g: r.grossing_rank });
    const freeOf = (r) => (abroad
      ? (r.countries || []).filter((x) => x.f).reduce((m, x) => (!m || x.f < m.f ? { c: x.c, f: x.f } : m), null)
      : { c: isCountry() ? view : 'us', f: isCountry() ? r.c_free : r.free_rank });
    const inUs = usThemes();
    return Object.entries(map).map(([name, apps]) => {
      const gross = apps.map(grossOf).filter((x) => x && x.g).sort((a, b) => a.g - b.g)[0] || null;
      const free = apps.map(freeOf).filter((x) => x && x.f).sort((a, b) => a.f - b.f)[0] || null;
      const lead = {};
      if (abroad) apps.forEach((r) => { if (r.best_grossing) lead[r.best_grossing.c] = (lead[r.best_grossing.c] || 0) + 1; });
      const top = Object.entries(lead).sort((a, b) => b[1] - a[1])[0];
      const dirs = {};
      apps.forEach((r) => { if (r.direction) dirs[r.direction] = (dirs[r.direction] || 0) + 1; });
      return {
        name, apps,
        dir: isNone(name) ? name.slice(NONE.length + 1) : (Object.entries(dirs).sort((a, b) => b[1] - a[1])[0] || [''])[0],
        devs: new Set(apps.map((r) => r.developer)).size,
        genres: [...new Set(apps.map((r) => r.genre))],
        best: gross ? gross.g : 9999,
        bestC: gross ? gross.c : '',
        freeBest: free ? free.f : Infinity,
        freeC: free ? free.c : '',
        lo: Math.min(...apps.map((r) => r.min_price || r.max_price)),
        hi: Math.max(...apps.map((r) => r.max_price)),
        rising: apps.filter((r) => r.trend && (r.trend.new || r.trend.delta > 0)).length,
        lead: top ? { c: top[0], n: top[1] } : null,
        inUs: !isNone(name) && inUs.has(name),
      };
    }).sort((a, b) => b.devs - a.devs || a.best - b.best);
  }

  // 功能页列宽加起来比窗口宽时，改成卡片，避免右侧的 7 日和走势被裁掉
  let fittingTheme = false;
  function fitThemeTable() {
    const table = document.querySelector('.sc-sub-table');
    if (!table || fittingTheme) return;
    fittingTheme = true;
    table.classList.remove('is-cards');
    const panel = table.closest('.panel') || table;
    const limit = Math.min(innerWidth, panel.getBoundingClientRect().right) - 2;
    const row = table.querySelector('.sc-tr');
    const clipped = row && [...row.children].some((el) => el.getBoundingClientRect().right > limit);
    const cards = innerWidth <= 640 || clipped;
    table.classList.toggle('is-cards', cards);
    fittingTheme = false;
  }

  function renderThemes() {
    const box = document.getElementById('scThemes');
    root.classList.toggle('sc-sub', !!themePage);
    if (themePage) { box.innerHTML = themePageHtml(); fitThemeTable(); return; }
    box.classList.toggle('open', themesOpen);
    const all = themeGroups();
    const dirN = {};
    all.forEach((g) => { if (g.dir) dirN[g.dir] = (dirN[g.dir] || 0) + g.apps.length; });
    if (themeDir && !dirN[themeDir]) themeDir = '';
    const pool = themeDir ? all.filter((g) => g.dir === themeDir) : all;
    const multi = pool.filter((g) => !isNone(g.name) && g.apps.length >= 2);
    const single = pool.filter((g) => !isNone(g.name) && g.apps.length < 2);
    const nones = pool.filter((g) => isNone(g.name)).sort((a, b) => b.apps.length - a.apps.length);
    const dirChip = (v, label, n) => `<button type="button" class="sc-chip${themeDir === v ? ' active' : ''}" data-theme-dir="${esc(v)}">${esc(label)}<small>${n}</small></button>`;
    const dirBar = Object.keys(dirN).length ? `<div class="sc-dir-bar"><span class="sc-lb">大方向</span>${dirChip('', '全部', all.reduce((n, g) => n + g.apps.length, 0))}${
      Object.entries(dirN).sort((a, b) => b[1] - a[1]).map(([d, n]) => dirChip(d, d === '其他' ? '未归类' : d, n)).join('')}</div>` : '';
    const shown = themesOpen ? multi : multi.slice(0, THEME_PREVIEW);
    const chip = (g, label) => `<button class="sc-chip" data-theme="${esc(g.name)}">${esc(label || g.name)}<small>${g.apps.length}</small></button>`;
    const usView = !hasGlobal() || view === 'us';
    const abroad = hasGlobal() && view === 'abroad';
    const where = (c) => (!c ? '' : c === 'tw' ? 'TW ' : flagPre(c));
    const title = usView ? '功能聚合' : abroad ? '海外功能聚合' : `${cname(view)}功能聚合`;
    const sub = usView ? '同一功能有多个开发者都进了畅销榜，说明需求已被验证、可以复制'
      : abroad ? '没进美国名单的海外应用，同一功能有多个开发者在海外进了畅销榜。标「美国还没有」的是美国候选里还空着的方向'
      : `${cname(view)}分类榜上同时进了免费榜和畅销榜的应用，按功能归在一起`;
    const usTag = (g) => (usView || isNone(g.name) ? ''
      : g.inUs ? '<span class="sc-us-has" title="美国候选里也有这个功能">美国已有</span>'
      : '<span class="sc-us-gap" title="美国候选里还没有这个功能">美国还没有</span>');
    const foot = (g) => {
      const parts = [];
      if (!usView) parts.push(usTag(g));
      if (abroad && g.lead) parts.push(`<span title="这组里最好畅销榜所在国家最多的是哪里">主要在 ${esc(cname(g.lead.c))}${g.lead.n > 1 ? ` ${g.lead.n} 个` : ''}</span>`);
      else parts.push(`<span title="${esc(g.genres.join('、'))}">${g.genres.length > 2 ? `跨 ${g.genres.length} 个分类` : esc(g.genres.join('、'))}</span>`);
      if (g.rising) parts.push(`<span class="up">${g.rising} 个在上升</span>`);
      return parts.filter(Boolean).join(' · ');
    };
    box.innerHTML = `
      <div class="sc-top-h">
        <div><b>${esc(title)}</b><span>${esc(sub)}</span></div>
        <em title="关键词在 扫描机会/config.toml 的 [[themes]] 里改，个别分错的在 [theme_assign] 里指定">按名称、简介和功能标签的关键词归类</em>
      </div>
      ${dirBar}
      <div class="sc-theme-list">${shown.length ? shown.map((g, groupIndex) => `
        <article class="sc-theme" data-theme="${esc(g.name)}" tabindex="0">
          <div class="sc-theme-h"><b>${esc(g.name)}</b>${g.devs >= 3 ? '<span class="sc-copy hi" title="3 个以上不同开发者的新品都进了畅销榜">可复制</span>' : '<span class="sc-copy" title="2 个不同开发者的新品进了畅销榜">有苗头</span>'}</div>
          <dl class="sc-theme-stats">
            <div><dt>App</dt><dd>${g.apps.length}</dd></div>
            <div title="这组里分类免费榜最靠前的名次${abroad && g.freeC ? `（${cname(g.freeC)}）` : ''}"><dt>分类免费</dt><dd>${Number.isFinite(g.freeBest) ? `${abroad ? where(g.freeC) : ''}#${g.freeBest}` : '—'}</dd></div>
            <div title="这组里分类畅销榜最靠前的名次${abroad && g.bestC ? `（${cname(g.bestC)}）` : ''}"><dt>分类畅销</dt><dd>${g.best < 9999 ? `${abroad ? where(g.bestC) : ''}#${g.best}` : '—'}</dd></div>
            <div title="内购价格区间 ${money(g.lo)}–${money(g.hi)}"><dt>最贵内购</dt><dd class="money">${money(g.hi)}</dd></div>
          </dl>
          <p>${foot(g)}</p>
          <div class="sc-theme-icons">${g.apps.slice(0, 7).map((r) => iconHtml(r, { lazy: matchMedia('(max-width: 640px)').matches, size: 22, priority: groupIndex < 4 ? 'high' : 'auto' })).join('')}${g.apps.length > 7 ? `<i>+${g.apps.length - 7}</i>` : ''}</div>
        </article>`).join('') : `<p class="sc-theme-empty">这个视图今天还没有 2 个以上开发者做同一个功能</p>`}</div>
      <div class="sc-theme-more">
        ${multi.length > THEME_PREVIEW || single.length || nones.length ? `<button class="pill-btn sc-act" data-themes-toggle aria-expanded="${themesOpen}"><svg viewBox="0 0 24 24"><path d="${themesOpen ? 'M6 15l6-6 6 6' : 'M6 9l6 6 6-6'}"/></svg>${themesOpen ? '收起' : `展开全部 ${multi.length} 个功能${single.length ? `和 ${single.length} 个单品` : ''}`}</button>` : ''}
        ${themesOpen && single.length ? `<span class="sc-lb">只有 1 个</span>${single.map((g) => chip(g)).join('')}` : ''}
        ${themesOpen && nones.length ? `<span class="sc-lb" title="关键词没对上具体功能，按商店分类归到大方向">只归到大方向</span>${nones.map((g) => chip(g, themeLabel(g.name))).join('')}` : ''}
      </div>`;
  }

  // 点功能卡进二级页，这组应用按得分排；名次跟着当前视图（美国 / 海外最好国家 / 选中的国家）
  const themeTag = (r) => (r.theme ? `<span class="sc-dh-theme" title="${esc(r.theme)}">${esc(r.theme)}</span>`
    : r.direction ? `<span class="sc-dh-theme" title="关键词没对上具体功能，按商店分类归到大方向">${esc(themeLabel(`${NONE}:${r.direction}`))}</span>` : '');

  function themePageHtml() {
    const back = '<button type="button" class="pill-btn sc-sub-back" data-theme-back><svg viewBox="0 0 24 24"><path d="M15 6l-6 6 6 6"/></svg>返回功能聚合</button>';
    const g = themeGroups().find((x) => x.name === themePage);
    if (!g) return `<div class="sc-sub-bar">${back}</div><p class="sc-theme-empty">今天的数据里没有「${esc(themeLabel(themePage))}」这组了，回功能聚合看看</p>`;
    const usView = !hasGlobal() || view === 'us';
    const abroad = hasGlobal() && view === 'abroad';
    const scope = usView ? '美国榜' : abroad ? '没进美国名单的海外应用' : `${cname(view)}榜单`;
    const tag = usView || isNone(g.name) ? '' : g.inUs ? ' · 美国已有' : ' · <span class="sc-us-gap">美国还没有</span>';
    const rows = g.apps.slice().sort((a, b) => (b.score || 0) - (a.score || 0));
    const badge = (r) => (r.solo ? `<span class="sc-solo" title="同一分类畅销榜 #${r.solo.g}、分类免费榜 #${r.solo.f}">单国 · ${esc(cname(r.solo.c))}</span>`
      : r.in_us ? '<span class="sc-in-us" title="也在美国榜里">美国也在榜</span>' : usView ? watchTag(r) : '');
    const priceCell = (r) => {
      const pi = priceInfo(r);
      return `<b class="sc-price">${money(r.max_price)}</b><span class="sc-sm">${pi.maxPer ? `<span class="sc-per">${pi.maxPer}</span>` : ''}最低 ${money(r.min_price)}${isGp() ? '' : ` · ${pi.tiers} 档`}</span>`;
    };
    const ageCell = (r) => `<b>${r.age} 天</b><span class="sc-sm">${esc((r.release_date || '').slice(2).replace(/-/g, '/'))}</span>`;
    const genreCell = (r) => `<span class="sc-tag"${r.genre_id ? ` style="--g:${genreColor(r.genre_id)}"` : ''}>${esc(r.genre)}</span>${usView ? grossTag(r) : ''}`;
    // [表头, 列宽, 单元格, 提示]；和原来主表的列一致，只是不显示得分
    const cols = abroad ? [
      ['多国日下载', '120px', (r) => `<b>${approxNum(r.global_dl || 0)}</b><span class="sc-sm">${r.vol_countries || 0} 国有量</span>`, `美国等 ${countryN()} 个国家的估算日下载合计，不是全世界`],
      ['分类畅销 · 最靠前', '170px', (r) => { const t = bestGrossText(r); return `<b>${t.rank}</b><span class="sc-sm sc-best-note">${t.note}</span>`; }, '各国这个分类的畅销榜里，名次最靠前的那个国家'],
      ['最贵内购', '150px', priceCell],
    ] : isCountry() ? [
      [`${cname(view)}分类畅销 / 免费`, '150px', (r) => `<b>分类 #${r.grossing_rank}</b><span class="sc-sm">分类免费 #${r.c_free}</span>`],
      [`${cname(view)}日下载`, '120px', (r) => `<b>${approxNum(r.est_downloads || 0)}</b>`],
      ['最贵内购', '150px', priceCell],
    ] : [
      ['分类畅销 / 免费', '156px', rankBits, '默认是本分类畅销榜、免费榜名次；写「总榜」的是全部应用总榜，含游戏'],
      [hasGlobal() ? '多国日下载' : dlName(), '170px', dlCell, hasGlobal() ? `美国等 ${countryN()} 个国家的估算日下载合计，不是全世界；鼠标放到小字上看各国明细` : ''],
      ['变现效率', '120px', (r) => `<span class="sc-ratio sc-eff ${effLevel(r).cls}" title="${effTip(r)}">${effBar(r)}${effLevel(r).txt}</span><span class="sc-sm">本分类第 ${r.eff_pos}/${r.eff_n}</span>`, '圆点是它在本分类的名次位置：最左是第 1 名，越靠左越好'],
      ['最贵内购', '150px', priceCell],
      ...(enoughHistory() ? [['7 日', '64px', deltaBadge], ['走势', '110px', (r) => spark(r.history, 96, 26, '分类畅销榜'), '近 30 日分类畅销榜名次']] : []),
    ];
    const tpl = `minmax(260px, 1fr) 110px 84px ${cols.map((c) => c[1]).join(' ')}`;
    const where = (c) => (!abroad || !c ? '' : c === 'tw' ? 'TW ' : flagPre(c));
    return `<div class="sc-sub-bar">${back}</div>
      <div class="sc-sub-head">
        <div><h3>${esc(themeLabel(g.name))}</h3><span>${rows.length} 个应用 · ${g.devs} 个开发者 · ${esc(scope)}${g.dir && !isNone(g.name) ? ` · ${esc(g.dir)}` : ''}${tag}</span></div>
        <dl class="sc-theme-stats">
          <div title="这组里分类免费榜最靠前的名次${abroad && g.freeC ? `（${cname(g.freeC)}）` : ''}"><dt>分类免费</dt><dd>${Number.isFinite(g.freeBest) ? `${where(g.freeC)}#${g.freeBest}` : '—'}</dd></div>
          <div title="这组里分类畅销榜最靠前的名次${abroad && g.bestC ? `（${cname(g.bestC)}）` : ''}"><dt>分类畅销</dt><dd>${g.best < 9999 ? `${where(g.bestC)}#${g.best}` : '—'}</dd></div>
          <div title="内购价格区间 ${money(g.lo)}–${money(g.hi)}"><dt>最贵内购</dt><dd class="money">${money(g.hi)}</dd></div>
        </dl>
      </div>
      <div class="sc-sub-table" style="--tr-cols:${tpl}">
        <div class="sc-tr sc-tr-h"><span>应用</span><span>分类</span><span>上线</span>${cols.map(([t, , , tip]) => `<span${tip ? ` title="${esc(tip)}"` : ''}>${esc(t)}</span>`).join('')}</div>
        ${rows.map((r) => `<button type="button" class="sc-tr" data-open="${esc(r.app_id)}">
            <span class="sc-tr-app">${iconHtml(r, { lazy: true, size: 40 })}<span><b>${esc(r.name)}${badge(r)}</b><small>${esc(r.developer)}</small></span></span>
            <span data-l="分类">${genreCell(r)}</span>
            <span data-l="上线">${ageCell(r)}</span>
            ${cols.map((c) => `<span data-l="${esc(c[0])}">${c[2](r)}</span>`).join('')}
          </button>`).join('')}
      </div>`;
  }

  const SUB_RE = /^#\/scan\/theme\/([^/]+)\/(.+)$/;
  const listHash = () => location.href.split('#')[0] + '#/scan';

  function openTheme(name) {
    listScroll = scrollY;
    themeFromList = true;
    location.hash = `#/scan/theme/${encodeURIComponent(view)}/${encodeURIComponent(name)}`;
  }

  function closeTheme() {
    if (!themePage) return;
    if (themeFromList) { history.back(); return; }
    history.replaceState(null, '', listHash());
    syncTheme();
  }

  // 切换平台或视图时回到功能聚合，不改动浏览器历史
  function leaveTheme() {
    if (!themePage) return;
    themePage = '';
    themeFromList = false;
    history.replaceState(null, '', listHash());
  }

  function syncTheme() {
    if (!D) return;
    const m = location.hash.match(SUB_RE);
    let name = '';
    if (m) {
      const v = decodeURIComponent(m[1]);
      const ok = v === 'us' || (hasGlobal() && (v === 'abroad' || (D.by_country || {})[v]));
      if (ok) { view = v; name = decodeURIComponent(m[2]); }
    }
    if (name === themePage && !name) return;
    const wasSub = !!themePage;
    themePage = name;
    if (!name) themeFromList = false;
    render();
    if (name) scrollTo({ top: 0, behavior: 'instant' });
    else if (wasSub) scrollTo({ top: listScroll, behavior: 'instant' });
  }

  function renderKpis() {
    const all = candidates();
    const fresh = all.filter((r) => r.age <= 90).length;
    const rising = all.filter((r) => r.new_7 || r.delta_7 > 0).length;
    const enough = enoughHistory();
    const gross = all.filter((r) => (r.countries || []).filter((x) => x.g && x.g <= 10).length >= 2).length;
    const kpi = (label, val, unit, tip, key) =>
      `<div class="sc-kpi${key ? ' key' : ''}" title="${esc(tip)}"><span>${label}</span><b>${val}${unit ? `<small>${unit}</small>` : ''}</b></div>`;
    const go = (id, cls, label, tip) =>
      `<button type="button" class="sc-kpi sc-kpi-go ${cls}" id="${id}" aria-haspopup="dialog" title="${esc(tip)}"><span>${label}</span><b>0<small>个</small></b></button>`;
    document.getElementById('scKpis').innerHTML = [
      kpi('今日候选', all.length, '个', `共扫描 ${D.scanned_apps.toLocaleString()} 个应用`, true),
      kpi(`${hasGlobal() ? `${countryN()} 国日下载` : '日下载'} ≥ 3000`, all.filter((r) => gdl(r) >= 3000).length, '个', hasGlobal() ? `${scopeDl()} ≥ 3000 的候选，只统计这 ${countryN()} 个国家` : `${dlName()} ≥ 3000 的候选`),
      hasGlobal() ? kpi('多国畅销', gross, '个', '在 2 个以上国家进了分类畅销榜前 10 的候选') : '',
      enough ? kpi('7 日上升', rising, '个', '分类畅销榜名次比一周前更靠前，或新进榜')
        : kpi('90 天内上线', fresh, '个', `7 日变化要积累 7 天数据，目前 ${D.history_days} 天`),
      go('scFreshOpen', 'sc-kpi-fresh', '应用总榜新品', `${hasGlobal() ? '美国和各国' : '美国'}应用总榜免费榜里，上线不超过 90 天。这是不含游戏的应用总榜，不是分类榜。点开可按国家筛，也可去商店体验`),
      go('scPotOpen', 'sc-kpi-pot', '有潜力的新单品', `上架半年内，近 30 天两个榜都反复出现，今天还在其中一个榜上${hasGlobal() ? '。美国加海外，海外按国家分别看' : ''}`),
      go('scAlertOpen', 'sc-kpi-alert', '突然下架', `近 30 天一直在榜、后来商店里查不到的产品${hasGlobal() ? '，海外的要美国商店也查不到' : ''}。重新上架的会标成恢复上架`),
    ].join('');
  }

  function renderViews() {
    const views = document.getElementById('scViews');
    if (views) {
      const bc = D.by_country || {};
      const cs = D.global.countries.filter((c) => (bc[c] || []).length).sort((a, b) => bc[b].length - bc[a].length);
      views.innerHTML = [['us', '美国榜', candidates().length, `已经进了美国分类榜（免费榜和畅销榜都上了）的新应用，下载量是美国等 ${countryN()} 个主流国家的合计`],
        ['abroad', '其他海外榜', abroadPool().length, `没进美国名单的海外应用：${D.global.overseas_min_countries} 个以上国家有下载且 ${D.global.overseas_min_grossing} 个以上国家进了畅销榜的、只在一国同一分类畅销榜前 ${D.global.solo_grossing || 30} 的，加上各国榜单里同时进了免费榜和畅销榜的`]]
        .map(([v, t, n, tip]) => `<button class="sc-view${view === v ? ' active' : ''}" data-view="${v}" title="${esc(tip)}">${t}<small>${n}</small></button>`).join('') +
        dropdown('country', '', cs.map((c) => ({ v: c, t: `${flagIcon(c)}${esc(cname(c))}`, n: bc[c].length })), isCountry() ? view : '',
          `sc-view${isCountry() ? ' active' : ''}`, '按国家看', `按这个国家的分类榜看：同时进了免费榜和畅销榜、估算日下载 ≥ ${volMin()}；应用信息和内购价格统一取美国商店`);
    }
  }

  function potToday(r) {
    const w = r.watch || {};
    const on = [];
    if (w.gross_date === D.date) on.push(`${chartWord(r.gross_overall, '畅销')} #${r.grossing_rank}`);
    if (w.free_date === D.date) on.push(`${chartWord(r.free_overall, '免费')} #${r.free_rank}`);
    const miss = [];
    if (w.gross_date !== D.date) miss.push(`不在${chartWord(r.gross_overall, '畅销榜')}`);
    if (w.free_date !== D.date) miss.push(`不在${chartWord(r.free_overall, '免费榜')}`);
    const best = Math.min(
      w.gross_date === D.date ? r.grossing_rank : 9999,
      w.free_date === D.date ? r.free_rank : 9999,
    );
    return { on: on.join('、'), miss: miss.join('、'), best };
  }

  // 三个监控栏目都有美国和海外：all / us / abroad / 国家代码，每次打开弹窗回到「全部」
  const monPick = { fresh: 'all', pot: 'all', alert: 'all' };
  const monCs = {
    fresh: (r) => (r.countries || [{ c: 'us', rank: r.rank }]).map((x) => x.c),
    pot: (r) => (r.pc ? r.pc.map((x) => x.c) : ['us']),
    alert: (r) => [r.country || 'us'],
  };
  const monHit = (cs, pick) => (pick === 'all' || (pick === 'abroad' ? cs.some((c) => c !== 'us') : cs.includes(pick)));
  const monRows = (kind, rows) => rows.filter((r) => monHit(monCs[kind](r), monPick[kind]));
  // 选了某个国家就看这个国家；否则美国优先，没有美国看第一个
  const monCountry = (list, pick) => list.find((x) => x.c === pick)
    || (pick === 'abroad' ? list.find((x) => x.c !== 'us') : list.find((x) => x.c === 'us')) || list[0];
  const flagTxt = (c) => (c === 'tw' ? 'TW ' : flagPre(c));
  const flagsOf = (cs) => (cs.length > 4 ? `${cs.slice(0, 4).map(flagTxt).join('')}+${cs.length - 4}` : cs.map(flagTxt).join(''));
  function monBar(kind, rows) {
    if (!hasGlobal()) return '';
    const n = { all: rows.length, us: 0, abroad: 0 };
    const per = {};
    rows.forEach((r) => {
      const cs = monCs[kind](r);
      if (cs.includes('us')) n.us++;
      if (cs.some((c) => c !== 'us')) n.abroad++;
      cs.forEach((c) => { if (c !== 'us') per[c] = (per[c] || 0) + 1; });
    });
    const chip = (v, label, k) => `<button type="button" class="sc-chip${monPick[kind] === v ? ' active' : ''}" data-mon-pick="${v}">${label}<small>${k}</small></button>`;
    return `<div class="sc-mon-bar">${chip('all', '全部', n.all)}${chip('us', `${flagPre('us')}美国`, n.us)}${chip('abroad', '海外', n.abroad)}<i></i>${
      Object.entries(per).sort((a, b) => b[1] - a[1]).map(([c, k]) => chip(c, `${flagPre(c)}${esc(cname(c))}`, k)).join('')}</div>`;
  }

  function fillFresh() {
    if (!freshDlg) return;
    const pick = monPick.fresh;
    const rows = monRows('fresh', freshRows);
    freshDlg.innerHTML = `<div class="sc-dh sc-pot-head">
        <div><b>应用总榜新品</b><span>${rows.length} 个 · ${hasGlobal() ? '美国和各国' : '美国'}应用总榜免费榜（不含游戏，不是分类榜）里，上线不超过 90 天</span></div>
        <button class="dlg-x" data-close aria-label="关闭" type="button">×</button>
      </div>
      <div class="sc-dbody">${monBar('fresh', freshRows)}${rows.length ? `<ul class="sc-pot-rows">${rows.map((r) => {
        const list = r.countries || [{ c: 'us', rank: r.rank }];
        const at = monCountry(list, pick);
        return `<li><button type="button" class="sc-pot-row sc-fresh-row" data-open="${esc(r.app_id)}">
          ${iconHtml(r)}
          <span class="sc-pot-main"><b title="${esc(r.name)}">${esc(r.name)}</b><small>${esc(r.developer)} · ${esc(r.genre || '')}</small>
          <em>上线 ${r.age != null ? `${r.age} 天` : '—'}${r.release_date ? ` · ${esc(r.release_date.slice(2))}` : ''}${hasGlobal() ? ` · ${flagsOf(list.map((x) => x.c))}` : ''}</em></span>
          <span class="sc-pot-rank"><b>${hasGlobal() ? flagTxt(at.c) : ''}应用总榜 #${at.rank}</b><small>${list.length > 1 ? `${list.length} 国上榜` : '查看详情'}</small></span>
        </button></li>`;
      }).join('')}</ul>` : `<p class="sc-pot-empty">今天应用总榜里没有 90 天内上架的新品</p>`}</div>`;
  }

  function openFresh() {
    if (!freshDlg) return;
    monPick.fresh = 'all';
    fillFresh();
    document.documentElement.classList.add('dlg-lock');
    if (!freshDlg.open) freshDlg.showModal();
  }

  function renderFresh() {
    const btn = document.getElementById('scFreshOpen');
    freshRows = !D || isGp() ? [] : (D.fresh_overall || []).filter((r) => r.genre !== '游戏' && r.genre !== 'Games' && r.age != null && r.age <= 90);
    if (!btn) return;
    btn.hidden = isGp();
    const n = btn.querySelector('b');
    if (n) n.innerHTML = `${freshRows.length}<small>个</small>`;
    if (freshDlg?.open) fillFresh();
  }

  function renderPotential() {
    const btn = document.getElementById('scPotOpen');
    const rows = !D || isGp() ? [] : candidates().filter(promisingHeld);
    // 海外的同一口径由 scout.py 按国家算好；pc 是各国的天数和今天的名次
    const abroad = !D || isGp() ? [] : (D.potential_abroad || [])
      .map((p) => { const r = lookup(p.id); return r && !developerBlocked(r.developer) ? { ...r, pc: p.c } : null; })
      .filter(Boolean);
    potRows = [...rows.slice().sort((a, b) => potToday(a).best - potToday(b).best), ...abroad];
    if (!btn) return;
    btn.hidden = isGp();
    const n = btn.querySelector('b');
    if (n) n.innerHTML = `${potRows.length}<small>个</small>`;
    if (potDlg?.open) fillPotential();
  }

  function fillPotential() {
    if (!potDlg) return;
    const pick = monPick.pot;
    const rows = monRows('pot', potRows);
    const row = (r) => {
      if (r.pc) {
        const x = monCountry(r.pc, pick);
        return `<em>${flagTxt(x.c)}${esc(cname(x.c))}近 30 天分类免费榜 ${x.free_days} 天、分类畅销榜 ${x.gross_days} 天</em></span>
          <span class="sc-pot-rank"><b>今天在${x.g ? `分类畅销 #${x.g}` : `分类免费 #${x.f}`}</b><small>${x.g ? '不在分类免费榜' : '不在分类畅销榜'}${r.pc.length > 1 ? ` · ${r.pc.length} 国` : ''}</small></span>`;
      }
      const t = potToday(r);
      const w = r.watch;
      return `<em>${hasGlobal() ? `${flagTxt('us')}美国` : ''}近 30 天分类免费榜 ${w.free_days} 天、分类畅销榜 ${w.gross_days} 天</em></span>
          <span class="sc-pot-rank"><b>今天在${esc(t.on)}</b><small>${esc(t.miss)}</small></span>`;
    };
    potDlg.innerHTML = `<div class="sc-dh sc-pot-head">
        <div><b>有潜力的新单品</b><span>${rows.length} 个 · 今天还在分类免费榜或分类畅销榜其中一个上，另一个榜先空着${hasGlobal() ? '。海外按国家分别看，名次是分类榜' : '。名次是分类榜，不是应用总榜'}</span></div>
        <button class="dlg-x" data-close aria-label="关闭" type="button">×</button>
      </div>
      <div class="sc-dbody">${monBar('pot', potRows)}${rows.length ? `<ul class="sc-pot-rows">${rows.map((r) => `<li><button type="button" class="sc-pot-row" data-open="${esc(r.app_id)}">
          ${iconHtml(r)}
          <span class="sc-pot-main"><b title="${esc(r.name)}">${esc(r.name)}</b><small>${esc(r.developer)} · ${esc(r.genre)} · 上架 ${r.age} 天</small>
          ${row(r)}
        </button></li>`).join('')}</ul>` : `<p class="sc-pot-empty">今天没有这类新品</p>`}</div>`;
  }

  function openPotential() {
    if (!potDlg) return;
    monPick.pot = 'all';
    fillPotential();
    document.documentElement.classList.add('dlg-lock');
    if (!potDlg.open) potDlg.showModal();
  }

  function alertDay(r) {
    return String((r && (r.found_on || r.last_seen)) || '').slice(0, 10);
  }

  function alertWithinMonth(r) {
    const day = alertDay(r);
    if (!day || !D || !D.date) return true;
    return (Date.parse(D.date) - Date.parse(day)) / 864e5 <= ALERT_KEEP_DAYS;
  }

  function alertInboxRows() {
    if (!D || isGp()) return [];
    let saved = [];
    try { saved = JSON.parse(localStorage.getItem(ALERT_INBOX) || '[]'); } catch { saved = []; }
    const map = new Map();
    saved.forEach((r) => { if (r && r.app_id) map.set(String(r.app_id), r); });
    (D.removed || []).forEach((r) => {
      if (r && r.app_id && !developerBlocked(r.developer)) map.set(String(r.app_id), { ...map.get(String(r.app_id)), ...r });
    });
    const live = new Set([...(D.items || []), ...(D.overseas || [])].map((r) => String(r.app_id)));
    const rows = [...map.values()].map((r) => (
      live.has(String(r.app_id)) && !r.restored_on ? { ...r, restored_on: D.date } : r
    )).filter((r) => !developerBlocked(r.developer) && alertWithinMonth(r));
    try { localStorage.setItem(ALERT_INBOX, JSON.stringify(rows.slice(0, 200))); } catch { /* 隐私模式写不进去时，这次扫描里的下架仍然显示 */ }
    return rows.sort((a, b) => (a.restored_on ? 1 : 0) - (b.restored_on ? 1 : 0)
      || alertDay(b).localeCompare(alertDay(a)) || (a.last_rank || 999) - (b.last_rank || 999));
  }

  function fillAlerts() {
    if (!alertDlg) return;
    const rows = monRows('alert', alertRows);
    alertDlg.innerHTML = `<div class="sc-dh sc-pot-head">
        <div><b>突然下架</b><span>${rows.length} 个 · 近 30 天一直在榜，后来商店里查不到${hasGlobal() ? '（海外的要美国商店和它上榜的国家都查不到）' : ''}。重新上架的标成恢复上架</span></div>
        <button class="dlg-x" data-close aria-label="关闭" type="button">×</button>
      </div>
      <div class="sc-dbody">${monBar('alert', alertRows)}${rows.length ? `<ul class="sc-pot-rows">${rows.map((r) => {
        const back = !!r.restored_on;
        const where = hasGlobal() && r.country && r.country !== 'us' ? `${flagTxt(r.country)}${cname(r.country)}` : '';
        return `<li><button type="button" class="sc-pot-row sc-alert-row${back ? ' is-back' : ''}" data-open="${esc(r.app_id)}">
          ${iconHtml(r)}
          <span class="sc-pot-main"><b title="${esc(r.name)}">${esc(r.name)}</b><small>${esc(r.developer)} · ${esc(r.genre || '')}</small>
          <em>${back
            ? `${esc((r.restored_on || '').slice(5))} 恢复上架。下架前近 30 天在榜 ${r.days_on} 天`
            : `近 30 天在榜 ${r.days_on} 天，${esc((r.last_seen || '').slice(5))} 还在${esc(where)}${esc(lastChart(r.last_chart))}${r.last_rank ? ` #${r.last_rank}` : ''}`}</em></span>
          <span class="sc-pot-rank"><b>${back ? '恢复上架' : '已下架'}</b><small>查看详情</small></span>
        </button></li>`;
      }).join('')}</ul>` : `<p class="sc-pot-empty">近 30 天没有下架</p>`}</div>`;
  }

  function openAlerts() {
    if (!alertDlg) return;
    monPick.alert = 'all';
    fillAlerts();
    document.documentElement.classList.add('dlg-lock');
    if (!alertDlg.open) alertDlg.showModal();
  }

  function renderRemoved() {
    const btn = document.getElementById('scAlertOpen');
    alertRows = alertInboxRows();
    if (!btn) return;
    btn.hidden = isGp();
    const n = btn.querySelector('b');
    if (n) n.innerHTML = `${alertRows.length}<small>个</small>`;
    if (alertDlg?.open) fillAlerts();
  }

  function render() {
    renderFresh();
    renderRemoved();
    renderPotential();
    renderViews();
    renderThemes();
  }

  // ---------- 详情 ----------

  function chart(r, scope = '分类') {
    const g = r.history || [], f = r.free_history || [];
    if (g.length < 2 && f.length < 2) {
      return '<div class="sc-spark-na" style="padding:22px 0;text-align:center">排名走势需要至少 2 天数据，明天再来看</div>';
    }
    const dates = [...new Set([...g, ...f].map((x) => x[0]))].sort();
    const W = 560, H = 150, P = { l: 36, r: 10, t: 12, b: 22 };
    const all = [...g, ...f].map((x) => x[1]);
    const lo = 1, hi = Math.max(...all, 10);
    const x = (d) => P.l + (dates.indexOf(d) / Math.max(dates.length - 1, 1)) * (W - P.l - P.r);
    const y = (rk) => P.t + ((rk - lo) / (hi - lo)) * (H - P.t - P.b);
    const line = (hist, cls, dash) => hist.length < 2 ? '' :
      `<polyline class="${cls}" fill="none" stroke-width="2" ${dash ? 'stroke-dasharray="4 4"' : ''} stroke-linejoin="round" points="${hist.map((p) => `${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join(' ')}"/>`;
    const ticks = [1, Math.round(hi / 2), hi].map((t) => `<text x="${P.l - 6}" y="${y(t) + 3}" text-anchor="end">#${t}</text><line class="grid" x1="${P.l}" x2="${W - P.r}" y1="${y(t)}" y2="${y(t)}"/>`).join('');
    const dl = [dates[0], dates[dates.length - 1]].map((d, i) => `<text x="${x(d)}" y="${H - 4}" text-anchor="${i ? 'end' : 'start'}">${d.slice(5)}</text>`).join('');
    return `<svg class="sc-chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${ticks}${dl}${line(f, 'ln-f', true)}${line(g, 'ln-g')}</svg>
      <div class="sc-legend"><span><i class="ln-g"></i>${scope}畅销榜</span><span><i class="ln-f"></i>${scope}免费榜</span><span>越靠上名次越好</span></div>`;
  }

  function watchTag(r) {
    const w = r.watch;
    if (!w) return '';
    const stay = w.held ? '今天只在其中一个榜上，另一个榜不显示旧名次。' : '两个榜都反复出现过。';
    return `<span class="sc-watch" title="上架 ${r.age} 天。近 30 天分类免费榜 ${w.free_days} 天、分类畅销榜 ${w.gross_days} 天。${stay}">常上榜</span>`;
  }

  function rankBits(r) {
    if (promisingHeld(r) && r.watch && D) {
      const w = r.watch;
      const gross = w.gross_date === D.date ? `${chartWord(r.gross_overall, '畅销')} #${r.grossing_rank}` : '—';
      const free = w.free_date === D.date ? `${chartWord(r.free_overall, '免费')} #${r.free_rank}` : '今天不在分类免费榜';
      const miss = w.gross_date === D.date ? '' : ' · 今天不在分类畅销榜';
      return `<b>${gross}</b><span class="sc-sm">${free}${miss}</span>`;
    }
    return `<b>${chartWord(r.gross_overall, '畅销')} #${r.grossing_rank}</b><span class="sc-sm">${chartWord(r.free_overall, '免费')} #${r.free_rank}</span>`;
  }

  function reasons(r) {
    const out = [];
    if (r.watch) {
      const w = r.watch;
      out.push(`<b>常上榜</b>：上架 ${r.age} 天，近 30 天分类免费榜 <b>${w.free_days}</b> 天、分类畅销榜 <b>${w.gross_days}</b> 天。${w.held ? '今天只在其中一个榜上，另一个榜没有最新名次，所以不沿用旧名次，放在「有潜力的新单品」。' : ''}`);
    }
    out.push(`<b>有下载量</b>：` + (r.free_overall
      ? `全部应用总榜免费第 ${r.free_rank} 名（含游戏，不是分类榜），估算日下载<b>${approx(r.est_downloads)}</b>。`
      : `${esc(r.genre)}分类免费榜第 ${r.free_rank} 名，` + (isGp()
      ? `Google Play 公布的累计安装 <b>${(r.installs || 0).toLocaleString()}</b>，日均新增<b>${approx(r.est_downloads)}</b>` +
        (r.dl_src === 'delta' ? `（近 ${r.dl_days} 天实测）。` : '（上线以来的平均，攒够 2 天数据后改用实测，新品增长快时会低估）。')
      : r.free_checked ? `由分类免费榜换算成全部应用总榜约第 ${r.eq_free.toLocaleString()} 名，估算日下载<b>${approx(r.est_downloads)}</b>${r.fit_ok ? '' : '（这个分类今天的换算系数是推算的，误差更大）'}。`
        : `估算日下载<b>${approx(r.est_downloads)}</b>，只是量级参考：${rangeTip('免费榜', r.free_max_k, r.free_rank)}。`)));
    out.push(`<b>变现效率</b>：${chartWord(r.gross_overall, '畅销榜')}第 ${r.grossing_rank} 名、${chartWord(r.free_overall, '免费榜')}第 ${r.free_rank} 名。${esc(r.genre)}分类有 ${r.eff_n} 个应用同时上了这两个榜，` +
      (r.eff_us ? `按「免费榜名次 ÷ 畅销榜名次」在各国分别计算、按各国下载加权，${effGeo(r)}` : `按「免费榜名次 ÷ 畅销榜名次」排它是第 <b>${r.eff_pos}</b>，`) +
      ({ hi: '属于本分类靠前的一档，收入排名比下载排名更靠前。', mid: '在本分类处于中游。', lo: '属于本分类靠后的一档，下载排得比收入靠前。' })[effLevel(r).cls] +
      `<span class="sc-sm">只是同分类内的粗略排序，没有真实收入校准，不代表真实付费能力；${effWin()}。</span>`);
    const { multi, periods } = priceInfo(r);
    if (r.items.length) {
      const subs = periods.filter((p) => p !== '永久');
      const kinds = [subs.length ? `<b>${subs.join('、')}</b>订阅` : '', periods.includes('永久') ? '<b>永久</b>买断' : ''].filter(Boolean);
      out.push(`内购从 <b>${money(r.min_price)}</b> 到 <b>${money(r.max_price)}</b>${kinds.length ? `，从名称看有${kinds.join('和')}` : ''}。`);
    } else if (isGp() && r.max_price) {
      out.push(`内购单项从 <b>${money(r.min_price)}</b> 到 <b>${money(r.max_price)}</b>（Google Play 只公开这个区间，看不出订阅周期）。`);
    }
    if (multi) out.push(`有 <b>${multi}</b> 个内购同名不同价，可能在做价格实验或首购优惠。`);
    if (r.rating_count) out.push(`评分 <b>${(r.rating || 0).toFixed(1)}</b>，共 <b>${r.rating_count.toLocaleString()}</b> 条${r.rating_count < 100 ? '，评分很少，可能偏专业或企业用户' : ''}。`);
    const peers = r.theme ? D.items.filter((x) => x.theme === r.theme && x.app_id !== r.app_id) : [];
    if (peers.length) {
      const devs = new Set([r, ...peers].map((x) => x.developer)).size;
      out.push(`同功能「${esc(r.theme)}」今天还有 <b>${peers.length}</b> 个候选（共 ${devs} 个开发者）：${peers.slice(0, 4).map((x) => esc(x.name)).join('、')}${peers.length > 4 ? ' 等' : ''}。`);
    }
    if (r.new_7) out.push(`一周前还不在分类畅销榜前 ${grossLimit()}，<b>新冲上来的</b>。`);
    else if (r.delta_7 > 0) out.push(`分类畅销榜比一周前上升 <b>${r.delta_7}</b> 名。`);
    return out.map((s) => `<li><span>${s}</span></li>`).join('');
  }

  function iapList(r) {
    const num = (p) => parseFloat(String(p).replace(/[^\d.]/g, '')) || 0;
    const top = Math.max(...r.items.map(([, p]) => num(p)));
    return `<ul class="sc-iap">${r.items.map(([n, p], i) => {
      const per = period(n);
      const cls = [i >= IAP_PREVIEW ? 'more' : '', num(p) === top ? 'top' : ''].filter(Boolean).join(' ');
      return `<li${cls ? ` class="${cls}"` : ''}><i>${i + 1}</i><span title="${esc(n)}">${esc(n)}${per ? `<span class="sc-per">${per}</span>` : ''}</span><b>${esc(p)}</b></li>`;
    }).join('')}</ul>${r.items.length > IAP_PREVIEW ? `<button class="sc-iap-more" data-iap-more>展开全部 ${r.items.length} 个价位</button>` : ''}`;
  }

  function geoBlock(r) {
    if (!r.countries || !r.countries.length) return '';
    const on = r.countries.filter((x) => x.dl >= volMin() || x.g);
    const rest = r.countries.filter((x) => !on.includes(x) && x.dl);
    const off = D.global.countries.length + 1 - on.length - rest.length;
    const top = Math.max(...r.countries.map((x) => x.dl), 1);
    const us = r.countries.find((x) => x.c === D.country);
    const share = us && r.global_dl ? Math.round(us.dl / r.global_dl * 100) : 0;
    const row = (x, more) => `<tr class="${x.dl >= volMin() ? 'vol' : ''}${more ? ' more' : ''}"><td>${flagIcon(x.c)} ${cname(x.c)}</td>
      <td><span class="sc-geo-bar"><i style="width:${(x.dl / top * 100).toFixed(1)}%"></i></span>${x.dl ? approx(x.dl).replace('约 ', '') : '—'}</td>
      <td>${x.f ? `#${x.f}` : '—'}</td><td class="${x.g ? (x.g <= 10 ? 'g10' : 'g') : ''}">${x.g ? `#${x.g}` : '—'}</td></tr>`;
    return `<div class="sc-blk sc-blk-geo"><div class="sec-h">各国表现<small>名次是「${esc(r.genre)}」分类榜 · ${r.vol_countries} 国有量 · 合计≈${approx(r.global_dl).replace('约 ', '')}${us ? ` · 美国占 ${share}%` : ''}</small></div>
      <table class="sc-geo"><thead><tr><th>国家</th><th>估算日下载</th><th title="各国「${esc(r.genre)}」分类免费榜">分类免费榜</th><th title="各国「${esc(r.genre)}」分类畅销榜">分类畅销榜</th></tr></thead><tbody>
      ${on.map((x) => row(x)).join('')}${rest.map((x) => row(x, true)).join('')}
      </tbody></table>
      ${rest.length ? `<button class="sc-iap-more" data-geo-more>展开其余 ${rest.length} 个零星下载的国家</button>` : ''}
      <p class="sc-geo-off">日下载 ≥ ${volMin()} 算有量，名次都是分类榜；按各国榜单换算，只用来横向比较${off > 0 ? `；其余 ${off} 个国家今天没进榜` : ''}</p></div>`;
  }

  function openAbroad(r) {
    const b = r.best_grossing;
    dlg.innerHTML = `
      <div class="sc-dh">
        ${iconHtml(r)}
        <div><b title="${esc(r.name)}">${esc(r.name)}</b><span title="${esc(r.developer)}">${esc(r.developer)}</span><p class="sc-dh-tags"><span class="sc-tag"${r.genre_id ? ` style="--g:${genreColor(r.genre_id)}"` : ''}>${esc(r.genre)}</span>${(D.overseas || []).includes(r) ? '<span class="sc-loose">其他海外榜</span>' : ''}${r.solo ? `<span class="sc-solo" title="同一分类畅销榜 #${r.solo.g}、分类免费榜 #${r.solo.f}">单国 · ${esc(cname(r.solo.c))}</span>` : ''}${themeTag(r)}</p></div>
        <button class="dlg-x" data-close aria-label="关闭">×</button>
      </div>
      <div class="sc-dbody">
      ${r.intro || r.features?.length ? `<div class="sc-intro">
        ${r.intro ? `<p>${esc(plain(r.intro))}${r.intro_auto ? '<span class="sc-auto">自动摘录</span>' : ''}</p>` : ''}
        ${r.features?.length ? `<div class="sc-feats">${r.features.map((f) => `<span title="${esc(plain(f))}">${esc(plain(f))}</span>`).join('')}</div>` : ''}
      </div>` : ''}
      <div class="sc-tiles">
        <div class="sc-tile key" title="美国等 ${countryN()} 个国家的估算日下载合计，不是全世界"><span>有量国家</span><b>${r.vol_countries}<small> 国</small></b><em>${scopeDl()}${approx(r.global_dl)}</em></div>
        <div class="sc-tile" title="各国「${esc(r.genre)}」分类畅销榜里，名次最靠前的那个国家。不是总榜"><span>${esc(r.genre)}分类畅销榜</span><b>${bestGrossText(r).rank}</b><em>${b ? `${flagPre(b.c)}${bestGrossText(r).note}` : '没进分类畅销榜'}</em></div>
        <div class="sc-tile"><span>最贵内购</span><b class="money">${money(r.max_price)}</b><em>最低 ${money(r.min_price)} · 美国商店价格</em></div>
        <div class="sc-tile"><span>上线</span><b>${r.age}<small> 天</small></b><em>${r.release_date}</em></div>
      </div>
      <div class="sc-cols"><div class="sc-col">${geoBlock(r)}</div>
      <div class="sc-blk sc-blk-iap"><div class="sec-h">内购价格<small>美国商店，最多 10 个</small></div>
        ${iapList(r)}
      </div></div>
      </div>
      <div class="dlg-foot">
        <a class="run sm" href="${esc(r.url)}" target="_blank" rel="noopener"><svg viewBox="0 0 24 24"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>${storeName()}</a>
        <a class="run sm ghost" href="https://appmagic.rocks/iphone/${slug(r.name)}/${r.app_id}" target="_blank" rel="noopener">AppMagic</a>
        <a class="run sm ghost" href="https://www.qimai.cn/app/baseinfo/appid/${r.app_id}/country/${b ? b.c : D.country}" target="_blank" rel="noopener">七麦数据</a>
        <button class="run sm ghost" data-copy="${esc(r.name)}">复制名称</button>
      </div>`;
    dlg.querySelector('.sc-dbody').scrollTop = 0;
    document.documentElement.classList.add('dlg-lock');
    dlg.showModal();
  }

  function openRemoved(r) {
    const abroad = !!(r.country && r.country !== 'us');
    const items = Array.isArray(r.items) ? r.items : [];
    const view = { ...r, items, history: r.history || [], free_history: r.free_history || [], max_price: r.max_price || 0, min_price: r.min_price || 0 };
    const priced = items.length > 0;
    dlg.innerHTML = `
      <div class="sc-dh">
        ${iconHtml(r)}
        <div><b title="${esc(r.name)}">${esc(r.name)}</b><span title="${esc(r.developer)}">${esc(r.developer)}</span><p class="sc-dh-tags"><span class="sc-tag">${esc(r.genre || '')}</span><span class="${r.restored_on ? 'sc-back' : 'sc-loose'}">${r.restored_on ? '恢复上架' : '已下架'}</span></p></div>
        <button class="dlg-x" data-close aria-label="关闭">×</button>
      </div>
      <div class="sc-dbody">
      ${r.intro || r.features?.length ? `<div class="sc-intro">
        ${r.intro ? `<p>${esc(plain(r.intro))}</p>` : ''}
        ${r.features?.length ? `<div class="sc-feats">${r.features.map((f) => `<span title="${esc(plain(f))}">${esc(plain(f))}</span>`).join('')}</div>` : ''}
      </div>` : ''}
      <div class="sc-tiles">
        <div class="sc-tile key"><span>下架前在榜</span><b>${r.days_on || 0}<small> 天</small></b><em>近 30 天</em></div>
        <div class="sc-tile"><span>最后出现</span><b>${esc((r.last_seen || '').slice(5) || '—')}</b><em>${abroad ? `${flagTxt(r.country)}${esc(cname(r.country))}` : ''}${esc(lastChart(r.last_chart))}${r.last_rank ? ` #${r.last_rank}` : ''}</em></div>
        <div class="sc-tile"><span>最贵内购</span><b class="money">${priced ? money(view.max_price) : '—'}</b><em>${priced ? `最低 ${money(view.min_price)} · ${priceInfo(view).tiers} 档` : '下架前没有记下价格'}</em></div>
        <div class="sc-tile"><span>上线</span><b>${r.age != null ? `${r.age}<small> 天</small>` : '—'}</b><em>${esc(r.release_date || (r.restored_on ? '已恢复上架' : '商店里已经查不到'))}</em></div>
      </div>
      <div class="sc-cols"><div class="sc-col">
      <div class="sc-blk sc-blk-why"><div class="sec-h">为什么在这里</div><ul class="sc-why"><li><span>近 30 天在分类榜 <b>${r.days_on || 0}</b> 天，${esc((r.last_seen || '').slice(5))} 还在${abroad ? esc(cname(r.country)) : ''}${esc(lastChart(r.last_chart))}${r.last_rank ? ` #${r.last_rank}` : ''}。${r.restored_on ? `${esc((r.restored_on || '').slice(5))} 商店里又能查到，标成恢复上架。` : abroad ? `后来各国榜上都没有了，美国商店和${esc(cname(r.country))}商店也都查不到。` : '后来商店里查不到，所以从主列表拿掉了。'}</span></li></ul></div>
      <div class="sc-blk sc-blk-chart"><div class="sec-h">30 日排名走势<small>分类榜</small></div>${view.history.length >= 2 ? chart(view) : '<div class="sc-spark-na" style="padding:22px 0;text-align:center">下架前没有留下排名走势</div>'}</div>
      </div><div class="sc-col">
      <div class="sc-blk sc-blk-iap"><div class="sec-h">内购价格<small>下架前记下的美国商店价格</small></div>
        ${priced ? iapList(view) : '<div class="sc-spark-na">下架前没有记下内购价格</div>'}
      </div>
      </div></div>
      </div>
      <div class="dlg-foot">
        <a class="run sm" href="${esc(r.url)}" target="_blank" rel="noopener"><svg viewBox="0 0 24 24"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>${storeName()}</a>
        <a class="run sm ghost" href="https://appmagic.rocks/iphone/${slug(r.name)}/${r.app_id}" target="_blank" rel="noopener">AppMagic</a>
        <a class="run sm ghost" href="https://www.qimai.cn/app/baseinfo/appid/${r.app_id}/country/${D.country}" target="_blank" rel="noopener">七麦数据</a>
        <button class="run sm ghost" data-copy="${esc(r.name)}">复制名称</button>
      </div>`;
    dlg.querySelector('.sc-dbody').scrollTop = 0;
    document.documentElement.classList.add('dlg-lock');
    dlg.showModal();
  }

  function openOverallFresh(r) {
    const list = r.countries || [{ c: 'us', rank: r.rank }];
    const top = list.find((x) => x.c === 'us') || list[0];
    const view = { ...r, items: [], history: r.history || [], free_history: r.free_history || [], countries: [] };
    dlg.innerHTML = `
      <div class="sc-dh">
        ${iconHtml(r)}
        <div><b title="${esc(r.name)}">${esc(r.name)}</b><span title="${esc(r.developer)}">${esc(r.developer)}</span><p class="sc-dh-tags"><span class="sc-tag">${esc(r.genre || '')}</span></p></div>
        <button class="dlg-x" data-close aria-label="关闭">×</button>
      </div>
      <div class="sc-dbody">
      <div class="sc-tiles">
        <div class="sc-tile key"><span>${r.rank ? '应用总榜 · 免费' : `${flagTxt(top.c)}${esc(cname(top.c))}应用总榜 · 免费`}</span><b>#${top.rank}</b><em>今天 · 不含游戏，不是分类榜${list.length > 1 ? ` · ${list.length} 国上榜` : ''}</em></div>
        <div class="sc-tile"><span>评分</span><b>${r.rating_count ? (r.rating || 0).toFixed(1) : '—'}</b><em>${r.rating_count ? `${Number(r.rating_count).toLocaleString()} 条` : '还没有足够评分'}</em></div>
        <div class="sc-tile"><span>最贵内购</span><b class="money">—</b><em>没进分类畅销榜，没有记下价格</em></div>
        <div class="sc-tile"><span>上线</span><b>${r.age != null ? `${r.age}<small> 天</small>` : '—'}</b><em>${esc(r.release_date || '')}</em></div>
      </div>
      <div class="sc-cols"><div class="sc-col">
      <div class="sc-blk sc-blk-why"><div class="sec-h">为什么在这里</div><ul class="sc-why"><li><span>今天在${r.rank ? '美国' : esc(cname(top.c))}应用总榜免费榜第 <b>${top.rank}</b> 名（不含游戏，不是分类榜），上线 <b>${r.age}</b> 天。这一栏只收这张榜里上架不超过 90 天的新品。主列表还要同时上分类畅销榜、有内购，所以它单独放在这里。</span></li></ul></div>
      ${list.length > 1 ? `<div class="sc-blk"><div class="sec-h">各国应用总榜 · 免费<small>不含游戏，不是分类榜，今天</small></div><ul class="sc-why">${list.map((x) => `<li><span>${flagTxt(x.c)}${esc(cname(x.c))} <b>#${x.rank}</b></span></li>`).join('')}</ul></div>` : ''}
      ${r.rank ? `<div class="sc-blk sc-blk-chart"><div class="sec-h">30 日排名走势<small>下面是美国全部应用免费总榜名次，含游戏，和上面的应用总榜不是同一张榜</small></div>${chart(view, '全部应用总榜')}</div>` : ''}
      </div><div class="sc-col">
      <div class="sc-blk sc-blk-iap"><div class="sec-h">内购价格<small>App Store 页面原顺序，最多 10 个</small></div>
        <div class="sc-spark-na">没有抓到内购信息</div>
      </div>
      </div></div>
      </div>
      <div class="dlg-foot">
        <a class="run sm" href="${esc(r.url)}" target="_blank" rel="noopener"><svg viewBox="0 0 24 24"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>${storeName()}</a>
        <a class="run sm ghost" href="https://appmagic.rocks/iphone/${slug(r.name)}/${r.app_id}" target="_blank" rel="noopener">AppMagic</a>
        <a class="run sm ghost" href="https://www.qimai.cn/app/baseinfo/appid/${r.app_id}/country/${D.country}" target="_blank" rel="noopener">七麦数据</a>
        <button class="run sm ghost" data-copy="${esc(r.name)}">复制名称</button>
      </div>`;
    dlg.querySelector('.sc-dbody').scrollTop = 0;
    document.documentElement.classList.add('dlg-lock');
    dlg.showModal();
  }

  function openDetail(id) {
    const r = D.items.find((x) => String(x.app_id) === String(id));
    if (!r) {
      const fresh = freshRows.find((x) => String(x.app_id) === String(id));
      if (fresh) { openOverallFresh(fresh); return; }
      const o = lookup(id);
      if (o) openAbroad(o);
      return;
    }
    dlg.innerHTML = `
      <div class="sc-dh">
        ${iconHtml(r)}
        <div><b title="${esc(r.name)}">${esc(r.name)}</b><span title="${esc(r.developer)}">${esc(r.developer)}</span><p class="sc-dh-tags"><span class="sc-tag" style="--g:${genreColor(r.genre_id)}">${esc(r.genre)}</span>${watchTag(r)}${grossTag(r)}${sizeTag(r.genre_id)}${themeTag(r)}</p></div>
        <button class="dlg-x" data-close aria-label="关闭">×</button>
      </div>
      <div class="sc-dbody">
      ${r.intro || r.features?.length ? `<div class="sc-intro">
        ${r.intro ? `<p>${esc(plain(r.intro))}${r.intro_auto ? `<span class="sc-auto" title="新上榜的应用，从 ${storeName()} 描述里自动摘录并机器翻译">自动摘录</span>` : ''}</p>` : ''}
        ${r.features?.length ? `<div class="sc-feats">${r.features.map((f) => `<span title="${esc(plain(f))}">${esc(plain(f))}</span>`).join('')}</div>` : ''}
      </div>` : ''}
      <div class="sc-tiles">
        <div class="sc-tile key"${isGp() ? ` title="${esc(gpDlTip(r))}"` : r.global_dl != null ? ` title="美国等 ${countryN()} 个国家的估算日下载合计，不是全世界"` : ''}><span>${r.global_dl != null ? scopeDl() : dlName()}</span><b>${approx(gdl(r)).replace('约 ', '≈')}</b><em>${isGp() ? `累计 ${(r.installs || 0).toLocaleString()} · ${gpDlNote(r)}` : r.global_dl != null ? `${usDl(r)} · ${r.free_overall ? '全部应用总榜免费' : `${esc(r.genre)}分类免费榜`} #${r.free_rank}` : `${r.free_overall ? '全部应用总榜免费' : `${esc(r.genre)}分类免费榜`} #${r.free_rank}${r.free_checked ? '' : ' · 外推'}`}</em></div>
        <div class="sc-tile" title="${effTip(r)}"><span>变现效率 · 粗略</span><b class="sc-eff ${effLevel(r).cls}">${effLevel(r).txt}</b><em>本分类第 ${r.eff_pos}/${r.eff_n} · ${r.eff_us ? `只看美国第 ${r.eff_us[1]}` : `${r.gross_overall ? '全部应用总榜畅销' : `${esc(r.genre)}分类畅销榜`} #${r.grossing_rank}`}</em></div>
        <div class="sc-tile" title="${isGp() ? 'Google Play 页面公布的内购单项价格区间' : 'App Store 页面「App 内购买项目」里的最高价和最低价，这个列表最多显示 10 个'}"><span>最贵内购</span><b class="money">${money(r.max_price)}</b><em>最低 ${money(r.min_price)}${isGp() ? ' · 单项区间' : ` · ${priceInfo(r).tiers} 档`}</em></div>
        <div class="sc-tile"><span>上线</span><b>${r.age}<small> 天</small></b><em>${r.release_date}</em></div>
      </div>
      <div class="sc-cols"><div class="sc-col">
      <div class="sc-blk sc-blk-why"><div class="sec-h">为什么值得看</div><ul class="sc-why">${reasons(r)}</ul></div>
      <div class="sc-blk sc-blk-chart"><div class="sec-h">30 日排名走势<small>美国「${esc(r.genre)}」分类榜，不是应用总榜</small></div>${chart(r)}</div>
      </div><div class="sc-col">
      <div class="sc-blk sc-blk-iap"><div class="sec-h">内购价格<small>${isGp() ? 'Google Play 只公开单项价格区间' : 'App Store 页面原顺序，最多 10 个'}</small></div>
        ${isGp() ? `<div class="sc-spark-na" style="padding:14px 0">${r.iap_range ? `${esc(r.iap_range.replace(' per item', ''))}（单项）<br />没有逐项价格表，订阅周期要装上 App 看付费墙` : '没有抓到内购信息'}</div>` : r.items.length ? iapList(r) : '<div class="sc-spark-na">没有抓到内购信息</div>'}
      </div>
      ${geoBlock(r)}
      </div></div>
      </div>
      <div class="dlg-foot">
        <a class="run sm" href="${esc(r.url)}" target="_blank" rel="noopener"><svg viewBox="0 0 24 24"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>${storeName()}</a>
        <a class="run sm ghost" href="https://appmagic.rocks/${isGp() ? 'google-play' : 'iphone'}/${slug(r.name)}/${r.app_id}" target="_blank" rel="noopener">AppMagic</a>
        ${isGp() ? '' : `<a class="run sm ghost" href="https://www.qimai.cn/app/baseinfo/appid/${r.app_id}/country/${D.country}" target="_blank" rel="noopener">七麦数据</a>`}
        <button class="run sm ghost" data-copy="${esc(r.name)}">复制名称</button>
      </div>`;
    dlg.querySelector('.sc-dbody').scrollTop = 0;
    document.documentElement.classList.add('dlg-lock');
    dlg.showModal();
  }

  // ---------- 事件 ----------

  function mount() {
    renderShell();
    renderBadge();
    if (!D) return;
    renderTop();
    renderKpis();
    render();
    // Warm every fetched product, including unopened countries, dialogs and the other platform.
    backgroundIcons.enqueue(iconUrls([DATA[store], ...Object.entries(DATA).filter(([key]) => key !== store).map(([, data]) => data)]));
  }

  mount();
  document.getElementById('hubRefresh')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const label = btn.querySelector('span');
    btn.disabled = true;
    btn.classList.add('busy');
    label.textContent = '检查中…';
    try {
      const res = await fetch(`../扫描机会/数据/${FILES[store]}.js?t=${Date.now()}`, { cache: 'no-store' });
      const at = (await res.text()).match(/"generated_at":"([^"]+)"/)?.[1];
      if (!res.ok || !D || at !== D.generated_at) { location.reload(); return; }
      label.textContent = '已是最新';
      btn.classList.add('done');
      setTimeout(() => { label.textContent = '刷新'; btn.classList.remove('done'); }, 1800);
    } catch {
      location.reload();
      return;
    }
    btn.disabled = false;
    btn.classList.remove('busy');
  });
  root.addEventListener('click', (e) => {
    const st = e.target.closest('[data-store]');
    if (st) {
      if (st.dataset.store === store || !DATA[st.dataset.store]) return;
      store = st.dataset.store;
      D = DATA[store];
      // 两个平台的分类和功能不一样，切换后从「全部」开始
      themesOpen = true;
      themeDir = '';
      view = 'us';
      leaveTheme();
      mount();
      return;
    }
    if (!D) return;
    if (e.target.closest('#scFreshOpen')) { openFresh(); return; }
    if (e.target.closest('#scPotOpen')) { openPotential(); return; }
    if (e.target.closest('#scAlertOpen')) { openAlerts(); return; }
    const copyOpen = e.target.closest('[data-copy-open]');
    if (copyOpen) { navigator.clipboard?.writeText(copyOpen.dataset.copyOpen); return; }
    if (e.target.closest('.sc-top a')) return;
    if (e.target.closest('[data-theme-back]')) { closeTheme(); return; }
    if (e.target.closest('[data-themes-toggle]')) { themesOpen = !themesOpen; renderThemes(); return; }
    const td = e.target.closest('[data-theme-dir]');
    if (td) { themeDir = td.dataset.themeDir; renderThemes(); return; }
    const theme = e.target.closest('[data-theme]');
    if (theme) { openTheme(theme.dataset.theme); return; }
    const vw = e.target.closest('[data-view]');
    if (vw) { view = vw.dataset.view; themesOpen = true; leaveTheme(); render(); return; }
    const card = e.target.closest('[data-open]');
    if (card) openDetail(card.dataset.open);
  });
  // 功能卡用键盘也能打开：回车或空格等同点击
  root.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const t = e.target.closest('article[data-theme], article[data-open]');
    if (!t || t !== e.target) return;
    e.preventDefault();
    t.click();
  });
  const ddClose = (except) => root.querySelectorAll('.sc-dd.open').forEach((d) => {
    if (d === except) return;
    d.classList.remove('open');
    d.querySelector('.sc-dd-menu').hidden = true;
    d.querySelector('.sc-dd-btn').setAttribute('aria-expanded', 'false');
  });
  const ddOpen = (d) => {
    ddClose(d);
    const menu = d.querySelector('.sc-dd-menu');
    d.classList.add('open');
    menu.hidden = false;
    menu.classList.remove('right');
    if (menu.getBoundingClientRect().right > innerWidth - 8) menu.classList.add('right');
    d.querySelector('.sc-dd-btn').setAttribute('aria-expanded', 'true');
    (menu.querySelector('[aria-selected="true"]') || menu.querySelector('[role=option]')).focus();
  };
  const ddPick = (key, v) => {
    if (key === 'country') { view = v || 'us'; themesOpen = true; leaveTheme(); }
    render();
    root.querySelector(`[data-dd="${key}"] .sc-dd-btn`)?.focus();
  };
  root.addEventListener('click', (e) => {
    if (e.target.classList.contains('sc-dd')) { ddClose(); return; }
    const btn = e.target.closest('.sc-dd-btn');
    if (btn) { const d = btn.closest('.sc-dd'); if (d.classList.contains('open')) ddClose(); else ddOpen(d); return; }
    const opt = e.target.closest('.sc-dd [role=option]');
    if (opt) { const key = opt.closest('.sc-dd').dataset.dd; ddClose(); ddPick(key, opt.dataset.v); }
  });
  document.addEventListener('click', (e) => { if (!e.target.closest('.sc-dd')) ddClose(); });
  root.addEventListener('keydown', (e) => {
    const d = e.target.closest('.sc-dd');
    if (!d) return;
    if (e.key === 'Escape' || e.key === 'Tab') {
      if (!d.classList.contains('open')) return;
      ddClose();
      if (e.key === 'Escape') d.querySelector('.sc-dd-btn').focus();
      return;
    }
    if (e.target.classList.contains('sc-dd-btn')) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); ddOpen(d); }
      return;
    }
    const opts = [...d.querySelectorAll('[role=option]')];
    const i = opts.indexOf(e.target);
    if (i < 0) return;
    const cols = d.querySelector('.sc-dd-menu').classList.contains('cols') ? 2 : 1;
    const step = { ArrowDown: cols, ArrowUp: -cols, ArrowRight: 1, ArrowLeft: -1 }[e.key];
    const to = step ? i + step : e.key === 'Home' ? 0 : e.key === 'End' ? opts.length - 1 : null;
    if (to == null) return;
    e.preventDefault();
    opts[Math.max(0, Math.min(opts.length - 1, to))].focus();
  });
  dlg.addEventListener('click', (e) => {
    const b = dlg.getBoundingClientRect();
    const outside = e.target === dlg && (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom);
    if (outside || e.target.closest('[data-close]')) dlg.close();
    const more = e.target.closest('[data-iap-more]');
    if (more) {
      more.previousElementSibling.classList.add('open');
      more.remove();
    }
    const geoMore = e.target.closest('[data-geo-more]');
    if (geoMore) {
      geoMore.previousElementSibling.classList.add('open');
      geoMore.remove();
    }
    const copy = e.target.closest('[data-copy]');
    if (copy) {
      navigator.clipboard?.writeText(copy.dataset.copy);
      copy.textContent = '已复制';
      setTimeout(() => { copy.textContent = '复制名称'; }, 1200);
    }
  });
  const releaseLock = () => {
    if (!document.querySelector('dialog[open]')) document.documentElement.classList.remove('dlg-lock');
  };
  dlg.addEventListener('close', releaseLock);
  if (freshDlg) {
    freshDlg.addEventListener('click', (e) => {
      const b = freshDlg.getBoundingClientRect();
      const outside = e.target === freshDlg && (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom);
      if (outside || e.target.closest('[data-close]')) { freshDlg.close(); return; }
      const card = e.target.closest('[data-open]');
      if (card) openDetail(card.dataset.open);
    });
    freshDlg.addEventListener('close', releaseLock);
  }
  if (potDlg) {
    potDlg.addEventListener('click', (e) => {
      const b = potDlg.getBoundingClientRect();
      const outside = e.target === potDlg && (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom);
      if (outside || e.target.closest('[data-close]')) { potDlg.close(); return; }
      const card = e.target.closest('[data-open]');
      if (card) openDetail(card.dataset.open);
    });
    potDlg.addEventListener('close', releaseLock);
  }
  [[freshDlg, 'fresh', () => fillFresh()], [potDlg, 'pot', () => fillPotential()], [alertDlg, 'alert', () => fillAlerts()]].forEach(([d, kind, fill]) => {
    d?.addEventListener('click', (e) => {
      const b = e.target.closest('[data-mon-pick]');
      if (!b) return;
      monPick[kind] = b.dataset.monPick;
      fill();
      d.querySelector('.sc-dbody').scrollTop = 0;
    });
  });
  // 外壳在地址变化（含浏览器后退）和切换侧边栏时都会发 hub:tab
  window.addEventListener('hub:tab', syncTheme);
  window.addEventListener('resize', fitThemeTable);
  const themeBox = document.getElementById('scThemes');
  if (themeBox && window.ResizeObserver) new ResizeObserver(() => fitThemeTable()).observe(themeBox);
  if (alertDlg) {
    alertDlg.addEventListener('click', (e) => {
      const b = alertDlg.getBoundingClientRect();
      const outside = e.target === alertDlg && (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom);
      if (outside || e.target.closest('[data-close]')) { alertDlg.close(); return; }
      const card = e.target.closest('[data-open]');
      if (!card) return;
      const r = alertRows.find((x) => String(x.app_id) === card.dataset.open);
      if (r) openRemoved(r);
    });
    alertDlg.addEventListener('close', releaseLock);
  }
})();
