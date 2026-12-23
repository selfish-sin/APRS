/**
 * QQ 机器人适配器（SPEC §19.7）。只调服务器里的查询（src/domain/queries）和深链，不碰业务规则、不改制作组数据。
 *
 *   收：GROUP_AT_MESSAGE_CREATE（群里 @ 机器人）· C2C_MESSAGE_CREATE（单聊）。不开全量模式，不存消息原文。
 *   指令：我的 · 待审 · 进度 · 绑定 · 帮助（也认 mine · review · progress · bind · help；用英文问就用英文回）。
 *         没绑定的人发什么都只回绑定链接。
 *   回：被动回复（带收到的那条的 msg_id + msg_seq），文字 + 深链；QQ_MESSAGE_MODE=markdown 时用 Markdown（链接当按钮），
 *       Markdown 发失败就退回文字。主动推送（每日摘要 · 快超时）是开关，默认关（QQ_PUSH=1 + 群在管理页上开了推送才发）。
 *   身份：群里的 member_openid 只在这个群里有效（和单聊的 user_openid 不是同一个），所以存成
 *         「g:<群>:<member_openid>」或「u:<user_openid>」，只放在 bindings 表里；日志里不记。
 *
 * 传输（BotTransport）：现在实现的是回调（webhook，/bot/qq）；WebSocket 长连接留了接口没实现（要不要、能不能用，P0′ 待核实）。
 * 签名的出处见 ./signature.ts，发消息的出处见 ./api.ts。
 */
import { randomBytes } from "node:crypto";
import { isReviewer } from "@/domain/commands/core";
import type { Id, WorldState } from "@/domain/model";
import { deliveryQueue, inboxOf, memberById, projectById, questFor, reviewQueue, stageRouteOf } from "@/domain/queries";
import { phraseText, type Lang } from "@/domain/text";
import { fmtCountdown } from "@/i18n/format";
import type { BotRoute, RawRequest, RawResponse } from "../../app";
import { bindingOf, signLink, type LinkPayload } from "../../auth";
import type { QqConfig } from "../../config";
import type { Db } from "../../db";
import type { GuildStore } from "../../guilds";
import type { QqApi, QqMessage, QqTarget } from "./api";
import { HEADER_SIG, HEADER_TS, dispatchAck, keysFromSecret, validationReply, verifyRequest, type QqKeys } from "./signature";

export type Command = "mine" | "review" | "progress" | "bind" | "help";

const WORDS: Record<Command, string[]> = {
  mine: ["我的", "mine", "me"],
  review: ["待审", "review"],
  progress: ["进度", "progress"],
  bind: ["绑定", "bind"],
  help: ["帮助", "help", "?", "？"],
};

/** 消息 → 指令 + 用哪种语言回。@ 机器人的那一段、开头的「/」去掉；认不出的当「帮助」。 */
export function parseCommand(content: string): { command: Command; lang: Lang } {
  const text = content.replace(/<@!?[^>]*>/g, " ").trim().replace(/^\/+/, "").trim();
  const word = (text.split(/\s+/)[0] ?? "").toLowerCase();
  for (const [command, words] of Object.entries(WORDS) as [Command, string[]][]) {
    if (words.includes(word)) return { command, lang: /^[a-z?]/.test(word) ? "en" : "zh" };
  }
  return { command: "help", lang: /^[a-z]/.test(word) ? "en" : "zh" };
}

const T = {
  unbound: { zh: "先绑定身份：点这个链接，用管理员给的邀请码加入（10 分钟内有效）。", en: "Link your account first: open this link and join with the invite code from your admin (valid for 10 minutes)." },
  bindLink: { zh: "点这个链接打开手机版（10 分钟内有效）；还没加入的会先让你输邀请码。", en: "Open the mobile version with this link (valid for 10 minutes). If you haven't joined yet, you'll enter an invite code first." },
  mine: { zh: "{name}：手上 {n} 张 · 等你处理 {m} 件", en: "{name}: {n} in hand · {m} need your attention" },
  mineNone: { zh: "{name}：手上没有任务单 · 等你处理 {m} 件", en: "{name}: nothing in hand · {m} need your attention" },
  waitingReview: { zh: "等审", en: "waiting for review" },
  reviewOnly: { zh: "只有审核员和管理员能看待审。", en: "Only reviewers and admins can see the review queue." },
  review: { zh: "等你审的 {n} 张", en: "{n} waiting for your review" },
  reviewNone: { zh: "没有等你审的。", en: "Nothing waiting for your review." },
  progress: { zh: "「{project}」走到第 {no}/{total} 个环节：{stage}（通过 {passed}/{all} 张）· 已结束 {done}/{total} 个环节", en: "“{project}” is at stage {no}/{total}: {stage} ({passed}/{all} passed) · {done}/{total} stages finished" },
  progressDone: { zh: "「{project}」的环节都走完了。", en: "All stages of “{project}” are finished." },
  noProject: { zh: "这个群还没绑定项目：管理员在电脑版「管理 → QQ 群」里绑一个。", en: "This group isn't linked to a project yet. An admin can link one under Admin → QQ groups on the desktop." },
  noProjectC2c: { zh: "单聊里没有绑定的项目：在项目的群里 @ 我发「进度」。", en: "There's no project in a private chat. @ me with “progress” in the project's group." },
  help: {
    zh: "我能做的：\n我的 · 手上的任务和等你处理的\n待审 · 等你审的（审核员、管理员）\n进度 · 这个群绑定的项目走到哪了\n绑定 · 拿一个链接，打开手机版\n帮助 · 看这一条",
    en: "What I can do:\nmine · your tasks and what needs your attention\nreview · what's waiting for your review (reviewers, admins)\nprogress · where this group's project is\nbind · get a link to the mobile version\nhelp · this message",
  },
  open: { zh: "打开", en: "Open" },
  submit: { zh: "交一版", en: "Hand in" },
  notes: { zh: "看意见", en: "Feedback" },
  project: { zh: "打开项目", en: "Open project" },
  daily: { zh: "每日摘要 · {line}", en: "Daily summary · {line}" },
  nearDue: { zh: "快超时了：{label}（{left}）", en: "Almost due: {label} ({left})" },
} as const;

function fill(t: { zh: string; en: string }, lang: Lang, p: Record<string, string | number> = {}): string {
  return t[lang].replace(/\{(\w+)\}/g, (m, k: string) => (k in p ? String(p[k]) : m));
}

export interface IncomingMessage {
  kind: "group" | "c2c";
  /** 收到的那条消息的 id（被动回复用）。 */
  msgId: string;
  content: string;
  groupOpenid: string | null;
  /** 群里：member_openid；单聊：user_openid。 */
  authorOpenid: string;
}

/** 收消息的方式：回调（webhook）· 以后可能的 WebSocket 长连接。都把事件交给 QqBot.handlePayload。 */
export interface BotTransport {
  readonly kind: "webhook" | "websocket";
}

export interface QqBotOptions {
  config: QqConfig;
  publicOrigin: string;
  sessionSecret: string;
  db: Db;
  guilds: GuildStore;
  api: QqApi;
  now: () => string;
  log: (line: string) => void;
}

const SEEN_MAX = 5000;

export class QqBot {
  readonly keys: QqKeys;
  private seen = new Map<string, number>();
  private seqs = new Map<string, number>();
  /** 正在处理的回复（测试里等它们做完）。 */
  private inflight = new Set<Promise<unknown>>();

  constructor(private o: QqBotOptions) {
    this.keys = keysFromSecret(o.config.appSecret);
  }

  private log(line: string) {
    this.o.log(`[qq] ${line}`);
  }

  // ---------------------------------------------------------------------------
  // 回调（webhook）：验签 → op 13 回签名 / op 0 先回执、再慢慢处理
  // ---------------------------------------------------------------------------

  webhook(): BotRoute & BotTransport {
    const route = (async (req: RawRequest): Promise<RawResponse> => {
      if (req.method !== "POST") return { status: 405, headers: { allow: "POST" } };
      const h = (name: string) => {
        const v = req.headers[name];
        return Array.isArray(v) ? v[0] : v;
      };
      // 先验签（验的是原始请求体），再看内容
      const signed = verifyRequest(this.keys, h(HEADER_TS), h(HEADER_SIG), req.body);
      let payload: { op?: number; id?: string; t?: string; d?: Record<string, unknown> };
      try {
        payload = JSON.parse(req.body.toString("utf8"));
      } catch {
        return signed ? { status: 400, headers: { "content-type": "application/json" }, body: '{"ok":false}' } : unauthorized();
      }
      if (payload.op === 13) {
        // 回调地址验证：带了签名头就要对；没带也回（这一步不改任何数据，回的签名本身证明我们有密钥）
        if ((h(HEADER_SIG) || h(HEADER_TS)) && !signed) return unauthorized();
        const d = payload.d ?? {};
        if (typeof d.plain_token !== "string" || typeof d.event_ts !== "string") return { status: 400, headers: { "content-type": "application/json" }, body: '{"ok":false}' };
        this.log("回调地址验证（op 13）");
        return { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify(validationReply(this.keys, d.plain_token, d.event_ts)) };
      }
      if (!signed) return unauthorized();
      if (payload.op === 0) {
        const job = this.handlePayload(payload).catch((e) => this.log(`处理出错：${e instanceof Error ? e.message : String(e)}`));
        this.inflight.add(job);
        void job.finally(() => this.inflight.delete(job));
      }
      return { status: 200, headers: { "content-type": "application/json" }, body: dispatchAck(true) };
    }) as BotRoute & BotTransport;
    Object.defineProperty(route, "kind", { value: "webhook" });
    return route;
  }

  /** 测试用：等手上的回复都发完。 */
  async idle(): Promise<void> {
    while (this.inflight.size) await Promise.all(Array.from(this.inflight));
  }

  /** 一个事件（和传输方式无关）。同一个事件 id 只处理一次。 */
  async handlePayload(payload: { id?: string; t?: string; d?: Record<string, unknown> }): Promise<void> {
    const d = payload.d ?? {};
    const eventId = String(payload.id ?? d.id ?? "");
    if (eventId) {
      if (this.seen.has(eventId)) return;
      this.seen.set(eventId, Date.now());
      if (this.seen.size > SEEN_MAX) this.seen.delete(this.seen.keys().next().value as string);
    }
    const author = (d.author ?? {}) as Record<string, unknown>;
    let msg: IncomingMessage | null = null;
    if (payload.t === "GROUP_AT_MESSAGE_CREATE" && typeof d.group_openid === "string" && typeof author.member_openid === "string") {
      msg = { kind: "group", msgId: String(d.id ?? ""), content: String(d.content ?? ""), groupOpenid: d.group_openid, authorOpenid: author.member_openid };
    } else if (payload.t === "C2C_MESSAGE_CREATE" && typeof author.user_openid === "string") {
      msg = { kind: "c2c", msgId: String(d.id ?? ""), content: String(d.content ?? ""), groupOpenid: null, authorOpenid: author.user_openid };
    }
    if (!msg) return;
    await this.handleMessage(msg);
  }

  // ---------------------------------------------------------------------------
  // 一条消息 → 一条回复
  // ---------------------------------------------------------------------------

  /** 这个人在 bindings 里的 id（群里的和单聊的不一样）。 */
  static userKey(msg: Pick<IncomingMessage, "kind" | "groupOpenid" | "authorOpenid">): string {
    return msg.kind === "group" ? `g:${msg.groupOpenid}:${msg.authorOpenid}` : `u:${msg.authorOpenid}`;
  }

  /** 群第一次见：记一行（服务器上只有一个制作组时直接归它）。回这个群绑定的制作组和项目。 */
  private touchGroup(groupOpenid: string): { guildId: Id | null; projectId: Id | null } {
    const now = this.o.now();
    const row = this.o.db.get<{ guild_id: string | null; project_id: string | null }>("SELECT guild_id, project_id FROM group_links WHERE group_openid = ?", groupOpenid);
    if (row) {
      this.o.db.run("UPDATE group_links SET last_seen_at = ? WHERE group_openid = ?", now, groupOpenid);
      return { guildId: row.guild_id, projectId: row.project_id };
    }
    const list = this.o.guilds.list();
    const guildId = list.length === 1 ? list[0].id : null;
    this.o.db.run("INSERT INTO group_links (id, group_openid, guild_id, project_id, push, first_seen_at, last_seen_at) VALUES (?, ?, ?, NULL, 0, ?, ?)", `grp_${randomBytes(9).toString("base64url")}`, groupOpenid, guildId, now, now);
    return { guildId, projectId: null };
  }

  private link(userKey: string, to: string): string {
    const p: Omit<LinkPayload, "exp"> = { p: "qq", u: userKey, to };
    return `${this.o.publicOrigin}/t/${signLink(this.o.sessionSecret, p, Date.parse(this.o.now()))}`;
  }

  async handleMessage(msg: IncomingMessage): Promise<boolean> {
    const { command, lang } = parseCommand(msg.content);
    const userKey = QqBot.userKey(msg);
    const group = msg.kind === "group" && msg.groupOpenid ? this.touchGroup(msg.groupOpenid) : { guildId: null, projectId: null };
    const binding = bindingOf(this.o.db, "qq", userKey);
    const state = binding ? this.o.guilds.state(binding.guild_id) : null;
    const me = binding && state ? memberById(state, binding.member_id) : null;
    const where = msg.kind === "group" ? "群里 @" : "单聊";
    const lines: string[] = [];
    const links: { label: string; url: string }[] = [];
    if (!binding || !state || !me || me.archivedAt) {
      lines.push(fill(T.unbound, lang));
      links.push({ label: fill(T.open, lang), url: this.link(userKey, "/#/tasks") });
    } else if (command === "bind") {
      lines.push(fill(T.bindLink, lang));
      links.push({ label: fill(T.open, lang), url: this.link(userKey, "/#/tasks") });
    } else if (command === "mine") {
      this.mine(state, me.id, me.nickname, lang, lines);
      links.push({ label: fill(T.submit, lang), url: this.link(userKey, "/#/submit") }, { label: fill(T.notes, lang), url: this.link(userKey, "/#/notes") });
    } else if (command === "review") {
      if (!isReviewer(me)) lines.push(fill(T.reviewOnly, lang));
      else {
        const queue = [...reviewQueue(state, me.id), ...deliveryQueue(state, me.id)];
        lines.push(queue.length ? fill(T.review, lang, { n: queue.length }) : fill(T.reviewNone, lang));
        for (const item of queue.slice(0, 5)) lines.push(`· ${phraseText(item.view.titleP, lang)}`);
        if (queue.length) links.push({ label: fill(T.open, lang), url: this.link(userKey, "/app/#/review") });
      }
    } else if (command === "progress") {
      const projectId = msg.kind === "group" && group.guildId === binding.guild_id ? group.projectId : null;
      if (!projectId) lines.push(fill(msg.kind === "group" ? T.noProject : T.noProjectC2c, lang));
      else {
        this.progress(state, projectId, lang, lines);
        links.push({ label: fill(T.project, lang), url: this.link(userKey, `/app/#/project/${projectId}`) });
      }
    } else {
      lines.push(fill(T.help, lang));
    }
    const ok = await this.reply(msg, lines.join("\n"), links);
    this.log(`${where}：${command} → ${ok ? "回了" : "没回成"}`);
    return ok;
  }

  private mine(state: WorldState, memberId: Id, name: string, lang: Lang, lines: string[]) {
    const quests = questFor(state, memberId);
    const inHand = quests.filter((q) => q.view.task.status === "claimed" || q.view.task.status === "returned");
    const m = inboxOf(state, memberId).total;
    lines.push(fill(inHand.length ? T.mine : T.mineNone, lang, { name, n: inHand.length, m }));
    for (const q of quests.slice(0, 5)) {
      const left = q.remainingMs === null ? fill(T.waitingReview, lang) : fmtCountdown(q.remainingMs, lang).text;
      const label = phraseText(q.view.titleP, lang);
      lines.push(lang === "en" ? `· ${label} (${left})` : `· ${label}（${left}）`);
    }
  }

  private progress(state: WorldState, projectId: Id, lang: Lang, lines: string[]) {
    const route = stageRouteOf(state, projectId);
    const project = projectById(state, projectId);
    if (!route || !project) {
      lines.push(fill(T.noProject, lang));
      return;
    }
    const done = route.rows.filter((r) => r.status === "done").length;
    const cur = route.current;
    if (!cur) lines.push(fill(T.progressDone, lang, { project: project.name }));
    else lines.push(fill(T.progress, lang, { project: project.name, no: cur.no, total: route.total, stage: cur.stage.name, passed: cur.counts.passed, all: cur.counts.total, done }));
  }

  // ---------------------------------------------------------------------------
  // 发出去：被动回复（msg_id + msg_seq）；Markdown 发不出去就退回文字
  // ---------------------------------------------------------------------------

  private nextSeq(msgId: string): number {
    const n = (this.seqs.get(msgId) ?? 0) + 1;
    this.seqs.set(msgId, n);
    if (this.seqs.size > SEEN_MAX) this.seqs.delete(this.seqs.keys().next().value as string);
    return n;
  }

  private target(msg: Pick<IncomingMessage, "kind" | "groupOpenid" | "authorOpenid">): QqTarget {
    return msg.kind === "group" ? { kind: "group", groupOpenid: msg.groupOpenid! } : { kind: "c2c", userOpenid: msg.authorOpenid };
  }

  async reply(msg: IncomingMessage, text: string, links: { label: string; url: string }[]): Promise<boolean> {
    const target = this.target(msg);
    if (this.o.config.messageMode === "markdown") {
      const md = [text.replace(/\n/g, "\n\n"), links.map((l) => `[${l.label}](${l.url})`).join(" · ")].filter(Boolean).join("\n\n");
      const r = await this.o.api.send(target, { msg_type: 2, markdown: { content: md }, msg_id: msg.msgId, msg_seq: this.nextSeq(msg.msgId) });
      if (r.ok) return true;
      if (r.status === 0 || r.status === 429 || r.status >= 500) return false;
    }
    const plain = [text, ...links.map((l) => `${l.label}：${l.url}`)].join("\n");
    const r = await this.o.api.send(target, { msg_type: 0, content: plain, msg_id: msg.msgId, msg_seq: this.nextSeq(msg.msgId) });
    return r.ok;
  }

  // ---------------------------------------------------------------------------
  // 主动推送（默认关）：每天一次的摘要（开了推送的群）· 快超时（单聊绑定过的人）
  // ---------------------------------------------------------------------------

  /** 定时调（每 10 分钟）。回这次发了几条。 */
  async pushTick(): Promise<number> {
    if (!this.o.config.push) return 0;
    const now = this.o.now();
    // 按北京时间算「今天」，早上 9 点以后发
    const local = new Date(Date.parse(now) + 8 * 3600_000);
    const day = local.toISOString().slice(0, 10);
    let sent = 0;
    if (local.getUTCHours() >= 9) {
      const groups = this.o.db.all<{ id: string; group_openid: string; guild_id: string | null; project_id: string | null }>("SELECT id, group_openid, guild_id, project_id FROM group_links WHERE push = 1 AND guild_id IS NOT NULL AND project_id IS NOT NULL");
      for (const g of groups) {
        const key = `push:daily:${g.id}:${day}`;
        if (this.o.db.get("SELECT value FROM meta WHERE key = ?", key)) continue;
        const state = this.o.guilds.state(g.guild_id!);
        if (!state) continue;
        const lines: string[] = [];
        this.progress(state, g.project_id!, "zh", lines);
        const r = await this.o.api.send({ kind: "group", groupOpenid: g.group_openid }, { msg_type: 0, content: fill(T.daily, "zh", { line: lines.join(" ") }) });
        if (r.ok) {
          this.o.db.run("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)", key, now);
          sent += 1;
        }
      }
    }
    // 快超时（6 小时以内）：只发给单聊里绑定过的人（群里的身份发不了私信）
    const people = this.o.db.all<{ platform_user_id: string; guild_id: string; member_id: string }>("SELECT platform_user_id, guild_id, member_id FROM bindings WHERE platform = 'qq' AND platform_user_id LIKE 'u:%'");
    for (const p of people) {
      const state = this.o.guilds.state(p.guild_id);
      if (!state) continue;
      for (const q of questFor(state, p.member_id)) {
        if (q.remainingMs === null || q.remainingMs <= 0 || q.remainingMs > 6 * 3600_000 || !q.dueAt) continue;
        const key = `push:due:${q.view.task.id}:${q.dueAt}`;
        if (this.o.db.get("SELECT value FROM meta WHERE key = ?", key)) continue;
        const r = await this.o.api.send({ kind: "c2c", userOpenid: p.platform_user_id.slice(2) }, { msg_type: 0, content: fill(T.nearDue, "zh", { label: phraseText(q.view.titleP, "zh"), left: fmtCountdown(q.remainingMs, "zh").text }) });
        if (r.ok) {
          this.o.db.run("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)", key, now);
          sent += 1;
        }
      }
    }
    if (sent) this.log(`主动推送了 ${sent} 条`);
    return sent;
  }
}

function unauthorized(): RawResponse {
  return { status: 401, headers: { "content-type": "application/json" }, body: '{"ok":false}' };
}
