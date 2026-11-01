/**
 * 资料库里的「核对记录 · <周期>」（SPEC §20.6）：每次导出 / 导入 / 结束 / 处理，这一页后面加一段（小标题 + 几段字）。
 * 复用资料页的命令（page.create · block.add），和人写的一样走日志；加上去的块之后能接着改、接着写。
 * 页名按当时的界面语言写；找这一页时中文、English 两种名字都认。
 */
import type { CommandInput, CommandName } from "@/domain/commands";
import type { DispatchResult } from "@/domain/dispatch";
import type { Id, WorldState } from "@/domain/model";

type Dispatch = <N extends CommandName>(name: N, input: CommandInput<N>, opts?: { quiet?: boolean }) => DispatchResult;

export interface CheckLogInput {
  dispatch: Dispatch;
  /** 最新的世界（刚跑完的命令之后的）：找这一页在不在。 */
  world: WorldState;
  projectId: Id;
  /** 新建时的页名（当前语言）。 */
  title: string;
  /** 认得的页名（两种语言）。 */
  titles: string[];
  heading: string;
  texts: string[];
}

/** 段落最多 4000 字（资料页的规矩）：长的截断。 */
const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

export function checkLogPageId(world: WorldState, projectId: Id, titles: string[]): Id | null {
  const page = Object.values(world.pages)
    .filter((p) => p.projectId === projectId && !p.archivedAt && titles.includes(p.title))
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : 1))[0];
  return page?.id ?? null;
}

/** 加一段；出错不挡住正事（记录是顺手的），返回这一页的 id。 */
export function appendCheckLog(input: CheckLogInput): Id | null {
  let pageId = checkLogPageId(input.world, input.projectId, input.titles);
  if (!pageId) {
    const r = input.dispatch("page.create", { projectId: input.projectId, title: clip(input.title, 40) }, { quiet: true });
    if (!r.ok) return null;
    pageId = r.created.pageId;
  }
  const h = input.dispatch("block.add", { pageId, type: "heading", text: clip(input.heading, 120) }, { quiet: true });
  if (!h.ok) return pageId;
  for (const t of input.texts) input.dispatch("block.add", { pageId, type: "text", text: clip(t, 4000) }, { quiet: true });
  return pageId;
}
