/**
 * 核对文件（SPEC §20.4，arps-check v1）：作品 key · 结论 · 核对码（Crockford Base32 前 80 位）· 校验码 · 读取 · 文件名 · 简报（含路径检查）。纯函数。
 */
import { describe, expect, it } from "vitest";
import { atWorldClock } from "@/domain/clock";
import {
  CHECK_CODE_RE,
  CROCKFORD,
  buildCheckFile,
  checkCodeOf,
  checkCounts,
  checkFileName,
  checkFileText,
  checksumOf,
  clockWarnings,
  conclusionKey,
  conclusionOf,
  crockford,
  readCheckFile,
  sameConclusion,
  stableStringify,
  workKey,
  type CheckFile,
} from "@/domain/check/file";
import { checkBrief, keyParts, pathCheck, type BriefFacts, type CheckBriefWords } from "@/domain/check/brief";
import type { AuditReview, CheckEntry, CheckPeriodRef } from "@/domain/model";

const at = (date: string, hhmm = "10:00") => atWorldClock(date, hhmm);
const H = (c: string) => `100:${c.repeat(64)}`;
const CTX = { projectCode: "ANDLC", stageCodes: ["LO", "H", "ANI", "BG"], layers: ["A", "B"] };
const W45: CheckPeriodRef = { id: "2026-W45", kind: "week", start: at("2026-11-02", "00:00"), end: at("2026-11-09", "00:00") };

function entry(key: string, over: Partial<CheckEntry> = {}): CheckEntry {
  return { key, name: `${key}.clip`, path: null, size: 100, mtime: at("2026-11-01"), contentHash: H("a"), formats: ["clip"], verdict: "ok", reason: null, place: null, note: null, at: at("2026-11-04"), written: null, ...over };
}

function file(entries: CheckEntry[], over: Partial<Parameters<typeof buildCheckFile>[0]> = {}): CheckFile {
  return buildCheckFile({
    project: { id: "prj_1", code: "ANDLC", name: "测试项目" },
    period: W45,
    inspector: { memberId: "mem_a", nickname: "甲" },
    generatedAt: at("2026-11-04", "18:00"),
    timeZone: "Asia/Shanghai",
    entries,
    ...over,
  });
}

describe("作品 key · 结论", () => {
  it("作品 key 照命名规范读出来（补零、大小写、备注、扩展名都不算）；读不出来 / 别的项目的 = 文件名", () => {
    expect(workKey("ANDLC_EP01_SC001_CUT005_A_ANI_v04.clip", CTX)).toBe("ANDLC_EP01_SC001_CUT005_A_ANI_v04");
    expect(workKey("ANDLC_EP01_SC001_CUT005_A_ANI_v04.rar", CTX)).toBe("ANDLC_EP01_SC001_CUT005_A_ANI_v04");
    expect(workKey("andlc_ep01_sc001_cut5_a_ani_v4.png", CTX)).toBe("ANDLC_EP01_SC001_CUT005_A_ANI_v04");
    expect(workKey("ANDLC_EP01_SC001_CUT014_A_ANI_v02第一次修改后.clip", CTX)).toBe("ANDLC_EP01_SC001_CUT014_A_ANI_v02");
    expect(workKey("ANDLC_EP01_STB_v03.pdf", { ...CTX, stageCodes: [...CTX.stageCodes, "STB"] })).toBe("ANDLC_EP01_STB_v03");
    expect(workKey("IMG_0001.png", CTX)).toBe("IMG_0001.png");
    expect(workKey("DMDS_EP01_SC001_CUT002_A_ANI_v01.png", CTX)).toBe("DMDS_EP01_SC001_CUT002_A_ANI_v01.png");
  });

  it("复查的结论 → 核对的结论：确认 = 对 · 改归属 = 改归属（到哪）· 加这一卡 = 对 · 不对（原因）· 不要 = 不对（drop）· 跳过不算", () => {
    const r = (x: Partial<AuditReview>): AuditReview => ({ verdict: "ok", reason: null, text: null, link: null, place: null, redo: false, byMemberId: "m", at: at("2026-11-04"), ...x });
    expect(conclusionOf(r({}))).toEqual({ verdict: "ok", reason: null, place: null });
    expect(conclusionOf(r({ place: { cutId: "c", cutNumber: 4, cutSuffix: "", stageKey: "inbetween", layer: "B", version: 2 } }))).toEqual({ verdict: "moved", reason: null, place: { stageKey: "inbetween", cut: 4, cutSuffix: "", layer: "B", version: 2 } });
    expect(conclusionOf(r({ verdict: "add_cut" }))?.verdict).toBe("ok");
    expect(conclusionOf(r({ verdict: "wrong", reason: "not_stage" }))).toEqual({ verdict: "wrong", reason: "not_stage", place: null });
    expect(conclusionOf(r({ verdict: "drop" }))).toEqual({ verdict: "wrong", reason: "drop", place: null });
    expect(conclusionOf(r({ verdict: "skip" }))).toBeNull();
    expect(conclusionOf(null)).toBeNull();
  });

  it("结论写成 ASCII，一样不一样只看它（写的那一句不算）", () => {
    expect(conclusionKey({ verdict: "ok", reason: null, place: null })).toBe("ok");
    expect(conclusionKey({ verdict: "wrong", reason: "old", place: null })).toBe("wrong:old");
    expect(conclusionKey({ verdict: "moved", reason: null, place: { stageKey: "key", cut: 5, cutSuffix: "a", layer: null, version: 3 } })).toBe("moved:key:5a::3");
    expect(sameConclusion(entry("K", { note: "一句" }), entry("K", { note: "另一句" }))).toBe(true);
    expect(sameConclusion(entry("K"), entry("K", { verdict: "wrong", reason: "old" }))).toBe(false);
  });
});

describe("核对码", () => {
  const list = [entry("ANDLC_EP01_SC001_CUT001_LO_v01"), entry("ANDLC_EP01_SC001_CUT002_LO_v01", { contentHash: H("b") }), entry("IMG_0001.png", { contentHash: null, verdict: "wrong", reason: "drop" })];

  it("XXXX-XXXX-XXXX-XXXX：16 个 Crockford Base32 字（没有 I L O U）", () => {
    const code = checkCodeOf("2026-W45", list);
    expect(code).toMatch(CHECK_CODE_RE);
    expect(code).not.toMatch(/[ILOU]/);
    expect(CROCKFORD).toHaveLength(32);
    expect(crockford(new Uint8Array([0xff, 0xff]), 10)).toBe("ZZ");
    expect(crockford(new Uint8Array(10), 80)).toBe("0".repeat(16));
    expect(crockford(new Uint8Array([0b00001000, 0b01000000]), 10)).toBe("11");
  });

  it("同一期文件和结论一样就一样：换检查员、换核对时间、换写回、换顺序都不变", () => {
    const code = checkCodeOf("2026-W45", list);
    const other = list.map((e) => ({ ...e, at: at("2026-11-06"), written: { action: "verify" as const, at: at("2026-11-06") }, note: "别的话" })).reverse();
    expect(checkCodeOf("2026-W45", other)).toBe(code);
    expect(file(list).checkCode).toBe(file(other, { inspector: { memberId: "mem_b", nickname: "乙" }, generatedAt: at("2026-11-07") }).checkCode);
  });

  it("改一条结论就不同；换一个文件（内容指纹）就不同；换周期就不同", () => {
    const code = checkCodeOf("2026-W45", list);
    expect(checkCodeOf("2026-W45", [{ ...list[0], verdict: "wrong", reason: "old" }, list[1], list[2]])).not.toBe(code);
    expect(checkCodeOf("2026-W45", [{ ...list[0], contentHash: H("c") }, list[1], list[2]])).not.toBe(code);
    expect(checkCodeOf("2026-W46", list)).not.toBe(code);
    expect(checkCodeOf("2026-W45", list.slice(0, 2))).not.toBe(code);
  });
});

describe("生成 · 校验码 · 读取", () => {
  it("生成：头（项目 · 周期 · 检查员 · 生成时间 · 时区 · 核对码 · 校验码）+ 条目（按 key 排）；文字读回来一模一样", () => {
    const f = file([entry("ANDLC_EP01_SC001_CUT002_LO_v01"), entry("ANDLC_EP01_SC001_CUT001_LO_v01")]);
    expect(f).toMatchObject({ format: "arps-check", formatVersion: 1, project: { code: "ANDLC" }, period: { id: "2026-W45" }, inspector: { nickname: "甲" }, timeZone: "Asia/Shanghai" });
    expect(f.entries.map((e) => e.key)).toEqual(["ANDLC_EP01_SC001_CUT001_LO_v01", "ANDLC_EP01_SC001_CUT002_LO_v01"]);
    expect(f.checksum).toMatch(/^[0-9a-f]{64}$/);
    const r = readCheckFile(checkFileText(f));
    expect(r.ok && r.file).toEqual(f);
    // 换个排版（键的顺序、缩进）也认
    const { entries, checksum, ...head } = f;
    const shuffled = JSON.stringify({ entries, checksum, ...head });
    expect(readCheckFile(shuffled).ok).toBe(true);
  });

  it("按键名排好序的 JSON：键怎么排写出来都一样；undefined 的键不写", () => {
    expect(stableStringify({ b: 1, a: [{ d: null, c: "x" }], e: undefined })).toBe('{"a":[{"c":"x","d":null}],"b":1}');
    expect(checksumOf({ a: 1, checksum: "x" })).toBe(checksumOf({ a: 1 }));
  });

  it("改一个字 → 不完整或被改过；少了一截 → 也是；不是核对文件 · 更新的版本 · 缺东西 各自说", () => {
    const f = file([entry("ANDLC_EP01_SC001_CUT001_LO_v01")]);
    const text = checkFileText(f);
    expect(readCheckFile(text.replace('"verdict": "ok"', '"verdict": "wrong"'))).toEqual({ ok: false, reason: "tampered" });
    expect(readCheckFile(text.replace("甲", "丙"))).toEqual({ ok: false, reason: "tampered" });
    expect(readCheckFile(text.slice(0, text.length - 40))).toEqual({ ok: false, reason: "tampered" });
    expect(readCheckFile("{}")).toEqual({ ok: false, reason: "not_check_file" });
    expect(readCheckFile("这不是 JSON")).toEqual({ ok: false, reason: "not_check_file" });
    expect(readCheckFile({ ...f, formatVersion: 2 })).toEqual({ ok: false, reason: "newer" });
    // 校验码重算过、但样子不对（例如没写原因的「不对」）
    const bad = { ...f, entries: [{ ...f.entries[0], verdict: "wrong", reason: null }] } as Record<string, unknown>;
    bad.checksum = checksumOf(bad);
    expect(readCheckFile(bad)).toEqual({ ok: false, reason: "bad_shape" });
    // 校验码重算过、核对码对不上：也算被改过
    const recoded = { ...f, entries: [{ ...f.entries[0], contentHash: H("d") }] } as Record<string, unknown>;
    recoded.checksum = checksumOf(recoded);
    expect(readCheckFile(recoded)).toEqual({ ok: false, reason: "tampered" });
  });

  it("文件名：<前缀>_<代号>_<周期>_<检查员>.json / .md；名字里不能放的字换成 _", () => {
    const f = file([]);
    expect(checkFileName("核对", f, "json")).toBe("核对_ANDLC_2026-W45_甲.json");
    expect(checkFileName("check", { ...f, inspector: { memberId: "m", nickname: 'a/b:c d' } }, "md")).toBe("check_ANDLC_2026-W45_a_b_c_d.md");
  });

  it("数字 · 时间不准的提示", () => {
    const list = [entry("A1"), entry("A2", { verdict: "wrong", reason: "old", contentHash: null }), entry("A3", { verdict: "moved", place: { stageKey: "key", cut: 1, cutSuffix: "", layer: null, version: 1 }, written: { action: "backfill", at: at("2026-11-05") } })];
    expect(checkCounts(list)).toEqual({ total: 3, ok: 1, wrong: 1, moved: 1, nameOnly: 1, written: 1 });
    const f = file([entry("A1", { at: at("2026-10-30") }), entry("A2", { at: at("2026-11-20") })]);
    expect(clockWarnings(f, at("2026-11-10"))).toEqual({ late: 1, early: 1 });
    expect(clockWarnings(file([entry("A1")]), at("2026-11-10"))).toEqual({ late: 0, early: 0 });
  });
});

const WORDS: CheckBriefWords = {
  colon: "：",
  parenOpen: "（",
  parenClose: "）",
  partSep: "；",
  title: "核对简报 · {code} · {period}",
  project: "项目",
  period: "周期",
  periodRange: "{from} 到 {to}",
  inspector: "检查员",
  generated: "生成时间",
  checkCode: "核对码",
  dataFile: "数据文件",
  numbersTitle: "数字",
  numbers: "核了 {n} 版：对 {ok} · 不对 {wrong} · 改归属 {moved}；只核了名字 {nameOnly}；写回 {written}",
  pathTitle: "路径检查",
  pathFolder: "文件夹",
  pathResult: "结果",
  pathOk: "齐了",
  pathMissing: "缺 {cuts}",
  pathMisnamed: "名字不对 {n} 个：{names}",
  pathNone: "没有按卡放的文件。",
  wrongTitle: "不对的",
  wrongName: "文件名",
  wrongReason: "原因",
  wrongNote: "一句话",
  wrongNone: "没有。",
  reasons: { not_cut: "不是这一卡", not_stage: "不是这个环节", old: "是旧的", unfinished: "没做完", other: "其他", drop: "不要" },
  notes: ["内容指纹 = 大小 + 头尾各 1 MB 的 SHA-256。", "导入只读 .json。"],
};

const FACTS: BriefFacts = {
  cuts: [1, 2, 3].map((n) => ({ episode: "EP01", scene: "SC001", number: n, suffix: null, disabled: false })),
  stages: [
    { templateKey: "layout", code: "LO", fileCode: "LO", folder: "LO", grain: "cut" },
    { templateKey: "inbetween", code: "ANI", fileCode: "ANI", folder: "ANI", grain: "layer" },
  ],
};

describe("简报（.md）· 路径检查", () => {
  it("拆规范 key：按卡的才拆", () => {
    expect(keyParts("ANDLC_EP01_SC001_CUT005_A_ANI_v04")).toEqual({ episode: "EP01", scene: "SC001", cut: "CUT005", code: "ANI" });
    expect(keyParts("ANDLC_EP01_SC001_CUT005a_LO_v01")).toEqual({ episode: "EP01", scene: "SC001", cut: "CUT005a", code: "LO" });
    expect(keyParts("ANDLC_EP01_STB_v03")).toBeNull();
    expect(keyParts("IMG_0001.png")).toBeNull();
  });

  it("按文件夹 /EPxx/<流程>/SCxxx/：齐了 · 缺哪几卡 · 名字不对的几个（名字不规范 · 放在别的卡的文件夹里）", () => {
    const rows = pathCheck(
      [
        entry("ANDLC_EP01_SC001_CUT001_LO_v01", { path: "EP01/LO/SC001/CUT001/ANDLC_EP01_SC001_CUT001_LO_v01.clip" }),
        entry("ANDLC_EP01_SC001_CUT002_LO_v01", { name: "ANDLC_EP01_SC001_CUT002_LO_v01.clip" }),
        entry("ANDLC_EP01_SC001_CUT003_LO_v01", { name: "ANDLC_EP01_SC001_CUT003_LO_v01.clip" }),
        entry("ANDLC_EP01_SC001_CUT001_A_ANI_v01", { name: "andlc_ep01_sc001_cut1_a_ani_v01.png" }),
        entry("ANDLC_EP01_SC001_CUT002_A_ANI_v01", { path: "EP01/ANI/SC001/CUT003/ANDLC_EP01_SC001_CUT002_A_ANI_v01.clip" }),
        entry("IMG_0001.png", { name: "IMG_0001.png" }),
      ],
      FACTS
    );
    expect(rows).toEqual([
      { folder: "/EP01/ANI/SC001/", ok: false, missing: ["CUT003"], misnamed: ["ANDLC_EP01_SC001_CUT002_A_ANI_v01.clip", "andlc_ep01_sc001_cut1_a_ani_v01.png"] },
      { folder: "/EP01/LO/SC001/", ok: true, missing: [], misnamed: [] },
    ]);
  });

  it("简报：头 · 数字 · 路径检查 · 不对的逐条 · 说明；标点和字都从词典来", () => {
    const f = file([
      entry("ANDLC_EP01_SC001_CUT001_LO_v01"),
      entry("ANDLC_EP01_SC001_CUT002_LO_v01", { verdict: "wrong", reason: "not_stage", note: "是原画 | 不是 LO" }),
    ]);
    const md = checkBrief(f, "核对_ANDLC_2026-W45_甲.json", FACTS, WORDS);
    expect(md).toContain("# 核对简报 · ANDLC · 2026-W45");
    expect(md).toContain("- 周期：2026-W45（2026-11-02 到 2026-11-08）");
    expect(md).toContain("- 生成时间：2026-11-04 18:00（Asia/Shanghai）");
    expect(md).toContain(`- 核对码：\`${f.checkCode}\``);
    expect(md).toContain("- 数据文件：核对_ANDLC_2026-W45_甲.json");
    expect(md).toContain("核了 2 版：对 1 · 不对 1 · 改归属 0；只核了名字 0；写回 0");
    expect(md).toContain("| `/EP01/LO/SC001/` | 缺 CUT003 |");
    expect(md).toContain("| ANDLC_EP01_SC001_CUT002_LO_v01.clip | 不是这个环节 | 是原画 \\| 不是 LO |");
    expect(md).toContain("> 导入只读 .json。");
    const empty = checkBrief(file([]), "x.json", FACTS, WORDS);
    expect(empty).toContain("没有按卡放的文件。");
    expect(empty).toContain("## 不对的\n\n没有。");
  });
});
