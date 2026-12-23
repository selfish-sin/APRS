/**
 * ARPS 服务器（SPEC §19）：一个进程里跑 HTTP 和机器人适配器，只开一个端口。
 *   生产：node --max-old-space-size=384 dist-server/main.js（环境变量见 .env.example）
 *   开发：pnpm server:dev
 */
import { readFileSync, unwatchFile, watchFile } from "node:fs";
import { createServer as createHttp, type Server } from "node:http";
import { createServer as createHttps, type Server as HttpsServer } from "node:https";
import { dailyBackup } from "./backup";
import { createApp, nodeHandler, UPLOAD_MS, type BotRoute } from "./app";
import { HttpQqApi } from "./bot/qq/api";
import { QqBot } from "./bot/qq/bot";
import { ConfigError, configFromEnv, type ServerConfig } from "./config";
import { appContext, openCore, type Core } from "./context";

export interface Running {
  server: Server | HttpsServer;
  core: Core;
  close: () => Promise<void>;
}

function readTls(config: ServerConfig) {
  return { cert: readFileSync(config.tls!.certFile), key: readFileSync(config.tls!.keyFile) };
}

/** 停服务时给没做完的请求留多久。 */
const CLOSE_GRACE_MS = 2000;

export async function start(config: ServerConfig, opts: { log?: (line: string) => void; sweepMs?: number } = {}): Promise<Running> {
  const log = opts.log ?? ((line: string) => console.log(`${new Date().toISOString()} ${line}`));
  const core = openCore(config, { log });
  core.artwork.sweep();
  const bots: Record<string, BotRoute> = {};
  let bot: QqBot | null = null;
  if (config.qq) {
    const api = new HttpQqApi({ appId: config.qq.appId, appSecret: config.qq.appSecret, sandbox: config.qq.sandbox, tokenUrl: config.qq.tokenUrl ?? undefined, apiBase: config.qq.apiBase ?? undefined, log });
    bot = new QqBot({ config: config.qq, publicOrigin: config.publicOrigin, sessionSecret: config.sessionSecret, db: core.db, guilds: core.guilds, api, now: core.now, log });
    bots.qq = bot.webhook();
  }
  const app = createApp(appContext(core, bots));
  const handler = nodeHandler(app, log);
  let server: Server | HttpsServer;
  const cleanups: (() => void)[] = [];
  if (config.tls) {
    const https = createHttps(readTls(config), handler);
    // 证书续期：文件变了或者收到 SIGHUP 就重新读，不用重启
    const reload = () => {
      try {
        https.setSecureContext(readTls(config));
        log("[tls] 证书重新读好了");
      } catch (e) {
        log(`[tls] 证书读不了，还用原来的：${e instanceof Error ? e.message : String(e)}`);
      }
    };
    const certFile = config.tls.certFile;
    watchFile(certFile, { interval: 60_000 }, reload);
    process.on("SIGHUP", reload);
    cleanups.push(() => {
      process.off("SIGHUP", reload);
      unwatchFile(certFile, reload);
    });
    server = https;
  } else {
    server = createHttp(handler);
  }
  server.headersTimeout = 20_000;
  // 平常的请求 60 秒收不完就断（nodeHandler 里管）；画稿大，给一小时
  server.requestTimeout = UPLOAD_MS;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.port, config.host, () => resolve());
  });
  const scheme = config.tls ? "https" : "http";
  log(`ARPS 服务器 ${config.version} 在 ${scheme}://${config.host}:${config.port} 上（对外：${config.publicOrigin}）· ${core.guilds.list().length} 个制作组 · 机器人：${config.qq ? `QQ（回调 ${config.publicOrigin}/bot/qq${config.qq.push ? "，主动推送开着" : ""}）` : "没开"}`);
  if (config.localhostOrigin) log(`只在本机用（${config.publicOrigin}）：本机开发，或者从自己电脑用 SSH 隧道连过来。手机和 QQ 机器人连不到这里。`);
  if (!core.guilds.list().length) log(config.setupToken ? "服务器上还没有制作组：打开页面，用 SETUP_TOKEN 建第一个管理员（只能用一次）。" : "服务器上还没有制作组：先运行 cli init 或 cli import（或者配 SETUP_TOKEN）。");
  if (!config.staticDir) log("（没有 STATIC_DIR：只开接口，不出页面）");
  // 超时收回：服务器替大家做（每分钟看一次）
  const sweep = setInterval(() => {
    core.guilds.sweepOverdue().then(
      (n) => n && log(`[sweep] 收回了 ${n} 张超时的任务`),
      (e) => log(`[sweep] ${e instanceof Error ? e.message : String(e)}`)
    );
  }, opts.sweepMs ?? 60_000);
  sweep.unref();
  // 每日备份：服务自己做，每小时看一次今天有没有
  const backup = () => {
    if (!config.backupDir) return;
    try {
      const made = dailyBackup(core.db, config.backupDir, config.backupKeep, core.now());
      if (made) log(`[backup] 今天的备份做好了：${made}（留最近 ${config.backupKeep} 份）`);
    } catch (e) {
      log(`[backup] 没备份成：${e instanceof Error ? e.message : String(e)}`);
    }
  };
  backup();
  const backupTimer = setInterval(backup, 3600_000);
  backupTimer.unref();
  // 主动推送（默认关）：每 10 分钟看一次
  const push = bot && config.qq?.push ? setInterval(() => void bot!.pushTick().catch((e) => log(`[qq] 推送出错：${e instanceof Error ? e.message : String(e)}`)), 10 * 60_000) : null;
  push?.unref();
  return {
    server,
    core,
    close: async () => {
      clearInterval(sweep);
      clearInterval(backupTimer);
      if (push) clearInterval(push);
      for (const c of cleanups) c();
      // 开着的网页一直挂着长轮询（/api/wait），断了马上又来：光等它们自己走，要等到 systemd 强杀。
      // 给正在做的几步留 2 秒，然后都断开；网页会自己重连
      const cut = setTimeout(() => server.closeAllConnections(), CLOSE_GRACE_MS);
      await new Promise<void>((resolve) => server.close(() => resolve()));
      clearTimeout(cut);
      core.db.close();
    },
  };
}

const isMain = process.argv[1] && /main\.(c?js|ts)$/.test(process.argv[1]);
if (isMain) {
  let config: ServerConfig;
  try {
    config = configFromEnv();
  } catch (e) {
    if (e instanceof ConfigError) {
      console.error(`没有启动：${e.message}`);
      process.exit(2);
    }
    throw e;
  }
  start(config).then(
    (running) => {
      const stop = () => running.close().then(() => process.exit(0));
      process.on("SIGTERM", stop);
      process.on("SIGINT", stop);
    },
    (e) => {
      console.error(`没有启动：${e instanceof Error ? e.message : String(e)}`);
      process.exit(1);
    }
  );
}
