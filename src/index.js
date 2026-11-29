const COOKIE = "cdn_session";
const SESSION_SECONDS = 7 * 86400;
const MAX_NAME = 100;

const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), {
  status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers }
});
const fail = (message, status = 400) => json({ error: message }, status);
const now = () => Math.floor(Date.now() / 1000);
const uuid = () => crypto.randomUUID();
const toHex = bytes => [...new Uint8Array(bytes)].map(v => v.toString(16).padStart(2, "0")).join("");
const fromBytes = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
const randomToken = (size = 32) => { const b = new Uint8Array(size); crypto.getRandomValues(b); return fromBytes(b); };
const randomCode = () => String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, "0");
const hash = async value => toHex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));

async function passwordHash(password, salt) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt: new TextEncoder().encode(salt), iterations: 180000, hash: "SHA-256" }, key, 256);
  return toHex(bits);
}
function constantEqual(a = "", b = "") {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}
async function body(request) { try { return await request.json(); } catch { return null; } }
function cookieValue(request, name) {
  const raw = request.headers.get("Cookie") || "";
  for (const part of raw.split(";")) { const i = part.indexOf("="); if (i > -1 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim(); }
  return "";
}
function sessionCookie(token, maxAge = SESSION_SECONDS, secure = true) {
  return `${COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; ${secure ? "Secure; " : ""}SameSite=Lax; Max-Age=${maxAge}`;
}
const isLocal = env => env.LOCAL === true || env.LOCAL === "true";
function turnstileEnabled(env) {
  const mode = String(env.DEPLOYMENT_MODE || (isLocal(env) ? "local" : "cloudflare")).toLowerCase();
  return (mode === "docker" || mode === "cloudflare") && !!(env.TURNSTILE_SITE_KEY && env.TURNSTILE_SECRET_KEY);
}
function captchaLength(env) { return Number(env.CAPTCHA_LENGTH) === 6 ? 6 : 4; }
function randomInt(max) { const n = new Uint32Array(1); crypto.getRandomValues(n); return n[0] % max; }
const CAPTCHA_FONT = {
  "0":["01110","10001","10011","10101","11001","10001","01110"],
  "1":["00100","01100","00100","00100","00100","00100","01110"],
  "2":["01110","10001","00001","00010","00100","01000","11111"],
  "3":["11110","00001","00001","01110","00001","00001","11110"],
  "4":["00010","00110","01010","10010","11111","00010","00010"],
  "5":["11111","10000","10000","11110","00001","00001","11110"],
  "6":["01110","10000","10000","11110","10001","10001","01110"],
  "7":["11111","00001","00010","00100","01000","01000","01000"],
  "8":["01110","10001","10001","01110","10001","10001","01110"],
  "9":["01110","10001","10001","01111","00001","00001","01110"]
};
function pngCrc32(data) {
  let crc=0xffffffff;
  for(const byte of data){crc^=byte;for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0)}
  return (crc^0xffffffff)>>>0;
}
function pngU32(value){return new Uint8Array([(value>>>24)&255,(value>>>16)&255,(value>>>8)&255,value&255])}
function pngChunk(type,data){
  const name=new TextEncoder().encode(type), payload=new Uint8Array(name.length+data.length);payload.set(name);payload.set(data,name.length);
  const crc=pngU32(pngCrc32(payload)), out=new Uint8Array(4+payload.length+4);out.set(pngU32(data.length),0);out.set(payload,4);out.set(crc,4+payload.length);return out;
}
function concatBytes(...arrays){const out=new Uint8Array(arrays.reduce((n,a)=>n+a.length,0));let offset=0;for(const a of arrays){out.set(a,offset);offset+=a.length}return out;}
function toBase64(bytes){let binary="";for(let i=0;i<bytes.length;i+=0x8000)binary+=String.fromCharCode(...bytes.subarray(i,i+0x8000));return btoa(binary)}
function pixel(pixels,width,height,x,y,color,alpha=255){
  x=Math.round(x);y=Math.round(y);if(x<0||y<0||x>=width||y>=height)return;const at=(y*width+x)*4,a=alpha/255,inv=1-a;
  pixels[at]=Math.round(color[0]*a+pixels[at]*inv);pixels[at+1]=Math.round(color[1]*a+pixels[at+1]*inv);pixels[at+2]=Math.round(color[2]*a+pixels[at+2]*inv);pixels[at+3]=255;
}
function line(pixels,w,h,x0,y0,x1,y1,color,alpha=110){
  let dx=Math.abs(x1-x0),sx=x0<x1?1:-1,dy=-Math.abs(y1-y0),sy=y0<y1?1:-1,err=dx+dy;
  while(true){pixel(pixels,w,h,x0,y0,color,alpha);if(x0===x1&&y0===y1)break;const e=2*err;if(e>=dy){err+=dy;x0+=sx}if(e<=dx){err+=dx;y0+=sy}}
}
async function makeCaptchaPng(code){
  const width=code.length===6?184:148,height=64,pixels=new Uint8Array(width*height*4);
  for(let i=0;i<pixels.length;i+=4){pixels[i]=255;pixels[i+1]=246;pixels[i+2]=249;pixels[i+3]=255}
  const noise=[[231,177,190],[218,199,207],[242,201,211]];
  for(let i=0;i<7;i++)line(pixels,width,height,randomInt(width),randomInt(height),randomInt(width),randomInt(height),noise[randomInt(noise.length)],65+randomInt(55));
  for(let i=0;i<90;i++)pixel(pixels,width,height,randomInt(width),randomInt(height),noise[randomInt(noise.length)],70+randomInt(100));
  const scale=4,glyphW=20,glyphH=28,space=code.length===6?6:8,total=code.length*glyphW+(code.length-1)*space,start=(width-total)/2;
  const colors=[[185,104,128],[199,111,137],[169,101,123],[181,111,133]];
  for(let i=0;i<code.length;i++){
    const rows=CAPTCHA_FONT[code[i]],left=start+i*(glyphW+space)+randomInt(3)-1,top=17+randomInt(5)-2,angle=(randomInt(19)-9)*Math.PI/180,cx=left+glyphW/2,cy=top+glyphH/2,color=colors[randomInt(colors.length)];
    for(let gy=0;gy<7;gy++)for(let gx=0;gx<5;gx++)if(rows[gy][gx]==="1"){
      for(let py=0;py<scale;py++)for(let px=0;px<scale;px++){
        const x=left+gx*scale+px+0.5-cx,y=top+gy*scale+py+0.5-cy;
        const rx=cx+x*Math.cos(angle)-y*Math.sin(angle),ry=cy+x*Math.sin(angle)+y*Math.cos(angle);
        pixel(pixels,width,height,rx,ry,color,245);
      }
    }
  }
  const scan=new Uint8Array((width*4+1)*height);
  for(let y=0;y<height;y++){const at=y*(width*4+1);scan[at]=0;scan.set(pixels.subarray(y*width*4,(y+1)*width*4),at+1)}
  const stream=new CompressionStream("deflate"),writer=stream.writable.getWriter();await writer.write(scan);await writer.close();
  const compressed=new Uint8Array(await new Response(stream.readable).arrayBuffer());
  const ihdr=concatBytes(pngU32(width),pngU32(height),new Uint8Array([8,6,0,0,0]));
  const png=concatBytes(new Uint8Array([137,80,78,71,13,10,26,10]),pngChunk("IHDR",ihdr),pngChunk("IDAT",compressed),pngChunk("IEND",new Uint8Array()));
  return `data:image/png;base64,${toBase64(png)}`;
}
async function createCaptcha(env) {
  if (turnstileEnabled(env)) return json({ mode: "turnstile", siteKey: String(env.TURNSTILE_SITE_KEY), expiresIn: 300 });
  const id=uuid(), length=captchaLength(env), code=String(randomInt(10 ** length)).padStart(length,"0");
  await env.DB.prepare("DELETE FROM captcha_challenges WHERE expires_at<?").bind(now()).run();
  await env.DB.prepare("INSERT INTO captcha_challenges(id,code_hash,expires_at,attempts) VALUES(?,?,?,0)")
    .bind(id,await hash(`${id}:${code}`),now()+300).run();
  return json({ mode: "image", id, image: await makeCaptchaPng(code), length, expiresIn: 300 });
}
async function verifyCaptcha(request, env, data) {
  if (turnstileEnabled(env)) {
    const token=String(data?.turnstileToken || "");
    if (!token || token.length>2048) return false;
    try {
      const payload={ secret: env.TURNSTILE_SECRET_KEY, response: token };
      const ip=request.headers.get("CF-Connecting-IP") || request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim();
      if (ip) payload.remoteip=ip;
      const response=await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify",{
        method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)
      });
      if (!response.ok) return false;
      const result=await response.json();
      if (!result.success) return false;
      const expected=String(env.TURNSTILE_HOSTNAME || "").trim().toLowerCase();
      return !expected || String(result.hostname || "").toLowerCase()===expected;
    } catch(error) { console.error("Turnstile verification failed:",error); return false; }
  }
  const id=String(data?.captchaId || "").trim(), code=String(data?.captchaCode || "").trim();
  if (!/^[\w-]{20,80}$/.test(id) || !new RegExp(`^\\d{${captchaLength(env)}}$`).test(code)) return false;
  const item=await env.DB.prepare("SELECT code_hash,expires_at,attempts FROM captcha_challenges WHERE id=?").bind(id).first();
  if (!item || Number(item.expires_at)<now() || Number(item.attempts)>=5) return false;
  if (!constantEqual(await hash(`${id}:${code}`),item.code_hash)) {
    await env.DB.prepare("UPDATE captcha_challenges SET attempts=attempts+1 WHERE id=? AND attempts<5").bind(id).run();
    return false;
  }
  const removed=await env.DB.prepare("DELETE FROM captcha_challenges WHERE id=? AND expires_at>=? AND attempts<5").bind(id,now()).run();
  return Number(removed?.meta?.changes || 0)===1;
}
async function captchaGate(request, env, data) {
  return await verifyCaptcha(request,env,data) ? null : fail("人机验证未通过，请重新完成验证码",400);
}

async function sendMail(env, message) {
  if (typeof env.MAILER === "function") return env.MAILER(message);
  if (env.RESEND_API_KEY) {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: env.MAIL_FROM, to: [message.to], subject: message.subject, html: message.html, text: message.text })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || result.error) throw new Error(result.message || result.error?.message || result.name || "Resend 邮件发送失败");
    return result;
  }
  if (env.SMTP_RELAY_URL) {
    const response = await fetch(env.SMTP_RELAY_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(env.SMTP_RELAY_TOKEN ? { Authorization: `Bearer ${env.SMTP_RELAY_TOKEN}` } : {}) },
      body: JSON.stringify(message)
    });
    if (!response.ok) throw new Error(`SMTP 中继发送失败 (${response.status})`);
    return response.json().catch(() => ({}));
  }
  throw new Error("邮件服务尚未配置，请设置 RESEND_API_KEY 或 SMTP_RELAY_URL。");
}
function escapeHtml(value = "") {
  return String(value).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function mailTemplate(title, intro, code, footer = "如非本人操作，请忽略此邮件。") {
  const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><body style="margin:0;background:#f4f6f9;font-family:Arial,'Microsoft YaHei',sans-serif;color:#665e63;padding:28px 14px"><main style="max-width:440px;margin:20px auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;box-shadow:0 8px 28px #20334a12"><div style="height:4px;background:linear-gradient(90deg,#1769aa,#8db7db,#1769aa)"></div><section style="padding:32px 26px"><p style="text-align:center;color:#1769aa;font-size:12px;letter-spacing:2px">JIGEN CDN</p><h1 style="font-size:23px;text-align:center;color:#1769aa">${escapeHtml(title)}</h1><p style="font-size:14px;line-height:1.9">${escapeHtml(intro)}</p>${code ? `<div style="margin:22px 0;padding:22px 8px;text-align:center;border-radius:12px;background:#eef5fb;border:1px solid #d9e8f5"><div style="font-size:11px;letter-spacing:2px;color:#a59ba0">VERIFICATION CODE</div><strong style="display:block;margin-top:12px;font:700 32px/1.5 Consolas,monospace;letter-spacing:7px;color:#1769aa">${escapeHtml(code)}</strong></div>` : ""}<p style="font-size:12px;line-height:1.9;color:#91878d">${escapeHtml(footer)}</p></section></main><p style="text-align:center;color:#fff;text-shadow:0 1px 4px #333;font-size:11px">由 次元CDN 提供服务</p></body></html>`;
  return { html, text: `${title}\n\n${intro}\n${code ? `验证码：${code}\n` : ""}${footer}` };
}
async function sendVerification(env, email, code, purpose) {
  const isReset = purpose === "reset";
  const title = isReset ? "重置登录密码" : "验证邮箱地址";
  const intro = isReset ? "你正在申请重置次元CDN 账户密码，请输入以下验证码完成操作。" : "感谢申请次元CDN。请使用以下验证码验证邮箱，验证完成后管理员即可审核你的申请。";
  const template = mailTemplate(title, intro, code);
  return sendMail(env, { to: email, subject: `次元CDN · ${title}`, ...template });
}
async function notifyAdmin(env, subject, text) {
  if (!env.ADMIN_EMAIL) return;
  try { const template = mailTemplate(subject, text, "", "此邮件由 CDN 系统自动发送。"); await sendMail(env, { to: env.ADMIN_EMAIL, subject: `次元CDN · ${subject}`, ...template }); }
  catch (error) { console.error("Admin notification failed:", error); }
}
async function authenticate(request, env) {
  const authorization = request.headers.get("Authorization") || "";
  if (authorization.startsWith("Bearer cdn_")) {
    const raw = authorization.slice(7);
    const key = await env.DB.prepare("SELECT k.id,k.user_id,a.email,a.status FROM api_keys k JOIN accounts a ON a.id=k.user_id WHERE k.key_hash=?").bind(await hash(raw)).first();
    if (!key || key.status !== "active") return null;
    await env.DB.prepare("UPDATE api_keys SET last_used_at=datetime('now') WHERE id=?").bind(key.id).run();
    return { id: key.user_id, email: key.email, authType: "key" };
  }
  const token = cookieValue(request, COOKIE);
  if (!token) return null;
  const session = await env.DB.prepare("SELECT s.user_id,a.email,a.status FROM sessions s JOIN accounts a ON a.id=s.user_id WHERE s.token_hash=? AND s.expires_at>?").bind(await hash(token), now()).first();
  return session && session.status === "active" ? { id: session.user_id, email: session.email, authType: "session" } : null;
}
function safeFilename(name) {
  const base = String(name || "file").split(/[\\/]/).pop().normalize("NFKC");
  const clean = base.replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^\.+/, "").replace(/\.{2,}/g, ".").slice(0, MAX_NAME);
  return clean || "file";
}
function publicUrl(request, key, env) {
  const base = String(env.PUBLIC_BASE_URL || new URL(request.url).origin).replace(/\/$/, "");
  return `${base}/cdn/${key.split("/").map(encodeURIComponent).join("/")}`;
}
function isPrivateNodeHost(hostname) {
  const host = String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host === "::1" || host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe80:")) return true;
  const parts = host.split(".").map(Number);
  if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = parts;
  return a === 0 || a === 10 || a === 127 || a === 169 && b === 254 || a === 172 && b >= 16 && b <= 31 || a === 192 && b === 168 || a === 100 && b >= 64 && b <= 127;
}
function normalizeNodeInput(data, env) {
  const name = String(data?.name || "").trim().slice(0, 80);
  const region = String(data?.region || "").trim().slice(0, 40);
  const rawUrl = String(data?.baseUrl || data?.base_url || "").trim();
  const weight = Number(data?.weight ?? 1);
  if (!name) throw new Error("请填写节点名称");
  if (!Number.isInteger(weight) || weight < 1 || weight > 100) throw new Error("节点权重必须为 1–100 的整数");
  let url;
  try { url = new URL(rawUrl); } catch { throw new Error("节点地址格式无效"); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || !['', '/'].includes(url.pathname)) throw new Error("节点地址只允许填写完整的 HTTP(S) 域名，不含路径、参数或凭据");
  if (!isLocal(env) && (url.protocol !== "https:" || isPrivateNodeHost(url.hostname))) throw new Error("公网节点必须使用 HTTPS 公网域名");
  return { name, region, baseUrl: url.origin, weight, enabled: data?.enabled === false || data?.enabled === 0 ? 0 : 1 };
}
const CDN_NODE_HEALTH_TTL = 3000;
const cdnNodeHealthCache = new Map();
async function canNodeServe(baseUrl, key) {
  const cacheKey = `${baseUrl}|${key}`;
  const cached = cdnNodeHealthCache.get(cacheKey);
  if (cached && Date.now() - cached.at < (cached.ok ? CDN_NODE_HEALTH_TTL : 1000)) return cached.ok;
  let ok = false;
  try {
    const probe = new URL("/api/node/health", baseUrl);
    probe.searchParams.set("key", key);
    const response = await fetch(probe, { headers: { Accept: "application/json" }, cache: "no-store", redirect: "manual", signal: AbortSignal.timeout(1200) });
    const data = await response.json();
    ok = response.ok && data.ok === true && data.database === "ok" && data.storage === "ok" && data.objectAvailable === true;
  } catch { ok = false; }
  cdnNodeHealthCache.set(cacheKey, { at: Date.now(), ok });
  if (cdnNodeHealthCache.size > 2000) cdnNodeHealthCache.delete(cdnNodeHealthCache.keys().next().value);
  return ok;
}
async function routeCdnNode(request, env, key) {
  const current = new URL(request.url);
  if (current.searchParams.get("__jigen_node") === "1") return null;
  const { results = [] } = await env.DB.prepare("SELECT name,base_url,weight FROM cdn_nodes WHERE enabled=1 ORDER BY created_at ASC").all();
  const candidates = results.filter(node => {
    try { return Number(node.weight) > 0 && ['http:', 'https:'].includes(new URL(node.base_url).protocol); }
    catch { return false; }
  });
  if (!candidates.length) return null;
  const totalWeight = candidates.reduce((sum, node) => sum + Number(node.weight || 1), 0);
  let slot = Number.parseInt((await hash(key)).slice(0, 8), 16) % totalWeight;
  let start = 0;
  for (let i = 0; i < candidates.length; i++) {
    slot -= Number(candidates[i].weight || 1);
    if (slot < 0) { start = i; break; }
  }
  for (let offset = 0; offset < Math.min(candidates.length, 4); offset++) {
    const node = candidates[(start + offset) % candidates.length];
    let nodeOrigin;
    try { nodeOrigin = new URL(node.base_url).origin; } catch { continue; }
    if (nodeOrigin === current.origin) return null;
    if (!(await canNodeServe(node.base_url, key))) continue;
    const target = new URL(`/cdn/${key.split("/").map(encodeURIComponent).join("/")}`, node.base_url);
    current.searchParams.forEach((value, name) => { if (name !== "__jigen_node") target.searchParams.append(name, value); });
    target.searchParams.set("__jigen_node", "1");
    return new Response(null, { status: 307, headers: { Location: target.href, "Cache-Control": "no-store", "X-CDN-Route": "node", "X-CDN-Node": String(node.name || node.base_url) } });
  }
  return null;
}
function cacheKeyFor(url) { return new Request(`${url.origin}${url.pathname}`, { method: "GET" }); }
function etagMatches(header, etag) { return !!header && header.split(",").some(v => v.trim() === "*" || v.trim().replace(/^W\//, "") === etag); }
function withCacheStatus(response, status) {
  const headers = new Headers(response.headers); headers.set("X-CDN-Cache", status);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
async function purgeCache(request, env, key) {
  const assetUrl = publicUrl(request, key, env);
  if (env.CF_API_TOKEN && env.CF_ZONE_ID) {
    const response = await fetch(`https://api.cloudflare.com/client/v4/zones/${env.CF_ZONE_ID}/purge_cache`, {
      method: "POST", headers: { Authorization: `Bearer ${env.CF_API_TOKEN}`, "Content-Type": "application/json" }, body: JSON.stringify({ files: [assetUrl] })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.success) throw new Error(result.errors?.[0]?.message || "Cloudflare 全局缓存清理失败");
    return "global";
  }
  const cache = env.CACHE || caches.default;
  await cache.delete(new Request(assetUrl));
  return isLocal(env) ? "local" : new URL(request.url).hostname.endsWith(".workers.dev") ? "preview" : "edge";
}
async function serveFile(request, env, ctx) {
  const method = request.method;
  if (method !== "GET" && method !== "HEAD") return fail("Method not allowed", 405);
  let key;
  try { key = new URL(request.url).pathname.slice(5).split("/").map(decodeURIComponent).join("/"); }
  catch { return fail("Invalid file path", 400); }
  if (!key || key.includes("..") || key.includes("\\") || key.includes("\0")) return fail("Invalid file path", 400);
  const nodeRedirect = await routeCdnNode(request, env, key);
  if (nodeRedirect) return nodeRedirect;
  const rangeHeader = request.headers.get("Range");
  if (rangeHeader && method === "GET") {
    const head = await env.BUCKET.head(key);
    if (!head) return new Response("Not found", { status: 404 });
    const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
    if (!match || (!match[1] && !match[2])) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${head.size}` } });
    const start = match[1] ? Number(match[1]) : Math.max(0, head.size - Number(match[2]));
    const end = match[2] && match[1] ? Math.min(Number(match[2]), head.size - 1) : head.size - 1;
    if (start >= head.size || end < start) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${head.size}` } });
    const length = end - start + 1, obj = await env.BUCKET.get(key, { range: { offset: start, length } });
    const headers = new Headers(); obj.writeHttpMetadata(headers);
    headers.set("Content-Range", `bytes ${start}-${end}/${head.size}`); headers.set("Content-Length", String(length));
    headers.set("Accept-Ranges", "bytes"); headers.set("Access-Control-Allow-Origin", "*"); headers.set("X-Content-Type-Options", "nosniff");
    const cacheControl = headers.get("Cache-Control") || "public, max-age=3600";
    if (/^(text\/html|application\/xhtml\+xml|image\/svg\+xml)/i.test(headers.get("Content-Type") || "")) {
      headers.set("Content-Type", "application/octet-stream");
      headers.set("Content-Disposition", "attachment");
    }
    headers.set("ETag", obj.httpEtag || "");
    headers.set("Cache-Control", cacheControl);
    return new Response(obj.body, { status: 206, headers });
  }
  const url = new URL(request.url), cacheKey = cacheKeyFor(url), cache = env.CACHE || caches.default;
  let cached;
  try { cached = await cache.match(cacheKey); } catch { cached = null; }
  if (cached) {
    const etag = cached.headers.get("ETag");
    if (etagMatches(request.headers.get("If-None-Match"), etag)) return new Response(null, { status: 304, headers: cached.headers });
    return withCacheStatus(method === "HEAD" ? new Response(null, { headers: cached.headers }) : cached, "HIT");
  }
  const obj = await env.BUCKET.get(key);
  if (!obj) return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
  const headers = new Headers(); obj.writeHttpMetadata(headers);
  const mime = headers.get("Content-Type") || "application/octet-stream";
  headers.set("Content-Type", mime);
  if (/^(text\/html|application\/xhtml\+xml|image\/svg\+xml)/i.test(mime)) { headers.set("Content-Type", "application/octet-stream"); headers.set("Content-Disposition", "attachment"); }
  headers.set("ETag", obj.httpEtag);
  const cacheControl = headers.get("Cache-Control") || "public, max-age=31536000, immutable";
  headers.set("Cache-Control", cacheControl);
  headers.set("Access-Control-Allow-Origin", "*"); headers.set("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
  headers.set("X-Content-Type-Options", "nosniff"); headers.set("Accept-Ranges", "bytes");
  const response = new Response(obj.body, { headers });
  if (etagMatches(request.headers.get("If-None-Match"), obj.httpEtag)) return new Response(null, { status: 304, headers });
  try { const pending = cache.put(cacheKey, response.clone()); if (ctx?.waitUntil) ctx.waitUntil(pending); else await pending; } catch { /* cache unavailable */ }
  return withCacheStatus(method === "HEAD" ? new Response(null, { headers }) : response, "MISS");
}
async function adminApi(request, env, url) {
  const configured = env.ADMIN_TOKEN || "", supplied = request.headers.get("X-Admin-Token") || "";
  if (!configured || !constantEqual(configured, supplied)) return fail("管理员验证失败", 401);
  if (request.method === "GET" && url.pathname === "/api/admin/nodes") {
    const { results = [] } = await env.DB.prepare("SELECT id,name,base_url,region,weight,enabled,created_at,updated_at FROM cdn_nodes ORDER BY created_at ASC").all();
    return json({ nodes: results });
  }
  if (request.method === "POST" && url.pathname === "/api/admin/nodes") {
    let node;
    try { node = normalizeNodeInput(await body(request), env); } catch (error) { return fail(error.message); }
    const count = await env.DB.prepare("SELECT COUNT(*) AS total FROM cdn_nodes").first();
    if (Number(count?.total || 0) >= 100) return fail("最多配置 100 个 CDN 节点", 409);
    const id = uuid();
    try {
      await env.DB.prepare("INSERT INTO cdn_nodes(id,name,base_url,region,weight,enabled) VALUES(?,?,?,?,?,?)").bind(id, node.name, node.baseUrl, node.region, node.weight, node.enabled).run();
      return json({ success: true, node: { id, ...node, base_url: node.baseUrl } }, 201);
    } catch (error) { return fail(/UNIQUE|constraint/i.test(error.message) ? "该节点地址已存在" : "节点保存失败"); }
  }
  const nodeMatch = /^\/api\/admin\/nodes\/([\w-]+)$/.exec(url.pathname);
  if (nodeMatch && request.method === "PATCH") {
    const existing = await env.DB.prepare("SELECT id,name,base_url,region,weight,enabled FROM cdn_nodes WHERE id=?").bind(nodeMatch[1]).first();
    if (!existing) return fail("节点不存在", 404);
    const data = await body(request) || {};
    let node;
    try { node = normalizeNodeInput({ ...existing, ...data, baseUrl: data.baseUrl ?? data.base_url ?? existing.base_url }, env); } catch (error) { return fail(error.message); }
    try {
      await env.DB.prepare("UPDATE cdn_nodes SET name=?,base_url=?,region=?,weight=?,enabled=?,updated_at=datetime('now') WHERE id=?").bind(node.name, node.baseUrl, node.region, node.weight, node.enabled, nodeMatch[1]).run();
      return json({ success: true, node: { id: nodeMatch[1], ...node, base_url: node.baseUrl } });
    } catch (error) { return fail(/UNIQUE|constraint/i.test(error.message) ? "该节点地址已存在" : "节点更新失败"); }
  }
  if (nodeMatch && request.method === "DELETE") {
    const result = await env.DB.prepare("DELETE FROM cdn_nodes WHERE id=?").bind(nodeMatch[1]).run();
    return result.meta.changes ? json({ success: true }) : fail("节点不存在", 404);
  }
  if (request.method === "GET" && url.pathname === "/api/admin/applications") {
    const { results = [] } = await env.DB.prepare("SELECT id,email,website,reason,created_at FROM accounts WHERE status='pending' AND email_verified_at IS NOT NULL ORDER BY created_at ASC").all();
    return json({ applications: results });
  }
  if (request.method === "GET" && url.pathname === "/api/admin/certificate-requests") {
    const { results = [] } = await env.DB.prepare("SELECT r.id,r.user_id,r.domain,r.contact_email,r.status,r.admin_note,r.created_at,r.updated_at,a.email AS account_email FROM certificate_requests r JOIN accounts a ON a.id=r.user_id ORDER BY CASE r.status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END,r.created_at ASC").all();
    return json({ requests: results });
  }
  if (request.method === "POST" && url.pathname === "/api/admin/mail-test") {
    const data = await body(request), to = String(data?.to || env.ADMIN_EMAIL || "").trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return fail("请填写有效的测试收件邮箱");
    try {
      const mail = mailTemplate("邮件服务测试成功", "你的次元CDN 邮件通道已成功发送测试邮件。", "", "此邮件用于确认 SMTP / Resend 配置可正常工作。");
      await sendMail(env, { to, subject: "次元CDN · 邮件服务测试", ...mail });
      return json({ success: true, message: `测试邮件已提交至 ${to}` });
    } catch (error) { console.error("Mail test failed:", error); return fail(error.message || "邮件发送失败", 502); }
  }
  if (request.method === "POST" && url.pathname === "/api/admin/certificates/revoked") {
    const data = await body(request), domain = String(data?.domain || "").trim().toLowerCase();
    if (!/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i.test(domain)) return fail("域名格式无效");
    const result = await env.DB.prepare("UPDATE certificate_requests SET status='approved',certificate_valid_to=NULL,certificate_domains=NULL,issued_at=NULL,admin_note='证书文件已移除，申请可重新签发',updated_at=datetime('now') WHERE domain=? AND status='issued'").bind(domain).run();
    return json({ success: true, updated: result.meta.changes });
  }
  const certMatch = /^\/api\/admin\/certificate-requests\/([\w-]+)\/(approve|reject|issued)$/.exec(url.pathname);
  if (request.method === "POST" && certMatch) {
    const status = certMatch[2] === "approve" ? "approved" : certMatch[2] === "issued" ? "issued" : "rejected";
    const data = await body(request), note = String(data?.note || "").trim().slice(0, 500);
    const result = status === "issued"
      ? await env.DB.prepare("UPDATE certificate_requests SET status=?,admin_note=?,certificate_valid_to=?,certificate_domains=?,issued_at=datetime('now'),updated_at=datetime('now') WHERE id=? AND status IN ('pending','approved')").bind(status, note, String(data?.validTo || "").slice(0, 80), String(data?.domains || "").slice(0, 1000), certMatch[1]).run()
      : await env.DB.prepare("UPDATE certificate_requests SET status=?,admin_note=?,updated_at=datetime('now') WHERE id=? AND status IN ('pending','approved')").bind(status, note, certMatch[1]).run();
    return result.meta.changes ? json({ success: true, status }) : fail("证书申请不存在或已处理", 404);
  }
  const match = /^\/api\/admin\/applications\/([\w-]+)\/(approve|reject)$/.exec(url.pathname);
  if (request.method === "POST" && match) {
    const status = match[2] === "approve" ? "active" : "rejected";
    const account = await env.DB.prepare("SELECT email FROM accounts WHERE id=? AND status='pending' AND email_verified_at IS NOT NULL").bind(match[1]).first();
    if (!account) return fail("申请不存在、邮箱未验证或已处理", 404);
    const result = await env.DB.prepare("UPDATE accounts SET status=? WHERE id=? AND status='pending'").bind(status, match[1]).run();
    if (!result.meta.changes) return fail("申请不存在或已处理", 404);
    const title = status === "active" ? "账号审核已通过" : "账号申请未通过";
    const note = status === "active" ? "你的 CDN 账号已通过审核，现在可以登录控制台并上传资源。" : "本次 CDN 账号申请未通过。如有疑问，请联系站点管理员。";
    let mailWarning = "";
    try { const mail = mailTemplate(title, note, ""); await sendMail(env, { to: account.email, subject: `次元CDN · ${title}`, ...mail }); }
    catch (error) { console.error("Application status email failed:", error); mailWarning = "状态已更新，但邮件通知发送失败，请检查邮件配置。"; }
    return json({ success: true, status, warning: mailWarning });
  }
  return fail("Not found", 404);
}
async function verifyCode(env, account, code, purpose) {
  return !!account && account.verification_purpose === purpose && account.verification_code_hash &&
    Number(account.verification_attempts || 0) < 5 && Number(account.verification_expires_at) >= now() &&
    constantEqual(await hash(`${account.email}:${code}`), account.verification_code_hash);
}
async function failedCodeMessage(env, account, purpose) {
  if (account && account.verification_purpose === purpose && account.verification_code_hash && Number(account.verification_expires_at) >= now()) {
    await env.DB.prepare("UPDATE accounts SET verification_attempts=verification_attempts+1 WHERE id=? AND verification_attempts<5").bind(account.id).run();
    const attempts = Number(account.verification_attempts || 0) + 1;
    return attempts >= 5 ? "验证码错误次数过多，请重新发送验证码" : "验证码错误或已过期";
  }
  return "验证码错误或已过期";
}
async function relayMail(request, env) {
  const configured = env.SMTP_RELAY_TOKEN || "";
  const supplied = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!configured || !constantEqual(configured, supplied)) return fail("Relay authorization failed", 401);
  if (typeof env.MAILER !== "function") return fail("SMTP relay is not configured", 503);
  const data = await body(request);
  const to = String(data?.to || "").trim();
  const subject = String(data?.subject || "").slice(0, 200);
  const html = String(data?.html || "").slice(0, 100000);
  const text = String(data?.text || "").slice(0, 20000);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to) || !subject || (!html && !text)) return fail("Invalid mail payload");
  try { await env.MAILER({ to, subject, html, text }); return json({ success: true }); }
  catch (error) { console.error("SMTP relay send failed:", error); return fail("SMTP relay send failed", 502); }
}

async function api(request, env, ctx) {
  const url = new URL(request.url), path = url.pathname;
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: {
    "Access-Control-Allow-Origin": url.origin, "Access-Control-Allow-Methods": "GET,POST,DELETE,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type,Authorization,X-Admin-Token", "Access-Control-Max-Age": "86400"
  }});
  if (path === "/api/captcha" && request.method === "GET") return await createCaptcha(env);
  if (path === "/api/node/health" && request.method === "GET") {
    const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET,HEAD,OPTIONS", "Cache-Control": "no-store" };
    try {
      await env.DB.prepare("SELECT 1 AS ok").first();
      await env.BUCKET.head("__jigen_health_probe__");
      const key = url.searchParams.get("key");
      if (key && (!key || key.length > 2048 || key.includes("..") || key.includes("\\") || key.includes("\0"))) return json({ ok: false, error: "invalid key" }, 400, cors);
      const objectAvailable = key ? !!(await env.BUCKET.head(key)) : undefined;
      return json({ ok: true, service: "jigen-cdn-node", version: "1.0.0", database: "ok", storage: "ok", ...(key ? { objectAvailable } : {}), checkedAt: new Date().toISOString() }, 200, cors);
    } catch { return json({ ok: false, database: "unavailable", storage: "unavailable" }, 503, cors); }
  }
  if (path === "/api/health" && request.method === "GET") return json({ ok: true, service: "次元CDN", captcha: turnstileEnabled(env) ? "turnstile" : "image", storage: isLocal(env) ? "local" : "cloudflare", mail: env.RESEND_API_KEY || env.MAILER || env.SMTP_RELAY_URL || (env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS) ? "configured" : "not-configured" });
  if (path === "/api/admin/auth" && request.method === "POST") { const data = await body(request), token = String(data?.token || ""); return env.ADMIN_TOKEN && constantEqual(env.ADMIN_TOKEN, token) ? json({ success: true }) : fail("管理员凭据无效", 401); }
  if (path.startsWith("/api/admin/")) return adminApi(request, env, url);

  if (path === "/api/apply" && request.method === "POST") {
    const data = await body(request), email = String(data?.email || "").trim().toLowerCase();
    const captchaError=await captchaGate(request,env,data); if(captchaError) return captchaError;
    const password = String(data?.password || ""), website = String(data?.website || "").trim().slice(0, 200), reason = String(data?.reason || "").trim().slice(0, 600);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail("请输入有效邮箱");
    if (password.length < 10 || password.length > 128) return fail("密码长度需为 10–128 位");
    if (reason.length < 5) return fail("请填写至少 5 个字符的用途说明");
    const id = uuid(), salt = randomToken(16), code = randomCode();
    try {
      await env.DB.prepare("INSERT INTO accounts(id,email,password_hash,password_salt,website,reason,verification_code_hash,verification_expires_at,verification_sent_at,verification_purpose) VALUES(?,?,?,?,?,?,?,?,?,?)")
        .bind(id, email, await passwordHash(password, salt), salt, website, reason, await hash(`${email}:${code}`), now() + 1200, now(), "verify").run();
      try { await sendVerification(env, email, code, "verify"); }
      catch (error) { await env.DB.prepare("DELETE FROM accounts WHERE id=?").bind(id).run(); console.error("Verification email failed:", error); return fail("验证码发送失败，请检查 SMTP / Resend 配置后重试", 502); }
      return json({ success: true, message: "验证码已发送，请验证邮箱后等待管理员审核。" }, 201);
    } catch (error) { return fail(String(error).includes("UNIQUE") ? "该邮箱已提交过申请或已注册" : "申请提交失败", 409); }
  }

  if (path === "/api/verify-email" && request.method === "POST") {
    const data = await body(request), email = String(data?.email || "").trim().toLowerCase(), code = String(data?.code || "").trim();
    const captchaError=await captchaGate(request,env,data); if(captchaError) return captchaError;
    if (!/^\d{6}$/.test(code)) return fail("请输入 6 位邮箱验证码");
    const account = await env.DB.prepare("SELECT id,email,status,verification_code_hash,verification_expires_at,verification_purpose,verification_attempts FROM accounts WHERE email=?").bind(email).first();
    if (!account || account.status !== "pending") return fail("验证码错误或已过期", 400);
    if (!(await verifyCode(env, account, code, "verify"))) return fail(await failedCodeMessage(env, account, "verify"), 400);
    await env.DB.prepare("UPDATE accounts SET email_verified_at=datetime('now'),verification_code_hash=NULL,verification_expires_at=NULL,verification_purpose=NULL,verification_attempts=0 WHERE id=?").bind(account.id).run();
    await notifyAdmin(env, "收到新的 CDN 接入申请", `邮箱 ${email} 已完成验证，请前往 /admin 审核申请。`);
    return json({ success: true, message: "邮箱验证成功，申请已进入人工审核队列。" });
  }

  if (path === "/api/resend-verification" && request.method === "POST") {
    const data = await body(request), email = String(data?.email || "").trim().toLowerCase();
    const captchaError=await captchaGate(request,env,data); if(captchaError) return captchaError;
    const generic = { success: true, message: "如该邮箱存在待验证申请，新的验证码将发送至邮箱。" };
    const account = await env.DB.prepare("SELECT id,email,status,email_verified_at,verification_sent_at FROM accounts WHERE email=?").bind(email).first();
    if (!account || account.status !== "pending" || account.email_verified_at) return json(generic);
    if (now() - Number(account.verification_sent_at || 0) < 60) return json(generic);
    const code = randomCode();
    await env.DB.prepare("UPDATE accounts SET verification_code_hash=?,verification_expires_at=?,verification_sent_at=?,verification_purpose='verify',verification_attempts=0 WHERE id=?")
      .bind(await hash(`${email}:${code}`), now() + 1200, now(), account.id).run();
    try { await sendVerification(env, email, code, "verify"); } catch (error) { console.error("Resend verification failed:", error); return fail("验证码发送失败，请检查邮件服务配置", 502); }
    return json(generic);
  }

  if (path === "/api/password/forgot" && request.method === "POST") {
    const data = await body(request), email = String(data?.email || "").trim().toLowerCase();
    const captchaError=await captchaGate(request,env,data); if(captchaError) return captchaError;
    const generic = { success: true, message: "如该邮箱已注册，密码重置验证码将发送至邮箱。" };
    const account = await env.DB.prepare("SELECT id,email,status,verification_sent_at FROM accounts WHERE email=?").bind(email).first();
    if (!account || account.status === "rejected") return json(generic);
    if (now() - Number(account.verification_sent_at || 0) < 60) return json(generic);
    const code = randomCode();
    await env.DB.prepare("UPDATE accounts SET verification_code_hash=?,verification_expires_at=?,verification_sent_at=?,verification_purpose='reset',verification_attempts=0 WHERE id=?")
      .bind(await hash(`${email}:${code}`), now() + 1200, now(), account.id).run();
    try { await sendVerification(env, email, code, "reset"); } catch (error) { console.error("Password reset email failed:", error); return fail("邮件发送失败，请稍后重试", 502); }
    return json(generic);
  }

  if (path === "/api/password/reset" && request.method === "POST") {
    const data = await body(request), email = String(data?.email || "").trim().toLowerCase();
    const captchaError=await captchaGate(request,env,data); if(captchaError) return captchaError;
    const code = String(data?.code || "").trim(), password = String(data?.password || "");
    if (!/^\d{6}$/.test(code)) return fail("请输入 6 位验证码");
    if (password.length < 10 || password.length > 128) return fail("新密码长度需为 10–128 位");
    const account = await env.DB.prepare("SELECT id,email,verification_code_hash,verification_expires_at,verification_purpose,verification_attempts FROM accounts WHERE email=?").bind(email).first();
    if (!(await verifyCode(env, account, code, "reset"))) return fail(await failedCodeMessage(env, account, "reset"), 400);
    const salt = randomToken(16);
    await env.DB.prepare("UPDATE accounts SET password_hash=?,password_salt=?,verification_code_hash=NULL,verification_expires_at=NULL,verification_purpose=NULL,verification_attempts=0 WHERE id=?")
      .bind(await passwordHash(password, salt), salt, account.id).run();
    await env.DB.prepare("DELETE FROM sessions WHERE user_id=?").bind(account.id).run();
    return json({ success: true, message: "密码已重置，请使用新密码登录。" });
  }

  if (path === "/api/login" && request.method === "POST") {
    const data = await body(request), email = String(data?.email || "").trim().toLowerCase(), password = String(data?.password || "");
    const captchaError=await captchaGate(request,env,data); if(captchaError) return captchaError;
    const account = await env.DB.prepare("SELECT id,email,password_hash,password_salt,status,email_verified_at FROM accounts WHERE email=?").bind(email).first();
    if (!account || !constantEqual(await passwordHash(password, account.password_salt), account.password_hash)) return fail("邮箱或密码错误", 401);
    if (!account.email_verified_at) return fail("邮箱尚未验证，请先完成邮箱验证", 403);
    if (account.status === "pending") return fail("申请尚未审核，请稍后再试", 403);
    if (account.status !== "active") return fail("申请未通过审核", 403);
    const token = randomToken();
    await env.DB.prepare("INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)").bind(await hash(token), account.id, now() + SESSION_SECONDS).run();
    return json({ success: true, email: account.email }, 200, { "Set-Cookie": sessionCookie(token, SESSION_SECONDS, !isLocal(env) || env.COOKIE_SECURE === "true") });
  }

  if (path === "/api/logout" && request.method === "POST") {
    const token = cookieValue(request, COOKIE);
    if (token) await env.DB.prepare("DELETE FROM sessions WHERE token_hash=?").bind(await hash(token)).run();
    return json({ success: true }, 200, { "Set-Cookie": sessionCookie("", 0, !isLocal(env) || env.COOKIE_SECURE === "true") });
  }

  const user = await authenticate(request, env);
  if (!user) return fail("请先登录或提供有效 API Key", 401);
  if (path === "/api/me" && request.method === "GET") return json({ email: user.email, authType: user.authType });
  if (path === "/api/certificate-requests" && request.method === "GET") {
    if (user.authType !== "session") return fail("证书申请仅限网页登录账户使用", 403);
    const { results = [] } = await env.DB.prepare("SELECT id,domain,contact_email,status,admin_note,certificate_valid_to,certificate_domains,issued_at,created_at,updated_at FROM certificate_requests WHERE user_id=? ORDER BY created_at DESC").bind(user.id).all();
    return json({ requests: results });
  }
  if (path === "/api/certificate-requests" && request.method === "POST") {
    if (user.authType !== "session") return fail("证书申请仅限网页登录账户使用", 403);
    const data = await body(request), domain = String(data?.domain || "").trim().toLowerCase(), email = String(data?.email || user.email).trim().toLowerCase();
    if (!/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i.test(domain)) return fail("请输入有效域名");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail("请输入有效联系邮箱");
    const existing = await env.DB.prepare("SELECT id FROM certificate_requests WHERE user_id=? AND domain=? AND status IN ('pending','approved')").bind(user.id, domain).first();
    if (existing) return fail("该域名已有待处理申请", 409);
    const id = uuid();
    await env.DB.prepare("INSERT INTO certificate_requests(id,user_id,domain,contact_email) VALUES(?,?,?,?)").bind(id, user.id, domain, email).run();
    return json({ success: true, id, message: "证书申请已提交，请等待管理员审核与签发。" }, 201);
  }
  const requestMatch = /^\/api\/certificate-requests\/([\w-]+)$/.exec(path);
  if (requestMatch && request.method === "DELETE") {
    if (user.authType !== "session") return fail("证书申请仅限网页登录账户使用", 403);
    const result = await env.DB.prepare("DELETE FROM certificate_requests WHERE id=? AND user_id=? AND status IN ('pending','rejected')").bind(requestMatch[1], user.id).run();
    return result.meta.changes ? json({ success: true }) : fail("仅可撤回待审核或已拒绝的申请", 409);
  }

  if (path === "/api/files" && request.method === "GET") {
    const askedLimit = Number(url.searchParams.get("limit") || 50), askedOffset = Number(url.searchParams.get("offset") || 0);
    const limit = Number.isFinite(askedLimit) ? Math.min(100, Math.max(1, askedLimit)) : 50, offset = Number.isFinite(askedOffset) ? Math.max(0, askedOffset) : 0;
    const { results = [] } = await env.DB.prepare("SELECT id,r2_key,filename,mime_type,size,cache_control,created_at FROM files WHERE user_id=? ORDER BY created_at DESC LIMIT ? OFFSET ?").bind(user.id, limit, offset).all();
    const total = await env.DB.prepare("SELECT COUNT(*) AS total FROM files WHERE user_id=?").bind(user.id).first();
    return json({ files: results.map(f => ({ id: f.id, filename: f.filename, mime_type: f.mime_type, size: f.size, cache_control: f.cache_control, created_at: f.created_at, url: publicUrl(request, f.r2_key, env) })), total: total?.total || 0 });
  }
  if (path === "/api/upload" && request.method === "POST") {
    const defaultUploadMb = 25;
    const configuredMax = Number(env.MAX_UPLOAD_MB || defaultUploadMb), max = (Number.isFinite(configuredMax) && configuredMax > 0 ? configuredMax : defaultUploadMb) * 1024 * 1024;
    const declared = Number(request.headers.get("Content-Length") || 0);
    if (declared > max + 65536) return fail(`单文件限制 ${env.MAX_UPLOAD_MB || 25} MB`, 413);
    let form; try { form = await request.formData(); } catch { return fail("请使用 multipart/form-data 上传", 400); }
    const file = form.get("file");
    if (!file || typeof file.stream !== "function") return fail("缺少 file 文件字段");
    if (file.size > max) return fail(`单文件限制 ${env.MAX_UPLOAD_MB || 25} MB`, 413);
    const id = uuid(), filename = safeFilename(file.name), mime = String(file.type || "application/octet-stream").slice(0, 120);
    const askedAge = Number(form.get("maxAge") || 31536000), maxAge = Number.isFinite(askedAge) ? Math.min(31536000, Math.max(60, askedAge)) : 31536000;
    const cacheControl = `public, max-age=${maxAge}, s-maxage=${maxAge}${maxAge >= 86400 ? ", immutable" : ""}`, key = `u/${user.id}/${id}/${filename}`;
    await env.BUCKET.put(key, file, { httpMetadata: { contentType: mime, cacheControl }, customMetadata: { owner: user.id, fileId: id } });
    try { await env.DB.prepare("INSERT INTO files(id,user_id,r2_key,filename,mime_type,size,cache_control) VALUES(?,?,?,?,?,?,?)").bind(id, user.id, key, filename, mime, file.size, cacheControl).run(); }
    catch { await env.BUCKET.delete(key); return fail("文件记录写入失败，请重试", 500); }
    return json({ success: true, file: { id, filename, mime_type: mime, size: file.size, url: publicUrl(request, key, env), cache_control: cacheControl } }, 201);
  }
  const fileMatch = /^\/api\/files\/([\w-]+)$/.exec(path);
  if (fileMatch && request.method === "DELETE") {
    const file = await env.DB.prepare("SELECT id,r2_key FROM files WHERE id=? AND user_id=?").bind(fileMatch[1], user.id).first();
    if (!file) return fail("文件不存在", 404);
    await env.BUCKET.delete(file.r2_key); await env.DB.prepare("DELETE FROM files WHERE id=? AND user_id=?").bind(file.id, user.id).run();
    let purgeScope = "failed"; try { purgeScope = await purgeCache(request, env, file.r2_key); } catch (error) { console.error("Cache purge failed:", error); }
    const warning = purgeScope === "failed" ? "资源已删除，但缓存清理失败；请检查缓存权限与域名配置" : purgeScope === "local" ? "资源已删除；已清理本机缓存" : "";
    return json({ success: true, purgeScope, warning });
  }
  if (path === "/api/purge" && request.method === "POST") {
    const data = await body(request), file = await env.DB.prepare("SELECT r2_key FROM files WHERE id=? AND user_id=?").bind(String(data?.id || ""), user.id).first();
    if (!file) return fail("文件不存在", 404);
    try {
      const scope = await purgeCache(request, env, file.r2_key);
      const message = scope === "global" ? "全网缓存清理请求已提交" : scope === "preview" ? "workers.dev 预览环境不支持 Cache API 缓存清理，请绑定自定义域名" : scope === "local" ? "本机缓存已清理" : "当前边缘节点缓存已清理";
      return json({ success: true, scope, message });
    } catch (error) { return fail(error.message || "缓存清理失败", 502); }
  }
  if (path === "/api/keys" && request.method === "GET") {
    const { results = [] } = await env.DB.prepare("SELECT id,name,prefix,created_at,last_used_at FROM api_keys WHERE user_id=? ORDER BY created_at DESC").bind(user.id).all();
    return json({ keys: results });
  }
  if (path === "/api/keys" && request.method === "POST") {
    const data = await body(request), name = String(data?.name || "默认密钥").trim().slice(0, 40) || "默认密钥";
    const raw = `cdn_${randomToken(32)}`, id = uuid(), prefix = raw.slice(0, 12);
    await env.DB.prepare("INSERT INTO api_keys(id,user_id,name,prefix,key_hash) VALUES(?,?,?,?,?)").bind(id, user.id, name, prefix, await hash(raw)).run();
    return json({ success: true, key: raw, item: { id, name, prefix } }, 201);
  }
  const keyMatch = /^\/api\/keys\/([\w-]+)$/.exec(path);
  if (keyMatch && request.method === "DELETE") {
    const result = await env.DB.prepare("DELETE FROM api_keys WHERE id=? AND user_id=?").bind(keyMatch[1], user.id).run();
    return result.meta.changes ? json({ success: true }) : fail("密钥不存在", 404);
  }
  return fail("Not found", 404);
}
export default {
  async fetch(request, env, ctx) {
    try {
      const url = new URL(request.url);
      if (url.pathname === "/internal/mail" && request.method === "POST") return await relayMail(request, env);
      if (url.pathname.startsWith("/api/")) return await api(request, env, ctx);
      if (url.pathname.startsWith("/cdn/")) return await serveFile(request, env, ctx);
      const pageRoutes = { "/register": "/register.html", "/login": "/login.html", "/user": "/user.html", "/admin/login": "/admin-login.html", "/admin": "/admin.html" };
      const route = url.pathname.replace(/\/+$/, "") || "/";
      if (pageRoutes[route]) return env.ASSETS.fetch(new Request(new URL(pageRoutes[route], request.url), request));
      return env.ASSETS.fetch(request);
    } catch (error) { console.error("CDN error:", error); return fail("服务器内部错误", 500); }
  }
};
