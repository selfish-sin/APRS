/**
 * ARPS 服务器（SPEC §19）：一个进程里跑 HTTP 和机器人适配器，只开一个端口。
 *   生产：node --max-old-space-size=384 dist-server/main.js（环境变量见 .env.example）
 *   开发：pnpm server:dev
 */
import { readFileSync, unwatchFile, watchFile } from "node:fs";
import { createServer as createHttp, type Server } from "node:http";
import { createServer as createHttps, type Server as HttpsServer } from "node:https";
import { createApp, nodeHandler } from "./app";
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

export async function start(config: ServerConfig, opts: { log?: (line: string) => void; sweepMs?: number } = {}): Promise<Running> {
  const log = opts.log ?? ((line: string) => console.log(`${new Date().toISOString()} ${line}`));
  const core = openCore(config, { log });
  const bots = {};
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
  server.requestTimeout = 60_000;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.port, config.host, () => resolve());
  });
  const scheme = config.tls ? "https" : "http";
  log(`ARPS 服务器 ${config.version} 在 ${scheme}://${config.host}:${config.port} 上（对外：${config.publicOrigin}）· ${core.guilds.list().length} 个工会 · 机器人：${config.qq ? "QQ" : "没开"}`);
  if (config.localhostOrigin) log(`只在本机用（${config.publicOrigin}）：本机开发，或者从自己电脑用 SSH 隧道连过来。手机和 QQ 机器人连不到这里。`);
  if (!core.guilds.list().length) log(config.setupToken ? "服务器上还没有工会：打开页面，用 SETUP_TOKEN 建第一个管理员（只能用一次）。" : "服务器上还没有工会：先运行 cli init 或 cli import（或者配 SETUP_TOKEN）。");
  if (!config.staticDir) log("（没有 STATIC_DIR：只开接口，不出页面）");
  // 超时收回：服务器替大家做（每分钟看一次）
  const sweep = setInterval(() => {
    core.guilds.sweepOverdue().then(
      (n) => n && log(`[sweep] 收回了 ${n} 张超时的任务`),
      (e) => log(`[sweep] ${e instanceof Error ? e.message : String(e)}`)
    );
  }, opts.sweepMs ?? 60_000);
  sweep.unref();
  return {
    server,
    core,
    close: async () => {
      clearInterval(sweep);
      for (const c of cleanups) c();
      await new Promise<void>((resolve) => server.close(() => resolve()));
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
