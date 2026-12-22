/**
 * 页面用的 store（store 里没有业务规则，写操作全是 src/domain 的命令）。
 *
 * 管三件事：
 *   1. 这台设备上有哪些制作组、现在打开哪一个（arps:worlds），打开 = 底 + 重放日志（src/lib/worlds.ts）
 *   2. 谁登录着（选账号 + 输口令，口令只拿来算哈希比对，不存）
 *   3. 存：每一步之后把底之后的日志存进 arps:w:<worldId>；存不上要让人看见；导出 / 导入备份
 *
 * 管理员开了「超时自动收回」时，打开制作组、登录以后把超过时限的任务收回到可接（SPEC §4 规则 3），每一张一条日志。
 */
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { phrase, t2, type Say } from "@/domain/text";
import { errorSay } from "@/domain/errors";
import type { CommandInput, CommandName, DomainError } from "@/domain/commands";
import { dispatch as runCommand, type DispatchResult } from "@/domain/dispatch";
import { newId } from "@/domain/ids";
import { emptyWorldState, type AccountRow, type Id, type IsoDateTime, type JournalEntry, type JournalSource, type MemberRow, type WorldState } from "@/domain/model";
import { accounts as accountsOf, memberById, nowOf, overdueTasks, theWorld } from "@/domain/queries";
import { saveToDevice } from "@/lib/download";
import type { EmbeddedFile, WorldBase, WorldFile } from "@/lib/migrations";
import { makePasscode, verifyPasscode } from "@/lib/passcode";
import { desktopVault } from "@/lib/desktop/vault";
import type { Session } from "@/lib/session";
import {
  BACKUP_REMIND_DAYS,
  STORAGE_QUOTA_CHARS,
  USAGE_WARN_RATIO,
  USAGE_WARN_RESET_RATIO,
  browserStorage,
  isQuotaError,
  measureUsage,
  worldKey,
  type StorageLike,
} from "@/lib/storage/keys";
import {
  backupWorldKey,
  buildExport,
  buildWorldFile,
  daysSince,
  exportFileName,
  indexEntry,
  markBackedUp,
  readIndex,
  readWorld,
  saveWorld,
  setCurrentWorld,
  upsertIndexEntry,
  writeIndex,
  type WorldIndexEntry,
} from "@/lib/storage/local";
import { DEMO_TITLE, DEMO_WORLD_ID, ownJournal, rebuildWorld, type Rebuilt } from "@/lib/worlds";

/** Everything the UI needs to say about where this world is stored. */
export interface StorageStatus {
  available: boolean;
  persisted: boolean | null;
  usedChars: number;
  quotaChars: number;
  ratio: number;
  /** 底之后做了几步。 */
  steps: number;
  lastBackupAt: IsoDateTime | null;
  saveFailed: { at: IsoDateTime; message: Say } | null;
  skipped: { entry: JournalEntry; reason: string }[];
  skippedNew: number;
  reminder: { kind: "usage" | "backup"; message: Say } | null;
}

export type ImportReport = { ok: true; applied: number; skipped: number; total: number; title: string; files?: number } | { ok: false; message: Say };

export interface Notice {
  id: number;
  message: Say;
  tone: "Neutral" | "Success" | "Error";
}

interface Current {
  worldId: Id;
  base: WorldBase;
  world: WorldState;
  session: Session;
  skipped: Rebuilt["skipped"];
}

const EMPTY_STATUS: StorageStatus = {
  available: false,
  persisted: null,
  usedChars: 0,
  quotaChars: STORAGE_QUOTA_CHARS,
  ratio: 0,
  steps: 0,
  lastBackupAt: null,
  saveFailed: null,
  skipped: [],
  skippedNew: 0,
  reminder: null,
};

function realNow(): IsoDateTime {
  return new Date().toISOString();
}

function errorMessage(e: unknown): Say {
  if (isQuotaError(e)) return t2("浏览器的存储满了", "The browser's storage is full");
  return e instanceof Error ? e.message : String(e);
}

function saveFailureMessage(result: ReturnType<typeof saveWorld>, box: { storage: StorageLike; persistent: boolean }): Say {
  if (!box.persistent) return t2("这个浏览器不让存（无痕窗口或者禁了本机存储）", "This browser won't save data (a private window, or site storage is blocked)");
  if (result.ok) return t2("没存上", "Not saved");
  if (isQuotaError(result.error)) {
    const usage = measureUsage(box.storage);
    return usage.ratio < 0.5 ? t2("这个浏览器不让存，可能是无痕窗口", "This browser won't save data. It may be a private window") : t2("浏览器的存储满了", "The browser's storage is full");
  }
  return errorMessage(result.error);
}

function buildId(): string | null {
  if (typeof document === "undefined") return null;
  return document.querySelector('meta[name="build"]')?.getAttribute("content") || null;
}

/** 读一个制作组：底 + 存下来的日志。读不到 = 底本身（示范）或 null（自己的制作组不见了）。 */
function loadWorld(storage: StorageLike, entry: Pick<WorldIndexEntry, "id" | "kind">): Current | null {
  const saved = readWorld(storage, entry.id);
  if (!saved.ok) {
    if (saved.reason !== "missing") console.warn("[store] saved world could not be read", saved.reason);
    if (entry.kind !== "demo") return null;
    const built = rebuildWorld("demo", entry.id, []);
    return { worldId: entry.id, base: "demo", world: built.state, session: { worldId: entry.id, accountId: null, memberId: null }, skipped: [] };
  }
  const file = saved.file;
  const built = rebuildWorld(file.base, file.worldId, file.journal, file.skipped ?? []);
  if (built.skipped.length) console.warn("[store] journal entries skipped on load (kept under `skipped`)", built.skipped.length);
  return { worldId: file.worldId, base: file.base, world: built.state, session: validSession(built.state, file.worldId, file.session), skipped: built.skipped };
}

/** 存的会话还对得上（账号还在、是那个成员）才算登录着。 */
function validSession(world: WorldState, worldId: Id, s: Partial<Session> | undefined): Session {
  const account = s?.accountId ? world.accounts[s.accountId] : undefined;
  if (account && !account.archivedAt && account.memberId === s?.memberId && world.members[account.memberId]) {
    return { worldId, accountId: account.id, memberId: account.memberId };
  }
  return { worldId, accountId: null, memberId: null };
}

function reminderFor(storage: StorageLike, status: Omit<StorageStatus, "reminder">, now: IsoDateTime): StorageStatus["reminder"] {
  if (!status.available) return null;
  const index = readIndex(storage);
  if (status.ratio >= USAGE_WARN_RATIO && !index.usageWarnedAt) {
    const days = daysSince(status.lastBackupAt, now);
    const backup = days === null ? t2("还没有导出过备份", "no backup has been exported yet") : phrase("上次备份是 {d} 天前", "the last backup was {d} {d|day|days} ago", { d: days });
    return { kind: "usage", message: phrase("这台设备的存储已用 {pct}%，{backup}。", "This device's storage is {pct}% full, and {backup}.", { pct: Math.round(status.ratio * 100), backup }) };
  }
  if (status.steps >= 20) {
    const days = daysSince(status.lastBackupAt, now);
    const stale = days === null || days >= BACKUP_REMIND_DAYS;
    const remindedDays = daysSince(index.backupRemindedAt, now);
    if (stale && (remindedDays === null || remindedDays >= 1)) {
      return { kind: "backup", message: days === null ? t2("这个制作组还没有导出过备份。", "This crew has never been backed up.") : phrase("这个制作组上次备份是 {d} 天前。", "This crew was last backed up {d} {d|day|days} ago.", { d: days }) };
    }
  }
  return null;
}

type Dispatch = <N extends CommandName>(name: N, input: CommandInput<N>, opts?: { quiet?: boolean; source?: JournalSource }) => DispatchResult;

export interface CreateGuildForm {
  title: string;
  nickname: string;
  login: string;
  passcode: string;
  /** 桌面版：制作组存在哪个文件夹（选好的，空的或者还没有制作组的）。 */
  folder?: string;
}

export interface StoreApi {
  ready: boolean;
  /** 这台设备上的制作组。 */
  guilds: WorldIndexEntry[];
  /** 现在打开的制作组（没打开 = null，显示进门页）。 */
  world: WorldState | null;
  worldId: Id | null;
  base: WorldBase | null;
  session: Session | null;
  /** 世界的「现在」。 */
  now: IsoDateTime;
  me: MemberRow | null;
  account: AccountRow | null;
  /** 以登录的成员身份跑一条命令。同步返回；被拒时 `error.message` 是中文。 */
  dispatch: Dispatch;
  login: (accountId: Id, passcode: string) => Promise<{ ok: true } | { ok: false; message: Say }>;
  logout: () => void;
  openDemo: () => void;
  openGuild: (worldId: Id) => boolean;
  leaveGuild: () => void;
  createGuild: (form: CreateGuildForm) => Promise<{ ok: true } | { ok: false; message: Say }>;
  /** 桌面版：打开一个制作组文件夹（登记它，再进这个制作组）。不是制作组文件夹 → not_a_guild。 */
  openFolder: (path: string) => Promise<{ ok: true } | { ok: false; reason: "not_a_guild" | "failed" }>;
  /** 桌面版：从列表里拿掉这个制作组（文件夹本身不动）。 */
  forgetGuild: (worldId: Id) => void;
  resetDemo: () => void;
  lastError: DomainError | null;
  clearError: () => void;
  notice: Notice | null;
  notify: (message: Say, tone?: Notice["tone"]) => void;
  clearNotice: () => void;
  storage: StorageStatus;
  /**
   * 导出备份（只在用户点按钮时调用）：走 saveToDevice（预览页面里用 claude.use("downloads")，不然 <a download>）。
   * `files` = 勾了「连文件一起」时，资料库的文件（base64）一起放进去。
   */
  exportWorld: (opts?: { files?: Record<string, EmbeddedFile> }) => Promise<{ ok: true; fileName: string } | { ok: false; message: Say }>;
  /** 同一份备份，给成文字（下载被挡住的地方——比如预览框——用复制代替）。也记一次「备份过」。 */
  exportText: () => { ok: true; text: string; fileName: string } | { ok: false; message: Say };
  worldFile: () => WorldFile | null;
  /** 导入一份备份：同一个制作组在这台设备上就替换（先留 :bak），没有就加进来，然后打开它。 */
  importWorld: (file: WorldFile) => ImportReport;
  dismissReminder: () => void;
  dismissSkipped: () => void;
}

const StoreContext = createContext<StoreApi | null>(null);

export function StoreProvider({ children }: { children: React.ReactNode }) {
  const [ready, setReady] = useState(false);
  const [current, setCurrent] = useState<Current | null>(null);
  const [guilds, setGuilds] = useState<WorldIndexEntry[]>([]);
  const [lastError, setLastError] = useState<DomainError | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [storageStatus, setStorageStatus] = useState<StorageStatus>(EMPTY_STATUS);
  const currentRef = useRef<Current | null>(null);
  const storageRef = useRef<{ storage: StorageLike; persistent: boolean } | null>(null);
  const noticeSeq = useRef(0);
  /** 下一次存不用写（刚从别的标签页读进来的）。 */
  const skipSave = useRef(false);

  const commit = useCallback((next: Current | null) => {
    currentRef.current = next;
    setCurrent(next);
  }, []);

  const refreshGuilds = useCallback(() => {
    const box = storageRef.current;
    if (!box) return;
    setGuilds(readIndex(box.storage).worlds);
  }, []);

  const refreshStatus = useCallback((saveFailed: StorageStatus["saveFailed"]) => {
    const box = storageRef.current;
    const cur = currentRef.current;
    if (!box) return;
    const now = realNow();
    const usage = measureUsage(box.storage);
    const index = readIndex(box.storage);
    const entry = cur ? indexEntry(index, cur.worldId) : undefined;
    const skipped = cur?.skipped ?? [];
    const base: Omit<StorageStatus, "reminder"> = {
      available: box.persistent,
      persisted: index.persisted ?? null,
      usedChars: usage.usedChars,
      quotaChars: usage.quotaChars,
      ratio: usage.ratio,
      steps: cur ? ownJournal(cur.world, cur.base).length : 0,
      lastBackupAt: entry?.lastBackupAt ?? null,
      saveFailed,
      skipped,
      skippedNew: cur ? Math.max(0, skipped.length - (index.skippedSeen?.[cur.worldId] ?? 0)) : 0,
    };
    setStorageStatus((prev) => ({ ...base, reminder: prev.reminder ?? reminderFor(box.storage, base, now) }));
  }, []);

  // —— 第一次打开：读目录，打开上次的制作组 ——
  useEffect(() => {
    // 桌面版：制作组存在各自的文件夹里（SPEC §21）；网页版照旧用浏览器存储。
    const vault = desktopVault();
    const box = vault ? { storage: vault as StorageLike, persistent: true } : browserStorage();
    storageRef.current = box;
    const index = readIndex(box.storage);
    const entry = index.currentWorldId ? indexEntry(index, index.currentWorldId) : undefined;
    if (entry) {
      try {
        commit(loadWorld(box.storage, entry));
      } catch (e) {
        console.warn("[store] could not open the last crew", e);
      }
    }
    setGuilds(index.worlds);
    refreshStatus(null);
    setReady(true);
    try {
      if (box.persistent && index.persisted !== true && typeof navigator !== "undefined" && navigator.storage?.persist) {
        navigator.storage
          .persist()
          .then((granted) => {
            writeIndex(box.storage, { ...readIndex(box.storage), persisted: granted });
            setStorageStatus((prev) => ({ ...prev, persisted: granted }));
          })
          .catch(() => undefined);
      }
    } catch {
      /* unsupported */
    }
    // 别的标签页存了同一个制作组：用它的，不要拿我们的盖掉。
    const onStorage = (e: StorageEvent) => {
      const cur = currentRef.current;
      if (cur && e.key === worldKey(cur.worldId)) {
        const next = loadWorld(box.storage, { id: cur.worldId, kind: cur.base });
        if (next) {
          skipSave.current = true;
          commit({ ...next, session: cur.session });
        }
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [commit, refreshStatus]);

  // —— 每一步之后存 ——
  useEffect(() => {
    if (!ready || !current) return;
    if (skipSave.current) {
      skipSave.current = false;
      refreshStatus(null);
      return;
    }
    const box = storageRef.current;
    if (!box) return;
    const now = realNow();
    const result = saveWorld(
      box.storage,
      {
        worldId: current.worldId,
        base: current.base,
        title: theWorld(current.world)?.title ?? DEMO_TITLE,
        journal: ownJournal(current.world, current.base),
        session: current.session,
        skipped: current.skipped.map((s) => s.entry),
      },
      now
    );
    if (result.ok && box.persistent) refreshStatus(null);
    else {
      if (!result.ok) console.warn("[store] could not save", result.error);
      refreshStatus({ at: now, message: saveFailureMessage(result, box) });
    }
    refreshGuilds();
  }, [current, ready, refreshStatus, refreshGuilds]);

  // —— 超时收回（打开、登录以后跑一次）——
  const sweptFor = useRef<string | null>(null);
  useEffect(() => {
    if (!current?.session.memberId) return;
    // 默认不收：时间只作参考（SPEC §27.1）
    if (!theWorld(current.world)?.rules.autoExpire) return;
    const key = `${current.worldId}:${current.session.memberId}`;
    if (sweptFor.current === key) return;
    sweptFor.current = key;
    const overdue = overdueTasks(current.world);
    let state = current.world;
    let n = 0;
    for (const t of overdue) {
      const r = runCommand(state, { worldId: current.worldId, accountId: current.session.accountId, actorMemberId: current.session.memberId }, "task.expire", { taskId: t.id }, { source: "system" });
      if (r.ok) {
        state = r.state;
        n += 1;
      }
    }
    if (n > 0) {
      commit({ ...current, world: state });
      setNotice({ id: ++noticeSeq.current, message: phrase("有 {n} 张任务过了时限没交，已经收回到可接。", "{n} {n|task|tasks} ran past the deadline without being handed in and {n|is|are} open again.", { n }), tone: "Neutral" });
    }
  }, [current, commit]);

  const dispatch = useCallback<Dispatch>((name, input, opts = {}) => {
    const cur = currentRef.current;
    if (!cur) {
      const error: DomainError = { code: "state", key: "no_guild", message: "还没有打开制作组" };
      if (!opts.quiet) setLastError(error);
      return { ok: false, error };
    }
    const result = runCommand(cur.world, { worldId: cur.worldId, accountId: cur.session.accountId, actorMemberId: cur.session.memberId }, name, input, { source: opts.source });
    if (result.ok) {
      commit({ ...cur, world: result.state });
      setLastError(null);
    } else {
      console.warn(`[store] ${name} rejected:`, result.error.message);
      if (!opts.quiet) setLastError(result.error);
    }
    return result;
  }, [commit]);

  const login = useCallback<StoreApi["login"]>(
    async (accountId, passcode) => {
      const cur = currentRef.current;
      if (!cur) return { ok: false, message: t2("还没有打开制作组", "No crew is open yet") };
      const account = cur.world.accounts[accountId];
      if (!account || account.archivedAt) return { ok: false, message: t2("找不到这个账号", "Can't find this account") };
      // 示范制作组不用口令（公开下载的人也要能进去看；示范数据本来就是编的）。
      const demo = cur.base === "demo";
      if (!demo && !passcode) return { ok: false, message: t2("请输口令", "Enter the passcode") };
      const ok = demo || (await verifyPasscode(account, passcode));
      if (!ok) return { ok: false, message: t2("口令不对，再试一次", "Wrong passcode. Try again") };
      const latest = currentRef.current;
      if (!latest || latest.worldId !== cur.worldId) return { ok: false, message: t2("制作组换了，请重新登录", "The crew changed. Please sign in again") };
      commit({ ...latest, session: { worldId: latest.worldId, accountId: account.id, memberId: account.memberId } });
      setLastError(null);
      return { ok: true };
    },
    [commit]
  );

  const logout = useCallback(() => {
    const cur = currentRef.current;
    if (!cur) return;
    sweptFor.current = null;
    commit({ ...cur, session: { worldId: cur.worldId, accountId: null, memberId: null } });
  }, [commit]);

  const openGuild = useCallback(
    (worldId: Id) => {
      const box = storageRef.current;
      if (!box) return false;
      const entry = indexEntry(readIndex(box.storage), worldId) ?? (worldId === DEMO_WORLD_ID ? { id: worldId, kind: "demo" as const } : undefined);
      if (!entry) return false;
      const next = loadWorld(box.storage, entry);
      if (!next) return false;
      sweptFor.current = null;
      setLastError(null);
      commit(next);
      setCurrentWorld(box.storage, worldId);
      return true;
    },
    [commit]
  );

  const openDemo = useCallback(() => {
    openGuild(DEMO_WORLD_ID);
  }, [openGuild]);

  const leaveGuild = useCallback(() => {
    const box = storageRef.current;
    if (box) setCurrentWorld(box.storage, null);
    sweptFor.current = null;
    commit(null);
    refreshGuilds();
    setStorageStatus(EMPTY_STATUS);
  }, [commit, refreshGuilds]);

  const createGuild = useCallback<StoreApi["createGuild"]>(
    async (form) => {
      const { salt, hash } = await makePasscode(form.passcode);
      const worldId = newId("wld");
      const r = runCommand(emptyWorldState(), { worldId, accountId: null, actorMemberId: null }, "guild.create", {
        title: form.title,
        nickname: form.nickname,
        login: form.login,
        salt,
        hash,
      });
      if (!r.ok) return { ok: false, message: errorSay(r.error) };
      const vault = desktopVault();
      if (vault && form.folder) await vault.register(worldId, form.folder);
      sweptFor.current = null;
      commit({ worldId, base: "empty", world: r.state, session: { worldId, accountId: r.created.accountId, memberId: r.created.memberId }, skipped: [] });
      return { ok: true };
    },
    [commit]
  );

  const openFolder = useCallback<StoreApi["openFolder"]>(
    async (path) => {
      const vault = desktopVault();
      const box = storageRef.current;
      if (!vault || !box) return { ok: false, reason: "failed" };
      const file = await vault.peek(path);
      if (!file) return { ok: false, reason: "not_a_guild" };
      await vault.register(file.worldId, path);
      const index = readIndex(box.storage);
      writeIndex(box.storage, upsertIndexEntry(index, { id: file.worldId, title: file.title ?? "", kind: file.base, steps: file.journal.length }));
      refreshGuilds();
      return openGuild(file.worldId) ? { ok: true } : { ok: false, reason: "failed" };
    },
    [openGuild, refreshGuilds]
  );

  const forgetGuild = useCallback<StoreApi["forgetGuild"]>(
    (worldId) => {
      const box = storageRef.current;
      const vault = desktopVault();
      if (!box || !vault) return;
      vault.forget(worldId);
      const index = readIndex(box.storage);
      writeIndex(box.storage, { ...index, worlds: index.worlds.filter((w) => w.id !== worldId), currentWorldId: index.currentWorldId === worldId ? null : index.currentWorldId });
      refreshGuilds();
    },
    [refreshGuilds]
  );

  const resetDemo = useCallback(() => {
    const box = storageRef.current;
    const cur = currentRef.current;
    if (!cur || cur.base !== "demo") return;
    if (box) backupWorldKey(box.storage, cur.worldId);
    const built = rebuildWorld("demo", cur.worldId, []);
    sweptFor.current = null;
    commit({ ...cur, world: built.state, skipped: [] });
    setLastError(null);
  }, [commit]);

  const worldFile = useCallback<StoreApi["worldFile"]>(() => {
    const cur = currentRef.current;
    if (!cur) return null;
    return buildWorldFile(
      { worldId: cur.worldId, base: cur.base, title: theWorld(cur.world)?.title ?? DEMO_TITLE, journal: ownJournal(cur.world, cur.base), session: cur.session, skipped: cur.skipped.map((x) => x.entry) },
      realNow()
    );
  }, []);

  /** 备份的文字 + 文件名。导出文件和复制文字共用。记「备份过」要等真的存下来（markExported）。 */
  const prepareExport = useCallback(
    (files?: Record<string, EmbeddedFile>):
      | { ok: true; text: string; fileName: string; now: IsoDateTime; worldId: Id }
      | { ok: false; message: Say } => {
      const file0 = worldFile();
      if (!file0) return { ok: false, message: t2("还没有打开制作组", "No crew is open yet") };
      try {
        const now = realNow();
        const file = buildExport(file0, now, buildId());
        if (files && Object.keys(files).length) file.files = files;
        const fileName = exportFileName(file.title ?? "", file.worldId, now);
        const text = JSON.stringify(file, null, files ? 0 : 2);
        return { ok: true, text, fileName, now, worldId: file.worldId };
      } catch (e) {
        return { ok: false, message: errorMessage(e) };
      }
    },
    [worldFile]
  );

  const markExported = useCallback(
    (worldId: Id, now: IsoDateTime) => {
      const box = storageRef.current;
      if (!box) return;
      markBackedUp(box.storage, worldId, now);
      setStorageStatus((prev) => ({ ...prev, lastBackupAt: now, reminder: null }));
      try {
        writeIndex(box.storage, { ...readIndex(box.storage), backupRemindedAt: now });
      } catch {
        /* cosmetic */
      }
      refreshGuilds();
    },
    [refreshGuilds]
  );

  const exportText = useCallback<StoreApi["exportText"]>(() => {
    const r = prepareExport();
    if (!r.ok) return r;
    markExported(r.worldId, r.now);
    return { ok: true, text: r.text, fileName: r.fileName };
  }, [prepareExport, markExported]);

  const exportWorld = useCallback<StoreApi["exportWorld"]>(
    async (opts = {}) => {
      if (typeof document === "undefined") return { ok: false, message: t2("只能在浏览器里导出", "Exporting only works in a browser") };
      const r = prepareExport(opts.files);
      if (!r.ok) return r;
      const saved = await saveToDevice(r.fileName, new Blob([r.text], { type: "application/json" }));
      if (!saved.ok) return { ok: false, message: saved.reason === "declined" ? t2("没有导出（你选了不保存）。", "Not exported (you chose not to save).") : saved.message };
      markExported(r.worldId, r.now);
      return { ok: true, fileName: r.fileName };
    },
    [prepareExport, markExported]
  );

  const importWorld = useCallback<StoreApi["importWorld"]>(
    (file) => {
      const box = storageRef.current;
      if (box) {
        backupWorldKey(box.storage, file.worldId);
        try {
          const index = readIndex(box.storage);
          if (!indexEntry(index, file.worldId)) {
            writeIndex(box.storage, upsertIndexEntry(index, { id: file.worldId, title: file.title ?? "", kind: file.base, lastBackupAt: null, steps: file.journal.length }));
          }
        } catch {
          /* 存的时候会再写 */
        }
      }
      let built: Rebuilt;
      try {
        built = rebuildWorld(file.base, file.worldId, file.journal, file.skipped ?? []);
      } catch (e) {
        return { ok: false, message: phrase("备份读不了（{why}）。", "The backup can't be read ({why}).", { why: errorMessage(e) }) };
      }
      if (!theWorld(built.state)) return { ok: false, message: t2("备份里没有能恢复的制作组。", "There's no crew in this backup to restore.") };
      sweptFor.current = null;
      commit({ worldId: file.worldId, base: file.base, world: built.state, session: validSession(built.state, file.worldId, file.session), skipped: built.skipped });
      setLastError(null);
      return { ok: true, applied: built.applied, skipped: built.skipped.length, total: file.journal.length, title: theWorld(built.state)?.title ?? "" };
    },
    [commit]
  );

  const dismissReminder = useCallback(() => {
    const box = storageRef.current;
    setStorageStatus((prev) => {
      if (box && prev.reminder) {
        try {
          const index = readIndex(box.storage);
          const now = realNow();
          writeIndex(box.storage, prev.reminder.kind === "usage" ? { ...index, usageWarnedAt: now } : { ...index, backupRemindedAt: now });
        } catch {
          /* cosmetic */
        }
      }
      return { ...prev, reminder: null };
    });
  }, []);

  const dismissSkipped = useCallback(() => {
    const box = storageRef.current;
    const cur = currentRef.current;
    if (box && cur) {
      try {
        const index = readIndex(box.storage);
        writeIndex(box.storage, { ...index, skippedSeen: { ...(index.skippedSeen ?? {}), [cur.worldId]: cur.skipped.length } });
      } catch {
        /* cosmetic */
      }
    }
    setStorageStatus((prev) => ({ ...prev, skippedNew: 0 }));
  }, []);

  useEffect(() => {
    const box = storageRef.current;
    if (!box || !ready || storageStatus.ratio >= USAGE_WARN_RESET_RATIO) return;
    try {
      const index = readIndex(box.storage);
      if (index.usageWarnedAt) writeIndex(box.storage, { ...index, usageWarnedAt: null });
    } catch {
      /* cosmetic */
    }
  }, [ready, storageStatus.ratio]);

  const notify = useCallback((message: Say, tone: Notice["tone"] = "Success") => setNotice({ id: ++noticeSeq.current, message, tone }), []);
  // 共用文件夹（§23.3）：别人存的步骤合进来了 → 提示一句（页面已经由 storage 事件换成新的）
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ fromTheirs: number; newlySkipped: number }>).detail;
      if (!d?.fromTheirs) return;
      notify(phrase("合进来了别人刚存的 {n} 步", "Merged in {n} {n|step|steps} someone else just saved", { n: d.fromTheirs }), d.newlySkipped ? "Neutral" : "Success");
    };
    window.addEventListener("arps:vault-merged", on);
    return () => window.removeEventListener("arps:vault-merged", on);
  }, [notify]);
  const clearNotice = useCallback(() => setNotice(null), []);
  const clearError = useCallback(() => setLastError(null), []);

  const world = current?.world ?? null;
  const session = current?.session ?? null;
  const me = world && session?.memberId ? memberById(world, session.memberId) ?? null : null;
  const account = world && session?.accountId ? accountsOf(world).find((a) => a.id === session.accountId) ?? null : null;
  const now = world ? nowOf(world) : realNow();

  const api = useMemo<StoreApi>(
    () => ({
      ready,
      guilds,
      world,
      worldId: current?.worldId ?? null,
      base: current?.base ?? null,
      session,
      now,
      me,
      account,
      dispatch,
      login,
      logout,
      openDemo,
      openGuild,
      openFolder,
      forgetGuild,
      leaveGuild,
      createGuild,
      resetDemo,
      lastError,
      clearError,
      notice,
      notify,
      clearNotice,
      storage: storageStatus,
      exportWorld,
      exportText,
      worldFile,
      importWorld,
      dismissReminder,
      dismissSkipped,
    }),
    [ready, guilds, world, current?.worldId, current?.base, session, now, me, account, dispatch, login, logout, openDemo, openGuild, openFolder, forgetGuild, leaveGuild, createGuild, resetDemo, lastError, clearError, notice, notify, clearNotice, storageStatus, exportWorld, exportText, worldFile, importWorld, dismissReminder, dismissSkipped]
  );

  return <StoreContext.Provider value={api}>{children}</StoreContext.Provider>;
}

/** 别的 store 实现（服务器模式）用它把同一套 StoreApi 交给页面。 */
export function StoreApiProvider({ value, children }: { value: StoreApi; children: React.ReactNode }) {
  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export { EMPTY_STATUS };

export function useStore(): StoreApi {
  const ctx = useContext(StoreContext);
  if (!ctx) throw new Error("useStore must be used within StoreProvider");
  return ctx;
}

/** 登录以后的页面用：制作组、我、dispatch 都一定有。 */
export function useGuild() {
  const s = useStore();
  if (!s.world || !s.session || !s.me) throw new Error("useGuild needs an open crew and a logged-in member");
  return { ...s, world: s.world, session: s.session, me: s.me };
}

/**
 * 只在内存里的制作组：不读写本机存储、不用登录。给组件陈列页（design-system/gallery）用。
 * 命令照常跑（dispatch 改的是内存里的这一份，刷新就回到原样），提示放进 notice。
 */
export function MemoryStoreProvider({ world: initial, worldId, base = "demo", memberId, children }: { world: WorldState; worldId: Id; base?: WorldBase; memberId: Id | null; children: React.ReactNode }) {
  const [world, setWorld] = useState(initial);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [lastError, setLastError] = useState<DomainError | null>(null);
  const worldRef = useRef(world);
  const seq = useRef(0);
  const session = useMemo<Session>(() => ({ worldId, accountId: null, memberId }), [worldId, memberId]);
  const dispatch = useCallback<Dispatch>(
    (name, input, opts = {}) => {
      const result = runCommand(worldRef.current, { worldId, accountId: null, actorMemberId: memberId }, name, input, { source: opts.source });
      if (result.ok) {
        worldRef.current = result.state;
        setWorld(result.state);
        setLastError(null);
      } else if (!opts.quiet) setLastError(result.error);
      return result;
    },
    [worldId, memberId]
  );
  const api = useMemo<StoreApi>(() => {
    const no = t2("组件陈列页里不能用", "Not available in the component gallery");
    return {
      ready: true,
      guilds: [],
      world,
      worldId,
      base,
      session,
      now: nowOf(world),
      me: memberId ? memberById(world, memberId) ?? null : null,
      account: null,
      dispatch,
      login: async () => ({ ok: false, message: no }),
      logout: () => undefined,
      openDemo: () => undefined,
      openGuild: () => false,
      openFolder: async () => ({ ok: false, reason: "failed" }),
      forgetGuild: () => undefined,
      leaveGuild: () => undefined,
      createGuild: async () => ({ ok: false, message: no }),
      resetDemo: () => undefined,
      lastError,
      clearError: () => setLastError(null),
      notice,
      notify: (message, tone = "Success") => setNotice({ id: ++seq.current, message, tone }),
      clearNotice: () => setNotice(null),
      storage: EMPTY_STATUS,
      exportWorld: async () => ({ ok: false, message: no }),
      exportText: () => ({ ok: false, message: no }),
      worldFile: () => null,
      importWorld: () => ({ ok: false, message: no }),
      dismissReminder: () => undefined,
      dismissSkipped: () => undefined,
    };
  }, [world, worldId, base, session, memberId, dispatch, lastError, notice]);
  return <StoreContext.Provider value={api}>{children}</StoreContext.Provider>;
}
