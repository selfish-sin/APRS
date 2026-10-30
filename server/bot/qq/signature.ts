/**
 * QQ 开放平台回调的签名（SPEC §19.7）：Ed25519。不靠猜，每一处都对照过公开的实现：
 *
 *   [官方文档] tencent-connect/bot-docs，PR #240（2024-09-12 合并）：
 *     docs/develop/api-v2/dev-prepare/interface-framework/event-emit.md · sign.md · opcode.md
 *   [botgo]    tencent-connect/botgo 的 interaction/signature 包（pkg.go.dev/github.com/tencent-connect/botgo/interaction/signature）
 *   [botrs]    botrs 0.7.0（Rust 版 SDK）：src/signature.rs · src/webhook.rs（docs.rs/crate/botrs/0.7.0/source/src/）
 *
 * 1. 密钥怎么从 AppSecret 来（[官方文档] event-emit.md 的 Go 例子：
 *      seed := botSecret; for len(seed) < ed25519.SeedSize { seed = strings.Repeat(seed, 2) }; seed = seed[:ed25519.SeedSize];
 *      ed25519.GenerateKey(strings.NewReader(seed))
 *    [botrs] signature.rs 一样：把 secret 一遍遍接上直到 ≥ 32 字节，取前 32 字节当种子；secret 空就报错）。
 *    两种「接」法得到的前 32 字节一模一样。Go 的 GenerateKey(reader) 从 reader 读 32 字节当种子 = RFC 8032 的私钥种子，
 *    所以这里用 Node 的 Ed25519：把 32 字节种子包成 PKCS#8（固定前缀 302e020100300506032b657004220420 + 种子）。
 * 2. 平常的事件签的是什么（[官方文档] sign.md：「按照 timestamp+Body 顺序组成签名体」，Ed25519 验签；
 *    [botrs] signature.rs：content = timestamp 字节 + 原始请求体字节，中间没有分隔）。
 *    签名在请求头里、十六进制（[botrs] hex::decode；[官方文档] hex.EncodeToString）。
 *    头的名字（[botgo] 和 [botrs] 的常量一样）：X-Signature-Ed25519（签名）· X-Signature-Timestamp（时间戳）。
 *    验的是原始请求体（不能先 JSON.parse 再 stringify）。
 * 3. 回调地址验证 op = 13（[官方文档] event-emit.md：请求的 d 里有 plain_token 和 event_ts；签的是 event_ts + plain_token，
 *    十六进制；回 { plain_token, signature }。[botrs] webhook.rs 的 GenValidationACK 回 plain_token · signature · data_version（空字符串），
 *    这里也带上 data_version: ""，多一个空字段不影响）。
 * 4. 收到普通事件（op = 0）的回执（[botrs] webhook.rs 的 GenDispatchACK 和它的单元测试：成功 {"op":12,"d":0}，失败 {"op":12,"d":1}）。
 *    验签不过回 HTTP 401（SPEC §19.7 定的；[botrs] 只是返回一个认证错误，状态码由外层定）。
 *
 * 还要在 QQ 开放平台上实测的（P0′，见部署文档）：回调地址能不能带端口、要不要域名、IP 白名单。
 */
import { createPrivateKey, createPublicKey, sign as edSign, verify as edVerify, type KeyObject } from "node:crypto";

export const HEADER_SIG = "x-signature-ed25519";
export const HEADER_TS = "x-signature-timestamp";

const PKCS8_ED25519_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

export interface QqKeys {
  privateKey: KeyObject;
  publicKey: KeyObject;
}

/** AppSecret → 32 字节种子（重复接上，取前 32 字节）。 */
export function seedFromSecret(secret: string): Buffer {
  if (!secret) throw new Error("secret invalid");
  let seed = Buffer.from(secret, "utf8");
  while (seed.length < 32) seed = Buffer.concat([seed, seed]);
  return seed.subarray(0, 32);
}

/** 32 字节种子 → 密钥对（RFC 8032 的种子；测试里用 RFC 8032 的测试向量核对）。 */
export function keysFromSeed(seed: Buffer): QqKeys {
  if (seed.length !== 32) throw new Error("seed must be 32 bytes");
  const privateKey = createPrivateKey({ key: Buffer.concat([PKCS8_ED25519_PREFIX, seed]), format: "der", type: "pkcs8" });
  return { privateKey, publicKey: createPublicKey(privateKey) };
}

export function keysFromSecret(secret: string): QqKeys {
  return keysFromSeed(seedFromSecret(secret));
}

/** 公钥的 32 字节（十六进制）。 */
export function publicKeyHex(keys: QqKeys): string {
  return (keys.publicKey.export({ format: "der", type: "spki" }) as Buffer).subarray(-32).toString("hex");
}

/** 签一段（时间戳 + 内容），回十六进制。 */
export function signHex(keys: QqKeys, timestamp: string, body: Buffer | string): string {
  return edSign(null, Buffer.concat([Buffer.from(timestamp, "utf8"), Buffer.isBuffer(body) ? body : Buffer.from(body, "utf8")]), keys.privateKey).toString("hex");
}

/** 验一个回调请求：头里的时间戳 + 原始请求体，对十六进制签名。任何一样不对都是 false。 */
export function verifyRequest(keys: QqKeys, timestamp: string | undefined, signatureHex: string | undefined, rawBody: Buffer): boolean {
  if (!timestamp || !signatureHex) return false;
  if (!/^[0-9a-fA-F]{128}$/.test(signatureHex)) return false;
  try {
    return edVerify(null, Buffer.concat([Buffer.from(timestamp, "utf8"), rawBody]), keys.publicKey, Buffer.from(signatureHex, "hex"));
  } catch {
    return false;
  }
}

/** op = 13 的回答：签 event_ts + plain_token。 */
export function validationReply(keys: QqKeys, plainToken: string, eventTs: string): { plain_token: string; signature: string; data_version: string } {
  return { plain_token: plainToken, signature: signHex(keys, eventTs, plainToken), data_version: "" };
}

/** 普通事件的回执。 */
export function dispatchAck(ok = true): string {
  return JSON.stringify({ op: 12, d: ok ? 0 : 1 });
}
