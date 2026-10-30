/**
 * 调 QQ 的接口（发消息）。包在 QqApi 后面：适配器只认这个接口，测试里换成假的，测试不发任何真请求。
 *
 * 出处（不是凭记忆写的）：
 *   - access token：官方文档「接口调用与鉴权」（bot.q.qq.com/wiki/develop/api-v2/dev-prepare/interface-framework/api-use.html）：
 *     POST https://api.bot.qq.com/app/getAppAccessToken，body { appId, clientSecret }，回 { access_token, expires_in }
 *     （文档说 expires_in 是数字，示例里却是字符串 "7200"：两种都认）；到期前 60 秒内再要会拿到新的、旧的在这 60 秒里还能用。
 *     调接口时带 Authorization: QQBot {ACCESS_TOKEN}。文档里接口域名写的是 https://api.bot.qq.com。
 *   - 发消息的路径和字段（几个公开实现一致，例 rsclaw 的 src/channel/qq.rs、PilotDeck 的 qqbot-gateway.ts）：
 *     群 POST /v2/groups/{group_openid}/messages · 单聊 POST /v2/users/{openid}/messages；
 *     body { content, msg_type: 0（文字）, msg_id（被动回复带上收到的那条的 id）, msg_seq（同一条 msg_id 的第几次回复，从 1 起）}。
 *     Markdown：msg_type: 2，markdown: { content }；按钮 keyboard 要在开放平台开通（「内邀开通」），没开通时发不出去——
 *     所以 Markdown 发失败（4xx）时，这一条退回文字再发一次（msg_seq + 1）。
 *   - 沙箱域名（QQ_SANDBOX=1）：官方这页没写，公开实现里用的是 https://sandbox.api.sgroup.qq.com——没核实，P0′ 实测；
 *     另外几个公开实现用 https://bots.qq.com/app/getAppAccessToken + https://api.sgroup.qq.com。
 *     所以域名都能用环境变量改：QQ_TOKEN_URL · QQ_API_BASE。
 * 失败：网络不通、429、5xx 按退避重试 3 次（1 秒 · 2 秒 · 4 秒），还不行记一条、回 false，不阻塞别的事。
 * 日志里不记 openid、不记消息原文。
 */
export interface QqMessage {
  content?: string;
  msg_type: 0 | 2;
  markdown?: { content: string };
  keyboard?: unknown;
  msg_id?: string;
  msg_seq?: number;
  event_id?: string;
}

export type QqTarget = { kind: "group"; groupOpenid: string } | { kind: "c2c"; userOpenid: string };

export interface SendResult {
  ok: boolean;
  status: number;
}

export interface QqApi {
  send(target: QqTarget, message: QqMessage): Promise<SendResult>;
}

export interface QqHttpOptions {
  appId: string;
  appSecret: string;
  sandbox?: boolean;
  tokenUrl?: string;
  apiBase?: string;
  fetch?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
}

export const QQ_TOKEN_URL = "https://api.bot.qq.com/app/getAppAccessToken";
export const QQ_API_BASE = "https://api.bot.qq.com";
export const QQ_SANDBOX_API_BASE = "https://sandbox.api.sgroup.qq.com";
const RETRIES = 3;

export class HttpQqApi implements QqApi {
  private token: { value: string; expiresAt: number } | null = null;
  private pending: Promise<string | null> | null = null;
  private fetcher: typeof fetch;
  private now: () => number;
  private sleep: (ms: number) => Promise<void>;
  private tokenUrl: string;
  private apiBase: string;

  constructor(private opts: QqHttpOptions) {
    this.fetcher = opts.fetch ?? ((...a) => fetch(...a));
    this.now = opts.now ?? (() => Date.now());
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.tokenUrl = opts.tokenUrl || QQ_TOKEN_URL;
    this.apiBase = (opts.apiBase || (opts.sandbox ? QQ_SANDBOX_API_BASE : QQ_API_BASE)).replace(/\/+$/, "");
  }

  private log(line: string) {
    this.opts.log?.(`[qq] ${line}`);
  }

  /** 缓存的 token：到期前 60 秒以内就换一个。同一时间只要一次。 */
  async accessToken(force = false): Promise<string | null> {
    if (!force && this.token && this.token.expiresAt - 60_000 > this.now()) return this.token.value;
    if (this.pending) return this.pending;
    this.pending = (async () => {
      for (let attempt = 0; attempt < RETRIES; attempt++) {
        try {
          const res = await this.fetcher(this.tokenUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ appId: this.opts.appId, clientSecret: this.opts.appSecret }) });
          if (res.ok) {
            const body = (await res.json()) as { access_token?: string; expires_in?: number | string };
            const seconds = Number(body.expires_in);
            if (body.access_token && Number.isFinite(seconds) && seconds > 0) {
              this.token = { value: body.access_token, expiresAt: this.now() + seconds * 1000 };
              return body.access_token;
            }
            this.log(`换 token 回的东西看不懂`);
            return null;
          }
          if (res.status < 500 && res.status !== 429) {
            this.log(`换 token 被拒（${res.status}）：检查 QQ_APP_ID / QQ_APP_SECRET`);
            return null;
          }
        } catch {
          /* 网络不通：重试 */
        }
        if (attempt < RETRIES - 1) await this.sleep(1000 * 2 ** attempt);
      }
      this.log("换 token 失败（重试 3 次）");
      return null;
    })().finally(() => {
      this.pending = null;
    });
    return this.pending;
  }

  async send(target: QqTarget, message: QqMessage): Promise<SendResult> {
    const path = target.kind === "group" ? `/v2/groups/${encodeURIComponent(target.groupOpenid)}/messages` : `/v2/users/${encodeURIComponent(target.userOpenid)}/messages`;
    let status = 0;
    for (let attempt = 0; attempt < RETRIES; attempt++) {
      const token = await this.accessToken(attempt > 0 && status === 401);
      if (!token) return { ok: false, status: 0 };
      try {
        const res = await this.fetcher(`${this.apiBase}${path}`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `QQBot ${token}` },
          body: JSON.stringify(message),
        });
        status = res.status;
        if (res.ok) return { ok: true, status };
        // token 失效：换一个再试；别的 4xx 重试也没用
        if (status !== 401 && status !== 429 && status < 500) {
          this.log(`发消息被拒（${status}，${target.kind}）`);
          return { ok: false, status };
        }
      } catch {
        status = 0;
      }
      if (attempt < RETRIES - 1) await this.sleep(1000 * 2 ** attempt);
    }
    this.log(`发消息失败（重试 3 次，最后 ${status}，${target.kind}）`);
    return { ok: false, status };
  }
}
