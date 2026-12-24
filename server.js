const http = require("http");
const fs = require("fs");
const path = require("path");

const DEFAULT_PORT = 5173;
const PORT = (() => {
  const n = Number(process.env.PORT);
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : DEFAULT_PORT;
})();
// 默认只监听本机回环，与 README / 启动日志里的 127.0.0.1 一致，也避免照片被局域网访问；
// 需要局域网共享时用 HOST=0.0.0.0 node server.js
const HOST = process.env.HOST || "127.0.0.1";
const ROOT = __dirname;
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
  ".wasm": "application/wasm",
  ".task": "application/octet-stream",
  ".tgz": "application/gzip",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".flac": "audio/flac",
};
const IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"]);
// 这些根目录图片是项目封面/文档素材，不属于「回忆照片」，不自动上树
const PHOTO_SKIP = new Set(["preview.png"]);

/** 扫描根目录里的图片，作为「自动上树」的照片列表 */
function scanRootPhotos() {
  const out = [];
  let names = [];
  try { names = fs.readdirSync(ROOT); } catch (e) { console.error("扫描目录失败", e); return out; }
  for (const name of names) {
    const ext = path.extname(name).toLowerCase();
    if (!IMAGE_EXT.has(ext)) continue;
    if (PHOTO_SKIP.has(name.toLowerCase())) continue;
    const abs = path.join(ROOT, name);
    try {
      const st = fs.statSync(abs);
      if (!st.isFile()) continue;
      const base = name.replace(/\.[^.]+$/, "");
      // 哈希风格的长文件名不适合做相框标题，换成简短 label
      const title = /^[0-9a-f]{16,}$/i.test(base) ? "" : base;
      out.push({
        name: title,
        url: "/" + encodeURIComponent(name),   // 中文文件名安全编码
        mtime: st.mtimeMs,
      });
    } catch (e) { /* 跳过无法读取的文件 */ }
  }
  // 按修改时间排序，先放的图在前面，顺序稳定
  out.sort((a, b) => a.mtime - b.mtime);
  return out;
}

function sendText(res, code, text, extraHeaders = {}) {
  res.writeHead(code, { "Content-Type": "text/plain; charset=utf-8", ...extraHeaders });
  res.end(text);
}

/** 静态文件：流式发送 + ETag/304 协商缓存 */
function serveStatic(req, res, fp, urlPath) {
  fs.stat(fp, (err, st) => {
    if (err || !st.isFile()) {
      if (err && err.code !== "ENOENT" && err.code !== "ENOTDIR") {
        console.error("读取文件失败", urlPath, err);
        sendText(res, 500, "500 Internal Server Error");
      } else {
        sendText(res, 404, "404 Not Found");
      }
      return;
    }
    const ext = path.extname(fp).toLowerCase();
    const etag = `W/"${st.size}-${Math.floor(st.mtimeMs)}"`;
    const headers = {
      "Content-Type": MIME[ext] || "application/octet-stream",
      "Cache-Control": /^\/vendor\//.test(urlPath) || ext === ".task" ? "public, max-age=86400" : "no-cache",
      "ETag": etag,
      "Last-Modified": st.mtime.toUTCString(),
    };
    if (req.headers["if-none-match"] === etag) {
      res.writeHead(304, headers);
      res.end();
      return;
    }
    headers["Content-Length"] = st.size;
    res.writeHead(200, headers);
    if (req.method === "HEAD") { res.end(); return; }
    const stream = fs.createReadStream(fp);
    stream.on("error", (e) => {
      console.error("流式发送失败", urlPath, e);
      res.destroy(e);
    });
    stream.pipe(res);
  });
}

const server = http.createServer((req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") {
    sendText(res, 405, "405 Method Not Allowed", { "Allow": "GET, HEAD" });
    return;
  }

  // 统一解码 URL（支持中文文件名），去掉查询串
  let urlPath;
  try { urlPath = decodeURIComponent((req.url || "/").split("?")[0]); }
  catch (e) { urlPath = req.url || "/"; }
  if (urlPath === "/") urlPath = "/index.html";

  // API：列出根目录图片
  if (urlPath === "/api/photos") {
    const body = JSON.stringify({ photos: scanRootPhotos() });
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    res.end(req.method === "HEAD" ? undefined : body);
    return;
  }

  // 静态文件：限制在根目录内，防止路径穿越；同时拒绝 .git/.claude 等隐藏文件
  const fp = path.resolve(ROOT, "." + urlPath);
  if (fp !== ROOT && !fp.startsWith(ROOT + path.sep)) {
    sendText(res, 403, "403 Forbidden");
    return;
  }
  const rel = path.relative(ROOT, fp);
  if (rel.split(path.sep).some((seg) => seg.startsWith("."))) {
    sendText(res, 404, "404 Not Found");
    return;
  }
  serveStatic(req, res, fp, urlPath);
});

server.on("error", (err) => {
  if (err.code === "EADDRINUSE") {
    console.error(`❌ 端口 ${PORT} 已被占用，可用其他端口启动：PORT=5174 node server.js`);
  } else {
    console.error("❌ 服务器启动失败：", err);
  }
  process.exitCode = 1;
});

server.listen(PORT, HOST, () => {
  console.log(`✅ Server running at http://${HOST === "0.0.0.0" ? "127.0.0.1" : HOST}:${PORT}`);
  const n = scanRootPhotos().length;
  console.log(`🖼️  根目录检测到 ${n} 张图片，将自动挂到树上`);
});
