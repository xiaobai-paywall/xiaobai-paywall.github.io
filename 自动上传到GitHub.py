#!/usr/bin/env python3
# 本机小服务：网页里一点添加，就把图片和提示词写进项目文件夹，并上传到 GitHub Release。
# 只听 127.0.0.1。不提交、不推送代码。
import json
import os
import re
import subprocess
import sys
import tempfile
import threading
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlparse

ROOT = Path(__file__).resolve().parent
GALLERY = ROOT / "订阅页图库" / "素材"
PROMPTS = ROOT / "提示词" / "数据"
GH = "/opt/homebrew/bin/gh"
SKIP = {".gitkeep", ".DS_Store"}
NAME_OK = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
MAX_IMAGE = 20 * 1024 * 1024
PORT = 8787
DO_UPLOAD = os.environ.get("SKIP_GH") != "1"

timer = None
timer_lock = threading.Lock()


def log(msg):
    print(msg, flush=True)


def allowed_origin(origin):
    if origin == "https://xiaobai-paywall.github.io":
        return True
    return origin.startswith("http://127.0.0.1:") or origin.startswith("http://localhost:")


def write_js(path, var, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        f"window.{var} = {json.dumps(data, ensure_ascii=False, indent=1)};\n",
        encoding="utf-8",
    )


def upload():
    if not DO_UPLOAD:
        log("跳过 GitHub 上传（测试）")
        return
    uploaded = False
    prompts = PROMPTS / "data.js"
    if prompts.is_file():
        subprocess.check_call(
            [GH, "release", "upload", "scan-data", str(prompts), "--clobber"],
            cwd=ROOT,
        )
        uploaded = True
        log("已上传提示词")
    files = []
    if GALLERY.exists():
        for dirpath, _, names in os.walk(GALLERY):
            for name in names:
                if name in SKIP or name.startswith("."):
                    continue
                files.append(Path(dirpath) / name)
    if files:
        with tempfile.TemporaryDirectory() as tmp:
            zpath = Path(tmp) / "素材.zip"
            with zipfile.ZipFile(zpath, "w", zipfile.ZIP_STORED) as z:
                for full in files:
                    z.write(full, full.relative_to(GALLERY))
            subprocess.check_call(
                [GH, "release", "upload", "scan-data", str(zpath), "--clobber"],
                cwd=ROOT,
            )
        pics = sum(1 for f in files if f.name != "data.js")
        uploaded = True
        log(f"已上传素材 {pics} 张")
    if uploaded:
        subprocess.check_call([GH, "workflow", "run", "pages.yml", "--ref", "main"], cwd=ROOT)
        log("已触发网站部署，约 1 分钟后网页更新")


def safe_upload():
    try:
        upload()
        log("上传完成")
    except subprocess.CalledProcessError as err:
        log(f"上传失败：{err}")


def schedule():
    global timer
    with timer_lock:
        if timer:
            timer.cancel()
        timer = threading.Timer(3, safe_upload)
        timer.daemon = True
        timer.start()


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Private-Network", "true")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Filename")
        self.send_header("Access-Control-Allow-Methods", "POST, DELETE, OPTIONS")
        self.send_header("Content-Length", "0")

    def reject(self, status, message):
        body = message.encode()
        self.send_response(status)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def ok(self):
        self.send_response(204)
        self.cors()
        self.end_headers()
        schedule()

    def read_body(self):
        length = int(self.headers.get("Content-Length") or 0)
        if length > MAX_IMAGE:
            return None
        return self.rfile.read(length)

    def guard(self):
        origin = self.headers.get("Origin", "")
        if not allowed_origin(origin):
            self.reject(403, "这个页面不能上传")
            return False
        return True

    def do_OPTIONS(self):
        self.send_response(204)
        self.cors()
        self.end_headers()

    def do_POST(self):
        path = urlparse(self.path).path
        raw = self.read_body()
        if not self.guard():
            return
        if raw is None:
            self.reject(413, "文件太大")
            return
        try:
            if path == "/gallery":
                data = json.loads(raw.decode())
                if not isinstance(data, dict) or not isinstance(data.get("items"), list):
                    self.reject(400, "图库数据不对")
                    return
                write_js(GALLERY / "data.js", "__GALLERY__", data)
            elif path == "/prompts":
                data = json.loads(raw.decode())
                if not isinstance(data, dict) or not isinstance(data.get("prompts"), list):
                    self.reject(400, "提示词数据不对")
                    return
                write_js(PROMPTS / "data.js", "__PROMPTS__", data)
            elif path == "/image":
                name = unquote(self.headers.get("X-Filename") or "")
                if not NAME_OK.match(name):
                    self.reject(400, "文件名不合法")
                    return
                GALLERY.mkdir(parents=True, exist_ok=True)
                (GALLERY / name).write_bytes(raw)
            else:
                self.reject(404, "没有这个地址")
                return
        except (json.JSONDecodeError, OSError) as err:
            self.reject(400, str(err))
            return
        self.ok()

    def do_DELETE(self):
        if not self.guard():
            return
        path = urlparse(self.path).path
        prefix = "/image/"
        if not path.startswith(prefix):
            self.reject(404, "没有这个地址")
            return
        name = unquote(path[len(prefix):])
        if not NAME_OK.match(name):
            self.reject(400, "文件名不合法")
            return
        target = GALLERY / name
        if target.is_file():
            target.unlink()
        self.ok()

    def log_message(self, fmt, *args):
        log(fmt % args)


def main():
    if DO_UPLOAD and not Path(GH).is_file():
        sys.exit(f"找不到 {GH}")
    GALLERY.mkdir(parents=True, exist_ok=True)
    PROMPTS.mkdir(parents=True, exist_ok=True)
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    log(f"上传服务已开：点网页里的添加就会传到 http://127.0.0.1:{PORT}")
    server.serve_forever()


if __name__ == "__main__":
    main()
