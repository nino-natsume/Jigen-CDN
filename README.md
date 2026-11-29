<img src="public/assets/eri-mascot.webp" width="250" height="536" alt="次元CDN 看板娘" align="right" />

<div align="center">

<img src="public/assets/jigen-symbol.webp" width="96" height="96" alt="次元CDN 星轨图标" />

# 次元CDN / Jigen CDN

> **次元世界，漫天星域。**
>
> 面向自托管与边缘部署的静态资源 CDN，提供资源托管、CDN 节点分流、API Key、缓存控制及 SSL/TLS 证书管理。
>
> 支持 Cloudflare Workers 面板部署、Node.js 全局 CLI 与 Docker Compose。
>
> 本 README 由[夏沐真凉](https://blog.107211.xyz/)整理，重点说明部署、配置与运维。
>
> ![Node.js >= 22.5](https://img.shields.io/badge/node.js-%3E%3D22.5-brightgreen)
> [![npm version](https://img.shields.io/npm/v/jigen-cdn?logo=npm)](https://www.npmjs.com/package/jigen-cdn)
> ![Deployment](https://img.shields.io/badge/deploy-Cloudflare%20%7C%20Node.js%20%7C%20Docker-blue)
> ![CDN routing](https://img.shields.io/badge/CDN-weighted%20node%20routing-3979eb)
> [![License: AGPL-3.0-or-later](https://img.shields.io/badge/License-AGPL--3.0--or--later-blue.svg)](./LICENSE)
>
> [![Stars](https://img.shields.io/github/stars/nino-natsume/Jigen-CDN?style=social)](https://github.com/nino-natsume/Jigen-CDN/stargazers)
> [![Forks](https://img.shields.io/github/forks/nino-natsume/Jigen-CDN?style=social)](https://github.com/nino-natsume/Jigen-CDN/network/members)
> [![Issues](https://img.shields.io/github/issues/nino-natsume/Jigen-CDN)](https://github.com/nino-natsume/Jigen-CDN/issues)
> [![GitHub](https://img.shields.io/badge/GitHub-nino--natsume%2FJigen--CDN-181717?logo=github)](https://github.com/nino-natsume/Jigen-CDN)

</div>

---

## 🌸 部署方式

| 方式 | 适用环境 | 存储 | TLS |
|---|---|---|---|
| Cloudflare 面板 | Workers + D1 + R2 | D1 / R2 | Cloudflare 托管 |
| npm 全局安装 | Node.js 22.5+ | SQLite / 本地磁盘 | acme.sh / PEM 导入 |
| Docker Compose | Linux 服务器 | SQLite / 持久化卷 | acme.sh / PEM 导入 |

## ☁️ Cloudflare 面板部署（推荐）

本项目提供三种正式部署方式：Cloudflare Workers 面板部署、Node.js / npm 自托管、Docker Compose 自托管。Cloudflare 模式使用 **Workers + D1 + R2 + Static Assets**，可在 Cloudflare Dashboard 与 GitHub 网页端完成部署。

### 1. 准备代码仓库

将项目文件提交到 GitHub 仓库。项目仓库地址：

`https://github.com/nino-natsume/Jigen-CDN`

仓库根目录应直接包含 `package.json`、`wrangler.toml`、`src/`、`public/` 和 `migrations/`。

### 2. 在 Cloudflare 创建资源

登录 [Cloudflare Dashboard](https://dash.cloudflare.com/)，进入：

- **Workers & Pages**：创建 Worker 应用。
- **Storage & Databases → D1**：创建数据库，名称建议为 `jigen-cdn`。
- **R2 Object Storage**：创建 Bucket，名称设为 `jigen-cdn`。

创建 D1 后复制数据库 ID。通过 GitHub 网页端打开 `wrangler.toml`，将 `database_id` 的占位值 `00000000-0000-0000-0000-000000000000` 替换成真实 ID，并提交修改。`bucket_name` 必须与实际 R2 Bucket 名称一致。

### 3. 连接 GitHub 并部署 Worker

在 Cloudflare Dashboard 中操作：

1. 打开 **Workers & Pages → Create application**。
2. 选择 **Connect to Git**，授权 GitHub 并选择项目仓库。
3. Worker 名称设为 `jigen-cdn`，生产分支选择 `main`。
4. Root directory 填写 `/`（仓库根目录）。
5. Build command 填写 `npm install --include=dev`，确保 Wrangler 开发依赖参与部署构建。
6. Deploy command 填写 `npm run deploy`。
7. 保存并部署，等待 Workers Builds 完成构建。

后续更新只需将提交推送到生产分支，Cloudflare 会自动构建和部署。项目的 `wrangler.toml` 已配置 `public/` 静态资源目录与 `ASSETS`、`DB`、`BUCKET` 绑定。首次部署后，在 Worker 的 **Settings → Bindings** 中确认：

| 类型 | 变量名 | 指向 |
|---|---|---|
| Static Assets | `ASSETS` | 项目 `public/` 目录 |
| D1 Database | `DB` | 已创建的 `jigen-cdn` 数据库 |
| R2 Bucket | `BUCKET` | 已创建的 `jigen-cdn` Bucket |

绑定名称必须完全一致。`wrangler.toml` 保留 `global_fetch_strictly_public`，用于 CDN 节点间通过公网 HTTPS 探测和转发。当前 `compatibility_date` 晚于 2026-08-04，Cloudflare Workers 已默认启用 Node.js 兼容能力，无需额外添加 `nodejs_compat` 标记。若在 Dashboard 中手动调整绑定或兼容设置，需同步检查仓库中的 `wrangler.toml`，避免后续构建覆盖面板设置。

### 4. 执行 D1 数据库迁移

进入 **Storage & Databases → D1 → jigen-cdn → Console**，按文件编号依次打开并执行项目 `migrations/` 目录中的 SQL：

`0001_init.sql` → `0002_email_auth.sql` → `0003_verification_limits.sql` → `0004_captcha_challenges.sql` → `0005_certificate_requests.sql` → `0006_certificate_details.sql` → `0007_cdn_nodes.sql`

每个文件执行成功后再执行下一个。不要跳过或重复执行已成功应用的 `ALTER TABLE` 迁移。以后项目新增迁移时，也在同一 D1 Console 中按编号执行新增 SQL。

> **面板迁移注意：** 在 D1 Console 手动执行 SQL 不会自动把文件登记到 Wrangler 的 `d1_migrations` 记录表。使用本面板部署流程时，请持续通过 D1 Console 按编号执行后续迁移；不要在同一数据库上再直接运行 `npm run db:remote`，除非已先核对并补齐迁移记录，避免 Wrangler 将已手动执行的 SQL 当作未应用迁移。

### 5. 配置 Worker 变量与 Secrets

打开 **Workers & Pages → jigen-cdn → Settings → Variables and Secrets**。

**普通变量（Variables）**：

| 名称 | 建议值 / 用途 |
|---|---|
| `DEPLOYMENT_MODE` | `cloudflare` |
| `MAIL_FROM` | `次元CDN <no-reply@你的发信域名>` |
| `ADMIN_EMAIL` | 管理员通知邮箱 |
| `PUBLIC_BASE_URL` | 公开 CDN 域名，例如 `https://cdn.example.com` |
| `MAX_UPLOAD_MB` | `25` |
| `CAPTCHA_LENGTH` | `4` 或 `6` |
| `TURNSTILE_SITE_KEY` | Turnstile 站点密钥（启用时填写） |
| `TURNSTILE_HOSTNAME` | 可选，限制验证令牌的域名 |
| `SMTP_RELAY_URL` | 可选，Worker 使用的 HTTPS 邮件中继地址 |

**加密 Secrets**：

| 名称 | 用途 |
|---|---|
| `ADMIN_TOKEN` | 管理员 API 令牌，必须设置强随机值 |
| `RESEND_API_KEY` | Resend 邮件 API 密钥（选择 Resend 时） |
| `TURNSTILE_SECRET_KEY` | Turnstile Secret（启用时） |
| `SMTP_RELAY_TOKEN` | 使用受保护 HTTPS 邮件中继时填写 |
| `CF_API_TOKEN` | 使用 Cloudflare 全网缓存清理时填写 |

Cloudflare Worker 邮件使用 Resend REST API（`RESEND_API_KEY`）或 HTTPS SMTP Relay（`SMTP_RELAY_URL` + 可选 `SMTP_RELAY_TOKEN`）；Worker 不使用原生 TCP SMTP。Node.js / Docker 自托管可直接配置 `MAIL_PROVIDER=smtp`、`SMTP_HOST`、`SMTP_PORT`、`SMTP_USER`、`SMTP_PASS`。公网环境必须配置可用的邮件服务；不要使用本地开发模式的 `console` 邮件通道。Secret 不要写入 GitHub 仓库或普通前端文件。

### 6. 绑定域名并检查

在 Worker 的 **Settings → Domains & Routes** 中添加自定义域名。完成后打开：

```text
https://你的域名/api/health
```

返回 `ok: true` 表示 Worker API 已响应。随后检查首页、注册页、用户登录、管理员登录及上传资源。Cloudflare 模式使用 Cloudflare 托管 TLS，不使用本机 `acme.sh`。

官方部署说明：

- [Workers Dashboard 部署](https://developers.cloudflare.com/workers/get-started/dashboard/)
- [Workers Builds / GitHub 自动部署](https://developers.cloudflare.com/workers/ci-cd/builds/)
- [Static Assets 与 Binding](https://developers.cloudflare.com/workers/static-assets/binding/)

## 🖥️ Node.js / npm 部署

需要 Node.js **22.5 或更高版本**。全局安装命令：

```bash
npm i -g jigen-cdn
```

在准备作为工作目录的文件夹中创建 `.env`，再启动服务：

```dotenv
HOST=0.0.0.0
PORT=3000
DEPLOYMENT_MODE=local
DATA_DIR=./data
CERT_DIR=./data/certs
ADMIN_TOKEN=替换为至少32位随机字符串
ADMIN_EMAIL=admin@example.com
PUBLIC_BASE_URL=https://cdn.example.com
COOKIE_SECURE=true
MAIL_PROVIDER=smtp
MAIL_FROM=次元CDN <no-reply@example.com>
SMTP_HOST=smtp.example.com
SMTP_PORT=465
SMTP_SECURE=true
SMTP_USER=发信邮箱账号
SMTP_PASS=SMTP授权码
```

```bash
jigen-cdn
```

若提示少包或本地测试运行，首次运行以下代码：
```
npm install
npm start
```

服务默认监听 `3000` 端口，管理员入口为 `/admin/login`。`.env` 从当前工作目录读取；`DATA_DIR`、`CERT_DIR` 必须放在持久化磁盘。仅本地测试可使用 `MAIL_PROVIDER=console`，验证码会输出到服务日志。

> `npm i -g jigen-cdn` 需要维护者先将当前版本发布到 npm 公共 Registry。该安装命令是面向使用者的全局安装入口；发布前可以在项目目录执行 `npm pack --dry-run` 检查包内容。尚未发布时，npm 将无法找到该包。

## 🐳 Docker Compose 部署

将项目文件上传至 Linux 服务器，在项目目录执行：

```bash
cp .env.example .env
```

编辑 `.env`，设置 `ADMIN_TOKEN`、`ADMIN_EMAIL`、`PUBLIC_BASE_URL`、`COOKIE_SECURE=true` 及真实 SMTP / Resend 参数，然后执行：

```bash
docker compose up -d --build
docker compose ps
docker compose logs -f jigen-cdn
```

服务端口默认为 `3000`，数据存储在 `cdn_data` 持久化卷。Compose 同时映射宿主机 `80/tcp` 供 ACME HTTP-01 验证使用；如果宿主机 80 端口已由 Nginx/Caddy 占用，需先调整 `docker-compose.yml` 的 `80:80` 映射。升级时重新执行 `docker compose up -d --build`，不要删除 `cdn_data` 卷。

## 🧭 管理功能

| 地址 | 功能 |
|---|---|
| `/` | 产品主页 |
| `/register` | 账户申请与邮箱验证 |
| `/login` | 用户登录与密码重置 |
| `/user` | 文件、API Key、个人证书申请 |
| `/admin/login` | 管理员登录 |
| `/admin` | 账户审核、证书管理、CDN 节点配置 |

管理员可在控制台配置 CDN 节点名称、HTTPS 基础 URL、区域、权重与启停状态。资源请求按对象路径进行稳定加权选择，同一资源会固定选择同一候选节点以保持缓存亲和性；将当前域名也登记为节点时，当前源站会参与权重分配，被选中时直接本地响应；未登记当前域名时，源站作为最后回退。源站在跳转前会对远端候选节点执行短时健康探测，并确认目标节点存在当前资源。节点离线、存储不可用或缺少目标对象时会按候选顺序继续尝试，单次请求最多探测 4 个候选；全部候选不可用则回退到当前源站。健康结果在单个运行实例内缓存：成功约 3 秒、失败约 1 秒。

**Cloudflare 多节点接入顺序：**

1. 为每个边缘入口部署相同版本的 `jigen-cdn` Worker。
2. 每个 Worker 的 `DB` 绑定到同一份 D1，`BUCKET` 绑定到同一份 R2；不可只使用同名但不同实例的数据库或 Bucket。
3. 每个入口配置唯一、可公网访问的 HTTPS 节点 URL。建议优先使用各 Worker 独立的 `workers.dev` 子域名；同一 Zone 的代理域名需按 Cloudflare Fetch 文档单独验证。
4. 在管理控制台 → CDN 节点中登记节点地址、权重和区域标签。若希望当前 Worker 本身也参加权重分配，将当前 Worker 的公开 URL 也登记为节点；未登记时当前 Worker 只作为最终回退。
5. 逐个检查 `https://节点域名/api/node/health`，并用实际资源路径验证 `?key=资源路径` 返回 `objectAvailable: true`。

**多节点数据要求：** Cloudflare 的所有 CDN 入口必须部署相同代码，并绑定同一份 D1 与同一份 R2：D1 用于共享节点路由配置，R2 用于让每个目标节点读取同一资源对象。`wrangler.toml` 已启用 `global_fetch_strictly_public`，用于源 Worker 通过公网 HTTPS 探测其他 Worker 节点；各节点 URL 必须是可公开解析的 HTTPS 地址，建议使用不同的 `workers.dev` 子域名或经验证的独立公网域名。Cloudflare 官方提示，该标记会改变 Worker 内所有全局 `fetch()` 的路由方式；同一 Cloudflare Zone 中经代理的域名可能触发规则或回环，因此不要将多个节点随意配置成同一 Worker 的别名，部署后必须逐个验证 `/api/node/health`。当前实现以资源路径做稳定哈希分流，不按用户 IP / 地理位置选择最近节点；`region` 仅作为管理标签。如果无法接受该标记的全局影响，应改用固定 Service Binding 设计，而不是动态节点 URL。Node.js / Docker 默认使用独立 SQLite 与本地磁盘，不会自动同步文件；本项目未内置分布式数据库或 S3 兼容存储适配器，因此跨主机多节点不是开箱即用能力。自托管部署建议使用单节点，除非部署方自行提供并验证共享数据库与对象存储。

## 🔐 SSL / TLS 证书

Node.js / Docker 自托管模式支持 acme.sh 签发与 PEM 证书导入，证书文件位于 `CERT_DIR/domains/`，acme.sh 数据位于 `CERT_DIR/.acme.sh/`。证书导入时会验证 PEM 格式、私钥匹配、有效期和 SAN 域名。

自动续签选项当前保存的是续签偏好，并不会自动启停 acme.sh cron 或配置 Nginx/Caddy reload hook；签发或导入证书后，部署方仍需在反向代理配置证书路径并重载服务。ACME standalone HTTP-01 需要域名解析到本机并能占用 TCP 80；端口被反向代理占用时，请改用 DNS-01 或外部签发后导入。

Cloudflare Workers 使用 Cloudflare 托管 TLS，不提供主机 `acme.sh` 或私钥导入接口。

## 🛠️ 运维检查

```bash
# 服务健康
curl -fsS https://cdn.example.com/api/health

# Node.js 项目检查
npm run check
npm run pack:check
```

API Key 可用于上传：

```bash
curl -X POST "https://cdn.example.com/api/upload" \
  -H "Authorization: Bearer cdn_你的API密钥" \
  -F "file=@./image.webp"
```

生产环境仅开放 HTTPS 入口；使用强 `ADMIN_TOKEN`，限制管理面板访问范围，保护 `.env`、D1、SQLite、R2 对象、资源目录和证书私钥，并定期执行异机备份。

---

<div align="center">
  <sub>✧ JIGEN CDN · 次元世界，漫天星域 ✧</sub>
</div>

## 🧪 开发检查

```bash
npm run check
npm test
npm run pack:check
```

`npm test` 会运行本地 CDN 节点路由回归测试，覆盖本机与远端节点加权选择、节点健康 / 对象可用性探测、失效回退、307 防循环、缓存命中、ETag 304 及 Range 请求。

## 📜 许可证

本项目采用 [GNU Affero General Public License v3.0 或更高版本（AGPL-3.0-or-later）](./LICENSE) 发布。通过网络向用户提供修改版本时，请特别留意 AGPL 第 13 条关于远程网络交互及对应源代码提供的要求。
