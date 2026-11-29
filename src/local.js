import http from "node:http";
import { Readable } from "node:stream";
import { createHash, randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { readFile, writeFile, mkdir, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import worker from "./index.js";
import { certificateApi } from "./certificates.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);

async function loadEnv() {
  try {
    const raw = await readFile(path.join(process.cwd(), ".env"), "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const match = line.match(/^\s*([A-Za-z_][\w]*)\s*=\s*(.*)\s*$/);
      if (!match || Object.hasOwn(process.env, match[1])) continue;
      let value = match[2].trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
      process.env[match[1]] = value;
    }
  } catch (error) { if (error.code !== "ENOENT") throw error; }
}

function createDatabase(filename) {
  const db = new DatabaseSync(filename);
  db.exec("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;");
  return {
    raw: db,
    prepare(sql) {
      const statement = db.prepare(sql);
      let params = [];
      return {
        bind(...values) { params = values; return this; },
        first(...values) { return statement.get(...(values.length ? values : params)) || null; },
        all(...values) { return { results: statement.all(...(values.length ? values : params)) }; },
        run(...values) {
          const result = statement.run(...(values.length ? values : params));
          return { meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid || 0) } };
        }
      };
    },
    close() { db.close(); }
  };
}

async function applyMigrations(database) {
  const { readdir } = await import("node:fs/promises");
  const dir = path.join(root, "migrations");
  database.raw.exec("CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)");
  const files = (await readdir(dir)).filter(name => /^\d+.*\.sql$/.test(name)).sort();
  for (const name of files) {
    if (database.raw.prepare("SELECT name FROM _migrations WHERE name=?").get(name)) continue;
    const sql = await readFile(path.join(dir, name), "utf8");
    database.raw.exec("BEGIN");
    try {
      database.raw.exec(sql);
      database.raw.prepare("INSERT INTO _migrations(name) VALUES(?)").run(name);
      database.raw.exec("COMMIT");
      console.log(`[db] 已应用迁移 ${name}`);
    } catch (error) {
      database.raw.exec("ROLLBACK");
      throw new Error(`数据库迁移 ${name} 失败：${error.message}`);
    }
  }
}

function safePath(base, key) {
  const resolved = path.resolve(base, ...String(key).split("/"));
  if (!resolved.startsWith(`${path.resolve(base)}${path.sep}`)) throw new Error("Invalid storage key");
  return resolved;
}
function etag(buffer) { return `"${createHash("sha256").update(buffer).digest("hex")}"`; }
function metadataHeaders(metadata = {}) {
  const headers = new Headers();
  if (metadata.contentType) headers.set("Content-Type", metadata.contentType);
  if (metadata.cacheControl) headers.set("Cache-Control", metadata.cacheControl);
  if (metadata.contentDisposition) headers.set("Content-Disposition", metadata.contentDisposition);
  if (metadata.contentEncoding) headers.set("Content-Encoding", metadata.contentEncoding);
  if (metadata.contentLanguage) headers.set("Content-Language", metadata.contentLanguage);
  if (metadata.expires) headers.set("Expires", metadata.expires);
  return headers;
}
function createDiskBucket(base) {
  const metadataPath = file => `${file}.meta.json`;
  return {
    async put(key, value, options = {}) {
      const file = safePath(base, key), data = Buffer.from(await value.arrayBuffer());
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, data);
      await writeFile(metadataPath(file), JSON.stringify({ httpMetadata: options.httpMetadata || {}, customMetadata: options.customMetadata || {} }));
      return { key, size: data.length, etag: etag(data) };
    },
    async head(key) {
      const file = safePath(base, key);
      try {
        const [info, meta] = await Promise.all([
          stat(file), readFile(metadataPath(file), "utf8").then(JSON.parse).catch(() => ({}))
        ]);
        return { key, size: info.size, httpMetadata: meta.httpMetadata || {}, customMetadata: meta.customMetadata || {} };
      } catch (error) { if (error.code === "ENOENT") return null; throw error; }
    },
    async get(key, options = {}) {
      const file = safePath(base, key);
      try {
        const [full, meta] = await Promise.all([
          readFile(file), readFile(metadataPath(file), "utf8").then(JSON.parse).catch(() => ({}))
        ]);
        const headers = metadataHeaders(meta.httpMetadata);
        const body = options.range ? full.subarray(options.range.offset, options.range.offset + options.range.length) : full;
        return { key, size: full.length, body, httpEtag: etag(full), httpMetadata: meta.httpMetadata || {}, customMetadata: meta.customMetadata || {}, writeHttpMetadata(target) { for (const [k, v] of headers) target.set(k, v); } };
      } catch (error) { if (error.code === "ENOENT") return null; throw error; }
    },
    async delete(key) {
      const file = safePath(base, key);
      await Promise.all([unlink(file).catch(error => { if (error.code !== "ENOENT") throw error; }), unlink(metadataPath(file)).catch(error => { if (error.code !== "ENOENT") throw error; })]);
    }
  };
}
function createMemoryCache() {
  const store = new Map();
  return {
    async match(request) {
      const key = typeof request === "string" ? request : request.url, item = store.get(key);
      if (!item) return undefined;
      if (item.expires && item.expires < Date.now()) { store.delete(key); return undefined; }
      return new Response(Buffer.from(item.body), { status: item.status, headers: item.headers });
    },
    async put(request, response) {
      const key = typeof request === "string" ? request : request.url;
      const headers = Object.fromEntries(response.headers), body = Buffer.from(await response.arrayBuffer());
      const cacheControl = response.headers.get("Cache-Control") || "", age = cacheControl.match(/(?:s-maxage|max-age)=(\d+)/);
      store.set(key, { body, headers, status: response.status, expires: age ? Date.now() + Number(age[1]) * 1000 : Date.now() + 3600000 });
    },
    async delete(request) { return store.delete(typeof request === "string" ? request : request.url); }
  };
}

const mimeTypes = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".ico": "image/x-icon", ".woff2": "font/woff2", ".woff": "font/woff",
  ".txt": "text/plain; charset=utf-8", ".xml": "application/xml; charset=utf-8", ".pdf": "application/pdf"
};
async function createAssets() {
  const publicDir = path.join(root, "public");
  return { async fetch(request) {
    let pathname;
    try { pathname = decodeURIComponent(new URL(request.url).pathname); } catch { return new Response("Bad request", { status: 400 }); }
    if (pathname === "/") pathname = "/index.html";
    if (pathname.endsWith("/")) pathname += "index.html";
    const file = path.resolve(publicDir, `.${pathname}`);
    if (!file.startsWith(`${publicDir}${path.sep}`)) return new Response("Not found", { status: 404 });
    try {
      const data = await readFile(file);
      return new Response(request.method === "HEAD" ? null : data, { headers: { "Content-Type": mimeTypes[path.extname(file).toLowerCase()] || "application/octet-stream", "X-Content-Type-Options": "nosniff" } });
    } catch (error) { if (error.code === "ENOENT" || error.code === "EISDIR") return new Response("Not found", { status: 404 }); throw error; }
  }};
}

async function createMailer() {
  const provider = (process.env.MAIL_PROVIDER || "console").toLowerCase();
  if (provider === "console") return async message => { console.log("\n[mail:console]", { to: message.to, subject: message.subject }, "\n", message.text, "\n"); };
  if (provider === "resend" && process.env.RESEND_API_KEY) return null; // Worker-compatible REST sender handles this provider.
  if (provider !== "smtp") throw new Error("MAIL_PROVIDER 仅支持 console、smtp 或 resend");
  if (!process.env.SMTP_HOST || !process.env.SMTP_USER || !process.env.SMTP_PASS) throw new Error("SMTP 模式需要配置 SMTP_HOST、SMTP_USER、SMTP_PASS");
  const nodemailer = require("nodemailer");
  const port = Number(process.env.SMTP_PORT || 465), secure = process.env.SMTP_SECURE ? process.env.SMTP_SECURE === "true" : port === 465;
  const transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST, port, secure, requireTLS: !secure && port === 587,
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
    tls: { rejectUnauthorized: process.env.SMTP_TLS_REJECT_UNAUTHORIZED !== "false" },
    connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 30000
  });
  await transporter.verify();
  console.log(`[mail] SMTP 已连接 ${process.env.SMTP_HOST}:${port}`);
  return message => transporter.sendMail({ from: process.env.MAIL_FROM || process.env.SMTP_USER, to: message.to, subject: message.subject, html: message.html, text: message.text });
}

await loadEnv();
const dataDir = path.resolve(process.env.DATA_DIR || path.join(process.cwd(), "data"));
await mkdir(dataDir, { recursive: true });
const database = createDatabase(path.resolve(process.env.DATABASE_PATH || path.join(dataDir, "jigen-cdn.sqlite")));
await applyMigrations(database);
const mailer = await createMailer();
const adminToken = process.env.ADMIN_TOKEN || randomBytes(32).toString("hex");
if (!process.env.ADMIN_TOKEN) console.warn(`\n[安全提示] 未设置 ADMIN_TOKEN，已为本次启动生成管理员令牌：\n${adminToken}\n请写入 .env 并重启服务。\n`);
const env = {
  LOCAL: true, DEPLOYMENT_MODE: process.env.DEPLOYMENT_MODE || "local", CAPTCHA_LENGTH: process.env.CAPTCHA_LENGTH || "4", TURNSTILE_SITE_KEY: process.env.TURNSTILE_SITE_KEY || "", TURNSTILE_SECRET_KEY: process.env.TURNSTILE_SECRET_KEY || "", TURNSTILE_HOSTNAME: process.env.TURNSTILE_HOSTNAME || "", DB: database, BUCKET: createDiskBucket(path.resolve(process.env.STORAGE_DIR || path.join(dataDir, "objects"))),
  CACHE: createMemoryCache(), ASSETS: await createAssets(), ADMIN_TOKEN: adminToken,
  ADMIN_EMAIL: process.env.ADMIN_EMAIL || "", MAX_UPLOAD_MB: process.env.MAX_UPLOAD_MB || "25",
  PUBLIC_BASE_URL: process.env.PUBLIC_BASE_URL || "", CF_API_TOKEN: process.env.CF_API_TOKEN || "", CF_ZONE_ID: process.env.CF_ZONE_ID || "",
  RESEND_API_KEY: process.env.RESEND_API_KEY || "", MAIL_FROM: process.env.MAIL_FROM || process.env.SMTP_USER || "次元CDN <no-reply@example.com>",
  SMTP_RELAY_TOKEN: process.env.SMTP_RELAY_TOKEN || "", COOKIE_SECURE: process.env.COOKIE_SECURE || "false", MAILER: mailer
};
const port = Number(process.env.PORT || 3000), host = process.env.HOST || "0.0.0.0";
const server = http.createServer(async (incoming, outgoing) => {
  try {
    const protocol = incoming.headers["x-forwarded-proto"]?.split(",")[0] || "http";
    const origin = `${protocol}://${incoming.headers.host || `localhost:${port}`}`;
    const init = { method: incoming.method, headers: incoming.headers };
    if (!['GET', 'HEAD'].includes(incoming.method || "GET")) { init.body = Readable.toWeb(incoming); init.duplex = "half"; }
    const request = new Request(new URL(incoming.url || "/", origin), init);
    let response;
    const pathname = new URL(request.url).pathname;
    if (pathname.startsWith("/api/local/certificate")) {
      if (incoming.headers["x-admin-token"] !== adminToken) response = Response.json({ error: "管理员认证失败" }, { status: 401 });
      else {
        try { response = await certificateApi(request, new URL(request.url)); }
        catch (error) {
          console.error("Certificate API error:", error);
          response = Response.json({ error: error.message || "证书操作失败" }, { status: 400 });
        }
        if (!response) response = Response.json({ error: "证书 API 路由不存在" }, { status: 404 });
      }
    }
    if (!response) response = await worker.fetch(request, env, { waitUntil(promise) { Promise.resolve(promise).catch(error => console.error("Background task:", error)); } });
    outgoing.statusCode = response.status;
    for (const [name, value] of response.headers) outgoing.setHeader(name, value);
    if (typeof response.headers.getSetCookie === "function") outgoing.setHeader("Set-Cookie", response.headers.getSetCookie());
    if (incoming.method === "HEAD" || !response.body) return outgoing.end();
    Readable.fromWeb(response.body).on("error", error => { console.error(error); outgoing.destroy(error); }).pipe(outgoing);
  } catch (error) {
    console.error("HTTP handler error:", error);
    if (!outgoing.headersSent) { outgoing.statusCode = 500; outgoing.setHeader("Content-Type", "application/json; charset=utf-8"); outgoing.end(JSON.stringify({ error: "服务器内部错误" })); }
    else outgoing.destroy(error);
  }
});
server.listen(port, host, () => {
  console.log(`\n次元CDN 本地服务已启动：http://localhost:${port}`);
  console.log(`管理员登录入口：http://localhost:${port}/admin/login`);
  console.log(`数据目录：${dataDir}`);
  console.log(`邮件服务：${process.env.MAIL_PROVIDER || "console"}`);
});
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => server.close(() => { database.close(); process.exit(0); }));
