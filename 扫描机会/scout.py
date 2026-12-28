#!/usr/bin/env python3
"""扫描机会：App Store 高价订阅新品雷达。

每天抓取指定国家各分类的免费榜和畅销榜，补充应用信息与内购价格，
筛出“畅销榜远高于免费榜、内购单价高、上线不久”的产品，
写入 数据/latest.js 供「商业变现」页面的「扫描机会」展示，并推送到飞书。

用法：
  python3 scout.py               抓取 + 更新数据 + 推送飞书
  python3 scout.py --no-fetch    只用已有数据重新生成 latest.js
  python3 scout.py --no-notify   不推送飞书
"""

import argparse
import base64
import csv
import datetime as dt
import hashlib
import hmac
import html
import hashlib
import json
import math
import os
import re
import sqlite3
import ssl
import subprocess
import sys
import threading
import time
import tomllib
import urllib.parse
import urllib.request
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parent
REPO = ROOT.parent
DATA_DIR = ROOT / "数据"
DB_PATH = DATA_DIR / "scout.db"
LATEST_JS = DATA_DIR / "latest.js"
# 人工根据应用描述写的中文简介，优先于自动摘录
SUMMARIES = ROOT / "summaries.json"
UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/130.0 Safari/537.36"
)
CHARTS = {"free": "topfreeapplications", "grossing": "topgrossingapplications"}
# 旧版 RSS 接口单次最多返回 100 条。美国分类免费榜、畅销榜要看到 150，改走商店接口（最多 200）
CHART_LIMIT = 100
# 商店编号。超过 100 名时用，必须和请求里的 cc= 一起带，否则接口仍返回美国榜。
# 每个值都对过：返回的 storeFront 等于编号本身，免费总榜大约 200 名。
STORE_FRONTS = {
    "us": "143441-1,29",
    "gb": "143444-2,29",
    "de": "143443-4,29",
    "fr": "143442-3,29",
    "it": "143450-7,29",
    "es": "143454-8,29",
    "nl": "143452-10,29",
    "pl": "143478-20,29",
    "ca": "143455-6,29",
    "au": "143460-27,29",
    "jp": "143462-1,29",
    "kr": "143466-13,29",
    "tw": "143470-18,29",
    "id": "143476-2,29",
    "ph": "143474-2,29",
    "vn": "143471-2,29",
    "th": "143475-35,29",
    "my": "143473-2,29",
    "in": "143467-2,29",
    "tr": "143480-25,29",
    "sa": "143479-2,29",
    "br": "143503-15,29",
    "mx": "143468-28,29",
    "co": "143501-28,29",
    "ru": "143469-16,29",
}
# 商店接口比 RSS 重，同时最多 3 个，减少 403
STORE_API_SLOTS = threading.Semaphore(3)
# 商店接口里两种榜的编号。27 免费，38 畅销。前 100 名和 RSS 一致
POP_IDS = {"free": "27", "grossing": "38"}
HISTORY_DAYS = 30
# 「全部应用」总榜的分类编号，用来把各分类名次换算成可横向比较的总榜等效名次
OVERALL = "36"
FIT_DAYS = 14
# 变现效率攒满这么多天后改用多日平均，之前只用当天
EFF_DAYS = 7
# 云端服务器用 UTC，日期和生成时间统一按北京时间记
BJT = dt.timezone(dt.timedelta(hours=8))
# ios = App Store；gp = Google Play，榜单用 gp_fetch.mjs（Node）抓，数据库和输出文件各自独立
STORE = "ios"
LATEST_VAR = "SCOUT_DATA"
GP_FETCH = ROOT / "gp_fetch.mjs"


def use_store(store):
    global STORE, DB_PATH, LATEST_JS, LATEST_VAR, CHART_LIMIT, OVERALL
    STORE = store
    if store == "gp":
        DB_PATH = DATA_DIR / "gp.db"
        LATEST_JS = DATA_DIR / "latest_gp.js"
        LATEST_VAR = "SCOUT_DATA_GP"
        CHART_LIMIT = 200
        OVERALL = "APPLICATION"

SSL_CTX = ssl.create_default_context()
# python.org 安装包默认不带根证书，回退到 macOS 系统证书
if not SSL_CTX.cert_store_stats().get("x509_ca") and Path("/etc/ssl/cert.pem").exists():
    SSL_CTX.load_verify_locations("/etc/ssl/cert.pem")


def log(msg):
    print(f"[{dt.datetime.now(BJT):%H:%M:%S}] {msg}", flush=True)


def http_get(url, timeout=20, retries=3, headers=None):
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, **(headers or {})})
            with urllib.request.urlopen(req, timeout=timeout, context=SSL_CTX) as resp:
                return resp.read().decode("utf-8", "replace")
        except Exception:
            if attempt == retries - 1:
                raise
            time.sleep(2 * (attempt + 1))


def http_post_json(url, payload, timeout=20):
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        url, data=data, headers={"Content-Type": "application/json", "User-Agent": UA}
    )
    with urllib.request.urlopen(req, timeout=timeout, context=SSL_CTX) as resp:
        return json.loads(resp.read().decode("utf-8"))


# ---------- 数据库 ----------

def open_db():
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS ranks (
            date TEXT, country TEXT, genre_id TEXT, chart TEXT,
            rank INTEGER, app_id TEXT,
            PRIMARY KEY (date, country, genre_id, chart, app_id)
        );
        CREATE TABLE IF NOT EXISTS apps (
            app_id TEXT PRIMARY KEY, name TEXT, developer TEXT, genre TEXT,
            release_date TEXT, url TEXT, icon TEXT,
            rating REAL, rating_count INTEGER, updated TEXT
        );
        CREATE TABLE IF NOT EXISTS iap (
            app_id TEXT, country TEXT, items TEXT, fetched TEXT,
            PRIMARY KEY (app_id, country)
        );
        CREATE TABLE IF NOT EXISTS info (
            app_id TEXT, country TEXT, src TEXT, intro TEXT, features TEXT, updated TEXT,
            body TEXT,
            PRIMARY KEY (app_id, country)
        );
        CREATE TABLE IF NOT EXISTS subtitle (
            app_id TEXT PRIMARY KEY, text TEXT, country TEXT
        );
        CREATE TABLE IF NOT EXISTS installs (
            date TEXT, app_id TEXT, installs INTEGER,
            PRIMARY KEY (date, app_id)
        );
        CREATE TABLE IF NOT EXISTS granks (
            date TEXT, country TEXT, app_id TEXT, genre_id TEXT,
            free_rank INTEGER, free_eq REAL, grossing_rank INTEGER,
            PRIMARY KEY (date, country, app_id)
        );
        CREATE TABLE IF NOT EXISTS overlaps (
            date TEXT, country TEXT, chart TEXT, genre_id TEXT, app_id TEXT,
            cat_rank INTEGER, overall_rank INTEGER,
            PRIMARY KEY (date, country, chart, genre_id, app_id)
        );
        CREATE TABLE IF NOT EXISTS solo (
            date TEXT, country TEXT, app_id TEXT, genre_id TEXT,
            free_rank INTEGER, grossing_rank INTEGER,
            PRIMARY KEY (date, country, app_id, genre_id)
        );
        CREATE TABLE IF NOT EXISTS delisted (
            app_id TEXT PRIMARY KEY, name TEXT, developer TEXT, genre TEXT,
            url TEXT, icon TEXT, last_seen TEXT, days_on INTEGER,
            last_chart TEXT, last_rank INTEGER, found_on TEXT
        );
        CREATE TABLE IF NOT EXISTS gfresh (
            date TEXT, country TEXT, app_id TEXT, rank INTEGER,
            name TEXT, developer TEXT, genre TEXT, release_date TEXT, url TEXT, icon TEXT,  -- genre 是分类编号
            PRIMARY KEY (date, country, app_id)
        );
        """
    )
    # 旧库没有原文描述。归类要用它打分，缺了就补一列
    info_cols = {row[1] for row in conn.execute("PRAGMA table_info(info)")}
    if "body" not in info_cols:
        conn.execute("ALTER TABLE info ADD COLUMN body TEXT")
    delisted_cols = {row[1] for row in conn.execute("PRAGMA table_info(delisted)")}
    if "restored_on" not in delisted_cols:
        conn.execute("ALTER TABLE delisted ADD COLUMN restored_on TEXT")
    # 海外下架记最后上榜的国家；美国的留空
    if "country" not in delisted_cols:
        conn.execute("ALTER TABLE delisted ADD COLUMN country TEXT")
    return conn


# ---------- 抓取 ----------

def genre_tier(cfg, genre_id):
    """分类档位：deep / mid / shallow。没写进分档的按深档，避免少扫。"""
    tiers = ((cfg.get("scan") or {}).get("tier") or {})
    gid = str(genre_id)
    for name in ("deep", "mid", "shallow"):
        if gid in {str(x) for x in (tiers.get(name) or [])}:
            return name
    return "deep"


def market_tier(cfg, country):
    """us / big / rest。大市场名单在 [global].big_markets。"""
    if country == (cfg.get("country") or "us"):
        return "us"
    big = {str(x) for x in ((cfg.get("global") or {}).get("big_markets") or [])}
    return "big" if country in big else "rest"


def chart_depth(cfg, country, genre_id):
    """这个国家、这个榜收到第几名。免费榜和畅销榜同一深度，总榜单独配。"""
    if STORE != "ios":
        return CHART_LIMIT
    depths = (((cfg.get("scan") or {}).get("depth") or {}).get(market_tier(cfg, country)) or {})
    if str(genre_id) == str(OVERALL):
        return int(depths.get("overall") or (cfg.get("filter") or {}).get("overall_limit") or 200)
    kind = genre_tier(cfg, genre_id)
    if kind in depths:
        return max(1, min(int(depths[kind]), 200))
    return CHART_LIMIT


def us_genre_depth_map(cfg):
    """页面上要标出的例外：美国深度不是深档的分类。"""
    us = (((cfg.get("scan") or {}).get("depth") or {}).get("us") or {})
    headline = int(us.get("deep") or 200)
    out = {}
    for gid in (cfg.get("genres") or {}):
        n = chart_depth(cfg, cfg.get("country") or "us", gid)
        if n != headline:
            out[str(gid)] = n
    return out


def us_list_limit(cfg, chart, genre_id=None):
    """美国分类榜深度。不指定分类时返回深档深度，给页面文案当头条数字。
    Google Play 两个榜用 CHART_LIMIT。"""
    if STORE != "ios":
        return CHART_LIMIT
    if genre_id:
        return chart_depth(cfg, cfg.get("country") or "us", genre_id)
    us = (((cfg.get("scan") or {}).get("depth") or {}).get("us") or {})
    return int(us.get("deep") or (cfg.get("filter") or {}).get("us_free_limit") or 200)


def grossing_limit(cfg):
    return us_list_limit(cfg, "grossing")


def free_limit(cfg):
    return us_list_limit(cfg, "free")


# 商店详情里的英文分类名。总榜上的应用不一定落在我们抓到的分类名次里，靠它归回中文分类。
EN_TO_GENRE = {
    "Business": "6000",
    "Weather": "6001",
    "Utilities": "6002",
    "Travel": "6003",
    "Sports": "6004",
    "Social Networking": "6005",
    "Reference": "6006",
    "Productivity": "6007",
    "Photo & Video": "6008",
    "News": "6009",
    "Navigation": "6010",
    "Music": "6011",
    "Lifestyle": "6012",
    "Health & Fitness": "6013",
    "Finance": "6015",
    "Entertainment": "6016",
    "Education": "6017",
    "Books": "6018",
    "Book": "6018",
    "Medical": "6020",
    "Magazines & Newspapers": "6021",
    "Food & Drink": "6023",
    "Shopping": "6024",
    "Developer Tools": "6026",
    "Graphics & Design": "6027",
}


def developer_blocked(name, excluded):
    """大公司不收录。配置里的名字忽略大小写；同一家公司的其它主体用关键词挡住。

    不用单独的 meta、tt、fb，避免误伤名字里带这些字母的小团队。
    """
    n = " ".join((name or "").casefold().split())
    if not n:
        return False
    exact = {" ".join(str(x).casefold().split()) for x in excluded}
    if n in exact:
        return True
    families = (
        "tiktok", "bytedance", "meta platforms", "facebook", "instagram", "whatsapp",
        "google", "youtube", "microsoft", "github", "adobe", "openai", "anthropic", "bending spoons",
        "lemon inc", "amazon", "netflix", "spotify", "samsung", "nintendo", "tencent", "alibaba",
        "alipay", "baidu", "huawei", "xiaomi", "netease", "kuaishou", "kling ai", "meituan",
        "pinduoduo", "pinterest", "linkedin", "discord", "salesforce", "paypal", "shopify",
        "dropbox", "nvidia", "warner", "hbo", "nbcuniversal", "peacock tv", "fox digital",
        "disney", "meitu", "snow corporation", "webtoon entertainment", "match group",
        "univision", "sonos", "moonshot", "月之暗面", "new leaf publishing", "hello planet",
    )
    if any(k in n for k in families):
        return True
    return any(re.search(rf"(^|[^a-z]){w}([^a-z]|$)", n) for w in ("apple", "sony", "uber", "ibm", "nba"))


def load_store_board(country, genre_id, chart):
    """商店榜。cc 和店面编号必须一起带，只带编号时接口仍返回美国榜。"""
    front = STORE_FRONTS.get(country)
    pop = POP_IDS.get(chart)
    if not front or not pop:
        raise RuntimeError(f"没有 {country} {chart} 的商店榜")
    url = (
        "https://itunes.apple.com/WebObjects/MZStore.woa/wa/viewTop"
        f"?cc={country}&genreId={genre_id}&popId={pop}&dataOnly=true"
    )
    with STORE_API_SLOTS:
        data = json.loads(http_get(url, headers={"X-Apple-Store-Front": front}))
    page = data["pageData"]["segmentedControl"]["segments"][0]["pageData"]
    got = str((page.get("metricsBase") or {}).get("storeFront") or "")
    expect = front.split("-", 1)[0]
    if got and got != expect:
        raise RuntimeError(f"商店返回了 {got}，不是 {country} 的 {expect}")
    board = next(c for c in page["topCharts"] if str(c.get("id")) == pop)
    return board, data.get("storePlatformData", {}).get("lockup", {}).get("results", {})


def fetch_store_ids(country, genre_id, chart):
    """商店榜的全部 id，不按名次截断。美国免费总榜大约 210 个，比配置里的 200 略长。"""
    board, _lock = load_store_board(country, genre_id, chart)
    return [str(i) for i in board["adamIds"]]


# 抓榜时顺手记下商店副标题：{app_id: {country: subtitle}}，抓完由 save_subtitles 落库
SUBTITLES = {}


def save_subtitles(conn):
    """副标题美国区优先；只在别的国家出现过的，取第一次记到的那个。"""
    for aid, by_c in SUBTITLES.items():
        if "us" in by_c:
            conn.execute("INSERT OR REPLACE INTO subtitle VALUES (?,?,?)", (aid, by_c["us"], "us"))
        else:
            c = sorted(by_c)[0]
            conn.execute("INSERT OR IGNORE INTO subtitle VALUES (?,?,?)", (aid, by_c[c], c))
    conn.commit()
    SUBTITLES.clear()


def fetch_store_chart(country, genre_id, chart, limit):
    """App Store 商店接口的分类榜。公开 RSS 最多 100 名，这个接口给到 200，前 100 名和 RSS 一致。"""
    board, lock = load_store_board(country, genre_id, chart)
    ids = [str(i) for i in board["adamIds"][:limit]]
    apps = []
    for aid in ids:
        info = lock.get(aid, {})
        genres = info.get("genres") or []
        if info.get("subtitle"):
            SUBTITLES.setdefault(aid, {})[country] = info["subtitle"]
        apps.append(
            {
                "app_id": aid,
                "name": info.get("name") or "",
                "developer": info.get("artistName") or "",
                "genre": genres[0].get("name", "") if genres else "",
                "genre_id": str(genres[0].get("genreId", "")) if genres else "",
                "release_date": (info.get("releaseDate") or "")[:10],
                "url": (info.get("url") or f"https://apps.apple.com/{country}/app/id{aid}").split("?")[0],
                "icon": ((info.get("artwork") or {}).get("url") or "").replace("{w}x{h}bb.{f}", "100x100bb.png"),
            }
        )
    if len(apps) < min(limit, CHART_LIMIT):
        raise RuntimeError(f"商店{chart}榜只返回 {len(apps)} 个")
    return apps


def fetch_chart(country, genre_id, chart, limit=None):
    limit = limit or CHART_LIMIT
    # 超过 100 名时走商店接口。总榜和分类榜都能给到约 200
    if limit > CHART_LIMIT and chart in POP_IDS and STORE_FRONTS.get(country):
        try:
            return fetch_store_chart(country, genre_id, chart, limit)
        except Exception as exc:
            log(f"商店{chart}榜失败 {genre_id}，退回 RSS 前 {CHART_LIMIT}: {exc}")
    url = (
        f"https://itunes.apple.com/{country}/rss/{CHARTS[chart]}"
        f"/limit={CHART_LIMIT}/genre={genre_id}/json"
    )
    entries = json.loads(http_get(url)).get("feed", {}).get("entry", [])
    if isinstance(entries, dict):
        entries = [entries]
    apps = []
    for e in entries:
        apps.append(
            {
                "app_id": e["id"]["attributes"]["im:id"],
                "name": e["im:name"]["label"],
                "developer": e.get("im:artist", {}).get("label", ""),
                "genre": e.get("category", {}).get("attributes", {}).get("label", ""),
                "genre_id": str(e.get("category", {}).get("attributes", {}).get("im:id", "")),
                "release_date": e.get("im:releaseDate", {}).get("label", "")[:10],
                "url": e["id"]["label"].split("?")[0],
                "icon": e["im:image"][-1]["label"] if e.get("im:image") else "",
            }
        )
    return apps[:limit]


def lookup_apps(country, app_ids):
    results = {}
    ids = list(app_ids)
    for i in range(0, len(ids), 150):
        chunk = ",".join(ids[i : i + 150])
        data = json.loads(http_get(f"https://itunes.apple.com/lookup?id={chunk}&country={country}"))
        for r in data.get("results", []):
            results[str(r["trackId"])] = r
    return results


IAP_JSON_RE = re.compile(r'"In-App Purchases","summary":"[^"]*","items":')
IAP_HTML_RE = re.compile(r'<div class="text-pair[^"]*"><span>(.*?)</span>\s*<span>(.*?)</span>')


def fetch_iap(country, app_id):
    page = http_get(f"https://apps.apple.com/{country}/app/id{app_id}")
    m = IAP_JSON_RE.search(page)
    if m:
        items, _ = json.JSONDecoder().raw_decode(page, m.end())
        return [
            [it.get("leadingText", ""), it.get("trailingText", "")]
            for it in items
            if it.get("$kind") == "textPair"
        ]
    return [[html.unescape(a), html.unescape(b)] for a, b in IAP_HTML_RE.findall(page)]


BULLET_RE = re.compile(r"^(?:[■□•●◆◇▪▸►▶✓✔✅★☆✦✨⭐️🔥\-–—*·]+|\d{1,2}[.)])\s*")
NOT_FEATURE_RE = re.compile(r"terms|privacy|policy|contact|e-?mail|support|eula|http|www\.|@|download", re.I)
HEADER_RE = re.compile(r"^\[.*\]$|^[^a-z]{4,60}$|^.{1,50}:$")
PROMO_RE = re.compile(r"halloween|christmas|holiday|black friday|thanksgiving|valentine|limited|event|what'?s new|new in|sale|offer|promo", re.I)
STOP_RE = re.compile(r"subscri|terms|privacy|contact|support|pricing|payment|legal|disclaimer|faq", re.I)
DEF_RE = re.compile(r"\b(?:is|are)\s+(?:a|an|the|your)\b|\b(?:helps?|lets?|allows?|enables?)\s+you\b|\bturns?\s+(?:your|any|a)\b|\buse\s+(?:our|this)\b.{0,40}\b(?:app|tool)\b", re.I)
DATE_RE = re.compile(r"\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? \d{1,2}\b|\d{1,2}\s*[–-]\s*\d{1,2}\b", re.I)


def extract_info(desc, name=""):
    """从 App Store 描述里取一句产品简介和最多 4 个功能要点（英文原文）。

    简介优先选「X is a…」「helps you…」这类直接说明产品用途的句子，没有才退回第一段。
    """
    intro, features, section, defs = "", [], "", []
    brand = re.split(r"[\s:：\-–—]", name.strip(), maxsplit=1)[0].lower()
    lines = [l.strip().replace("*", "") for l in (desc or "").splitlines()]
    for line in (l for l in lines if l):
        if HEADER_RE.match(line) and not BULLET_RE.match(line):
            section = line
            continue
        if PROMO_RE.search(section) or DATE_RE.search(line):
            continue
        if STOP_RE.search(section):
            break
        body = BULLET_RE.sub("", line)
        m = re.match(r"(.{2,60}?)(?:\s*[:：]\s+|\s+[–—-]\s+)(.+)", body)
        title = m.group(1) if m else body
        if BULLET_RE.match(line) or (m and len(title.split()) <= 6):
            title = title.strip(" .!")
            useful = (
                len(title) <= 60
                and len(title.split()) >= 2
                and not NOT_FEATURE_RE.search(title)
                and title.lower() != brand
            )
            if useful and len(features) < 4:
                features.append(title)
            continue
        for s in re.split(r"(?<=[.!?])\s+", line):
            if DEF_RE.search(s) and "?" not in s and 30 <= len(s) <= 220:
                defs.append((2 if brand and brand in s.lower() else 1, -len(defs), s))
        if not intro and len(line) >= 50:
            out = ""
            for s in re.split(r"(?<=[.!?])\s+", line):
                out = f"{out} {s}".strip()
                if len(out) >= 60:
                    break
            intro = out
    if defs:
        intro = max(defs)[2]
    if not intro:
        intro = next((BULLET_RE.sub("", l) for l in lines if len(l) >= 20 and not HEADER_RE.match(l)), "")
    if len(intro) > 180:
        intro = intro[:177].rsplit(" ", 1)[0] + "…"
    return intro, features


def _get_json(url):
    with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": UA}), timeout=20, context=SSL_CTX) as resp:
        return json.loads(resp.read().decode("utf-8"))


def translate(texts, target="zh-CN"):
    """把多段英文译成中文：先用 Google，被限流（云端服务器 IP 常被拦）再用 MyMemory。

    都失败返回 None，不重试，避免越拖越久。
    """
    joined = "\n".join(t.replace("\n", " ") for t in texts)
    try:
        data = _get_json(
            "https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto"
            f"&tl={target}&dt=t&q={urllib.parse.quote(joined)}"
        )
        out = "".join(seg[0] for seg in data[0] if seg[0]).split("\n")
        return [o.strip() for o in out] if len(out) == len(texts) else texts
    except Exception as exc:
        google_err = exc
    try:
        out = []
        for t in texts:
            data = _get_json(f"https://api.mymemory.translated.net/get?langpair=en|{target}&q={urllib.parse.quote(t[:480])}")
            if data.get("responseStatus") != 200:
                raise RuntimeError(data.get("responseDetails"))
            out.append(html.unescape(data["responseData"]["translatedText"]).strip())
        return out
    except Exception as exc:
        log(f"翻译失败（Google: {google_err}；MyMemory: {exc}），先显示英文，明天再译")
        return None


UNTRANSLATED = "untranslated"
# 归类只需要描述的前半，避免整篇商店文案把数据库撑大
BODY_LIMIT = 8000


def clip_body(desc):
    desc = desc or ""
    return desc if len(desc) <= BODY_LIMIT else desc[:BODY_LIMIT]


def refresh_info(conn, country, app_ids, today):
    """给候选应用生成中文简介；描述没变就用缓存，翻译失败的不缓存，下次再试。

    原文描述另存在 body，给归类打分用。简介已经缓存、但还没有 body 的，只补 body，不重新翻译。
    """
    app_ids = list(app_ids)
    try:
        if STORE == "gp":
            details = {d["app_id"]: (d["description"], d["name"]) for d in gp_fetch("details", country, stdin=app_ids)}
        else:
            details = {k: (v.get("description"), v.get("trackName", "")) for k, v in lookup_apps(country, app_ids).items()}
    except Exception as exc:
        log(f"简介所需的应用详情查询失败: {exc}")
        return 0
    n, translator_down = 0, False
    for app_id in app_ids:
        desc, name = details.get(app_id, (None, ""))
        if not desc:
            continue
        src = hashlib.md5(desc.encode()).hexdigest()
        body = clip_body(desc)
        cached = conn.execute("SELECT src, body FROM info WHERE app_id=? AND country=?", (app_id, country)).fetchone()
        if cached and cached["src"] == src:
            if not cached["body"]:
                conn.execute("UPDATE info SET body=? WHERE app_id=? AND country=?", (body, app_id, country))
                n += 1
            continue
        intro, features = extract_info(desc, name)
        texts = [intro, *features] if intro else features
        zh = None if translator_down or not texts else translate(texts)
        if zh is None:
            # 翻译不可用时先存英文，src 记为 UNTRANSLATED，下次扫描会重新翻译
            translator_down = bool(texts)
            zh, src = texts, UNTRANSLATED
        conn.execute(
            "INSERT OR REPLACE INTO info (app_id, country, src, intro, features, updated, body) VALUES (?,?,?,?,?,?,?)",
            (app_id, country, src, zh[0] if intro else "", json.dumps(zh[1:] if intro else zh, ensure_ascii=False), today, body),
        )
        n += 1
        time.sleep(0.2)
    conn.commit()
    return n


def parse_price(text):
    m = re.search(r"([\d.,]+)", text or "")
    if not m:
        return 0.0
    try:
        return float(m.group(1).replace(",", ""))
    except ValueError:
        return 0.0


def has_paid_item(prices):
    """有一条价格大于 0 的内购就算有付费。没抓到内购、或全是 0，不算。"""
    return any(p > 0 for p in prices)


def release_floor(cfg, today):
    """候选上线日期的下限。配了 min_release_date 就固定在那一天，否则用 max_age_days 倒推。"""
    raw = str((cfg.get("filter") or {}).get("min_release_date") or "")[:10]
    if len(raw) == 10:
        return raw
    days = int(cfg["filter"]["max_age_days"])
    return (dt.date.fromisoformat(today) - dt.timedelta(days=days)).isoformat()


def age_span(cfg, today):
    """下限到今天的天数，给新鲜度打分和页面文案用。"""
    return (dt.date.fromisoformat(today) - dt.date.fromisoformat(release_floor(cfg, today))).days


def run_fetch(conn, cfg, today):
    country = cfg["country"]
    genres = cfg["genres"]
    floor = release_floor(cfg, today)

    chart_apps = {}
    for gid, gname in [(OVERALL, "全部应用"), *genres.items()]:
        for chart in CHARTS:
            try:
                # 美国按分类分档：深 200、中 150、浅 50，总榜 200。
                limit = chart_depth(cfg, country, gid)
                apps = fetch_chart(country, gid, chart, limit)
            except Exception as exc:
                log(f"榜单抓取失败 {gname}/{chart}: {exc}")
                continue
            conn.executemany(
                "INSERT OR REPLACE INTO ranks VALUES (?,?,?,?,?,?)",
                [(today, country, gid, chart, i + 1, a["app_id"]) for i, a in enumerate(apps)],
            )
            for a in apps:
                chart_apps[a["app_id"]] = a
            log(f"{gname} {chart}: {len(apps)} 个")
            time.sleep(0.3)
    conn.commit()

    log(f"查询应用详情 {len(chart_apps)} 个")
    try:
        details = lookup_apps(country, chart_apps.keys())
    except Exception as exc:
        log(f"应用详情查询失败: {exc}")
        details = {}
    for app_id, a in chart_apps.items():
        d = details.get(app_id, {})
        conn.execute(
            "INSERT OR REPLACE INTO apps VALUES (?,?,?,?,?,?,?,?,?,?)",
            (
                app_id,
                d.get("trackName") or a["name"],
                d.get("sellerName") or a["developer"],
                d.get("primaryGenreName") or a["genre"],
                (d.get("releaseDate") or a["release_date"])[:10],
                d.get("trackViewUrl", a["url"]).split("?")[0],
                d.get("artworkUrl100") or a["icon"],
                d.get("averageUserRating"),
                d.get("userRatingCount"),
                today,
            ),
        )
    conn.commit()

    # 只给进了畅销榜的新品抓内购，其余没必要
    grossing_ids = {
        r["app_id"]
        for r in conn.execute(
            "SELECT DISTINCT app_id FROM ranks WHERE date=? AND country=? AND chart='grossing'",
            (today, country),
        )
    }
    cutoff = floor
    refresh_before = (
        dt.date.fromisoformat(today) - dt.timedelta(days=cfg["fetch"]["iap_refresh_days"])
    ).isoformat()
    todo = []
    for app_id in grossing_ids:
        row = conn.execute("SELECT release_date FROM apps WHERE app_id=?", (app_id,)).fetchone()
        if not row or not row["release_date"] or row["release_date"] < cutoff:
            continue
        cached = conn.execute(
            "SELECT fetched FROM iap WHERE app_id=? AND country=?", (app_id, country)
        ).fetchone()
        if cached and cached["fetched"] > refresh_before:
            continue
        todo.append(app_id)

    log(f"抓取内购价格 {len(todo)} 个")

    def worker(app_id):
        try:
            return app_id, fetch_iap(country, app_id)
        except Exception as exc:
            log(f"内购抓取失败 {app_id}: {exc}")
            return app_id, None

    with ThreadPoolExecutor(max_workers=cfg["fetch"]["workers"]) as pool:
        for app_id, items in pool.map(worker, todo):
            if items is None:
                continue
            conn.execute(
                "INSERT OR REPLACE INTO iap VALUES (?,?,?,?)",
                (app_id, country, json.dumps(items, ensure_ascii=False), today),
            )
    conn.commit()


def run_fetch_global(conn, cfg, today):
    """多国家：只抓 [global.countries] 各国的分类免费榜、畅销榜和总榜，不抓应用页面。

    每个国家用自己当天的分类榜和总榜拟合等效名次；每个应用只记一行（免费榜取等效名次最好的分类），
    而且只存上线不超过 max_age_days 的新品，避免数据库越积越大。
    """
    g = cfg.get("global", {})
    countries = list(g.get("countries", {}))
    if not countries:
        return
    genres = cfg["genres"]
    cutoff = release_floor(cfg, today)
    tasks = [
        (c, gid, chart, chart_depth(cfg, c, gid))
        for c in countries for gid in [OVERALL, *genres] for chart in CHARTS
    ]

    def worker(task):
        c, gid, chart, limit = task
        try:
            return (c, gid, chart), fetch_chart(c, gid, chart, limit)
        except Exception as exc:
            return (c, gid, chart), exc

    started = time.time()
    charts, failed = defaultdict(dict), defaultdict(int)
    with ThreadPoolExecutor(max_workers=g.get("workers", 6)) as pool:
        for (c, gid, chart), apps in pool.map(worker, tasks):
            if isinstance(apps, Exception):
                failed[c] += 1
            else:
                charts[c][(gid, chart)] = apps

    stored = 0
    solo_n = 0
    for c in countries:
        got = charts.get(c)
        if not got:
            log(f"多国家 {c}: 榜单全部抓取失败，跳过")
            continue
        mem = sqlite3.connect(":memory:")
        mem.row_factory = sqlite3.Row
        mem.execute("CREATE TABLE ranks (date TEXT, country TEXT, genre_id TEXT, chart TEXT, rank INTEGER, app_id TEXT)")
        mem.executemany(
            "INSERT INTO ranks VALUES (?,?,?,?,?,?)",
            [(today, c, gid, chart, i, a["app_id"]) for (gid, chart), apps in got.items() for i, a in enumerate(apps, 1)],
        )
        free_scale = fit_scale(mem, c, "free", genres, today)
        borrow_missing(free_scale, fit_scale(mem, c, "grossing", genres, today))
        save_overlaps(conn, mem, c, today)
        mem.close()

        rows = {}
        # 同一分类里免费、畅销各是多少名。单国入口要求两边都在同一分类。
        both = {}
        for (gid, chart), apps in got.items():
            if gid == OVERALL:
                continue
            for i, a in enumerate(apps, 1):
                slot = both.setdefault((a["app_id"], gid), {})
                slot[chart] = i
                if a["release_date"] and a["release_date"] < cutoff:
                    continue
                r = rows.setdefault(a["app_id"], {"genre": gid, "free": None, "eq": None, "gross": None})
                if chart == "free":
                    eq = equivalent_rank(free_scale, gid, i)
                    if r["eq"] is None or eq < r["eq"]:
                        r.update(genre=gid, free=i, eq=eq)
                elif r["gross"] is None or i < r["gross"]:
                    r["gross"] = i
        free_max = int(g.get("solo_free") or 100)
        gross_max = int(g.get("solo_grossing") or 30)
        solo_rows = [
            (today, c, app_id, gid, slot["free"], slot["grossing"])
            for (app_id, gid), slot in both.items()
            if slot.get("free") and slot.get("grossing") and slot["free"] <= free_max and slot["grossing"] <= gross_max
        ]
        conn.execute("DELETE FROM solo WHERE date=? AND country=?", (today, c))
        conn.executemany("INSERT OR REPLACE INTO solo VALUES (?,?,?,?,?,?)", solo_rows)
        solo_n += len(solo_rows)
        conn.executemany(
            "INSERT OR REPLACE INTO granks VALUES (?,?,?,?,?,?,?)",
            [(today, c, app_id, r["genre"], r["free"], r["eq"], r["gross"]) for app_id, r in rows.items()],
        )
        stored += len(rows)
    conn.commit()
    try:
        save_abroad_fresh(conn, charts, today)
    except Exception as exc:
        log(f"海外应用榜新品没记上: {exc}")
    miss = "，".join(f"{c} 失败 {n} 个" for c, n in failed.items())
    log(f"多国家 {len(charts)}/{len(countries)} 国，榜单 {len(tasks) - sum(failed.values())}/{len(tasks)} 个，"
        f"新品排名 {stored} 条，单国主战场 {solo_n} 条，用时 {time.time() - started:.0f} 秒{'（' + miss + '）' if miss else ''}")


GAMES = "6014"
FRESH_DAYS = 90
ID_TO_EN = {v: k for k, v in EN_TO_GENRE.items()}


def save_abroad_fresh(conn, charts, today):
    """各国应用免费榜（免费总榜去掉游戏）里上线不超过 90 天的新品，和美国的「应用榜新品」同一个口径。

    商店榜只给前八九十名带详情，其余的按国家查一次 lookup 补上线日期和分类。
    """
    today_d = dt.date.fromisoformat(today)
    total = 0
    for c, got in charts.items():
        apps = got.get((OVERALL, "free"))
        if not apps:
            continue
        need = [a["app_id"] for a in apps if not a.get("release_date") or not a.get("genre_id")]
        details = {}
        if need:
            try:
                details = lookup_apps(c, need)
            except Exception as exc:
                log(f"海外应用榜新品 {c} 详情失败: {exc}")
        rows, place = [], 0
        for a in apps:
            d = details.get(a["app_id"]) or {}
            gid = a.get("genre_id") or str(d.get("primaryGenreId") or "")
            if gid == GAMES or (not gid and a.get("genre") == "Games"):
                continue
            if not gid and not d:
                continue
            place += 1
            release = (a.get("release_date") or d.get("releaseDate") or "")[:10]
            if len(release) != 10 or (today_d - dt.date.fromisoformat(release)).days > FRESH_DAYS:
                continue
            rows.append((
                today, c, a["app_id"], place,
                a.get("name") or d.get("trackName") or "",
                a.get("developer") or d.get("sellerName") or "",
                gid,
                release,
                (d.get("trackViewUrl") or a.get("url") or "").split("?")[0],
                a.get("icon") or d.get("artworkUrl100") or "",
            ))
        conn.execute("DELETE FROM gfresh WHERE date=? AND country=?", (today, c))
        conn.executemany("INSERT OR REPLACE INTO gfresh VALUES (?,?,?,?,?,?,?,?,?,?)", rows)
        total += len(rows)
    conn.commit()
    log(f"海外应用榜新品 {total} 条")


def abroad_stats(conn, cfg, today, est_downloads):
    """美国以外各国的估算日下载和畅销榜名次：{应用: [{c, dl, f, g}, ...]}。"""
    coef = cfg.get("global", {}).get("countries", {})
    out = defaultdict(list)
    for r in conn.execute(
        "SELECT country, app_id, free_rank, free_eq, grossing_rank FROM granks WHERE date=?", (today,)
    ):
        if r["country"] in coef:
            dl = est_downloads(r["free_eq"]) * coef[r["country"]] if r["free_eq"] else 0
            out[r["app_id"]].append({"c": r["country"], "dl": round(dl), "f": r["free_rank"], "g": r["grossing_rank"]})
    return out


def overseas_ids(cfg, abroad, skip, solo=()):
    """海外机会：铺开到多国，或者只在一国同一分类畅销很靠前。"""
    g = cfg.get("global", {})
    g_min, need_vol, need_gross = g.get("min_country_downloads", 300), g.get("overseas_min_countries", 3), g.get("overseas_min_grossing", 2)
    spread = [
        a for a, rows in abroad.items()
        if a not in skip
        and sum(1 for x in rows if x["dl"] >= g_min) >= need_vol
        and sum(1 for x in rows if x["g"]) >= need_gross
    ]
    extra = [a for a in solo if a not in skip and a not in spread]
    return [*spread, *extra]


def load_solo(conn, today):
    """每个应用只留畅销名次最好的那一个单国入口。"""
    best = {}
    for r in conn.execute(
        "SELECT app_id, country, genre_id, free_rank, grossing_rank FROM solo WHERE date=?", (today,)
    ):
        cur = best.get(r["app_id"])
        if cur is None or r["grossing_rank"] < cur["grossing_rank"]:
            best[r["app_id"]] = r
    return best


def country_ids(cfg, abroad):
    """按国家看的名单：在某个国家同时进了分类免费榜和畅销榜，而且这个国家估算日下载达到「有量」门槛。"""
    g_min = cfg.get("global", {}).get("min_country_downloads", 300)
    return [a for a, rows in abroad.items() if any(x["f"] and x["g"] and x["dl"] >= g_min for x in rows)]


def us_download_model(conn, cfg, today):
    free_scale = fit_scale(conn, cfg["country"], "free", cfg["genres"], today)
    borrow_missing(free_scale, fit_scale(conn, cfg["country"], "grossing", cfg["genres"], today))
    return download_model(conn, cfg, free_scale, today)[0]


def run_fetch_overseas(conn, cfg, today):
    """给海外机会和各国名单补应用信息和内购价格。同一个应用只查美国商店一次，各国共用：
    大多数应用美国没上榜但也上架了，价格直接是美元；美国没上架的查不到，不收录。"""
    country = cfg["country"]
    abroad = abroad_stats(conn, cfg, today, us_download_model(conn, cfg, today))
    us_ranked = {r["app_id"] for r in conn.execute("SELECT DISTINCT app_id FROM ranks WHERE date=? AND country=?", (today, country))}
    ids = list(dict.fromkeys([
        *overseas_ids(cfg, abroad, set(), load_solo(conn, today)),
        *country_ids(cfg, abroad),
    ]))
    known = {r["app_id"] for r in conn.execute(
        f"SELECT app_id FROM apps WHERE app_id IN ({','.join('?' * len(ids))})", ids)} if ids else set()
    new = [a for a in ids if a not in known]
    details = lookup_apps(country, new) if new else {}
    for app_id, d in details.items():
        conn.execute(
            "INSERT OR REPLACE INTO apps VALUES (?,?,?,?,?,?,?,?,?,?)",
            (app_id, d.get("trackName"), d.get("sellerName"), d.get("primaryGenreName"),
             (d.get("releaseDate") or "")[:10], d.get("trackViewUrl", "").split("?")[0], d.get("artworkUrl100"),
             d.get("averageUserRating"), d.get("userRatingCount"), today),
        )
    refresh_before = (dt.date.fromisoformat(today) - dt.timedelta(days=cfg["fetch"]["iap_refresh_days"])).isoformat()
    cutoff = release_floor(cfg, today)
    fresh = {r["app_id"] for r in conn.execute(
        f"SELECT app_id FROM apps WHERE release_date>=? AND app_id IN ({','.join('?' * len(ids))})", (cutoff, *ids))} if ids else set()
    todo = [
        a for a in ids if a in fresh and not conn.execute(
            "SELECT 1 FROM iap WHERE app_id=? AND country=? AND fetched>?", (a, country, refresh_before)).fetchone()
    ]

    def worker(app_id):
        try:
            return app_id, fetch_iap(country, app_id)
        except Exception:
            return app_id, None

    with ThreadPoolExecutor(max_workers=cfg["fetch"]["workers"]) as pool:
        for app_id, items in pool.map(worker, todo):
            if items is not None:
                conn.execute("INSERT OR REPLACE INTO iap VALUES (?,?,?,?)",
                             (app_id, country, json.dumps(items, ensure_ascii=False), today))
    conn.commit()
    log(f"海外机会和各国名单初筛 {len(ids)} 个（其中美国榜上有 {len(set(ids) & us_ranked)} 个），"
        f"新查应用信息 {len(details)}/{len(new)}，抓内购 {len(todo)} 个")


def gp_fetch(cmd, country, arg="", stdin=()):
    proc = subprocess.run(
        ["node", str(GP_FETCH), cmd, country, arg],
        input="\n".join(stdin), capture_output=True, text=True, timeout=1800,
    )
    for line in proc.stderr.splitlines():
        log(f"gp_fetch: {line}")
    if proc.returncode:
        raise RuntimeError(f"gp_fetch {cmd} 退出码 {proc.returncode}")
    return json.loads(proc.stdout)


def run_fetch_gp(conn, cfg, today):
    """Google Play：各分类免费榜、畅销榜各前 200 名；同一分类两个榜都上了的应用才抓详情。

    详情里的上线日期不会变，太老的应用抓过一次就不再抓；新品每天都抓，用来记录累计安装数。
    """
    country = cfg["country"]
    charts = gp_fetch("charts", country, ",".join([OVERALL, *cfg["genres"]]))
    pool = set()
    for gid, lists in charts.items():
        for chart, apps in lists.items():
            conn.executemany(
                "INSERT OR REPLACE INTO ranks VALUES (?,?,?,?,?,?)",
                [(today, country, gid, chart, i + 1, a["app_id"]) for i, a in enumerate(apps)],
            )
        if gid != OVERALL:
            free = {a["app_id"] for a in lists.get("free", [])}
            pool |= {a["app_id"] for a in lists.get("grossing", []) if a["app_id"] in free}
        log(f"{cfg['genres'].get(gid, '全部应用')}: 免费 {len(lists.get('free', []))} / 畅销 {len(lists.get('grossing', []))}")
    conn.commit()

    cutoff = release_floor(cfg, today)
    todo = []
    for app_id in pool:
        row = conn.execute("SELECT release_date FROM apps WHERE app_id=?", (app_id,)).fetchone()
        if not row or not row["release_date"] or row["release_date"] >= cutoff:
            todo.append(app_id)
    log(f"查询应用详情 {len(todo)} 个（两个榜都上了的 {len(pool)} 个）")
    try:
        details = gp_fetch("details", country, stdin=todo)
    except Exception as exc:
        log(f"应用详情查询失败: {exc}")
        details = []
    for d in details:
        conn.execute(
            "INSERT OR REPLACE INTO apps VALUES (?,?,?,?,?,?,?,?,?,?)",
            (d["app_id"], d.get("name"), d.get("developer"), d.get("genre"), d.get("release_date"),
             d.get("url", "").split("&")[0], d.get("icon"), d.get("rating"), d.get("rating_count"), today),
        )
        conn.execute("INSERT OR REPLACE INTO iap VALUES (?,?,?,?)",
                     (d["app_id"], country, json.dumps([d.get("iap_range", "")]), today))
        if d.get("installs"):
            conn.execute("INSERT OR REPLACE INTO installs VALUES (?,?,?)", (today, d["app_id"], d["installs"]))
    conn.commit()


def gp_downloads(conn, app_id, today, age):
    """Google Play 公布了累计安装数：和最近 7 天里最早的一次记录相减得到日均新增；
    没有更早的记录（刚开始记录）或数字没变时，退回上线以来的日均。"""
    week_ago = (dt.date.fromisoformat(today) - dt.timedelta(days=7)).isoformat()
    rows = conn.execute(
        "SELECT date, installs FROM installs WHERE app_id=? AND date BETWEEN ? AND ? ORDER BY date",
        (app_id, week_ago, today),
    ).fetchall()
    if not rows or rows[-1]["date"] != today:
        return 0, "none", 0, 0
    cur = rows[-1]["installs"]
    first = rows[0]
    days = (dt.date.fromisoformat(today) - dt.date.fromisoformat(first["date"])).days
    if days and cur > first["installs"]:
        return (cur - first["installs"]) / days, "delta", days, cur
    return cur / max(age, 1), "avg", 0, cur


GP_RANGE_RE = re.compile(r"\$([\d.,]+)")


# ---------- 分析 ----------

def rank_on_or_before(conn, country, genre_id, chart, app_id, date):
    """返回 (名次, 是否不在榜)。没有快照时 (None, False)。

    不在榜时名次记为该快照的榜长 + 1。榜长不到 CHART_LIMIT 时仍按 CHART_LIMIT，
    这样以前只存了前 100 的快照，缺席还是 101；美国畅销榜存到 150 之后，缺席是 151。
    """
    snap = conn.execute(
        "SELECT MAX(date) AS d FROM ranks WHERE country=? AND genre_id=? AND chart=? AND date<=?",
        (country, genre_id, chart, date),
    ).fetchone()["d"]
    if not snap:
        return None, False
    depth = conn.execute(
        "SELECT MAX(rank) AS n FROM ranks WHERE date=? AND country=? AND genre_id=? AND chart=?",
        (snap, country, genre_id, chart),
    ).fetchone()["n"] or 0
    ceiling = max(CHART_LIMIT, depth)
    row = conn.execute(
        "SELECT rank FROM ranks WHERE date=? AND country=? AND genre_id=? AND chart=? AND app_id=?",
        (snap, country, genre_id, chart, app_id),
    ).fetchone()
    if row:
        return row["rank"], False
    return ceiling + 1, True


def fit_scale(conn, country, chart, genres, today):
    """拟合「分类名次 → 总榜等效名次」：log(总榜名次) = a[分类] + b·log(分类名次)。

    用最近 FIT_DAYS 天里同时出现在总榜和分类榜上的应用做样本，各分类共享斜率 b。
    没有样本的分类（体量太小，连第 1 名都进不了总榜前 100）按比最小的已知分类再小 1.5 倍处理。
    """
    since = (dt.date.fromisoformat(today) - dt.timedelta(days=FIT_DAYS)).isoformat()
    pairs = defaultdict(list)
    for r in conn.execute(
        "SELECT c.genre_id, c.rank AS k, o.rank AS p FROM ranks o JOIN ranks c "
        "ON c.date=o.date AND c.country=o.country AND c.chart=o.chart AND c.app_id=o.app_id "
        "WHERE o.genre_id=? AND c.genre_id!=? AND o.country=? AND o.chart=? AND o.date BETWEEN ? AND ?",
        (OVERALL, OVERALL, country, chart, since, today),
    ):
        if r["genre_id"] in genres:
            pairs[r["genre_id"]].append((math.log(r["k"]), math.log(r["p"])))

    num = den = 0.0
    for v in pairs.values():
        mx = sum(x for x, _ in v) / len(v)
        my = sum(y for _, y in v) / len(v)
        num += sum((x - mx) * (y - my) for x, y in v)
        den += sum((x - mx) ** 2 for x, _ in v)
    b = num / den if den else 1.2
    a = {g: sum(y - b * x for x, y in v) / len(v) for g, v in pairs.items()}
    fallback = (max(a.values()) if a else math.log(50)) + math.log(1.5)
    # 分类名次超过样本里的最大名次就是外推，误差可能差一个数量级
    max_k = {g: round(math.exp(max(x for x, _ in v))) for g, v in pairs.items()}
    return {"b": b, "a": a, "fitted": set(a), "fallback": fallback, "max_k": max_k,
            "samples": sum(len(v) for v in pairs.values())}


def in_range(scale, gid, rank):
    return rank <= scale["max_k"].get(gid, 0)


def borrow_missing(target, ref):
    """target 里没有样本的分类，用它在 ref 里的体量加上两个榜之间的典型差值来补。"""
    common = [g for g in target["fitted"] if g in ref["fitted"]]
    if not common:
        return
    diffs = sorted(target["a"][g] - ref["a"][g] for g in common)
    shift = diffs[len(diffs) // 2]
    for g in ref["fitted"]:
        target["a"].setdefault(g, ref["a"][g] + shift)


def equivalent_rank(scale, gid, rank):
    return math.exp(scale["a"].get(gid, scale["fallback"])) * rank ** scale["b"]


def save_overlaps(conn, mem, country, today):
    """记下同时出现在分类榜和总榜上的应用，供新方案以后按国家、按分类重拟合。"""
    rows = mem.execute(
        "SELECT c.chart AS chart, c.genre_id AS g, c.app_id AS a, c.rank AS k, o.rank AS p "
        "FROM ranks o JOIN ranks c ON c.date=o.date AND c.country=o.country AND c.chart=o.chart AND c.app_id=o.app_id "
        "WHERE o.genre_id=? AND c.genre_id!=? AND o.country=?",
        (OVERALL, OVERALL, country),
    ).fetchall()
    conn.executemany(
        "INSERT OR REPLACE INTO overlaps VALUES (?,?,?,?,?,?,?)",
        [(today, country, r["chart"], r["g"], r["a"], r["k"], r["p"]) for r in rows],
    )


def _fit_shared(groups):
    """groups: 分类 -> [(log 分类名次, log 总榜名次)]。各分类共用斜率。"""
    num = den = 0.0
    for v in groups.values():
        if not v:
            continue
        mx = sum(x for x, _ in v) / len(v)
        my = sum(y for _, y in v) / len(v)
        num += sum((x - mx) * (y - my) for x, y in v)
        den += sum((x - mx) ** 2 for x, _ in v)
    b = num / den if den else 1.2
    a = {g: sum(y - b * x for x, y in v) / len(v) for g, v in groups.items() if v}
    fallback = (max(a.values()) if a else math.log(50)) + math.log(1.5)
    return b, a, fallback


def _pred_shared(b, a, fallback, gid, k):
    return math.exp(a.get(gid, fallback)) * k ** b


def _fit_one(points):
    """一个分类自己的样本。名次拉开了才拟合斜率；否则只认见过的名次。过了最深名次不外推。"""
    if not points:
        return None
    ks = [k for k, *_ in points]
    max_k, min_k = max(ks), min(ks)
    xs = [(math.log(k), math.log(p)) for k, p, *_ in points]
    mx = sum(x for x, _ in xs) / len(xs)
    my = sum(y for _, y in xs) / len(xs)
    den = sum((x - mx) ** 2 for x, _ in xs)
    if len(points) >= 4 and max_k / min_k >= 2 and den > 1e-4:
        b = sum((x - mx) * (y - my) for x, y in xs) / den
        return {"kind": "slope", "a": my - b * mx, "b": b, "max_k": max_k}
    by = defaultdict(list)
    for k, p, *_ in points:
        by[k].append(math.log(p))
    return {"kind": "points", "at": {k: math.exp(sum(v) / len(v)) for k, v in by.items()}, "max_k": max_k}


def _pred_one(model, k):
    if model is None or k > model["max_k"]:
        return None
    if model["kind"] == "slope":
        return math.exp(model["a"]) * k ** model["b"]
    return model["at"].get(k)


def _median(xs):
    xs = sorted(xs)
    if not xs:
        return None
    mid = len(xs) // 2
    return xs[mid] if len(xs) % 2 else (xs[mid - 1] + xs[mid]) / 2


def _factor(pred, actual):
    if not pred or not actual or pred <= 0 or actual <= 0:
        return None
    return max(pred / actual, actual / pred)


def chart_pairs(conn, country, chart, genres, today):
    """最近 FIT_DAYS 天里，同时在分类榜和总榜上的 (分类名次, 总榜名次)。美国用 ranks，其他国家用 overlaps。"""
    since = (dt.date.fromisoformat(today) - dt.timedelta(days=FIT_DAYS)).isoformat()
    has = conn.execute(
        "SELECT 1 FROM ranks WHERE country=? AND chart=? AND date BETWEEN ? AND ? LIMIT 1",
        (country, chart, since, today),
    ).fetchone()
    if has:
        rows = conn.execute(
            "SELECT c.genre_id AS g, c.rank AS k, o.rank AS p, c.app_id AS a, c.date AS d "
            "FROM ranks o JOIN ranks c ON c.date=o.date AND c.country=o.country "
            "AND c.chart=o.chart AND c.app_id=o.app_id "
            "WHERE o.genre_id=? AND c.genre_id!=? AND o.country=? AND o.chart=? AND o.date BETWEEN ? AND ?",
            (OVERALL, OVERALL, country, chart, since, today),
        )
    else:
        rows = conn.execute(
            "SELECT genre_id AS g, cat_rank AS k, overall_rank AS p, app_id AS a, date AS d FROM overlaps "
            "WHERE country=? AND chart=? AND date BETWEEN ? AND ?",
            (country, chart, since, today),
        )
    pairs = defaultdict(list)
    for r in rows:
        if r["g"] in genres and r["k"] and r["p"]:
            pairs[r["g"]].append((r["k"], r["p"], r["a"], r["d"]))
    return pairs


def _loo_rank(pairs):
    """拿掉一个重叠样本再预测总榜名次。返回两边都估了的倍数、以及新方案不估时现方案的倍数。"""
    logs = {
        g: [(math.log(k), math.log(p), k, p) for k, p, *_ in v]
        for g, v in pairs.items() if v
    }
    both_a, both_b, only_a = [], [], []
    for g, pts in logs.items():
        for i, (_x, _y, k, p) in enumerate(pts):
            rest = pts[:i] + pts[i + 1:]
            groups = {
                gg: [(x, y) for x, y, *_ in (rest if gg == g else vv)]
                for gg, vv in logs.items()
            }
            groups = {gg: vv for gg, vv in groups.items() if vv}
            b, a, fb = _fit_shared(groups)
            fa = _factor(_pred_shared(b, a, fb, g, k), p)
            fb_pred = _pred_one(_fit_one([(t[2], t[3]) for t in rest]), k)
            fbv = _factor(fb_pred, p)
            if fa is None:
                continue
            if fbv is None:
                only_a.append(fa)
            else:
                both_a.append(fa)
                both_b.append(fbv)
    return both_a, both_b, only_a


def _fmt_x(x):
    return "—" if x is None else f"{x:.2f} 倍"


CALIB_NAMES = {
    "美国": "us", "英国": "gb", "德国": "de", "法国": "fr", "意大利": "it", "西班牙": "es",
    "荷兰": "nl", "波兰": "pl", "加拿大": "ca", "澳大利亚": "au", "日本": "jp", "韩国": "kr",
    "中国台湾": "tw", "台湾": "tw", "台灣": "tw", "印度尼西亚": "id", "印尼": "id",
    "菲律宾": "ph", "越南": "vn", "泰国": "th", "马来西亚": "my", "印度": "in",
    "土耳其": "tr", "沙特阿拉伯": "sa", "沙特": "sa", "巴西": "br", "墨西哥": "mx", "哥伦比亚": "co",
}


def load_calib_samples(folder):
    """读取本机的 AppMagic 导出。只收 iPhone、按国家拆开的日下载。"""
    folder = Path(folder)
    if not folder.exists():
        return []
    out = []
    for path in sorted(folder.glob("*.csv")):
        with path.open(newline="", encoding="utf-8-sig") as fh:
            rows = list(csv.DictReader(fh))
        if not rows or "downloads" not in rows[0] or "store" not in rows[0]:
            continue
        for r in rows:
            if r.get("store") != "iPhone App Store":
                continue
            code = CALIB_NAMES.get((r.get("country") or "").strip())
            aid = (r.get("store_application_id") or "").strip()
            if not aid.isdigit():
                ids = [p.strip() for p in aid.replace("，", ",").split(",") if p.strip().isdigit()]
                aid = ids[0] if len(ids) == 1 else ""
            if not code or not aid:
                continue
            try:
                dl = int(float(r.get("downloads") or 0))
            except ValueError:
                continue
            if dl <= 0 or not r.get("date"):
                continue
            out.append({"country": code, "app_id": aid, "date": r["date"], "downloads": dl, "name": r.get("application") or aid})
    return out


def _score_downloads(conn, cfg, genres, samples):
    """同一条美国下载曲线下，比两套等效名次谁更接近真实下载。"""
    home = cfg["country"]
    coef = cfg.get("global", {}).get("countries", {})
    by_date = defaultdict(list)
    for s in samples:
        by_date[s["date"]].append(s)
    lines = []
    for date, rows in sorted(by_date.items()):
        if not conn.execute(
            "SELECT 1 FROM ranks WHERE country=? AND date=? LIMIT 1", (home, date)
        ).fetchone():
            lines.append(f"下载样本 {date}：这一天没有美国榜，跳过")
            continue
        free_scale = fit_scale(conn, home, "free", genres, date)
        borrow_missing(free_scale, fit_scale(conn, home, "grossing", genres, date))
        curve, _info = download_model(conn, cfg, free_scale, date)
        us_pairs = chart_pairs(conn, home, "free", genres, date)
        home_both, home_only = [], []
        abroad_b, abroad_only = [], []
        for s in rows:
            c, aid, real = s["country"], s["app_id"], s["downloads"]
            if c == home:
                row = conn.execute(
                    "SELECT genre_id, rank FROM ranks WHERE date=? AND country=? AND chart='free' "
                    "AND app_id=? AND genre_id!=? ORDER BY rank LIMIT 1",
                    (date, home, aid, OVERALL),
                ).fetchone()
                if not row:
                    continue
                gid, k = row["genre_id"], row["rank"]
                trimmed = {
                    g: [t for t in v if not (t[2] == aid and t[3] == date)]
                    for g, v in us_pairs.items()
                }
                groups = {
                    g: [(math.log(t[0]), math.log(t[1])) for t in v]
                    for g, v in trimmed.items() if v
                }
                b, a, fb = _fit_shared(groups)
                fa = _factor(curve(_pred_shared(b, a, fb, gid, k)), real)
                eq_b = _pred_one(_fit_one(trimmed.get(gid) or []), k)
                fbv = _factor(curve(eq_b), real) if eq_b else None
                if fa is None:
                    continue
                if fbv is None:
                    home_only.append(fa)
                else:
                    home_both.append((fa, fbv))
            else:
                row = conn.execute(
                    "SELECT genre_id, free_rank, free_eq FROM granks WHERE date=? AND country=? AND app_id=?",
                    (date, c, aid),
                ).fetchone()
                if not row or not row["free_rank"] or not row["free_eq"]:
                    continue
                weight = coef.get(c)
                if not weight:
                    continue
                fa = _factor(curve(row["free_eq"]) * weight, real)
                if fa is None:
                    continue
                pairs = chart_pairs(conn, c, "free", genres, date)
                if not pairs:
                    abroad_only.append(fa)
                    continue
                trimmed = {
                    g: [t for t in v if not (t[2] == aid and t[3] == date)]
                    for g, v in pairs.items()
                }
                eq_b = _pred_one(_fit_one(trimmed.get(row["genre_id"]) or []), row["free_rank"])
                fbv = _factor(curve(eq_b) * weight, real) if eq_b else None
                if fbv is None:
                    abroad_only.append(fa)
                else:
                    abroad_b.append((fa, fbv))
        if home_both or home_only:
            med_a = _median([a for a, _b in home_both])
            med_b = _median([b for _a, b in home_both])
            closer = "新方案更接近" if med_b is not None and med_a is not None and med_b < med_a else (
                "现方案更接近" if med_a is not None and med_b is not None and med_a < med_b else "两边接近"
            )
            lines.append(
                f"下载样本 {date} 美国 两边都估了 {len(home_both)} 个，现方案 {_fmt_x(med_a)} / 新方案 {_fmt_x(med_b)}，{closer}"
            )
            if home_only:
                lines.append(f"下载样本 {date} 美国 新方案不估 {len(home_only)} 个，这些现方案 {_fmt_x(_median(home_only))}")
        if abroad_b:
            lines.append(
                f"下载样本 {date} 其他国家 两边都估了 {len(abroad_b)} 个，现方案 {_fmt_x(_median([a for a, _ in abroad_b]))} / 新方案 {_fmt_x(_median([b for _, b in abroad_b]))}"
            )
        if abroad_only:
            lines.append(
                f"下载样本 {date} 其他国家 新方案不估 {len(abroad_only)} 个（没有该国的分类总榜对照），现方案 {_fmt_x(_median(abroad_only))}"
            )
    return lines


def log_model_compare(conn, cfg, today, calib_dir=None):
    """新方案只在日志里和现方案比，不写入页面数据。

    现方案：各分类共用一条斜率，没有样本的分类往后推，名次再深也外推。
    新方案：每个国家、每个分类单独拟合；名次没拉开就只认见过的名次；过了见过的最深名次不估。
    """
    genres = cfg["genres"]
    home = cfg["country"]
    conn.execute(
        """CREATE TABLE IF NOT EXISTS overlaps (
            date TEXT, country TEXT, chart TEXT, genre_id TEXT, app_id TEXT,
            cat_rank INTEGER, overall_rank INTEGER,
            PRIMARY KEY (date, country, chart, genre_id, app_id)
        )"""
    )
    log(f"模型对比 {today}（新方案不进页面）")
    for chart, label in (("free", "免费榜"), ("grossing", "畅销榜")):
        pairs = chart_pairs(conn, home, chart, genres, today)
        slope = points = 0
        for v in pairs.values():
            model = _fit_one(v)
            if model and model["kind"] == "slope":
                slope += 1
            elif model:
                points += 1
        both_a, both_b, only_a = _loo_rank(pairs)
        med_a, med_b = _median(both_a), _median(both_b)
        closer = ""
        if med_a is not None and med_b is not None:
            closer = "，新方案更接近" if med_b < med_a - 0.02 else ("，现方案更接近" if med_a < med_b - 0.02 else "，两边接近")
        log(
            f"  {label}名次 两边都估了 {len(both_a)} 个，现方案 {_fmt_x(med_a)} / 新方案 {_fmt_x(med_b)}{closer}"
            f"；能画出自己斜率的分类 {slope} 个，只认见过名次的 {points} 个"
        )
        if only_a:
            log(f"  {label}重叠样本里新方案不估 {len(only_a)} 个，这些现方案 {_fmt_x(_median(only_a))}")
    scale = fit_scale(conn, home, "free", genres, today)
    beyond = total = 0
    for r in conn.execute(
        "SELECT genre_id, rank FROM ranks WHERE date=? AND country=? AND chart='free' AND genre_id!=?",
        (today, home, OVERALL),
    ):
        if r["genre_id"] not in genres:
            continue
        total += 1
        if r["rank"] > scale["max_k"].get(r["genre_id"], 0):
            beyond += 1
    log(f"  美国免费榜当天 {total} 个名次里，{beyond} 个过了该分类见过的最深名次：现方案仍给下载，新方案不估")
    abroad = []
    for c in cfg.get("global", {}).get("countries", {}):
        pairs = chart_pairs(conn, c, "free", genres, today)
        if sum(len(v) for v in pairs.values()) < 8:
            continue
        both_a, both_b, _only = _loo_rank(pairs)
        if len(both_a) >= 5:
            abroad.append((_median(both_a), _median(both_b)))
    if abroad:
        log(
            f"  其他 {len(abroad)} 国免费榜（有对照样本的）现方案 {_fmt_x(_median([a for a, _ in abroad]))} / 新方案 {_fmt_x(_median([b for _, b in abroad]))}"
        )
    else:
        log("  其他国家还没有分类和总榜的对照样本，这次不比")
    folder = Path(calib_dir) if calib_dir else DATA_DIR / "calib"
    samples = load_calib_samples(folder)
    if not samples:
        log("  下载样本还没放进 扫描机会/数据/calib，这次只比了榜单名次")
        return
    for line in _score_downloads(conn, cfg, genres, samples):
        log("  " + line)


def download_model(conn, cfg, free_scale, today):
    """用七麦等平台的真实日下载样本，把总榜等效名次换算成日下载：日下载 = C · 名次^(-c)。

    样本少于 2 个时，斜率 c 用配置里的 download_exponent。
    """
    cal = cfg.get("calibration", {})
    c = cal.get("download_exponent", 0.6)
    pts = []
    for an in cal.get("anchors", []):
        row = conn.execute(
            "SELECT genre_id, rank FROM ranks WHERE app_id=? AND chart='free' AND genre_id!=? "
            "ORDER BY ABS(julianday(date) - julianday(?)), rank LIMIT 1",
            (str(an["app_id"]), OVERALL, an.get("date", today)),
        ).fetchone()
        if row and an.get("daily_downloads"):
            p = equivalent_rank(free_scale, row["genre_id"], row["rank"])
            pts.append((math.log(p), math.log(an["daily_downloads"])))
    if len(pts) >= 2:
        mx = sum(x for x, _ in pts) / len(pts)
        my = sum(y for _, y in pts) / len(pts)
        den = sum((x - mx) ** 2 for x, _ in pts)
        if den > 0.5:
            c = min(max(-sum((x - mx) * (y - my) for x, y in pts) / den, 0.3), 1.5)
    log_c = sum(y + c * x for x, y in pts) / len(pts) if pts else math.log(8000) + c * math.log(100)
    return (lambda p: math.exp(log_c) * p ** -c), {"anchors": len(pts), "exponent": round(c, 2)}


def efficiency(conn, country, today):
    """变现效率：免费榜名次 ÷ 畅销榜名次，只和同一分类里同时上了两个榜的应用比。

    同分类内比较不需要换算成总榜名次，不受总榜只有前 100 的限制。
    返回 {(分类, 应用): (比值, 本分类排第几, 本分类共几个)} 和实际用到的天数。
    """
    dates = [r["d"] for r in conn.execute(
        "SELECT DISTINCT date AS d FROM ranks WHERE country=? AND date<=? ORDER BY date DESC LIMIT ?",
        (country, today, EFF_DAYS),
    )]
    win = dates if len(dates) >= EFF_DAYS else dates[:1]
    logs = defaultdict(list)
    for r in conn.execute(
        "SELECT f.genre_id AS g, f.app_id AS a, f.rank AS fr, s.rank AS gr FROM ranks f JOIN ranks s "
        "ON s.date=f.date AND s.country=f.country AND s.genre_id=f.genre_id AND s.app_id=f.app_id AND s.chart='grossing' "
        f"WHERE f.chart='free' AND f.country=? AND f.genre_id!=? AND f.date IN ({','.join('?' * len(win))})",
        (country, OVERALL, *win),
    ):
        logs[(r["g"], r["a"])].append(math.log(r["fr"]) - math.log(r["gr"]))
    by_genre = defaultdict(dict)
    for (g, a), v in logs.items():
        by_genre[g][a] = math.exp(sum(v) / len(v))
    out = {}
    for g, m in by_genre.items():
        for i, a in enumerate(sorted(m, key=m.get, reverse=True), 1):
            out[(g, a)] = (m[a], i, len(m))
    return out, len(win)


def global_efficiency(eff, us_dl, abroad):
    """全球变现效率：每个国家各算一次「免费榜名次 ÷ 畅销榜名次」，按这个国家的估算日下载加权取平均（对数）。
    在某国有下载却没进畅销榜，按畅销第 CHART_LIMIT+1 名算，下载越多拉低越多。
    同分类的比较对象和美国版一样；上线超过 [filter] 期限的老应用没有各国数据，只用美国的值。
    返回 {(分类, 应用): (比值, 本分类排第几, 本分类共几个)}。"""
    by_genre = defaultdict(dict)
    for (g, a), (ratio, _, _) in eff.items():
        w = us_dl.get((g, a), 1)
        s, n = math.log(ratio) * w, w
        for x in abroad.get(a, []):
            if x["f"] and x["dl"] > 0:
                s += math.log(x["f"] / (x["g"] or CHART_LIMIT + 1)) * x["dl"]
                n += x["dl"]
        by_genre[g][a] = math.exp(s / n)
    out = {}
    for g, m in by_genre.items():
        for i, a in enumerate(sorted(m, key=m.get, reverse=True), 1):
            out[(g, a)] = (m[a], i, len(m))
    return out


def has_han(text):
    return any("\u4e00" <= c <= "\u9fff" for c in text)


# 常见繁体字转简体，台湾、香港的应用名和简体关键词才对得上。只收应用名里常见的字，不追求完整
T2S = str.maketrans(dict(p for p in """
說说 學学 導导 書书 讀读 聽听 語语 話话 機机 號号 視视 頻频 電电 腦脑 網网 線线 寫写 畫画 圖图 處处 錄录 計计 劃划
這这 來来 會会 對对 開开 關关 門门 問问 間间 時时 東东 車车 歷历 歲岁 戲戏 劇剧 樂乐 動动 運运 遊游 戶户 錢钱 銀银
貨货 買买 賣卖 價价 費费 帳账 賬账 財财 務务 業业 員员 選选 擇择 單单 雙双 鐘钟 錶表 燈灯 熱热 氣气 溫温 濕湿 風风
雲云 陰阴 陽阳 層层 樓楼 鳥鸟 魚鱼 貓猫 寵宠 飼饲 養养 醫医 藥药 療疗 護护 體体 齡龄 嬰婴 兒儿 媽妈 親亲 愛爱 戀恋
約约 識识 認认 證证 據据 檢检 驗验 測测 試试 題题 練练 習习 課课 師师 傳传 統统 經经 濟济 聞闻 報报 紙纸 雜杂 誌志
遙遥 遠远 達达 邊边 過过 還还 進进 鄰邻 區区 國国 際际 華华 圓圆 團团 隊队 議议 論论 談谈 講讲 訊讯 調调 復复 複复
製制 蘭兰 島岛 灣湾 臺台 颱台 擊击 戰战 鬥斗 獸兽 龍龙 鳳凤 靈灵 夢梦 幫帮 協协 辦办 簡简 歡欢 稱称 碼码 鍵键 盤盘
標标 籤签 簽签 種种 類类 產产 貼贴 寶宝 貝贝 記记 憶忆 備备 發发 現现 實实 響响 聲声 筆笔 鐵铁 軌轨 場场 飛飞 輛辆
駕驾 駛驶 輪轮 違违 罰罚 稅税 貸贷 幣币 漲涨 預预 勢势 羅罗 數数 庫库 譯译 詞词 彙汇 訓训 長长 壽寿 減减 飲饮 譜谱
廚厨 麵面 飯饭 廳厅 館馆 購购 優优 紅红 綠绿 藍蓝 黃黄 顏颜 濾滤 鏡镜 頭头 攝摄 輯辑 編编 範范 牆墙 換换 臉脸 髮发
妝妆 膚肤 簾帘 裝装 設设 傢家 廣广 獎奖 勵励 積积 點点 鬧闹 鈴铃 傾倾 訴诉 獄狱 隱隐 盜盗 詐诈 騙骗 監监 舊旧 營营
銷销 職职 頁页 檔档 掃扫 輸输 瀏浏 覽览 讓让 禮礼 節节 慶庆 誕诞 聖圣 禱祷 齋斋 廟庙 籃篮 賽赛 審审 績绩 錦锦 釣钓
獵猎 鄉乡 農农 莊庄 園园 衛卫 潔洁 淨净 環环 燒烧 災灾 極极 衝冲 曬晒 後后 裡里 裏里 麼么 們们 個个 為为 與与 從从
無无 當当 應应 該该 給给 嗎吗 樣样 幾几 萬万 億亿 兩两 專专 請请 謝谢 讚赞 評评 賺赚 戲戏 臺台 導导 測测 鋼钢 琴琴
""".split()))


def norm_text(text):
    # Google Play 的名称常用不换行空格（\xa0），统一成普通空格再匹配；繁体转成简体
    return re.sub(r"\s+", " ", text or "").lower().translate(T2S)


_ASCII_TOKEN_CACHE = {}
SUFFIX_BLOCK = {"rental", "poster", "outfit", "saver", "ebook", "ledger", "music"}


def keyword_in(raw, key, text, original=None):
    """中文和韩文等仍按包含匹配。英文要落在词的开头，避免 Parental 命中 rental、procrastination 命中 ocr。

    配置里带空格的短词（如「 ott」「 tax」）先去掉空格，再按整词比。
    短词必须整词出现；NextVPN 这种大小写交界也算整词。长词允许接后缀，translator 能对上 translat。
    带空格的词组要求词组从词首开始，TeleCar plays 不能命中 car play。
    """
    if not key or not text:
        return False
    if has_han(raw) or not key.isascii():
        return key in text
    key = key.strip()
    if not key:
        return False
    if _ascii_boundary_hit(key, text):
        return True
    # 名称里的 NextVPN、CarPlay 再按大小写拆开比一次
    if original and " " not in key and "." not in key:
        short = sum(ch.isalnum() for ch in key) <= 3
        for tok in ascii_tokens(original):
            if tok == key or (not short and tok.startswith(key)):
                return True
            # Spearfishing、Earthquake 这种复合词，长词允许落在结尾；rental、poster 仍禁止，避免 Parental、Imposter
            if (
                not short
                and len(key) >= 5
                and key not in SUFFIX_BLOCK
                and tok.endswith(key)
                and tok != key
            ):
                return True
        # DudeFishinG 会被拆成 Fishin + G，复合词要回到未拆开的那一段再看结尾
        if not short and len(key) >= 5 and key not in SUFFIX_BLOCK:
            for part in re.findall(r"[A-Za-z0-9]+", original):
                low = part.lower()
                if low.endswith(key) and low != key:
                    return True
    return False


def _ascii_alnum(ch):
    return ch.isascii() and ch.isalnum()


def _ascii_boundary_hit(key, text):
    short = " " not in key and sum(ch.isalnum() for ch in key) <= 3
    start = 0
    while True:
        i = text.find(key, start)
        if i < 0:
            return False
        before = i == 0 or not _ascii_alnum(text[i - 1])
        after_i = i + len(key)
        after = after_i >= len(text) or not _ascii_alnum(text[after_i])
        if before and (after or not short):
            return True
        start = i + 1


def ascii_tokens(text):
    cached = _ASCII_TOKEN_CACHE.get(text)
    if cached is not None:
        return cached
    parts = re.findall(r"[A-Za-z0-9]+", text or "")
    out = []
    for part in parts:
        # 保留 MP3、2FA、V360 这种字母数字整段，同时拆开 NextVPN、CarPlay
        bits = re.findall(r"[A-Z]+(?=[A-Z][a-z])|[A-Z]?[a-z]+\d*|\d+[A-Za-z]+|[A-Z]+\d*|\d+", part)
        out.extend(b.lower() for b in (bits or [part]))
    result = tuple(out)
    if len(_ASCII_TOKEN_CACHE) > 8000:
        _ASCII_TOKEN_CACHE.clear()
    _ASCII_TOKEN_CACHE[text] = result
    return result


# 车机画面相关：名称或副标题写明这些，就按车机产品看，不让简介里的顺带功能抢走
CAR_DISPLAY_RE = re.compile(
    r"\bcarplay\b|\bcar play\b|\bcar\.play\b|\bcar screen\b|\bcar video\b|\bcar browser\b|"
    r"\bcar tv\b|\bcarscreen\b|\bandroid auto\b|\bin the car\b|车机|车载|车内"
)
TV_DISPLAY_RE = re.compile(r"\btv\b|television|电视|chromecast|smart view|\broku\b")
TV_MIRROR_KEYS = {"screen mirror", "屏幕镜像"}
CAR_THEME = "车机投屏 / CarPlay 美化"
CAR_STEALERS = {"投屏到电视", "导航 / 地图 / 交通"}
BRAIN_THEME = "大脑训练 / 益智"
LIVE_THEME = "直播 / 语音派对"
# 卧底推理是多人社交游戏。只看名称、副标题和开头简介，避免正文里的 impostor syndrome 误伤脑力测试。
PARTY_GAME_RE = re.compile(r"\bimposters?\b|\bimpostors?\b|\bsocial deduction\b|谁是卧底")
LIVE_VOICE_RE = re.compile(r"语音|直播|voice|live stream|livestream|chat room|语音房|派对房")


def theme_context_text(info, name):
    info = info or {}
    return norm_text(" ".join([
        name or "",
        info.get("subtitle") or "",
        info.get("intro") or "",
        " ".join(info.get("features") or []),
        info.get("body") or "",
    ]))


def car_display_primary(info, name, intro=True):
    """名称或副标题已经说明这是车机应用。intro=True 时，开头简介里的车机说法也算。功能点里顺带写到 CarPlay 不算。"""
    info = info or {}
    parts = [name or "", info.get("subtitle") or ""]
    if intro:
        parts.append(info.get("intro") or "")
    return bool(CAR_DISPLAY_RE.search(norm_text(" ".join(parts))))


def party_game(info, name):
    """名称、副标题或开头简介已经说明这是派对推理游戏。正文里的 impostor syndrome 不算。"""
    info = info or {}
    text = norm_text(" ".join([
        name or "",
        info.get("subtitle") or "",
        info.get("intro") or "",
    ]))
    return bool(PARTY_GAME_RE.search(text))


def live_voice(info, name):
    info = info or {}
    text = norm_text(" ".join([
        name or "",
        info.get("subtitle") or "",
        info.get("intro") or "",
        " ".join(info.get("features") or []),
    ]))
    return bool(LIVE_VOICE_RE.search(text))


def theme_name_hit(cfg, theme_name, name):
    return theme_name_hit_len(cfg, theme_name, name) > 0


def theme_name_hit_len(cfg, theme_name, name):
    """名称里命中的最长关键词长度。同分时，更具体的名称词优先于配置顺序。"""
    name_n = norm_text(name)
    best = 0
    for theme in cfg.get("themes", []):
        if theme.get("name") != theme_name:
            continue
        words = list(theme.get("keywords", [])) + list(theme.get("name_keywords", []))
        for w in words:
            key = norm_text(w).strip()
            if key and keyword_in(w, key, name_n, name):
                best = max(best, len(key))
        return best
    return 0


def assign_theme(cfg, app_id, info, name):
    """按功能归类。config.toml [theme_assign] 里指定了就用它。

    否则给每个类打分，分高的胜出；同分保留 [[themes]] 里更靠前的类。低于 2 分不归类。
    名称里的词算 5 分，商店副标题、开头简介和功能点里的词各算 2 分。
    描述后文里的词单独不算，凑满两个不同的词才再加 1 分，避免顺带提到的功能把产品划走。
    标了 anchor = "intro" 的类（现在是「AI 聊天助手」）必须在名称或开头那句里命中，功能点里写到不算。
    英文词只对名称和英文原文，中文词只对名称和中文简介。
    name_keywords 是太宽泛的词（friends、music 这类），只认名称和副标题，简介里写到不算。
    名称、副标题或开头简介已经写明车机时，电视投屏和导航不能只靠功能点把它抢走。
    """
    assigned = cfg.get("theme_assign", {})
    if app_id in assigned:
        return assigned[app_id]
    best = None
    for score, theme in theme_scores(cfg, info, name):
        if score < 2:
            continue
        if best is None or score > best[0]:
            best = (score, theme)
    # 名称写的是驾考路线时，不要被简介里的路线导航带走
    if (
        best
        and best[1] == "导航 / 地图 / 交通"
        and not theme_name_hit(cfg, best[1], name)
        and keyword_in("driving test", "driving test", norm_text(name), name)
    ):
        return "学习备考"
    if best and best[1] in CAR_STEALERS and not theme_name_hit(cfg, best[1], name):
        car_score = next((score for score, theme in theme_scores(cfg, info, name) if theme == CAR_THEME), 0)
        # 名称或副标题写明车机时直接归车机；只在简介里提到 CarPlay 时，车机自己也要站得住
        if car_display_primary(info, name, intro=False) or (
            car_display_primary(info, name) and car_score >= 4 and car_score + 2 >= best[0]
        ):
            return CAR_THEME
    # 派对推理游戏即使名称带 Word Game，也不归大脑训练；没有语音或直播时，也不要因「派对」掉进语音房
    if best and party_game(info, name):
        if best[1] == BRAIN_THEME:
            return ""
        if best[1] == LIVE_THEME and not live_voice(info, name):
            return ""
    return best[1] if best else ""


def theme_scores(cfg, info, name):
    """每个类的得分 [(分, 类名)]，按 [[themes]] 的顺序；anchor 没命中的类不列出。"""
    info = info or {}
    name_n = norm_text(name)
    body = info.get("body") or ""
    en_intro, en_features = extract_info(body, name) if body else ("", [])
    en_intro_n = norm_text(en_intro)
    en_feat_n = norm_text(" ".join(en_features))
    en_body = norm_text(body)
    zh_intro = info.get("intro") or ""
    zh_feat = " ".join(info.get("features") or [])
    zh_intro_n = norm_text(zh_intro)
    zh_feat_n = norm_text(zh_feat)
    subtitle = info.get("subtitle") or ""
    sub_n = norm_text(subtitle)
    en_feat = " ".join(en_features)
    context = theme_context_text(info, name)
    # 车机上的屏幕镜像不是投到电视；正文里同时写了电视才仍按电视投屏算
    skip_tv_mirror = bool(CAR_DISPLAY_RE.search(context)) and not TV_DISPLAY_RE.search(context)
    # 名称或简介已经是车机时，功能点里的 CarPlay 才算。收音机、地图顺带写一句车内使用，不算车机。
    car_primary = car_display_primary(info, name) or theme_name_hit(cfg, CAR_THEME, name)
    scores = []
    for theme in cfg.get("themes", []):
        name_hits = open_hits = body_hits = 0
        anchored = False
        seen = set()
        words = [(w, False) for w in theme.get("keywords", [])] + [(w, True) for w in theme.get("name_keywords", [])]
        for raw, name_only in words:
            key = norm_text(raw)
            if not key or key in seen:
                continue
            seen.add(key)
            if skip_tv_mirror and theme.get("name") == "投屏到电视" and key in TV_MIRROR_KEYS:
                continue
            if name_only:
                if keyword_in(raw, key, name_n, name):
                    name_hits += 1
                    anchored = True
                elif keyword_in(raw, key, sub_n, subtitle):
                    open_hits += 1
                    anchored = True
            elif keyword_in(raw, key, sub_n, subtitle) and not keyword_in(raw, key, name_n, name):
                open_hits += 1
                anchored = True
            elif has_han(raw):
                if keyword_in(raw, key, name_n, name):
                    name_hits += 1
                    anchored = True
                elif keyword_in(raw, key, zh_intro_n, zh_intro):
                    open_hits += 1
                    anchored = True
                elif keyword_in(raw, key, zh_feat_n, zh_feat) and not (theme.get("name") == CAR_THEME and not car_primary):
                    open_hits += 1
            elif keyword_in(raw, key, name_n, name):
                name_hits += 1
                anchored = True
            elif keyword_in(raw, key, en_intro_n, en_intro):
                open_hits += 1
                anchored = True
            elif keyword_in(raw, key, en_feat_n, en_feat) and not (theme.get("name") == CAR_THEME and not car_primary):
                open_hits += 1
            elif keyword_in(raw, key, en_body, body) and not (theme.get("name") == CAR_THEME and not car_primary):
                body_hits += 1
        if theme.get("anchor") == "intro" and not anchored:
            continue
        scores.append((name_hits * 5 + open_hits * 2 + (1 if body_hits >= 2 else 0), theme["name"]))
    return scores


def load_info(conn, summaries, app_id, country):
    """中文简介优先用人工写的 summaries.json，原文描述始终从数据库取，给归类打分。"""
    row = conn.execute(
        "SELECT src, intro, features, body FROM info WHERE app_id=? AND country=?", (app_id, country)
    ).fetchone()
    body = row["body"] or "" if row else ""
    sub = conn.execute("SELECT text FROM subtitle WHERE app_id=?", (app_id,)).fetchone()
    sub = sub[0] if sub else ""
    manual = summaries.get(app_id)
    if manual:
        return {**manual, "body": body, "subtitle": sub}
    if not row:
        return {"subtitle": sub} if sub else {}
    return {
        "intro": row["intro"],
        "features": json.loads(row["features"] or "[]"),
        "auto": True,
        "pending": row["src"] == UNTRANSLATED,
        "body": body,
        "subtitle": sub,
    }


def theme_direction(cfg, theme, genre_id):
    """大方向：主题自带的 group 优先，没归进主题的按商店分类兜底。"""
    for t in cfg.get("themes", []):
        if t["name"] == theme and t.get("group"):
            return t["group"]
    return cfg.get("theme_direction", {}).get(str(genre_id), "其他")


def pick_top(results, cfg):
    """每日跟进 Top N：本分类变现效率靠前、畅销榜在上升或新进榜、高价，每个分类最多一个。
    符合条件的不够时按得分补齐，并标记 strict=False。"""
    t = cfg.get("top", {})
    n, eff_top, min_price = t.get("n", 3), t.get("eff_top", 0.3), t.get("min_max_price", 49.99)

    def strict(r):
        tr = r["trend"]
        return (r["eff_pos"] <= max(1, math.ceil(r["eff_n"] * eff_top))
                and r["max_price"] >= min_price
                and tr is not None and (tr["new"] or tr["delta"] > 0))

    picked, genres = [], set()
    for want in (True, False):
        for r in results:
            if len(picked) >= n:
                break
            if r["genre_id"] in genres or (want and not strict(r)) or any(p["app_id"] == r["app_id"] for p in picked):
                continue
            picked.append({"app_id": r["app_id"], "strict": want})
            genres.add(r["genre_id"])
    return picked, {"n": n, "eff_top": eff_top, "min_max_price": min_price}


def analyze(conn, cfg, today):
    country = cfg["country"]
    f = cfg["filter"]
    floor = release_floor(cfg, today)
    span = max(age_span(cfg, today), 1)
    # 常上榜只用于 iOS。GP 保持原来的规则：今天不在两个榜上就不留。
    sticky = STORE == "ios"
    fresh_days = int(f.get("fresh_repeat_days") or 180) if sticky else -1
    repeat_min = int(f.get("fresh_repeat_min") or 3) if sticky else 10**9
    genres = cfg["genres"]
    excluded = set(f.get("exclude_developers", []))
    today_d = dt.date.fromisoformat(today)
    week_ago = (today_d - dt.timedelta(days=7)).isoformat()
    two_weeks_ago = (today_d - dt.timedelta(days=14)).isoformat()
    since = (today_d - dt.timedelta(days=HISTORY_DAYS)).isoformat()

    summaries = json.loads(SUMMARIES.read_text("utf-8")) if SUMMARIES.exists() else {}
    free_scale = fit_scale(conn, country, "free", genres, today)
    gross_scale = fit_scale(conn, country, "grossing", genres, today)
    borrow_missing(gross_scale, free_scale)
    borrow_missing(free_scale, gross_scale)
    if STORE == "gp":
        est_downloads, dl_info = None, {"anchors": 0, "exponent": None}
    else:
        est_downloads, dl_info = download_model(conn, cfg, free_scale, today)
    eff, eff_days = efficiency(conn, country, today)
    coef = cfg.get("global", {}).get("countries", {}) if STORE == "ios" else {}
    g_min = cfg.get("global", {}).get("min_country_downloads", 300)
    abroad = abroad_stats(conn, cfg, today, est_downloads) if coef else {}
    eff_us = eff
    if coef:
        us_dl = {
            (r["genre_id"], r["app_id"]): est_downloads(equivalent_rank(free_scale, r["genre_id"], r["rank"]))
            for r in conn.execute(
                "SELECT genre_id, app_id, rank FROM ranks WHERE date=? AND country=? AND chart='free' AND genre_id!=?",
                (today, country, OVERALL),
            )
        }
        eff = global_efficiency(eff_us, us_dl, abroad)
    # 近 7 天里每个分类最早的一份畅销榜快照，攒不满 7 天时用最早的那天
    trend_start = {
        r["genre_id"]: r["d"] for r in conn.execute(
            "SELECT genre_id, MIN(date) AS d FROM ranks WHERE country=? AND chart='grossing' AND date>=? AND date<? GROUP BY genre_id",
            (country, week_ago, today),
        )
    }
    model = {
        "free_samples": free_scale["samples"],
        "grossing_samples": gross_scale["samples"],
        "fitted_free": sorted(free_scale["fitted"]),
        "fitted_grossing": sorted(gross_scale["fitted"]),
        # 分类体量：本分类畅销第 1 名大约排畅销总榜第几；没有的分类连第 1 名都进不了总榜前 100
        "genre_head": {g: max(1, round(math.exp(gross_scale["a"][g]))) for g in gross_scale["fitted"]},
        **dl_info,
        "eff_days": eff_days,
    }

    # 近 30 天每个分类、每个榜出现过的日期和名次。半年内的新品如果两个榜都反复上过，
    # 今天掉出一个榜也先留着，避免名次在榜单边缘波动时从名单里消失。
    pres = {}
    for r in conn.execute(
        "SELECT genre_id, app_id, chart, date, rank FROM ranks WHERE country=? AND date>=? AND genre_id!=?",
        (country, since, OVERALL),
    ):
        if r["genre_id"] not in genres or r["chart"] not in ("free", "grossing"):
            continue
        pres.setdefault((r["genre_id"], r["app_id"]), {"free": {}, "grossing": {}})[r["chart"]][r["date"]] = r["rank"]

    best = {}
    for r in conn.execute(
        "SELECT genre_id, rank, app_id FROM ranks WHERE date=? AND country=? AND chart='grossing'",
        (today, country),
    ):
        if r["genre_id"] not in genres:
            continue
        if r["app_id"] not in best or r["rank"] < best[r["app_id"]][1]:
            best[r["app_id"]] = (r["genre_id"], r["rank"])

    # (app_id, genre, 畅销名次, 免费名次, 是否沿用旧名次, 免费天数, 畅销天数, 免费日期, 畅销日期)
    jobs = []
    for app_id, (gid, g_rank) in best.items():
        slot = pres.get((gid, app_id), {"free": {}, "grossing": {}})
        free_today = slot["free"].get(today)
        if free_today is not None:
            jobs.append((app_id, gid, g_rank, free_today, False, len(slot["free"]), len(slot["grossing"]), today, today))
            continue
        if len(slot["free"]) >= repeat_min and len(slot["grossing"]) >= repeat_min:
            f_date = max(slot["free"])
            jobs.append((app_id, gid, g_rank, slot["free"][f_date], True, len(slot["free"]), len(slot["grossing"]), f_date, today))
    seen = {job[0] for job in jobs}
    extra = {}
    for (gid, app_id), slot in pres.items():
        if app_id in seen or len(slot["free"]) < repeat_min or len(slot["grossing"]) < repeat_min:
            continue
        g_date, f_date = max(slot["grossing"]), max(slot["free"])
        # 今天两个榜都没有的，不沿用更早的名次
        if g_date != today and f_date != today:
            continue
        g_rank = slot["grossing"][g_date]
        prev = extra.get(app_id)
        if prev is None or g_rank < prev[2]:
            extra[app_id] = (app_id, gid, g_rank, slot["free"][f_date], True, len(slot["free"]), len(slot["grossing"]), f_date, g_date)
    jobs.extend(extra.values())

    # 总榜前 200 先收：免费榜和畅销榜都能对上名次的进名单。
    # 分类榜已经收过的不再重复。分类榜两个名次都有、但没进总榜的，留在上面的 jobs 里，就是查漏补缺。
    direct_free = set()
    gross_from_overall = set()
    if STORE == "ios":
        overall_free = {
            r["app_id"]: r["rank"] for r in conn.execute(
                "SELECT app_id, rank FROM ranks WHERE date=? AND country=? AND chart='free' AND genre_id=?",
                (today, country, OVERALL),
            )
        }
        overall_gross = {
            r["app_id"]: r["rank"] for r in conn.execute(
                "SELECT app_id, rank FROM ranks WHERE date=? AND country=? AND chart='grossing' AND genre_id=?",
                (today, country, OVERALL),
            )
        }
        cat_free, cat_gross = {}, {}
        for (gid, app_id), slot in pres.items():
            if today in slot["free"] and (app_id not in cat_free or slot["free"][today] < cat_free[app_id][1]):
                cat_free[app_id] = (gid, slot["free"][today])
            if today in slot["grossing"] and (app_id not in cat_gross or slot["grossing"][today] < cat_gross[app_id][1]):
                cat_gross[app_id] = (gid, slot["grossing"][today])
        seen = {job[0] for job in jobs}
        for app_id in set(overall_free) | set(overall_gross):
            if app_id in seen:
                continue
            cat_f, cat_g = cat_free.get(app_id), cat_gross.get(app_id)
            if cat_f and cat_g:
                continue
            free_rank = cat_f[1] if cat_f else overall_free.get(app_id)
            g_rank = cat_g[1] if cat_g else overall_gross.get(app_id)
            if free_rank is None or g_rank is None:
                continue
            gid = (cat_g or cat_f)[0] if (cat_g or cat_f) else ""
            if not cat_f:
                direct_free.add(app_id)
            if not cat_g:
                gross_from_overall.add(app_id)
            jobs.append((app_id, gid, g_rank, free_rank, False, 0, 0, today, today))

    results = []
    for app_id, gid, g_rank, free_rank, held, free_days, gross_days, free_date, gross_date in jobs:
        app = conn.execute("SELECT * FROM apps WHERE app_id=?", (app_id,)).fetchone()
        if not app or not app["release_date"] or app["release_date"] < floor or developer_blocked(app["developer"], excluded):
            continue
        if gid not in genres:
            gid = EN_TO_GENRE.get(app["genre"] or "")
        if not gid or gid not in genres:
            continue
        age = (today_d - dt.date.fromisoformat(app["release_date"])).days
        # 沿用旧名次只留给上架半年内、两个榜都反复出现过的新品
        if held and age > fresh_days:
            continue
        # 免费名次来自总榜时，它本身就是总榜名次，不能再按分类名次换算一次
        eq_free = float(free_rank) if app_id in direct_free else equivalent_rank(free_scale, gid, free_rank)
        if STORE == "gp":
            downloads, dl_src, dl_days, installs = gp_downloads(conn, app_id, today, age)
        else:
            downloads, dl_src, dl_days, installs = est_downloads(eq_free), "rank", 0, None
        countries = []
        if coef:
            countries = sorted(
                [{"c": country, "dl": round(downloads), "f": free_rank, "g": g_rank}, *abroad.get(app_id, [])],
                key=lambda x: (-x["dl"], x["g"] or 999),
            )
        global_dl = sum(x["dl"] for x in countries)
        vol_countries = sum(1 for x in countries if x["dl"] >= g_min)
        # 美国下载不够、但多个国家都有量且合计够了的也收录：美国推得少、全球已经铺开的正是要找的。
        # 只看合计会把一堆小国家的零碎下载凑进来，所以还要求有量的国家数
        if downloads < f["min_daily_downloads"] and not (
            global_dl >= f["min_daily_downloads"] and vol_countries >= cfg.get("global", {}).get("overseas_min_countries", 3)
        ):
            continue
        got = eff.get((gid, app_id))
        if not got:
            ratio = free_rank / max(g_rank, 1)
            peers = [v[0] for (g, _), v in eff.items() if g == gid]
            got = (ratio, 1 + sum(1 for x in peers if x > ratio), len(peers) + 1)
        eff_ratio, eff_pos, eff_n = got
        # 沿用旧名次的新品可能这几天没有「同一天两个榜都在」，美国效率表里没有它
        us = eff_us.get((gid, app_id)) if coef else None
        if coef and not us:
            ratio = free_rank / max(g_rank, 1)
            peers = [v[0] for (g, _), v in eff_us.items() if g == gid]
            us = (ratio, 1 + sum(1 for x in peers if x > ratio), len(peers) + 1)

        iap_row = conn.execute(
            "SELECT items FROM iap WHERE app_id=? AND country=?", (app_id, country)
        ).fetchone()
        items = json.loads(iap_row["items"]) if iap_row else []
        info = load_info(conn, summaries, app_id, country)
        # 苹果没有公开内购列表的排序依据，所以只用和顺序无关的最高价、最低价
        iap_range = ""
        if STORE == "gp":
            # Google Play 只公开「$0.99 - $239.99 per item」这样的单项价格区间
            iap_range = items[0] if items else ""
            items = []
            prices = [float(p.replace(",", "")) for p in GP_RANGE_RE.findall(iap_range)]
        else:
            prices = [parse_price(p) for _, p in items]
        max_price = max(prices) if prices else 0.0
        min_price = min((p for p in prices if p > 0), default=0.0)
        if not has_paid_item(prices):
            continue

        rank_7, new_7 = rank_on_or_before(conn, country, gid, "grossing", app_id, week_ago)
        rank_14, _new_14 = rank_on_or_before(conn, country, gid, "grossing", app_id, two_weeks_ago)
        delta_7 = rank_7 - g_rank if rank_7 else None
        delta_14 = rank_14 - g_rank if rank_14 else None
        start = trend_start.get(gid)
        rank_s, new_s = rank_on_or_before(conn, country, gid, "grossing", app_id, start) if start else (None, False)
        trend = {
            "from": start,
            "days": (today_d - dt.date.fromisoformat(start)).days,
            "rank": rank_s,
            "delta": rank_s - g_rank,
            "new": new_s,
        } if rank_s else None

        def history(chart):
            return [
                [r["date"], r["rank"]]
                for r in conn.execute(
                    "SELECT date, rank FROM ranks WHERE country=? AND genre_id=? AND chart=? "
                    "AND app_id=? AND date>=? ORDER BY date",
                    (country, gid, chart, app_id, since),
                )
            ]

        score = (
            min(max(math.log10(max(global_dl if coef else downloads, 1)) - 2.5, 0), 2.5) * 20
            + (1 - (eff_pos - 1) / max(eff_n - 1, 1)) * 50
            + min(max_price * 0.6, 100) * 0.6
            + max(min(delta_7 or 0, 50), -50) * 0.8
            + (span - age) / span * 20
            # 全球畅销：几个国家进了分类畅销榜前 10，美国以外也赚钱的加分
            + min(sum(1 for x in countries if x["g"] and x["g"] <= 10), 8) * 2.5
        )

        results.append(
            {
                "app_id": app_id,
                "name": app["name"],
                "developer": app["developer"],
                "genre_id": gid,
                "genre": genres.get(gid, app["genre"]),
                "url": app["url"],
                "icon": app["icon"],
                "release_date": app["release_date"],
                "age": age,
                "intro": info.get("intro", ""),
                "features": info.get("features", []),
                "intro_auto": info.get("auto", False),
                "intro_pending": info.get("pending", False),
                "theme": (theme := assign_theme(cfg, app_id, info, app["name"])),
                "direction": theme_direction(cfg, theme, gid),
                "rating": app["rating"],
                "rating_count": app["rating_count"],
                "grossing_rank": g_rank,
                "free_rank": free_rank,
                "eq_free": round(eq_free),
                "est_downloads": round(downloads),
                "dl_src": dl_src,
                "dl_days": dl_days,
                "installs": installs,
                "iap_range": iap_range,
                "eff": round(eff_ratio, 2),
                "eff_pos": eff_pos,
                "eff_n": eff_n,
                "eff_us": [round(us[0], 2), *us[1:]] if us else None,
                "fit_ok": True if app_id in direct_free else gid in free_scale["fitted"],
                "free_checked": True if app_id in direct_free else in_range(free_scale, gid, free_rank),
                "free_overall": app_id in direct_free,
                "gross_overall": app_id in gross_from_overall,
                "free_max_k": free_scale["max_k"].get(gid, 0),
                "min_price": min_price,
                "max_price": max_price,
                "items": items,
                "delta_7": delta_7,
                "delta_14": delta_14,
                "new_7": new_7,
                "trend": trend,
                "history": history("grossing"),
                "free_history": history("free"),
                "countries": countries,
                "global_dl": global_dl,
                "vol_countries": vol_countries,
                "score": round(score, 1),
                "watch": {
                    "free_days": free_days,
                    "gross_days": gross_days,
                    "held": held,
                    "free_date": free_date,
                    "gross_date": gross_date,
                } if age <= fresh_days and free_days >= repeat_min and gross_days >= repeat_min else None,
            }
        )

    results.sort(key=lambda x: x["score"], reverse=True)
    def us_row(app_id):
        """美国当天的名次：免费榜取等效名次最好的分类，换算成日下载；不在美国榜上返回 None。"""
        free = [(equivalent_rank(free_scale, r["genre_id"], r["rank"]), r["rank"]) for r in conn.execute(
            "SELECT genre_id, rank FROM ranks WHERE date=? AND country=? AND chart='free' AND genre_id!=? AND app_id=?",
            (today, country, OVERALL, app_id))]
        gross = conn.execute(
            "SELECT MIN(rank) AS r FROM ranks WHERE date=? AND country=? AND chart='grossing' AND genre_id!=? AND app_id=?",
            (today, country, OVERALL, app_id)).fetchone()["r"]
        if not free and not gross:
            return None
        best = min(free) if free else None
        return {"c": country, "dl": round(est_downloads(best[0])) if best else 0,
                "f": best[1] if best else None, "g": gross}

    model["overseas"], model["by_country"], model["app_info"], model["potential_abroad"] = (
        abroad_lists(conn, cfg, today, abroad, results, summaries, us_row) if coef else ([], {}, {}, []))
    return results, model


def abroad_lists(conn, cfg, today, abroad, results, summaries, us_row):
    """海外机会和各国名单。应用信息、内购都来自美国商店，同一个应用各国共用一份。

    返回 (海外机会, {国家: [{id, f, g, dl, score}]}, {应用: 信息})；信息只放不在美国名单和海外机会里的应用。
    """
    f, country = cfg["filter"], cfg["country"]
    floor, span = release_floor(cfg, today), max(age_span(cfg, today), 1)
    g_min = cfg.get("global", {}).get("min_country_downloads", 300)
    excluded = set(f.get("exclude_developers", []))
    today_d = dt.date.fromisoformat(today)
    in_us = {r["app_id"]: r for r in results}
    cards = {}

    def card(app_id):
        if app_id in cards:
            return cards[app_id]
        cards[app_id] = None
        app = conn.execute("SELECT * FROM apps WHERE app_id=?", (app_id,)).fetchone()
        iap_row = conn.execute("SELECT items FROM iap WHERE app_id=? AND country=?", (app_id, country)).fetchone()
        if not app or not app["release_date"] or not iap_row or developer_blocked(app["developer"], excluded):
            return None
        age = (today_d - dt.date.fromisoformat(app["release_date"])).days
        items = json.loads(iap_row["items"])
        prices = [parse_price(p) for _, p in items]
        max_price = max(prices, default=0.0)
        if app["release_date"] < floor or not has_paid_item(prices):
            return None
        info = load_info(conn, summaries, app_id, country)
        us = us_row(app_id)
        rows = sorted([*abroad[app_id], *([us] if us else [])], key=lambda x: (-x["dl"], x["g"] or 999))
        vol = sum(1 for x in rows if x["dl"] >= g_min)
        global_dl = sum(x["dl"] for x in rows)
        gross = [x for x in rows if x["g"]]
        score = (
            vol * 8 + len(gross) * 4
            + min(max(math.log10(max(global_dl, 1)) - 2.5, 0), 2.5) * 20
            + min(max_price * 0.6, 100) * 0.6
            + (span - age) / span * 20
        )
        # 分类用它上榜的分类（各国分类编号相同），和美国名单显示同样的中文名
        gid = (conn.execute(
            "SELECT genre_id FROM granks WHERE date=? AND app_id=? ORDER BY free_eq IS NULL, free_eq LIMIT 1",
            (today, app_id)).fetchone() or {"genre_id": None})["genre_id"]
        cards[app_id] = {
            "app_id": app_id, "name": app["name"], "developer": app["developer"],
            "genre_id": gid, "genre": cfg["genres"].get(gid, app["genre"]),
            "url": app["url"], "icon": app["icon"], "release_date": app["release_date"], "age": age,
            "intro": info.get("intro", ""), "features": info.get("features", []),
            "intro_auto": info.get("auto", False), "intro_pending": info.get("pending", False),
            "theme": (theme := assign_theme(cfg, app_id, info, app["name"])),
            "direction": theme_direction(cfg, theme, gid),
            "rating": app["rating"], "rating_count": app["rating_count"],
            "min_price": min((p for p in prices if p > 0), default=0.0), "max_price": max_price, "items": items,
            "countries": rows, "global_dl": global_dl, "vol_countries": vol, "gross_countries": len(gross),
            "best_grossing": min(gross, key=lambda x: x["g"]) if gross else None, "score": round(score, 1),
        }
        return cards[app_id]

    solo = load_solo(conn, today)
    spread = set(overseas_ids(cfg, abroad, set(in_us)))
    wanted = list(dict.fromkeys([*spread, *(a for a in solo if a not in in_us)]))
    overseas_list = []
    for app_id in wanted:
        item = card(app_id)
        if not item or not item["best_grossing"]:
            continue
        if app_id not in spread and app_id in solo:
            s = solo[app_id]
            item["solo"] = {"c": s["country"], "f": s["free_rank"], "g": s["grossing_rank"]}
        overseas_list.append(item)
    overseas_list.sort(key=lambda x: x["score"], reverse=True)

    by_country = defaultdict(list)
    for app_id in country_ids(cfg, abroad):
        base = in_us.get(app_id) or card(app_id)
        if not base:
            continue
        for x in abroad[app_id]:
            if not (x["f"] and x["g"] and x["dl"] >= g_min):
                continue
            score = (
                min(max(math.log10(x["dl"]) - 2.5, 0), 2.5) * 20
                + (1 - (x["g"] - 1) / CHART_LIMIT) * 40
                + min(base["max_price"] * 0.6, 100) * 0.6
                + min(base["vol_countries"], 10) * 3
                + (span - base["age"]) / span * 20
            )
            by_country[x["c"]].append({"id": app_id, "f": x["f"], "g": x["g"], "dl": x["dl"], "score": round(score, 1)})
    for rows in by_country.values():
        rows.sort(key=lambda x: x["score"], reverse=True)

    potential = abroad_potential(conn, cfg, today, abroad, in_us, card)
    shown = {r["app_id"] for r in overseas_list}
    info = {a: cards[a] for a in [*(x["id"] for rows in by_country.values() for x in rows), *(p["id"] for p in potential)]
            if a not in in_us and a not in shown and cards.get(a)}
    return overseas_list, dict(by_country), info, potential


def abroad_potential(conn, cfg, today, abroad, in_us, card):
    """海外的「有潜力的新单品」，和美国同一个口径，按国家分别看：
    上架半年内，近 30 天里免费榜、畅销榜各至少出现 fresh_repeat_min 天，今天只在其中一个榜上。
    已经在美国名单里的不重复。返回 [{id, c: [{c, free_days, gross_days, f, g}]}]，按今天最好的名次排。"""
    f = cfg["filter"]
    days = int(f.get("fresh_repeat_days") or 180)
    need = int(f.get("fresh_repeat_min") or 3)
    since = (dt.date.fromisoformat(today) - dt.timedelta(days=HISTORY_DAYS - 1)).isoformat()
    hits = defaultdict(list)
    for r in conn.execute(
        "SELECT country, app_id, SUM(free_rank IS NOT NULL) AS fd, SUM(grossing_rank IS NOT NULL) AS gd, "
        "MAX(CASE WHEN date=? THEN free_rank END) AS ft, MAX(CASE WHEN date=? THEN grossing_rank END) AS gt "
        "FROM granks WHERE date>=? GROUP BY country, app_id "
        "HAVING fd>=? AND gd>=? AND ((ft IS NULL) != (gt IS NULL))",
        (today, today, since, need, need),
    ):
        if r["app_id"] in in_us or r["app_id"] not in abroad:
            continue
        hits[r["app_id"]].append({"c": r["country"], "free_days": r["fd"], "gross_days": r["gd"], "f": r["ft"], "g": r["gt"]})
    out = []
    for app_id, rows in hits.items():
        item = card(app_id)
        if not item or item["age"] > days:
            continue
        rows.sort(key=lambda x: x["f"] or x["g"])
        out.append({"id": app_id, "c": rows})
    out.sort(key=lambda p: p["c"][0]["f"] or p["c"][0]["g"])
    log(f"海外有潜力的新单品 {len(out)} 个")
    return out


# ---------- 输出 ----------

def fmt_delta(d):
    if d is None:
        return "—"
    if d > 0:
        return f"↑{d}"
    if d < 0:
        return f"↓{-d}"
    return "0"


def published_filter(cfg, today):
    """页面上展示的筛选条件。只有 iOS 配了固定日期才写 min_release_date，GP 继续用天数。"""
    filt = {k: v for k, v in cfg["filter"].items() if k != "exclude_developers"}
    explicit = str(filt.get("min_release_date") or "")[:10]
    if len(explicit) == 10:
        filt["min_release_date"] = explicit
        filt["max_age_days"] = age_span(cfg, today)
    else:
        filt.pop("min_release_date", None)
    if STORE != "ios":
        filt.pop("fresh_repeat_days", None)
        filt.pop("fresh_repeat_min", None)
        filt.pop("us_free_limit", None)
        filt.pop("us_grossing_limit", None)
        filt.pop("genre_depth", None)
    elif cfg.get("scan"):
        filt["genre_depth"] = us_genre_depth_map(cfg)
    return filt


def _delisted_row(row):
    return {
        "app_id": row["app_id"],
        "name": row["name"],
        "developer": row["developer"],
        "genre": row["genre"],
        "url": row["url"],
        "icon": row["icon"],
        "last_seen": row["last_seen"],
        "days_on": row["days_on"],
        "last_chart": row["last_chart"],
        "last_rank": row["last_rank"],
        "found_on": row["found_on"],
        "restored_on": row["restored_on"],
        "country": row["country"] or "us",
    }


def _removed_snapshot(conn, cfg, app_id, today):
    """下架前记下的简介、价格和排名，给详情弹窗用。缺了哪一项就空着。"""
    country = cfg["country"]
    extra = {}
    app = conn.execute(
        "SELECT release_date, rating, rating_count FROM apps WHERE app_id=?", (app_id,)
    ).fetchone()
    if app and app["release_date"]:
        extra["release_date"] = app["release_date"]
        extra["age"] = (dt.date.fromisoformat(today) - dt.date.fromisoformat(app["release_date"])).days
        extra["rating"] = app["rating"]
        extra["rating_count"] = app["rating_count"]
    info = conn.execute(
        "SELECT intro, features FROM info WHERE app_id=? AND country=?", (app_id, country)
    ).fetchone()
    if info:
        extra["intro"] = info["intro"] or ""
        try:
            extra["features"] = json.loads(info["features"] or "[]")
        except json.JSONDecodeError:
            extra["features"] = []
    iap = conn.execute(
        "SELECT items FROM iap WHERE app_id=? AND country=?", (app_id, country)
    ).fetchone()
    if iap and iap["items"]:
        try:
            items = json.loads(iap["items"])
        except json.JSONDecodeError:
            items = []
        prices = [parse_price(p) for _, p in items]
        paid = [p for p in prices if p > 0]
        extra["items"] = items
        extra["max_price"] = max(prices) if prices else 0
        extra["min_price"] = min(paid) if paid else 0
    since = (dt.date.fromisoformat(today) - dt.timedelta(days=HISTORY_DAYS)).isoformat()

    def hist(chart):
        rows = conn.execute(
            "SELECT date, MIN(rank) AS rank FROM ranks "
            "WHERE country=? AND app_id=? AND chart=? AND genre_id!=? AND date>=? "
            "GROUP BY date ORDER BY date",
            (country, app_id, chart, OVERALL, since),
        ).fetchall()
        return [[r["date"], r["rank"]] for r in rows]

    extra["history"] = hist("grossing")
    extra["free_history"] = hist("free")
    return extra


def abroad_removed(conn, cfg, today, skip, on_abroad, excluded):
    """海外：近 30 天在某国榜上至少 5 天、最近 2 天还在，今天哪国都不在榜上，而且美国商店和最后上榜的国家都查不到。

    只在一个国家下架的不算。只看美国商店收录过的应用（apps 表里有的），名字和图标都从那里来。
    某个国家今天的榜单比最后上榜那天少两成以上，多半是没抓全，这个国家的先不判断。
    """
    today_d = dt.date.fromisoformat(today)
    since = (today_d - dt.timedelta(days=HISTORY_DAYS)).isoformat()
    recent = (today_d - dt.timedelta(days=2)).isoformat()
    size = defaultdict(int)
    for r in conn.execute("SELECT date, country, COUNT(*) AS n FROM granks WHERE date>=? GROUP BY date, country", (recent,)):
        size[(r["date"], r["country"])] = r["n"]
    rows = conn.execute(
        "SELECT app_id, COUNT(DISTINCT date) AS days_on, MAX(date) AS last_seen "
        "FROM granks WHERE date>=? AND date<? GROUP BY app_id HAVING COUNT(DISTINCT date)>=5 AND MAX(date)>=?",
        (since, today, recent),
    ).fetchall()
    picked = {}
    for r in rows:
        if r["app_id"] in skip or r["app_id"] in on_abroad:
            continue
        app = conn.execute("SELECT * FROM apps WHERE app_id=?", (r["app_id"],)).fetchone()
        if not app or developer_blocked(app["developer"], excluded):
            continue
        last = min(
            conn.execute(
                "SELECT country, genre_id, free_rank, grossing_rank FROM granks WHERE date=? AND app_id=?",
                (r["last_seen"], r["app_id"]),
            ).fetchall(),
            key=lambda x: min(x["free_rank"] or 999, x["grossing_rank"] or 999),
        )
        c = last["country"]
        if size[(today, c)] < size[(r["last_seen"], c)] * 0.8:
            continue
        picked[r["app_id"]] = (r, app, last)
    if not picked:
        return []
    gone = set(picked) - set(lookup_apps(cfg["country"], list(picked)))
    by_c = defaultdict(list)
    for app_id in gone:
        by_c[picked[app_id][2]["country"]].append(app_id)
    for c, ids in by_c.items():
        gone -= set(lookup_apps(c, ids))
    out = []
    for app_id in gone:
        r, app, last = picked[app_id]
        on_free = last["free_rank"] and (not last["grossing_rank"] or last["free_rank"] <= last["grossing_rank"])
        item = {
            "app_id": app_id,
            "name": app["name"],
            "developer": app["developer"],
            "genre": cfg["genres"].get(last["genre_id"], app["genre"]),
            "url": app["url"],
            "icon": app["icon"],
            "last_seen": r["last_seen"],
            "days_on": r["days_on"],
            "last_chart": "免费榜" if on_free else "畅销榜",
            "last_rank": last["free_rank"] if on_free else last["grossing_rank"],
            "found_on": today,
            "country": last["country"],
        }
        conn.execute(
            "INSERT OR REPLACE INTO delisted (app_id, name, developer, genre, url, icon, last_seen, days_on, last_chart, last_rank, found_on, country) "
            "VALUES (:app_id, :name, :developer, :genre, :url, :icon, :last_seen, :days_on, :last_chart, :last_rank, :found_on, :country)",
            item,
        )
        out.append(item)
    log(f"海外下架检查 {len(picked)} 个，确认下架 {len(out)} 个")
    return out


def removed_apps(conn, cfg, today):
    """一直在榜、最近还在、今天商店里已经查不到的产品。只是掉出榜单、应用还在的不算下架。

    新发现的才进飞书。页面保留最近 30 天。商店里又能查到、或重新出现在榜上时，不删记录，标上 restored_on。
    返回 (页面上要显示的全部, 这次新发现的)。
    """
    if STORE != "ios":
        return [], []
    country = cfg["country"]
    genres = cfg["genres"]
    excluded = set((cfg.get("filter") or {}).get("exclude_developers") or [])
    today_d = dt.date.fromisoformat(today)
    since = (today_d - dt.timedelta(days=HISTORY_DAYS)).isoformat()
    recent = (today_d - dt.timedelta(days=2)).isoformat()
    keep_from = (today_d - dt.timedelta(days=30)).isoformat()
    conn.execute("DELETE FROM delisted WHERE ifnull(found_on, last_seen) < ?", (keep_from,))
    on_today = {
        r["app_id"]
        for r in conn.execute(
            "SELECT DISTINCT app_id FROM ranks WHERE date=? AND country=?",
            (today, country),
        )
    }
    for app_id in on_today:
        conn.execute(
            "UPDATE delisted SET restored_on=COALESCE(restored_on, ?) WHERE app_id=?",
            (today, app_id),
        )

    rows = conn.execute(
        "SELECT app_id, COUNT(DISTINCT date) AS days_on, MAX(date) AS last_seen "
        "FROM ranks WHERE country=? AND genre_id!=? AND date>=? AND date<? "
        "GROUP BY app_id HAVING COUNT(DISTINCT date)>=5 AND MAX(date)>=?",
        (country, OVERALL, since, today, recent),
    ).fetchall()
    known = {r["app_id"] for r in conn.execute("SELECT app_id FROM delisted")}
    picked = []
    for r in rows:
        if r["app_id"] in on_today or r["app_id"] in known:
            continue
        app = conn.execute("SELECT * FROM apps WHERE app_id=?", (r["app_id"],)).fetchone()
        if not app or developer_blocked(app["developer"], excluded):
            continue
        picked.append((r, app))
    stored = {r["app_id"]: r["country"] for r in conn.execute("SELECT app_id, country FROM delisted")}
    stored_ids = list(stored)
    check_ids = stored_ids + [r["app_id"] for r, _ in picked]
    on_abroad = {r["app_id"] for r in conn.execute("SELECT DISTINCT app_id FROM granks WHERE date=?", (today,))}
    found = None
    if check_ids:
        try:
            found = lookup_apps(country, check_ids)
        except Exception as exc:
            log(f"下架检查失败，这次不通知，已记录的继续显示: {exc}")
    fresh = []
    if found is not None:
        for app_id in stored_ids:
            if app_id in found or app_id in on_today or (stored[app_id] and app_id in on_abroad):
                conn.execute(
                    "UPDATE delisted SET restored_on=COALESCE(restored_on, ?) WHERE app_id=?",
                    (today, app_id),
                )
            else:
                conn.execute("UPDATE delisted SET restored_on=NULL WHERE app_id=?", (app_id,))
        for r, app in picked:
            if r["app_id"] in found:
                continue
            last = conn.execute(
                "SELECT chart, rank, genre_id FROM ranks WHERE country=? AND app_id=? AND date=? AND genre_id!=? "
                "ORDER BY rank LIMIT 1",
                (country, r["app_id"], r["last_seen"], OVERALL),
            ).fetchone()
            item = {
                "app_id": r["app_id"],
                "name": app["name"],
                "developer": app["developer"],
                "genre": genres.get(last["genre_id"], app["genre"]) if last else app["genre"],
                "url": app["url"],
                "icon": app["icon"],
                "last_seen": r["last_seen"],
                "days_on": r["days_on"],
                "last_chart": {"free": "免费榜", "grossing": "畅销榜"}.get(last["chart"] if last else "", ""),
                "last_rank": last["rank"] if last else None,
                "found_on": today,
            }
            conn.execute(
                "INSERT OR REPLACE INTO delisted (app_id, name, developer, genre, url, icon, last_seen, days_on, last_chart, last_rank, found_on) "
                "VALUES (:app_id, :name, :developer, :genre, :url, :icon, :last_seen, :days_on, :last_chart, :last_rank, :found_on)",
                item,
            )
            fresh.append(item)
        skip = set(stored) | {r["app_id"] for r, _ in picked} | on_today
        try:
            fresh.extend(abroad_removed(conn, cfg, today, skip, on_abroad, excluded))
        except Exception as exc:
            log(f"海外下架检查失败，这次跳过: {exc}")
        conn.commit()
    page = []
    for r in conn.execute("SELECT * FROM delisted ORDER BY days_on DESC, last_rank"):
        if developer_blocked(r["developer"], excluded):
            continue
        item = _delisted_row(r)
        try:
            item.update(_removed_snapshot(conn, cfg, r["app_id"], today))
        except Exception as exc:
            log(f"下架详情没补上 {r['name']}: {exc}")
        page.append(item)
    if fresh:
        log("突然下架 " + "、".join(a["name"] for a in fresh))
    return page, fresh


def display_genre(genre_en, genres):
    """商店返回的英文分类换成页面用的中文。游戏单独标出来，方便剔除。"""
    gid = EN_TO_GENRE.get(genre_en or "")
    name = genres.get(gid) if gid else ""
    if name:
        return name
    return {"Games": "游戏"}.get(genre_en or "", genre_en or "")


def overall_fresh(conn, cfg, today):
    """美国应用免费榜里，上线不超过 90 天的新品。

    榜单是免费总榜去掉游戏后的名次。大公司留着，不要求畅销榜和内购。
    """
    if STORE != "ios":
        return []
    country = cfg["country"]
    genres = cfg["genres"]
    today_d = dt.date.fromisoformat(today)
    try:
        ids = fetch_store_ids(country, OVERALL, "free")
    except Exception as exc:
        log(f"应用免费榜抓取失败，改用已保存的总榜: {exc}")
        ids = [
            r["app_id"]
            for r in conn.execute(
                "SELECT app_id FROM ranks "
                "WHERE date=? AND country=? AND chart='free' AND genre_id=? ORDER BY rank",
                (today, country, OVERALL),
            )
        ]
    if not ids:
        return []
    known = {
        r["app_id"]: r
        for r in conn.execute(
            f"SELECT app_id, name, developer, genre, release_date, url, icon, rating, rating_count "
            f"FROM apps WHERE app_id IN ({','.join('?' * len(ids))})",
            ids,
        )
    }
    need = [i for i in ids if i not in known]
    details = {}
    if need:
        try:
            details = lookup_apps(country, need)
        except Exception as exc:
            log(f"应用免费榜详情失败: {exc}")
    history = defaultdict(list)
    for h in conn.execute(
        "SELECT app_id, date, MIN(rank) AS rank FROM ranks "
        f"WHERE country=? AND chart='free' AND genre_id=? AND app_id IN ({','.join('?' * len(ids))}) "
        "GROUP BY app_id, date ORDER BY date",
        (country, OVERALL, *ids),
    ):
        history[h["app_id"]].append([h["date"], h["rank"]])
    out = []
    place = 0
    for aid in ids:
        row = known.get(aid)
        info = details.get(aid) or {}
        genre_en = info.get("primaryGenreName") or (row["genre"] if row else "") or ""
        genre = display_genre(genre_en, genres)
        if genre == "游戏" or genre_en == "Games":
            continue
        place += 1
        release = (info.get("releaseDate") or (row["release_date"] if row else "") or "")[:10]
        name = info.get("trackName") or (row["name"] if row else "") or ""
        if not name or len(release) != 10:
            continue
        age = (today_d - dt.date.fromisoformat(release)).days
        if age > 90:
            continue
        url = info.get("trackViewUrl") or (row["url"] if row else "") or f"https://apps.apple.com/{country}/app/id{aid}"
        out.append({
            "app_id": aid,
            "name": name,
            "developer": info.get("sellerName") or (row["developer"] if row else "") or "",
            "genre": genre,
            "url": url.split("?")[0],
            "icon": info.get("artworkUrl100") or (row["icon"] if row else "") or "",
            "rank": place,
            "release_date": release,
            "age": age,
            "rating": info.get("averageUserRating") if info else row["rating"],
            "rating_count": info.get("userRatingCount") if info else row["rating_count"],
            "free_history": history.get(aid, []),
        })
    log(f"应用榜新品 {len(out)} 个（应用免费榜 {place} 名里，上线不超过 90 天）")
    return out


def merge_fresh(conn, cfg, today, us_fresh):
    """美国和各国的应用榜新品合成一份：同一个应用一条，countries 里是各国的应用免费榜名次。
    美国的照旧带 rank 和走势；只在海外上榜的，名字、图标优先用美国商店的，没有就用它上榜国家的。"""
    today_d = dt.date.fromisoformat(today)
    out = {}
    for r in us_fresh:
        out[r["app_id"]] = {**r, "countries": [{"c": cfg["country"], "rank": r["rank"]}]}
    for g in conn.execute("SELECT * FROM gfresh WHERE date=? ORDER BY rank", (today,)):
        item = out.get(g["app_id"])
        if not item:
            app = conn.execute("SELECT * FROM apps WHERE app_id=?", (g["app_id"],)).fetchone()
            # gfresh 里存的是分类编号：各国商店返回的分类名是当地语言
            gid = g["genre"]
            genre = cfg["genres"].get(gid) or display_genre(ID_TO_EN.get(gid, ""), cfg["genres"])
            item = out[g["app_id"]] = {
                "app_id": g["app_id"],
                "name": (app and app["name"]) or g["name"],
                "developer": (app and app["developer"]) or g["developer"],
                "genre": genre,
                "url": (app and app["url"]) or g["url"],
                "icon": (app and app["icon"]) or g["icon"],
                "rank": None,
                "release_date": g["release_date"],
                "age": (today_d - dt.date.fromisoformat(g["release_date"])).days,
                "rating": app["rating"] if app else None,
                "rating_count": app["rating_count"] if app else None,
                "free_history": [],
                "countries": [],
            }
        item["countries"].append({"c": g["country"], "rank": g["rank"]})
    us = [r for r in out.values() if r["rank"]]
    abroad = sorted((r for r in out.values() if not r["rank"]),
                    key=lambda r: (-len(r["countries"]), r["countries"][0]["rank"]))
    if abroad:
        log(f"海外应用榜新品 {len(abroad)} 个（美国榜上没有的）")
    return [*us, *abroad]


def write_latest(conn, results, model, cfg, today, removed=None, fresh=None):
    overseas_items = model.get("overseas", [])
    by_country, app_info = model.get("by_country", {}), model.get("app_info", {})
    potential_abroad = model.get("potential_abroad", [])
    scanned = conn.execute(
        "SELECT COUNT(DISTINCT app_id) AS n FROM ranks WHERE date=? AND country=?",
        (today, cfg["country"]),
    ).fetchone()["n"]
    days = conn.execute(
        "SELECT COUNT(DISTINCT date) AS n FROM ranks WHERE country=?", (cfg["country"],)
    ).fetchone()["n"]
    top, top_rule = pick_top(results, cfg)
    gcfg = cfg.get("global", {})
    model = {k: v for k, v in model.items() if k not in ("overseas", "by_country", "app_info", "potential_abroad")}
    payload = {
        "date": today,
        "generated_at": dt.datetime.now(BJT).replace(tzinfo=None).isoformat(timespec="seconds"),
        "store": STORE,
        "chart_limit": CHART_LIMIT,
        "overall_limit": int((cfg.get("filter") or {}).get("overall_limit") or CHART_LIMIT) if STORE == "ios" else CHART_LIMIT,
        "free_limit": free_limit(cfg),
        "grossing_limit": grossing_limit(cfg),
        "country": cfg["country"],
        "genres": cfg["genres"],
        "filter": published_filter(cfg, today),
        "scanned_apps": scanned,
        "history_days": days,
        "model": model,
        "global": {
            "countries": list(gcfg["countries"]),
            "fetched": conn.execute("SELECT COUNT(DISTINCT country) AS n FROM granks WHERE date=?", (today,)).fetchone()["n"],
            "min_country_downloads": gcfg.get("min_country_downloads", 300),
            "overseas_min_countries": gcfg.get("overseas_min_countries", 3),
            "overseas_min_grossing": gcfg.get("overseas_min_grossing", 2),
            "solo_free": gcfg.get("solo_free", 100),
            "solo_grossing": gcfg.get("solo_grossing", 30),
        } if STORE == "ios" and gcfg.get("countries") else None,
        "top": top,
        "top_rule": top_rule,
        "items": results,
        "removed": removed or [],
        "fresh_overall": fresh or [],
        "overseas": overseas_items,
        "by_country": by_country,
        "app_info": app_info,
        "potential_abroad": potential_abroad,
    }
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    LATEST_JS.write_text(
        f"window.{LATEST_VAR} = " + json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + ";\n",
        encoding="utf-8",
    )
    log(f"已更新 {LATEST_JS.relative_to(REPO)}")


def publish(cfg, today, count):
    """扫描结果不进 Git（每天一份会让仓库越积越大），覆盖上传到 Release「scan-data」，
    网站由 pages.yml 部署时从 Release 取。云端扫描完由 scan.yml 接着部署，本机跑时在这里触发。"""
    if not cfg.get("publish", {}).get("auto_push"):
        return
    try:
        subprocess.run(["gh", "release", "upload", "scan-data", str(LATEST_JS), "--clobber"],
                       cwd=REPO, check=True, capture_output=True)
        log(f"已上传 {LATEST_JS.name}（{today} 共 {count} 个候选）")
        if not os.environ.get("GITHUB_ACTIONS"):
            subprocess.run(["gh", "workflow", "run", "pages.yml"], cwd=REPO, check=True, capture_output=True)
            log("已触发网站部署，约 1 分钟后更新")
    except (subprocess.CalledProcessError, FileNotFoundError) as exc:
        log(f"发布失败: {exc}")


def notify_feishu(results, cfg, today, removed=None):
    fs = cfg.get("feishu", {})
    webhook = os.environ.get("FEISHU_WEBHOOK") or fs.get("webhook")
    secret = os.environ.get("FEISHU_SECRET") or fs.get("secret")
    if not webhook:
        log("未配置飞书 Webhook，跳过推送")
        return

    lines = []
    removed = removed or []
    if removed:
        shown = removed[:10]
        extra = len(removed) - len(shown)
        lines.append("**一直在榜，今天已下架**\n" + "\n".join(
            f"⚠️ [{a['name']}]({a['url']})　{a['genre']}　"
            f"近 30 天在榜 {a['days_on']} 天，最近 {(a['last_seen'] or '')[5:]} 还在"
            + (f"{a['country'].upper()} " if a.get("country") else "")
            + f"{a['last_chart']}"
            + (f" #{a['last_rank']}" if a.get("last_rank") else "")
            for a in shown
        ) + (f"\n还有 {extra} 个" if extra else ""))
    by_id = {r["app_id"]: r for r in results}
    top = [by_id[p["app_id"]] for p in pick_top(results, cfg)[0]]
    if top:
        lines.append("**今日跟进 Top {}**\n".format(len(top)) + "\n".join(
            f"🎯 [{r['name']}]({r['url']})　{r['genre']}　变现效率本分类第 {r['eff_pos']}/{r['eff_n']}　最贵 ${r['max_price']:.2f}"
            for r in top
        ))
        lines.append("**按得分排序**")
    for i, r in enumerate(results[: fs.get("top_n", 10)], 1):
        free = f"#{r['free_rank']}" if r["free_rank"] else "100名外"
        lines.append(
            f"**{i}. [{r['name']}]({r['url']})**　{r['genre']}\n"
            f"畅销 #{r['grossing_rank']} / 免费 {free}　"
            f"内购 ${r['min_price']:.2f}–${r['max_price']:.2f}\n"
            f"上线 {r['age']} 天　7日 {fmt_delta(r['delta_7'])}　得分 {r['score']}"
            + (f"　多国有量 {r['vol_countries']} 国" if r.get("countries") else "")
        )
    if not lines:
        lines.append("今天没有符合条件的产品。")
    tail = f"\n共 {len(results)} 个候选"
    if fs.get("report_url"):
        tail += f"，[打开「扫描机会」查看全部]({fs['report_url']})"
    lines.append(tail)

    payload = {
        "msg_type": "interactive",
        "card": {
            "header": {
                "title": {"tag": "plain_text", "content": f"扫描机会 · {cfg['country'].upper()} {'Google Play' if STORE == 'gp' else 'App Store'} · {today}"},
                "template": "turquoise",
            },
            "elements": [{"tag": "markdown", "content": "\n\n".join(lines)}],
        },
    }
    if secret:
        ts = str(int(time.time()))
        sign = hmac.new(f"{ts}\n{secret}".encode(), digestmod=hashlib.sha256).digest()
        payload["timestamp"] = ts
        payload["sign"] = base64.b64encode(sign).decode()

    try:
        resp = http_post_json(webhook, payload)
        if resp.get("code", 0) != 0:
            log(f"飞书推送失败: {resp}")
        else:
            log("飞书推送成功")
    except Exception as exc:
        log(f"飞书推送失败: {exc}")


def prune(conn, cfg, today):
    """只保留最近 HISTORY_DAYS 天的榜单快照，以及这些快照里还出现的应用信息。"""
    cutoff = (dt.date.fromisoformat(today) - dt.timedelta(days=HISTORY_DAYS - 1)).isoformat()
    n = conn.execute("DELETE FROM ranks WHERE date < ?", (cutoff,)).rowcount
    conn.execute("DELETE FROM installs WHERE date < ?", (cutoff,))
    keep = cfg.get("global", {}).get("keep_days", 14)
    country_cutoff = (dt.date.fromisoformat(today) - dt.timedelta(days=keep - 1)).isoformat()
    n += conn.execute("DELETE FROM granks WHERE date < ?", (country_cutoff,)).rowcount
    n += conn.execute("DELETE FROM overlaps WHERE date < ?", (country_cutoff,)).rowcount
    n += conn.execute("DELETE FROM gfresh WHERE date < ?", (today,)).rowcount
    for table in ("apps", "iap", "info", "subtitle"):
        conn.execute(f"DELETE FROM {table} WHERE app_id NOT IN (SELECT app_id FROM ranks UNION SELECT app_id FROM granks)")
    conn.commit()
    if n:
        conn.execute("VACUUM")
        log(f"已清理 {cutoff} 之前的榜单快照 {n} 条")


def main():
    parser = argparse.ArgumentParser(description="扫描机会：App Store 高价订阅新品雷达")
    parser.add_argument("--config", default=str(ROOT / "config.toml"))
    parser.add_argument("--no-fetch", action="store_true", help="不抓取，只用已有数据重新生成 latest.js")
    parser.add_argument("--no-notify", action="store_true", help="不推送飞书")
    parser.add_argument("--store", choices=["ios", "gp"], default="ios", help="ios = App Store，gp = Google Play")
    args = parser.parse_args()
    use_store(args.store)

    with open(args.config, "rb") as fp:
        cfg = tomllib.load(fp)
    local = Path(args.config).with_name("config.local.toml")
    if local.exists():
        with open(local, "rb") as fp:
            for section, values in tomllib.load(fp).items():
                if isinstance(values, dict):
                    cfg.setdefault(section, {}).update(values)
                else:
                    cfg[section] = values
    if STORE == "gp":
        gp = cfg.get("gp", {})
        cfg["genres"] = gp["genres"]
        cfg["filter"] = {**cfg["filter"], **gp.get("filter", {})}
        # 不继承 iOS 的固定上线日期和常上榜
        cfg["filter"].pop("min_release_date", None)
        cfg["filter"].pop("fresh_repeat_days", None)
        cfg["filter"].pop("fresh_repeat_min", None)
        cfg["filter"].pop("us_free_limit", None)
        cfg["filter"].pop("us_grossing_limit", None)
        cfg["filter"].pop("genre_depth", None)
    cfg["genres"] = {str(k): v for k, v in cfg["genres"].items()}

    today = dt.datetime.now(BJT).date().isoformat()
    conn = open_db()

    if not args.no_fetch:
        (run_fetch_gp if STORE == "gp" else run_fetch)(conn, cfg, today)
        if STORE == "ios":
            try:
                run_fetch_global(conn, cfg, today)
                run_fetch_overseas(conn, cfg, today)
            except Exception as exc:
                log(f"多国家抓取失败，只用美国数据: {exc}")
        save_subtitles(conn)
        prune(conn, cfg, today)
    else:
        latest = conn.execute("SELECT MAX(date) AS d FROM ranks").fetchone()["d"]
        if not latest:
            sys.exit("数据库里还没有数据，请先不带 --no-fetch 运行一次")
        today = latest

    results, model = analyze(conn, cfg, today)
    removed, removed_new = ([], [])
    if STORE == "ios" and not args.no_fetch:
        removed, removed_new = removed_apps(conn, cfg, today)
    have_body = {
        row["app_id"]
        for row in conn.execute(
            "SELECT app_id FROM info WHERE country=? AND ifnull(body, '') != ''", (cfg["country"],)
        )
    }
    need, seen = [], set()
    for r in [*results, *model["overseas"]]:
        if r["app_id"] in seen:
            continue
        seen.add(r["app_id"])
        # 没简介的要翻译；有简介但还没存原文的要补 body，否则新的打分只能看见中文简介
        if r["intro_pending"] or (not r["intro"] and not r["features"]) or r["app_id"] not in have_body:
            need.append(r["app_id"])
    if need:
        n = refresh_info(conn, cfg["country"], need, today)
        log(f"更新产品简介 {n} 个")
        if n:
            results, model = analyze(conn, cfg, today)
    log(
        f"换算模型：免费榜样本 {model['free_samples']}、畅销榜样本 {model['grossing_samples']}，"
        f"下载校准样本 {model['anchors']} 个，斜率 {model['exponent']}"
    )
    if STORE == "ios":
        try:
            log_model_compare(conn, cfg, today)
        except Exception as exc:
            log(f"模型对比失败: {exc}")
    log(f"符合条件 {len(results)} 个" + (f"，海外机会 {len(model['overseas'])} 个" if model["overseas"] else ""))
    fresh = merge_fresh(conn, cfg, today, overall_fresh(conn, cfg, today)) if STORE == "ios" else []
    write_latest(conn, results, model, cfg, today, removed, fresh)

    if not args.no_fetch:
        publish(cfg, today, len(results))
    if not args.no_notify:
        notify_feishu(results, cfg, today, removed_new)


if __name__ == "__main__":
    main()
