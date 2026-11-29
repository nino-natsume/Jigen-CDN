import { X509Certificate, createPrivateKey, createPublicKey } from 'node:crypto';
import { mkdir, readFile, writeFile, unlink, stat, readdir, rm, chmod } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';

const exec = promisify(execFile);
const paths = () => { const certDir = path.resolve(process.env.CERT_DIR || './data/certs'); const acmeHome = path.join(certDir, '.acme.sh'); return { certDir, acmeHome, acmeBin: path.join(acmeHome, 'acme.sh'), domainsDir: path.join(certDir, 'domains') }; };
const domainPattern = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i;
const emailPattern = /^\S+@\S+\.\S+$/;
const ensureDir = () => mkdir(paths().certDir, { recursive: true });
const domainDir = domain => path.join(paths().domainsDir, domain.toLowerCase());
const state = async domain => {
  try { return JSON.parse(await readFile(path.join(domainDir(domain), 'settings.json'), 'utf8')); }
  catch { return { autoRenew: false, domain }; }
};
const keyMatches = (cert, key) => cert.publicKey.export({ type: 'spki', format: 'der' }).equals(createPublicKey(key).export({ type: 'spki', format: 'der' }));
const domainMatches = (domain, names) => names.some(name => name === domain || (name.startsWith('*.') && domain.endsWith(name.slice(1)) && domain.split('.').length === name.split('.').length));

export async function validateCertificate(certPem, keyPem, chainPem = '', expectedDomain = '') {
  if (typeof certPem !== 'string' || !certPem.includes('-----BEGIN CERTIFICATE-----')) throw Error('证书 PEM 格式无效');
  if (typeof keyPem !== 'string' || !/-----BEGIN (?:RSA |EC |ENCRYPTED )?PRIVATE KEY-----/.test(keyPem)) throw Error('私钥 PEM 格式无效');
  const cert = new X509Certificate(certPem), key = createPrivateKey(keyPem), current = Date.now();
  if (!keyMatches(cert, key)) throw Error('证书与私钥不匹配');
  const validFrom = Date.parse(cert.validFrom), validTo = Date.parse(cert.validTo);
  if (!Number.isFinite(validFrom) || !Number.isFinite(validTo)) throw Error('无法读取证书有效期');
  if (current < validFrom) throw Error('证书尚未生效');
  if (current >= validTo) throw Error('证书已过期');
  const chainBlocks = String(chainPem || '').match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) || [];
  for (const block of chainBlocks) new X509Certificate(block);
  if (String(chainPem || '').trim() && !chainBlocks.length) throw Error('中间证书链 PEM 格式无效');
  const domains = [...(cert.subjectAltName || '').matchAll(/DNS:([^,]+)/g)].map(m => m[1].trim().toLowerCase());
  if (expectedDomain && domains.length && !domainMatches(expectedDomain.toLowerCase(), domains)) throw Error('证书 SAN 域名与申请域名不匹配');
  if (expectedDomain && !domains.length) throw Error('证书缺少 SAN 域名信息，无法确认域名匹配');
  return { subject: cert.subject, issuer: cert.issuer, validFrom: cert.validFrom, validTo: cert.validTo, daysRemaining: Math.floor((validTo - current) / 86400000), domains, hasChain: chainBlocks.length > 0 };
}

async function runAcme(args, timeout = 180000) {
  await ensureDir();
  const { acmeBin, certDir } = paths();
  try { await stat(acmeBin); }
  catch { throw Error('尚未安装 acme.sh，请先点击“安装 / 检查 acme.sh”'); }
  return exec(acmeBin, args, { timeout, env: { ...process.env, HOME: certDir } });
}

async function listCertificates() {
  const { domainsDir, acmeBin } = paths();
  await mkdir(domainsDir, { recursive: true });
  const entries = await readdir(domainsDir, { withFileTypes: true });
  const certificates = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !domainPattern.test(entry.name)) continue;
    const dir = domainDir(entry.name);
    try {
      const [certPem, keyPem, chainPem, settings] = await Promise.all([
        readFile(path.join(dir, 'cert.pem'), 'utf8'), readFile(path.join(dir, 'key.pem'), 'utf8'),
        readFile(path.join(dir, 'chain.pem'), 'utf8').catch(() => ''), state(entry.name)
      ]);
      const certificate = await validateCertificate(certPem, keyPem, chainPem, entry.name);
      certificates.push({ domain: entry.name, settings, certificate });
    } catch { certificates.push({ domain: entry.name, settings: await state(entry.name), certificate: null }); }
  }
  certificates.sort((a, b) => a.domain.localeCompare(b.domain));
  let acmeInstalled = false;
  try { await stat(acmeBin); acmeInstalled = true; } catch { /* not installed */ }
  return { certificates, acmeInstalled };
}

async function writeSettings(domain, autoRenew) {
  const dir = domainDir(domain);
  await mkdir(dir, { recursive: true });
  const settings = { domain, autoRenew: !!autoRenew };
  await writeFile(path.join(dir, 'settings.json'), JSON.stringify(settings, null, 2));
  return settings;
}

export async function certificateApi(req, url) {
  await ensureDir();
  if (req.method === 'GET' && url.pathname === '/api/local/certificates') return Response.json(await listCertificates());
  if (req.method === 'POST' && url.pathname === '/api/local/certificates/settings') {
    const data = await req.json(), domain = String(data.domain || '').trim().toLowerCase();
    if (!domainPattern.test(domain)) throw Error('请输入有效域名');
    return Response.json({ ok: true, settings: await writeSettings(domain, data.autoRenew) });
  }
  if (req.method === 'POST' && url.pathname === '/api/local/certificates/upload') {
    const data = await req.json(), domain = String(data.domain || '').trim().toLowerCase();
    if (!domainPattern.test(domain)) throw Error('请输入有效域名');
    const info = await validateCertificate(data.cert, data.key, data.chain || '', domain), dir = domainDir(domain);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'cert.pem'), data.cert);
    const keyFile = path.join(dir, 'key.pem');
    await writeFile(keyFile, data.key, { mode: 0o600 });
    await chmod(keyFile, 0o600);
    if (data.chain) await writeFile(path.join(dir, 'chain.pem'), data.chain);
    else await unlink(path.join(dir, 'chain.pem')).catch(() => {});
    await writeSettings(domain, data.autoRenew);
    return Response.json({ ok: true, domain, certificate: info });
  }
  if (req.method === 'POST' && url.pathname === '/api/local/certificates/acme-install') {
    const { acmeHome, acmeBin, certDir } = paths();
    try { await stat(acmeBin); return Response.json({ ok: true, message: 'acme.sh 已安装' }); }
    catch { /* install below */ }
    try {
      await mkdir(acmeHome, { recursive: true });
      await exec('bash', ['-c', 'curl -fsSL https://get.acme.sh | sh'], { timeout: 120000, env: { ...process.env, HOME: certDir } });
      await stat(acmeBin);
      return Response.json({ ok: true, message: 'acme.sh 已安装，程序文件保存在证书持久化目录' });
    } catch (error) { throw Error(`安装 acme.sh 失败，请确认主机已安装 curl、bash 且可访问网络：${error.message}`); }
  }
  if (req.method === 'POST' && url.pathname === '/api/local/certificates/issue') {
    const data = await req.json(), domain = String(data.domain || '').trim().toLowerCase(), email = String(data.email || '').trim();
    if (!domainPattern.test(domain)) throw Error('请输入有效域名');
    if (!emailPattern.test(email)) throw Error('请输入有效邮箱');
    const dir = domainDir(domain);
    await mkdir(dir, { recursive: true });
    await writeSettings(domain, data.autoRenew);
    try {
      await runAcme(['--issue', '--standalone', '-d', domain, '--accountemail', email], 240000);
      await runAcme(['--install-cert', '-d', domain, '--key-file', path.join(dir, 'key.pem'), '--fullchain-file', path.join(dir, 'cert.pem'), '--reloadcmd', 'true'], 120000);
      const keyFile = path.join(dir, 'key.pem');
      await chmod(keyFile, 0o600);
      const info = await validateCertificate(await readFile(path.join(dir, 'cert.pem'), 'utf8'), await readFile(keyFile, 'utf8'), '', domain);
      return Response.json({ ok: true, domain, certificate: info, message: '证书申请并安装成功；请在反向代理中配置对应域名的证书路径并重载服务' });
    } catch (error) { throw Error(`申请失败：${error.message}`); }
  }
  const remove = /^\/api\/local\/certificates\/([^/]+)$/.exec(url.pathname);
  if (req.method === 'DELETE' && remove) {
    const domain = decodeURIComponent(remove[1]).toLowerCase();
    if (!domainPattern.test(domain)) throw Error('域名格式无效');
    try { await runAcme(['--remove', '-d', domain], 30000); } catch { /* 可能为手动导入证书 */ }
    await rm(domainDir(domain), { recursive: true, force: true });
    return Response.json({ ok: true, message: `已删除 ${domain} 的证书文件与管理记录` });
  }
  return null;
}
