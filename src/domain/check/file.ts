/**
 * 核对文件（SPEC §20.4）：`arps-check` v1。纯函数——从世界里拿出一个检查员一期的核对 · 生成 · 读取 · 校验 · 核对码 · 文件名。
 *
 *   - 一条 = 一版（名字一样、只是扩展名不同的几个文件算一版）；作品 key 照命名规范读出来（读不出来就是文件名）；
 *   - 核对码：「周期 + 每条的 作品 key + 内容指纹 + 结论」排好序（只比 ASCII）算 SHA-256，取前 80 位写成 Crockford Base32，
 *     `XXXX-XXXX-XXXX-XXXX`；不含谁核的、什么时候核的、写回了什么——同一期两个人文件一样、结论一样，核对码就一样；
 *   - 校验码：整份文件（不含校验码本身）按键名排好序写成 JSON 算 SHA-256。改过一个字、少了一截都对不上（只防出错，不防故意造假）。
 */
import { CHECK_PERIOD_KIND, CHECK_REASON, CHECK_VERDICT, type AuditItemRow, type AuditPlace, type AuditReview, type CheckConclusion, type CheckEntry, type CheckPeriodRef, type CheckPlace, type Id, type IsoDateTime } from "../model";
import type { ReadModel } from "../readmodel";
import { nameContext, projectFacts } from "../audit/check";
import { isContentHash } from "../audit/contentHash";
import { parseName, splitExt, type NameContext } from "../audit/names";
import { inPeriod } from "./period";
import { sha256HexSync } from "../sha256";

export const CHECK_FORMAT = "arps-check";
export const CHECK_FORMAT_VERSION = 1;
export const MAX_CHECK_ENTRIES = 5000;

export interface CheckFile {
  format: typeof CHECK_FORMAT;
  formatVersion: number;
  /** 项目（id · 代号 · 名字）：导入时先按 id 找，找不到再按代号。 */
  project: { id: Id; code: string; name: string };
  period: CheckPeriodRef;
  inspector: { memberId: Id; nickname: string };
  /** 生成时间（那台电脑的世界时间）。 */
  generatedAt: IsoDateTime;
  /** 那台电脑的时区（例 Asia/Shanghai）。 */
  timeZone: string;
  checkCode: string;
  entries: CheckEntry[];
  /** 校验码：其余部分按键名排好序写成 JSON 的 SHA-256。 */
  checksum: string;
}

// ---------------------------------------------------------------------------
// 作品 key · 结论
// ---------------------------------------------------------------------------

/** 作品 key：照命名规范读出来的规范写法（ANDLC_EP01_SC001_CUT005_A_ANI_v04，不带备注和扩展名）；读不出来 / 不是这个项目的 = 文件名。 */
export function workKey(name: string, ctx: NameContext): string {
  const p = parseName(name, ctx);
  if ((p.kind === "cut" || p.kind === "project") && !p.foreign && p.canonical) return p.canonical;
  return name.trim();
}

function placeOfAudit(p: AuditPlace): CheckPlace {
  return { stageKey: p.stageKey, cut: p.cutNumber, cutSuffix: p.cutSuffix ?? "", layer: p.layer, version: p.version };
}

/** 复查的结论 → 核对的结论。确认 = 对；改归属 = 改归属（到哪）；加这一卡 = 对；不对 = 不对（原因）；不要 = 不对（drop）；跳过 = 不算核过。 */
export function conclusionOf(r: AuditReview | null | undefined): CheckConclusion | null {
  if (!r) return null;
  if (r.verdict === "ok") return r.place ? { verdict: "moved", reason: null, place: placeOfAudit(r.place) } : { verdict: "ok", reason: null, place: null };
  if (r.verdict === "add_cut") return { verdict: "ok", reason: null, place: null };
  if (r.verdict === "wrong") return { verdict: "wrong", reason: r.reason ?? "other", place: null };
  if (r.verdict === "drop") return { verdict: "wrong", reason: "drop", place: null };
  return null;
}

/** 结论写成一段 ASCII（核对码 · 比两个结论一样不一样）。 */
export function conclusionKey(c: CheckConclusion): string {
  if (c.verdict === "ok") return "ok";
  if (c.verdict === "wrong") return `wrong:${c.reason ?? "other"}`;
  const p = c.place;
  return `moved:${p?.stageKey ?? ""}:${p?.cut ?? ""}${p?.cutSuffix ?? ""}:${p?.layer ?? ""}:${p?.version ?? ""}`;
}

export function sameConclusion(a: CheckConclusion, b: CheckConclusion): boolean {
  return conclusionKey(a) === conclusionKey(b);
}

// ---------------------------------------------------------------------------
// 一个检查员一期的核对（从这台设备的世界里拿）
// ---------------------------------------------------------------------------

/** 世界里的一条（比核对文件多了是哪几条盘点条目）。 */
export interface LiveCheckEntry extends CheckEntry {
  itemIds: Id[];
  auditId: Id;
}

const KIND_RANK = ["clip", "psd", "image", "video", "zip", "archive", "other"];

/** 文件是哪一类（和 src/lib/audit/intake.ts 的 kindOfName 一样的分法；数据层自己算一遍，不靠浏览器那边）。 */
export function kindOfFileName(name: string): string {
  const { exts } = splitExt(name.trim());
  const ext = exts.length ? exts[exts.length - 1] : "";
  if (ext === "clip") return "clip";
  if (["png", "jpg", "jpeg", "webp", "gif", "bmp"].includes(ext)) return "image";
  if (ext === "psd" || ext === "psb") return "psd";
  if (["mp4", "webm", "mov", "m4v"].includes(ext)) return "video";
  if (ext === "zip") return "zip";
  if (ext === "rar" || ext === "7z") return "archive";
  return "other";
}
const COUNTED = new Set(["ok", "wrong", "add_cut", "drop"]);
const cmpStr = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** 一版里拿哪个文件来代表（内容指纹 · 文件名 · 大小 都是它的）：有内容指纹的 → .clip / .psd / 图 / 视频 … → 名字（ASCII）。 */
function representative(items: AuditItemRow[]): AuditItemRow {
  return [...items].sort((a, b) => {
    const h = Number(!!b.contentHash) - Number(!!a.contentHash);
    if (h) return h;
    const k = KIND_RANK.indexOf(kindOfFileName(a.name)) - KIND_RANK.indexOf(kindOfFileName(b.name));
    if (k) return k;
    return cmpStr(a.name, b.name) || cmpStr(a.id, b.id);
  })[0];
}

function extOf(name: string): string {
  const i = name.lastIndexOf(".");
  return i > 0 ? name.slice(i + 1).toLowerCase() : "";
}

/**
 * 一个检查员在一期里的核对：这个项目里他复查过的（确认 · 改归属 · 不对 · 加这一卡 · 不要；跳过的不算），
 * 复查的时刻在这一期里，或者写回的时刻在这一期里。只看落在这一期里的那几次：以后的盘点再核一次，以前那一期不变。
 * 同一版这一期里核了几次（几次盘点）算最后那次；这一期里写回过就写上「写回了什么」。按作品 key 排（ASCII）。
 * 「系统说交了没找到」那几格的结论不进来（没有文件可对）。
 */
export function liveEntries(rm: ReadModel, projectId: Id, memberId: Id, period: Pick<CheckPeriodRef, "start" | "end">): LiveCheckEntry[] {
  const facts = projectFacts(rm, projectId);
  if (!facts) return [];
  const ctx = nameContext(facts);
  const audits = new Map(rm.where("audits", { projectId }).map((a) => [a.id, a]));
  const writtenAt = (it: AuditItemRow): IsoDateTime | null => {
    const a = audits.get(it.auditId);
    return it.written && a?.written ? a.written.at : null;
  };
  const groups = new Map<string, AuditItemRow[]>();
  for (const it of rm.where("auditItems", { projectId })) {
    if (it.origin === "cell" || !it.review || it.review.byMemberId !== memberId || !COUNTED.has(it.review.verdict) || !audits.has(it.auditId)) continue;
    if (!inPeriod(period, it.review.at) && !inPeriod(period, writtenAt(it))) continue;
    const key = workKey(it.name, ctx);
    const list = groups.get(key);
    if (list) list.push(it);
    else groups.set(key, [it]);
  }
  const out: LiveCheckEntry[] = [];
  for (const [key, items] of Array.from(groups.entries())) {
    // 这一期里最后那次复查（时刻 → 盘点 id，都只比 ASCII）
    let last = items[0];
    for (const it of items) {
      const d = Date.parse(it.review!.at) - Date.parse(last.review!.at);
      if (d > 0 || (d === 0 && cmpStr(it.auditId, last.auditId) > 0)) last = it;
    }
    const same = items.filter((i) => i.auditId === last.auditId && i.review!.at === last.review!.at);
    const rep = representative(same);
    const review = rep.review!;
    const conclusion = conclusionOf(review);
    if (!conclusion) continue;
    // 这一期里写回过的那一次（可能是更早那次盘点的）
    const w = items
      .filter((i) => inPeriod(period, writtenAt(i)))
      .sort((a, b) => Date.parse(writtenAt(b)!) - Date.parse(writtenAt(a)!) || cmpStr(b.id, a.id))[0];
    out.push({
      key,
      name: rep.name,
      path: rep.path,
      size: rep.size,
      mtime: rep.mtime,
      contentHash: rep.contentHash ?? null,
      formats: Array.from(new Set(same.map((i) => extOf(i.name)).filter(Boolean))).sort(cmpStr),
      ...conclusion,
      note: review.text,
      at: review.at,
      written: w ? { action: w.written!.action, at: writtenAt(w)! } : null,
      itemIds: Array.from(new Set([...same.map((i) => i.id), ...(w ? items.filter((i) => i.auditId === w.auditId && i.written).map((i) => i.id) : [])])).sort(cmpStr),
      auditId: rep.auditId,
    });
  }
  return out.sort((a, b) => cmpStr(a.key, b.key));
}

/** 核对文件里的一条（去掉这台设备才有的东西）。 */
export function exportEntry(e: CheckEntry): CheckEntry {
  return {
    key: e.key,
    name: e.name,
    path: e.path,
    size: e.size,
    mtime: e.mtime,
    contentHash: e.contentHash,
    formats: e.formats,
    verdict: e.verdict,
    reason: e.reason,
    place: e.place,
    note: e.note,
    at: e.at,
    written: e.written,
  };
}

// ---------------------------------------------------------------------------
// 核对码 · 校验码
// ---------------------------------------------------------------------------

/** Crockford Base32（不用 I L O U）。 */
export const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const CHECK_CODE_RE = /^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$/;

/** 字节的前 bits 位 → Crockford Base32（大端，5 位一个字）。 */
export function crockford(bytes: Uint8Array, bits: number): string {
  let out = "";
  let acc = 0;
  let n = 0;
  let used = 0;
  for (let i = 0; i < bytes.length && used < bits; i++) {
    acc = (acc << 8) | bytes[i];
    n += 8;
    while (n >= 5 && used < bits) {
      out += CROCKFORD[(acc >> (n - 5)) & 31];
      n -= 5;
      used += 5;
      acc &= (1 << n) - 1;
    }
  }
  return out;
}

function hexBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** 核对码用到的一行：作品 key | 内容指纹 | 结论。 */
export function checkCodeLine(e: Pick<CheckEntry, "key" | "contentHash" | "verdict" | "reason" | "place">): string {
  return `${e.key}|${e.contentHash ?? ""}|${conclusionKey(e)}`;
}

/** 核对码：周期编号 + 排好序的每一行，SHA-256 的前 80 位，`XXXX-XXXX-XXXX-XXXX`。 */
export function checkCodeOf(periodId: string, entries: Pick<CheckEntry, "key" | "contentHash" | "verdict" | "reason" | "place">[]): string {
  const lines = entries.map(checkCodeLine).sort(cmpStr);
  const text = [periodId, ...lines].join("\n");
  const code = crockford(hexBytes(sha256HexSync(text)), 80);
  return code.match(/.{4}/g)!.join("-");
}

/** 按键名排好序的 JSON（键名只比 ASCII）：同一份数据怎么换行、键怎么排，写出来都一样。 */
export function stableStringify(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v === undefined ? null : v);
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(",")}]`;
  const keys = Object.keys(v as Record<string, unknown>)
    .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
    .sort(cmpStr);
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify((v as Record<string, unknown>)[k])}`).join(",")}}`;
}

export function checksumOf(file: Omit<CheckFile, "checksum"> | Record<string, unknown>): string {
  const rest = { ...(file as Record<string, unknown>) };
  delete rest.checksum;
  return sha256HexSync(stableStringify(rest));
}

// ---------------------------------------------------------------------------
// 生成 · 读取
// ---------------------------------------------------------------------------

export interface BuildCheckInput {
  project: { id: Id; code: string; name: string };
  period: CheckPeriodRef;
  inspector: { memberId: Id; nickname: string };
  generatedAt: IsoDateTime;
  timeZone: string;
  entries: CheckEntry[];
}

export function buildCheckFile(input: BuildCheckInput): CheckFile {
  const entries = input.entries.map(exportEntry).sort((a, b) => cmpStr(a.key, b.key));
  const period: CheckPeriodRef = { id: input.period.id, kind: input.period.kind, start: input.period.start, end: input.period.end };
  const body: Omit<CheckFile, "checksum"> = {
    format: CHECK_FORMAT,
    formatVersion: CHECK_FORMAT_VERSION,
    project: { id: input.project.id, code: input.project.code, name: input.project.name },
    period,
    inspector: { memberId: input.inspector.memberId, nickname: input.inspector.nickname },
    generatedAt: input.generatedAt,
    timeZone: input.timeZone || "UTC",
    checkCode: checkCodeOf(period.id, entries),
    entries,
  };
  return { ...body, checksum: checksumOf(body) };
}

/** 写成文字（两格缩进，人也能看）。 */
export function checkFileText(file: CheckFile): string {
  return `${JSON.stringify(file, null, 2)}\n`;
}

/** 读不了的原因：不是 JSON · 不是核对文件 · 更新的版本 · 样子不对 · 不完整或被改过。 */
export type CheckReadReason = "not_check_file" | "newer" | "bad_shape" | "tampered";

export type CheckReadResult = { ok: true; file: CheckFile } | { ok: false; reason: CheckReadReason };

const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const isIso = (x: unknown): x is string => typeof x === "string" && x.length <= 40 && !Number.isNaN(Date.parse(x));
const strOrNull = (x: unknown, max: number): x is string | null => x === null || (typeof x === "string" && x.length <= max);

function validPlace(p: unknown): p is CheckPlace {
  if (!isRecord(p)) return false;
  const intOrNull = (x: unknown) => x === null || (typeof x === "number" && Number.isInteger(x) && x >= 0 && x < 100000);
  return strOrNull(p.stageKey, 60) && intOrNull(p.cut) && typeof p.cutSuffix === "string" && p.cutSuffix.length <= 4 && strOrNull(p.layer, 10) && intOrNull(p.version);
}

function validEntry(e: unknown): e is CheckEntry {
  if (!isRecord(e)) return false;
  if (typeof e.key !== "string" || !e.key || e.key.length > 300) return false;
  if (typeof e.name !== "string" || !e.name || e.name.length > 255) return false;
  if (!strOrNull(e.path, 1000) || !strOrNull(e.note, 2000)) return false;
  if (!(e.size === null || (typeof e.size === "number" && Number.isInteger(e.size) && e.size >= 0))) return false;
  if (!(e.mtime === null || isIso(e.mtime))) return false;
  if (!(e.contentHash === null || isContentHash(e.contentHash))) return false;
  if (!Array.isArray(e.formats) || e.formats.length > 20 || !e.formats.every((x) => typeof x === "string" && x.length <= 10)) return false;
  if (!(CHECK_VERDICT as readonly unknown[]).includes(e.verdict)) return false;
  if (!(e.reason === null || (CHECK_REASON as readonly unknown[]).includes(e.reason))) return false;
  if (e.verdict === "wrong" && e.reason === null) return false;
  if (!(e.place === null || validPlace(e.place))) return false;
  if (e.verdict === "moved" && e.place === null) return false;
  if (!isIso(e.at)) return false;
  if (e.written !== null) {
    if (!isRecord(e.written) || !["verify", "backfill", "redo", "add_cut"].includes(e.written.action as string) || !isIso(e.written.at)) return false;
  }
  return true;
}

/**
 * 读一份核对文件（文字或已经 parse 好的对象）。先看是不是核对文件、版本，再对校验码（改过一个字 · 少了一截 → tampered），
 * 再看每一条的样子，最后照条目重算一遍核对码（对不上也算被改过）。
 */
export function readCheckFile(input: unknown): CheckReadResult {
  let raw: unknown = input;
  if (typeof input === "string") {
    try {
      raw = JSON.parse(input);
    } catch {
      // 少了一截的核对文件：看得出是核对文件，就说「不完整或被改过」
      return { ok: false, reason: input.includes(`"${CHECK_FORMAT}"`) ? "tampered" : "not_check_file" };
    }
  }
  if (!isRecord(raw) || raw.format !== CHECK_FORMAT) return { ok: false, reason: "not_check_file" };
  if (typeof raw.formatVersion === "number" && raw.formatVersion > CHECK_FORMAT_VERSION) return { ok: false, reason: "newer" };
  if (raw.formatVersion !== CHECK_FORMAT_VERSION) return { ok: false, reason: "bad_shape" };
  if (typeof raw.checksum !== "string" || raw.checksum !== checksumOf(raw)) return { ok: false, reason: "tampered" };
  const project = raw.project;
  const period = raw.period;
  const inspector = raw.inspector;
  if (!isRecord(project) || typeof project.id !== "string" || typeof project.code !== "string" || typeof project.name !== "string") return { ok: false, reason: "bad_shape" };
  if (!isRecord(period) || typeof period.id !== "string" || !period.id || period.id.length > 40 || !(CHECK_PERIOD_KIND as readonly unknown[]).includes(period.kind) || !isIso(period.start) || !isIso(period.end)) return { ok: false, reason: "bad_shape" };
  if (!isRecord(inspector) || typeof inspector.memberId !== "string" || !inspector.memberId || typeof inspector.nickname !== "string") return { ok: false, reason: "bad_shape" };
  if (!isIso(raw.generatedAt) || typeof raw.timeZone !== "string" || raw.timeZone.length > 64) return { ok: false, reason: "bad_shape" };
  if (typeof raw.checkCode !== "string" || !CHECK_CODE_RE.test(raw.checkCode)) return { ok: false, reason: "bad_shape" };
  if (!Array.isArray(raw.entries) || raw.entries.length > MAX_CHECK_ENTRIES || !raw.entries.every(validEntry)) return { ok: false, reason: "bad_shape" };
  if (new Set(raw.entries.map((e) => (e as CheckEntry).key)).size !== raw.entries.length) return { ok: false, reason: "bad_shape" };
  if (checkCodeOf(period.id as string, raw.entries as CheckEntry[]) !== raw.checkCode) return { ok: false, reason: "tampered" };
  return { ok: true, file: raw as unknown as CheckFile };
}

/** 文件名：`<前缀>_<项目代号>_<周期>_<检查员>.<json|md>`（前缀按界面语言：核对 / check）；名字里不能放的字换成 _。 */
export function checkFileName(prefix: string, file: Pick<CheckFile, "project" | "period" | "inspector">, ext: "json" | "md"): string {
  const safe = (s: string) => s.replace(/[\\/:*?"<>|\s]+/g, "_").replace(/^_+|_+$/g, "") || "_";
  return `${safe(prefix)}_${safe(file.project.code)}_${safe(file.period.id)}_${safe(file.inspector.nickname)}.${ext}`;
}

/** 一份核对文件里的数字：核了几版（对 · 不对 · 改归属）· 只核了名字 · 写回。 */
export interface CheckCounts {
  total: number;
  ok: number;
  wrong: number;
  moved: number;
  nameOnly: number;
  written: number;
}

export function checkCounts(entries: CheckEntry[]): CheckCounts {
  const c: CheckCounts = { total: entries.length, ok: 0, wrong: 0, moved: 0, nameOnly: 0, written: 0 };
  for (const e of entries) {
    c[e.verdict] += 1;
    if (!e.contentHash) c.nameOnly += 1;
    if (e.written) c.written += 1;
  }
  return c;
}

/**
 * 导入时的提示（仍然能导入，主检查员看着办）：
 *   核对时间晚于现在（导入时的时间）· 早于周期开始一天以上 → 这台电脑的时间可能不准。
 */
export function clockWarnings(file: Pick<CheckFile, "entries" | "period" | "generatedAt">, now: IsoDateTime): { late: number; early: number } {
  const n = Date.parse(now);
  const start = Date.parse(file.period.start) - 24 * 3600_000;
  let late = Date.parse(file.generatedAt) > n ? 1 : 0;
  let early = 0;
  for (const e of file.entries) {
    const t = Date.parse(e.at);
    if (t > n) late += 1;
    if (t < start) early += 1;
  }
  return { late, early };
}
