/** 把配置、数据库、制作组、缩略图拼成一个上下文（main.ts、命令行、测试都用它）。 */
import { join } from "node:path";
import type { AppContext, BotRoute } from "./app";
import type { ServerConfig } from "./config";
import { Db } from "./db";
import { ArtworkStore } from "./artwork";
import { ThumbStore } from "./files";
import { GuildStore } from "./guilds";

export interface Core {
  config: ServerConfig;
  db: Db;
  guilds: GuildStore;
  thumbs: ThumbStore;
  artwork: ArtworkStore;
  log: (line: string) => void;
  now: () => string;
}

export function openCore(config: ServerConfig, opts: { log?: (line: string) => void; now?: () => string; dbPath?: string } = {}): Core {
  const log = opts.log ?? ((line: string) => console.log(line));
  const now = opts.now ?? (() => new Date().toISOString());
  const db = new Db(opts.dbPath ?? join(config.dataDir, "arps.sqlite"));
  const guilds = new GuildStore(db, { snapshotEvery: config.snapshotEvery, now, log });
  guilds.loadAll();
  const thumbs = new ThumbStore(db, config.dataDir);
  const artwork = new ArtworkStore(db, config.dataDir, config.artwork);
  return { config, db, guilds, thumbs, artwork, log, now };
}

export function appContext(core: Core, bots: Record<string, BotRoute> = {}): AppContext {
  return { ...core, bots };
}
