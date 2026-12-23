/**
 * 命令行（SPEC §19.4）：
 *   node dist-server/cli.js init --name "制作组名" --admin "管理员昵称"   建一个空制作组和管理员，打印一个一次性的管理员邀请码
 *   node dist-server/cli.js import <备份.json>                          把电脑端导出的制作组备份（含示范制作组）导入，保留全部日志
 *   node dist-server/cli.js invite --member <昵称或 id> | --role member [--uses N] [--days N] [--guild <id>]
 *   node dist-server/cli.js account --name <QQ 名> --role admin           先建好一个名字定死的成员，打印 TA 的第一个密码（要先停服务）
 *   node dist-server/cli.js backup <目录>                               做一份 SQLite 备份（VACUUM INTO，不用停服务）
 *   node dist-server/cli.js list                                        有哪些制作组
 * 配置和服务器一样走环境变量（只要 DATA_DIR；SESSION_SECRET / PUBLIC_ORIGIN 命令行不用）。
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ROLE, type Id, type Role } from "@/domain/model";
import { createInvite, revokeMemberInvites } from "./auth";
import type { ServerConfig } from "./config";
import { openCore, type Core } from "./context";
import { foldName } from "./passwords";

const USAGE = `用法：
  cli init --name "制作组名" --admin "管理员昵称"
  cli import <备份.json>
  cli invite --member <昵称或 id> [--days 7] [--guild <制作组 id>]
  cli invite --role member|reviewer|admin [--uses 1] [--days 7] [--guild <制作组 id>]
  cli account --name <QQ 名> [--role member|reviewer|admin] [--days 7] [--guild <制作组 id>]   （先停服务）
  cli backup <目录>
  cli list
环境变量：DATA_DIR（默认 ./data）`;

export interface CliResult {
  code: number;
  out: string[];
}

function flag(args: string[], name: string): string | null {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : null;
}

function cliConfig(env: NodeJS.ProcessEnv): ServerConfig {
  return {
    port: 0,
    host: "127.0.0.1",
    dataDir: resolve(env.DATA_DIR || "./data"),
    publicOrigin: env.PUBLIC_ORIGIN || "http://localhost",
    sessionSecret: env.SESSION_SECRET || "cli-does-not-sign-sessions-xxxxxxxxxx",
    tls: null,
    trustProxy: false,
    localhostOrigin: true,
    cookieSecure: false,
    setupToken: null,
    staticDir: null,
    qq: null,
    snapshotEvery: 200,
    backupDir: null,
    backupKeep: 14,
    artwork: { maxBytes: 0, totalBytes: 0, keepFreeBytes: 0 },
    desktopOrigins: [],
    version: env.ARPS_VERSION || "dev",
  };
}

function pickGuild(core: Core, args: string[]): Id {
  const want = flag(args, "guild");
  const list = core.guilds.list();
  if (want) {
    if (!core.guilds.has(want)) throw new Error(`没有这个制作组：${want}`);
    return want;
  }
  if (list.length !== 1) throw new Error(list.length ? `服务器上有 ${list.length} 个制作组，用 --guild 说是哪个（cli list 能看到）` : "服务器上还没有制作组：先 cli init 或 cli import");
  return list[0].id;
}

export async function runCli(argv: string[], env: NodeJS.ProcessEnv = process.env, opts: { now?: () => string } = {}): Promise<CliResult> {
  const out: string[] = [];
  const [cmd, ...args] = argv;
  if (!cmd || cmd === "help" || cmd === "--help") return { code: cmd ? 0 : 1, out: [USAGE] };
  const config = cliConfig(env);
  const core = openCore(config, { log: (l) => out.push(l), now: opts.now });
  const now = core.now();
  try {
    switch (cmd) {
      case "init": {
        const name = flag(args, "name");
        const admin = flag(args, "admin");
        if (!name || !admin) return { code: 1, out: [USAGE] };
        const r = await core.guilds.init(name, admin);
        const inv = createInvite(core.db, { guildId: r.guildId, memberId: r.adminId, role: null, uses: 1, expiresAt: new Date(Date.parse(now) + 7 * 86400_000).toISOString(), createdBy: null, note: "init" }, now);
        out.push(`建好了：制作组「${name}」（${r.guildId}），管理员「${admin}」。`);
        out.push(`管理员邀请码（只显示这一次，7 天内要用）：${inv.code}`);
        out.push(`打开 ${env.PUBLIC_ORIGIN ?? "（PUBLIC_ORIGIN）"}/app/ ：昵称写「${admin}」，密码写这个码；进去以后在「我的」里换成自己的密码。`);
        return { code: 0, out };
      }
      case "import": {
        const file = args[0];
        if (!file) return { code: 1, out: [USAGE] };
        const raw = JSON.parse(readFileSync(resolve(file), "utf8"));
        const r = core.guilds.import(raw);
        out.push(`导入了：制作组「${r.name}」（${r.guildId}），${r.entries} 条日志。`);
        out.push("接着用 cli invite 给管理员和成员发邀请码。");
        return { code: 0, out };
      }
      case "account":
      case "invite": {
        const guildId = pickGuild(core, args);
        const state = core.guilds.state(guildId)!;
        // 邀请码一定会过期：默认 7 天，最多 30 天（和网页上发的一样）；不给「永不过期」。
        const days = Number(flag(args, "days") ?? 7);
        if (!Number.isInteger(days) || days < 1 || days > 30) throw new Error("--days 要是 1–30 的整数（默认 7）");
        const expiresAt = new Date(Date.parse(now) + days * 86400_000).toISOString();
        if (cmd === "account") {
          const name = flag(args, "name")?.trim();
          const role = flag(args, "role") ?? "member";
          if (!name || !ROLE.includes(role as Role)) return { code: 1, out: [USAGE] };
          const members = Object.values(state.members).filter((m) => !m.archivedAt);
          if (members.some((m) => foldName(m.nickname) === foldName(name))) throw new Error(`已经有「${name}」了：用 cli invite --member 给 TA 发码`);
          const admin = members.find((m) => m.role === "admin");
          if (!admin) throw new Error("制作组里还没有管理员");
          const r = await core.guilds.system(guildId, admin.id, "member.join", { nickname: name, role: role as Role }, "manual");
          if (!r.ok) throw new Error(`成员没建成（${r.error.key}）`);
          const inv = createInvite(core.db, { guildId, memberId: r.created!.memberId, role: null, uses: 1, expiresAt, createdBy: null, note: "cli" }, now);
          out.push(`建好了：昵称（账号）「${name}」，角色 ${role}。第一次的密码（只显示这一次，${days} 天内要用）：${inv.code}`);
          return { code: 0, out };
        }
        const who = flag(args, "member");
        if (who) {
          const members = Object.values(state.members).filter((m) => !m.archivedAt);
          const m = members.find((x) => x.id === who) ?? members.find((x) => x.nickname === who);
          if (!m) throw new Error(`制作组里没有这个成员：${who}`);
          revokeMemberInvites(core.db, guildId, m.id, now);
          const inv = createInvite(core.db, { guildId, memberId: m.id, role: null, uses: 1, expiresAt, createdBy: null, note: "cli" }, now);
          out.push(`给「${m.nickname}」的邀请码（只显示这一次）：${inv.code}`);
          return { code: 0, out };
        }
        const role = flag(args, "role");
        if (!role || !ROLE.includes(role as Role)) return { code: 1, out: [USAGE] };
        const uses = Number(flag(args, "uses") ?? 1);
        const inv = createInvite(core.db, { guildId, memberId: null, role: role as Role, uses: Number.isFinite(uses) ? uses : 1, expiresAt, createdBy: null, note: "cli" }, now);
        out.push(`新成员（${role}）的邀请码，能用 ${inv.invite.uses_left} 次（只显示这一次）：${inv.code}`);
        return { code: 0, out };
      }
      case "backup": {
        const dir = args[0];
        if (!dir) return { code: 1, out: [USAGE] };
        const target = join(resolve(dir), `arps-${now.replace(/[:.]/g, "-")}.sqlite`);
        core.db.backupTo(target);
        out.push(`备份好了：${target}`);
        return { code: 0, out };
      }
      case "list": {
        for (const g of core.guilds.list()) out.push(`${g.id}\t${g.name}\t${g.base}\tseq ${g.head}`);
        if (!out.length) out.push("还没有制作组");
        return { code: 0, out };
      }
      default:
        return { code: 1, out: [USAGE] };
    }
  } catch (e) {
    out.push(`没做成：${e instanceof Error ? e.message : String(e)}`);
    return { code: 1, out };
  } finally {
    core.db.close();
  }
}

const isMain = process.argv[1] && /cli\.(c?js|ts)$/.test(process.argv[1]);
if (isMain) {
  runCli(process.argv.slice(2)).then((r) => {
    for (const line of r.out) (r.code ? console.error : console.log)(line);
    process.exit(r.code);
  });
}
