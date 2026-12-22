/**
 * 桌面版和服务器之间说话的约定（SPEC §27）。桌面版和 server/ 共用这一份。
 *
 *   PROTOCOL 是约定的版本号（不是程序版本号）：改了请求的形状、旧的看不懂新的，就加一。
 *   服务器回 protocol 和 min_protocol：桌面版比 min_protocol 旧 → 要先更新桌面版；服务器比桌面版旧 → 等管理员更新服务器。
 */
export const PROTOCOL = 1;
export const MIN_PROTOCOL = 1;

/** 桌面版多久说一次「我还在」；超过 ONLINE_MS 没说就算离线。 */
export const HEARTBEAT_MS = 30_000;
export const ONLINE_MS = 90_000;
/** 一次最多交几步、大约多少字节（服务器一次最多收 4 MB）。 */
export const STEPS_PER_REQUEST = 200;
export const STEPS_BYTES = 1_500_000;
export const MAX_LOCAL_FILES = 200;

export type VersionFit = "ok" | "app_old" | "server_old";

export function versionFit(server: { protocol?: number; min_protocol?: number }): VersionFit {
  if (!server.protocol || server.protocol < PROTOCOL) return "server_old";
  if ((server.min_protocol ?? 1) > PROTOCOL) return "app_old";
  return "ok";
}

/** 画师给自己的文件贴的标签：进行中 · 定稿。 */
export const FILE_LABEL = ["wip", "final"] as const;
export type FileLabel = (typeof FILE_LABEL)[number];

/** 电脑上跟着看的一个文件。只有名字、大小、时间和哈希；文件本身和它在电脑里的位置都不上服务器。 */
export interface LocalFile {
  id: string;
  task_id: string | null;
  name: string;
  size: number;
  modified_at: string | null;
  sha256: string | null;
  label: FileLabel;
  labelled_at: string;
  /** 标「定稿」那一刻的哈希；后来又变了就和 sha256 不一样。 */
  final_sha256: string | null;
  /** 现在找不到（移走了 · 改名了 · 盘没插）。 */
  missing: boolean;
}

export function changedAfterFinal(f: Pick<LocalFile, "label" | "sha256" | "final_sha256">): boolean {
  return f.label === "final" && !!f.final_sha256 && !!f.sha256 && f.sha256 !== f.final_sha256;
}

/** 自查的一项（哪几项见 src/lib/link/checks.ts）。 */
export interface CheckResult {
  key: string;
  ok: boolean;
  /** 自动修好了。 */
  fixed?: boolean;
  n?: number;
}

/** 桌面版每次报告的内容（步骤另外走 /api/device/steps）。 */
export interface LocalReport {
  protocol: number;
  app_version: string;
  world_id: string;
  local_member_id: string | null;
  steps: number;
  skipped: number;
  files: LocalFile[];
  checks: CheckResult[];
  client_at: string;
}

export interface StoredSteps {
  count: number;
  digest: string;
}

export interface ReportReply {
  ok: true;
  protocol: number;
  min_protocol: number;
  version: string;
  now: string;
  head: number;
  stored: StoredSteps;
}

/** 前几步的指纹：两边一样就只补后面的，不一样就从头再交。 */
export function digestText(ids: readonly string[]): string {
  return ids.join("\n");
}

export const LOCAL_EVENT = ["linked", "file_added", "file_saved", "file_final", "file_wip", "file_after_final", "file_missing", "file_back", "file_removed"] as const;
export type LocalEventKind = (typeof LOCAL_EVENT)[number];

export interface LocalEvent {
  at: string;
  kind: LocalEventKind;
  name: string | null;
  task_id: string | null;
}

/** 网页「本地版本」上的一台电脑。 */
export interface DeviceView {
  id: string;
  name: string;
  os: string | null;
  member_id: string;
  local_member_id: string | null;
  app_version: string | null;
  online: boolean;
  created_at: string;
  last_seen_at: string;
  /** 步骤还没交完（第一次连上、换了文件夹时）。 */
  arriving: { have: number; want: number } | null;
  /** 只在这台电脑上的步数 · 只在制作组版本里的步数；还没交完 = null。 */
  local_only: number | null;
  crew_only: number | null;
  skipped: number;
  files: LocalFile[];
  checks: CheckResult[];
  events: LocalEvent[];
}

/** 出过的错（自动记下来的）。 */
export interface ProblemView {
  id: string;
  where: "desktop" | "web";
  member_id: string | null;
  device_id: string | null;
  message: string;
  page: string | null;
  version: string | null;
  count: number;
  first_at: string;
  last_at: string;
}
