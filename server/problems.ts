/**
 * 自动排错（SPEC §27.6）：桌面版和网页出了错自己报上来，同一个错并成一条、记次数。
 * 不收内容：只有错误的原话、在哪一页、哪个版本；路径和网址里的查询串去掉。30 天没再出的自己清掉。
 */
import { randomBytes } from "node:crypto";
import type { Id } from "@/domain/model";
import type { ProblemView } from "@/lib/link/protocol";
import { cleanMessage } from "@/lib/link/problemText";
import { sha256 } from "./auth";
import type { Db } from "./db";

const KEEP = 200;
const KEEP_DAYS = 30;

export function addProblems(db: Db, who: { guildId: Id; memberId: Id | null; deviceId: string | null; where: "desktop" | "web" }, raw: unknown, now: string): number {
  const list = (Array.isArray(raw) ? raw : []).slice(0, 20) as { message?: unknown; page?: unknown; version?: unknown; count?: unknown }[];
  let n = 0;
  db.tx(() => {
    for (const p of list) {
      if (!p || typeof p.message !== "string" || !p.message.trim()) continue;
      const message = cleanMessage(p.message);
      const page = typeof p.page === "string" ? p.page.split("?")[0].slice(0, 120) : null;
      const version = typeof p.version === "string" ? p.version.slice(0, 40) : null;
      const times = Math.max(1, Math.min(1000, Math.floor(Number(p.count)) || 1));
      const print = sha256([who.guildId, who.where, who.deviceId ?? who.memberId ?? "", version ?? "", message].join("\n"));
      db.run(
        `INSERT INTO problems (id, fingerprint, guild_id, member_id, device_id, place, message, page, version, count, first_at, last_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (fingerprint) DO UPDATE SET count = count + excluded.count, last_at = excluded.last_at, page = excluded.page`,
        `prb_${randomBytes(9).toString("base64url")}`,
        print,
        who.guildId,
        who.memberId,
        who.deviceId,
        who.where,
        message,
        page,
        version,
        times,
        now,
        now
      );
      n += 1;
    }
    const old = new Date(Date.parse(now) - KEEP_DAYS * 86400_000).toISOString();
    db.run("DELETE FROM problems WHERE guild_id = ? AND (last_at < ? OR id NOT IN (SELECT id FROM problems WHERE guild_id = ? ORDER BY last_at DESC LIMIT ?))", who.guildId, old, who.guildId, KEEP);
  });
  return n;
}

export function listProblems(db: Db, guildId: Id): ProblemView[] {
  return db
    .all<{ id: string; place: string; member_id: string | null; device_id: string | null; message: string; page: string | null; version: string | null; count: number; first_at: string; last_at: string }>("SELECT * FROM problems WHERE guild_id = ? ORDER BY last_at DESC LIMIT 100", guildId)
    .map((p) => ({ id: p.id, where: p.place as ProblemView["where"], member_id: p.member_id, device_id: p.device_id, message: p.message, page: p.page, version: p.version, count: Number(p.count), first_at: p.first_at, last_at: p.last_at }));
}

export function removeProblem(db: Db, guildId: Id, id: string): boolean {
  return db.run("DELETE FROM problems WHERE id = ? AND guild_id = ?", id, guildId) > 0;
}
