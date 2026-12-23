/**
 * 配置全走环境变量（SPEC §19.1；.env.example 列全，不放真值）。
 *
 * 只开一个端口（PORT，默认 8787）：静态文件（H5 在 `/`、电脑端在 `/app`）、`/api`、`/bot`、`/t` 都在这一个端口上。
 * 传输一律加密（正式和测试都要 HTTPS），三种跑法：
 *   A. 直接用公网端口：一定要有证书（TLS_CERT_FILE + TLS_KEY_FILE），Node 自己开 HTTPS；证书文件变了或者收到 SIGHUP 就重新读。
 *   B. 放在已有的反向代理后面：代理管 HTTPS，Node 在内网开 HTTP；写 TRUST_PROXY=1，PUBLIC_ORIGIN 照样是 https://。
 *   C. 本机开发 / SSH 隧道：PUBLIC_ORIGIN=http://localhost:<端口>（或 127.0.0.1），HOST=127.0.0.1；浏览器把 localhost 当安全环境。
 * 别的情况（对外的 http://，或者对外的 https:// 却没证书也没说在代理后面）一律不启动，并说清楚为什么。
 */
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import type { ArtworkLimits } from "./artwork";

export interface QqConfig {
  appId: string;
  appSecret: string;
  sandbox: boolean;
  messageMode: "text" | "markdown";
  /** 主动推送（每日摘要、快超时）：默认关。 */
  push: boolean;
  /** 换 token 的地址和接口域名（默认用官方文档写的；见 server/bot/qq/api.ts）。 */
  tokenUrl: string | null;
  apiBase: string | null;
}

export interface ServerConfig {
  port: number;
  host: string;
  dataDir: string;
  /** 例 https://example.com · https://example.com:8443 · http://localhost:8787（深链和回调地址从它拼）。 */
  publicOrigin: string;
  sessionSecret: string;
  tls: { certFile: string; keyFile: string } | null;
  /** 在反向代理后面（TRUST_PROXY=1）：信 X-Forwarded-For。 */
  trustProxy: boolean;
  /** 对外的地址是 http://localhost / 127.0.0.1（本机开发、SSH 隧道）。 */
  localhostOrigin: boolean;
  /** 会话 Cookie 带不带 Secure：除了 localhost 都带（Safari 在 localhost 上对 Secure Cookie 不可靠）。 */
  cookieSecure: boolean;
  /** 空服务器上第一次建制作组用的一次性口令（SETUP_TOKEN）；用过一次就永远作废（记在库里）。 */
  setupToken: string | null;
  /** 构建好的前端（dist/）；有就由 Node 自己出静态文件。 */
  staticDir: string | null;
  qq: QqConfig | null;
  /** 每多少条日志存一份快照。 */
  snapshotEvery: number;
  /** 每日备份放哪（没写 = DATA_DIR/backups；写成空的 = 不备份）· 留几份。 */
  backupDir: string | null;
  backupKeep: number;
  /** 画稿原文件的三道限（SPEC §31.4）；maxBytes = 0 就不收，只记名字和哈希；不写就是 0。 */
  artwork: ArtworkLimits;
  /** 桌面版的网页地址（Tauri 的）：只有它们能跨域叫 /api/device/*。 */
  desktopOrigins: string[];
  version: string;
}

/** Windows 是 http://tauri.localhost，macOS / Linux 是 tauri://localhost。 */
export const DESKTOP_ORIGINS = ["http://tauri.localhost", "https://tauri.localhost", "tauri://localhost"];

export class ConfigError extends Error {}

function bool(v: string | undefined): boolean {
  return v === "1" || v === "true" || v === "yes";
}

function amount(v: string | undefined, normal: number, name: string): number {
  if (v === undefined || v.trim() === "") return normal;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new ConfigError(`${name} 要是不小于 0 的数（现在是「${v}」）`);
  return n;
}

export const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]"];
/** 明文 localhost 模式下 HOST 只能是这些（只听本机）。 */
export const LOOPBACK_BIND = ["127.0.0.1", "::1", "localhost"];

export function configFromEnv(env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()): ServerConfig {
  const port = Number(env.PORT ?? 8787);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new ConfigError(`PORT 要是 1–65535 的整数（现在是「${env.PORT}」）`);
  const publicOrigin = (env.PUBLIC_ORIGIN ?? "").replace(/\/+$/, "");
  let originUrl: URL;
  try {
    originUrl = new URL(publicOrigin);
  } catch {
    throw new ConfigError("PUBLIC_ORIGIN 没填或者不是一个网址：写大家打开的地址，例 https://example.com 或 https://example.com:8443（本机开发写 http://localhost:8787）");
  }
  if (originUrl.protocol !== "http:" && originUrl.protocol !== "https:") throw new ConfigError("PUBLIC_ORIGIN 只能是 https://（本机开发是 http://localhost）");
  if (originUrl.pathname !== "/" || originUrl.search || originUrl.hash) throw new ConfigError("PUBLIC_ORIGIN 只写协议 + 域名 + 端口，不要带路径");
  const localhostOrigin = LOCAL_HOSTS.includes(originUrl.hostname);
  if (originUrl.protocol === "http:" && !localhostOrigin) {
    throw new ConfigError("PUBLIC_ORIGIN 是对外的 http://：正式和测试都要用 HTTPS；只有本机开发能用 http://localhost。配证书（TLS_CERT_FILE / TLS_KEY_FILE），或者放在 HTTPS 反向代理后面（TRUST_PROXY=1）。");
  }
  const sessionSecret = env.SESSION_SECRET ?? "";
  if (sessionSecret.length < 32) throw new ConfigError("SESSION_SECRET 至少 32 个字符（用 `openssl rand -hex 32` 生成一个，自己保管，不进仓库）");
  const certFile = env.TLS_CERT_FILE?.trim() || "";
  const keyFile = env.TLS_KEY_FILE?.trim() || "";
  if (!!certFile !== !!keyFile) throw new ConfigError("TLS_CERT_FILE 和 TLS_KEY_FILE 要一起填（证书和私钥）");
  const tls = certFile ? { certFile: resolve(cwd, certFile), keyFile: resolve(cwd, keyFile) } : null;
  if (tls) {
    if (!existsSync(tls.certFile)) throw new ConfigError(`找不到证书文件 ${tls.certFile}`);
    if (!existsSync(tls.keyFile)) throw new ConfigError(`找不到私钥文件 ${tls.keyFile}`);
  }
  const trustProxy = bool(env.TRUST_PROXY);
  if (!tls && !trustProxy && !localhostOrigin) {
    throw new ConfigError("PUBLIC_ORIGIN 是 https://，可是没有证书：直接用公网端口要填 TLS_CERT_FILE / TLS_KEY_FILE；放在已有的 HTTPS 反向代理后面请写 TRUST_PROXY=1。");
  }
  // 本机开发 / SSH 隧道（明文 http://localhost）：只许听本机。HOST 没写就默认 127.0.0.1；
  // 写了别的（例 0.0.0.0）就不启动，免得明文端口对外开着。
  const hostEnv = env.HOST?.trim() || "";
  const plainLocal = localhostOrigin && !tls;
  if (plainLocal && hostEnv && !LOOPBACK_BIND.includes(hostEnv)) {
    throw new ConfigError(`PUBLIC_ORIGIN 是 ${originUrl.origin}（本机开发 / SSH 隧道，不加密），这时只能听本机：HOST 写 127.0.0.1（现在是「${hostEnv}」）。要让别人连进来，用 HTTPS（证书或反向代理）。`);
  }
  const host = hostEnv || (plainLocal ? "127.0.0.1" : "0.0.0.0");
  const setupToken = env.SETUP_TOKEN?.trim() || null;
  if (setupToken && setupToken.length < 16) throw new ConfigError("SETUP_TOKEN 至少 16 个字符（用 `openssl rand -hex 16` 生成）");
  const dataDir = resolve(cwd, env.DATA_DIR || "./data");
  const staticDir = env.STATIC_DIR === "" ? null : resolve(cwd, env.STATIC_DIR || "./dist");
  const mode: QqConfig["messageMode"] = env.QQ_MESSAGE_MODE === "markdown" ? "markdown" : "text";
  const qq: QqConfig | null =
    env.QQ_APP_ID && env.QQ_APP_SECRET
      ? { appId: env.QQ_APP_ID, appSecret: env.QQ_APP_SECRET, sandbox: bool(env.QQ_SANDBOX), messageMode: mode, push: bool(env.QQ_PUSH), tokenUrl: env.QQ_TOKEN_URL?.trim() || null, apiBase: env.QQ_API_BASE?.trim() || null }
      : null;
  return {
    port,
    host,
    dataDir,
    publicOrigin: originUrl.origin,
    sessionSecret,
    tls,
    trustProxy,
    localhostOrigin,
    cookieSecure: !localhostOrigin,
    setupToken,
    staticDir: staticDir && existsSync(staticDir) ? staticDir : null,
    qq,
    snapshotEvery: Math.max(10, Number(env.SNAPSHOT_EVERY ?? 200) || 200),
    backupDir: env.BACKUP_DIR === "" ? null : env.BACKUP_DIR ? resolve(cwd, env.BACKUP_DIR) : join(dataDir, "backups"),
    backupKeep: Math.max(1, Math.min(365, Math.floor(Number(env.BACKUP_KEEP ?? 14)) || 14)),
    artwork: {
      maxBytes: amount(env.ARTWORK_MAX_MB, 0, "ARTWORK_MAX_MB") * 1024 ** 2,
      totalBytes: amount(env.ARTWORK_TOTAL_GB, 10, "ARTWORK_TOTAL_GB") * 1024 ** 3,
      keepFreeBytes: amount(env.ARTWORK_KEEP_FREE_GB, 5, "ARTWORK_KEEP_FREE_GB") * 1024 ** 3,
    },
    desktopOrigins: [...DESKTOP_ORIGINS, ...(env.DESKTOP_ORIGINS ?? "").split(",").map((x) => x.trim()).filter(Boolean)],
    version: env.ARPS_VERSION || process.env.ARPS_BUILT_VERSION || "dev",
  };
}
