/**
 * 一个项目有哪些环节、谁等谁（SPEC §30）。
 * 开工以前，流程存在项目上（project.pipeline；没改过 = 照模板的默认）；开工时按「开着的」生成环节行，之后以环节行为准。
 * 关着的环节绕过去看它的上游（和停用一个环节的规矩一样，§12.2）。纯函数。
 */
import type { PipelineItem, ProjectRow, StaffPosition } from "./model";
import { PROJECT_TEMPLATES, positionTemplate } from "./positions";
import { PRO_PIPELINE, PRO_VARIANTS, STANDARD_PIPELINE, type PipelineSlot } from "./proStages";
import { groupTemplate, stageTemplate, type StageTemplate } from "./templates";

type PlanProject = Pick<ProjectRow, "group" | "template" | "pipeline">;

/** 模板一开始的样子：开着的 + 可以加上的（关着）。 */
export function defaultPipeline(project: Pick<ProjectRow, "group" | "template">): PipelineItem[] {
  const template = project.template ?? "anim_standard";
  const slots: PipelineSlot[] =
    project.group === "video"
      ? groupTemplate("video").stages.map((t) => ({ key: t.key, upstream: t.upstream, on: true }))
      : template === "anim_standard"
        ? STANDARD_PIPELINE
        : PRO_PIPELINE;
  const allOff = !PROJECT_TEMPLATES[template].stages;
  return slots.map((x) => ({ key: x.key, on: allOff ? false : x.on, upstream: [...x.upstream], custom: null }));
}

export function pipelineOf(project: PlanProject): PipelineItem[] {
  return project.pipeline ?? defaultPipeline(project);
}

/** 用专业流程的叫法（专业流程、从空白开始）。 */
export function usesProNames(project: Pick<ProjectRow, "group" | "template">): boolean {
  return project.group === "animation" && (project.template === "anim_pro" || project.template === "blank");
}

/** 流程里的一格对应的环节模板（上游还没绕过关着的）。 */
export function slotTemplate(project: PlanProject, item: PipelineItem): StageTemplate | null {
  if (item.custom) {
    const c = item.custom;
    return {
      key: item.key,
      name: c.name,
      phase: c.phase,
      kind: c.kind,
      hub: c.kind === "hub",
      grain: c.grain,
      unit: c.unit,
      tn: c.tn,
      per: 1,
      code: null,
      fileCode: item.key.toUpperCase(),
      folder: c.name.replace(/[\\/:*?"<>|]+/g, "").trim() || item.key.toUpperCase(),
      upstream: item.upstream,
      workload: "one",
      receive: "—",
      deliver: c.name,
      handTo: "—",
    };
  }
  const t = stageTemplate(project.group, item.key);
  if (!t) return null;
  const v = usesProNames(project) ? PRO_VARIANTS[item.key]?.zh : undefined;
  return { ...t, ...v, upstream: item.upstream };
}

/** 从 key 往上游走到底（不含自己）。 */
export function ancestorsOf(items: Pick<PipelineItem, "key" | "upstream">[], key: string): Set<string> {
  const byKey = new Map(items.map((x) => [x.key, x]));
  const out = new Set<string>();
  const queue = [...(byKey.get(key)?.upstream ?? [])];
  while (queue.length) {
    const k = queue.shift()!;
    if (out.has(k)) continue;
    out.add(k);
    queue.push(...(byKey.get(k)?.upstream ?? []));
  }
  return out;
}

export function hasCycle(items: Pick<PipelineItem, "key" | "upstream">[]): boolean {
  return items.some((x) => ancestorsOf(items, x.key).has(x.key));
}

/** 真正等谁：关着的绕过去；绕过去找到的那个，如果已经是别的上游的上游，就不用再等一遍。 */
export function liveUpstreamKeys(items: PipelineItem[], key: string): string[] {
  const byKey = new Map(items.map((x) => [x.key, x]));
  // 按原来写的顺序；through = 是绕过关着的才找到的。
  const found: { key: string; through: boolean }[] = [];
  const seen = new Set<string>();
  const walk = (keys: string[], through: boolean) => {
    for (const k of keys) {
      const x = byKey.get(k);
      if (!x || seen.has(k)) continue;
      seen.add(k);
      if (x.on) found.push({ key: k, through });
      else walk(x.upstream, true);
    }
  };
  walk(byKey.get(key)?.upstream ?? [], false);
  return found.filter((x) => !x.through || !found.some((o) => o.key !== x.key && ancestorsOf(items, o.key).has(x.key))).map((x) => x.key);
}

/** 开工会生成的环节：只有开着的，上游已经绕过关着的，「交给谁」照真正的下游写。 */
export function plannedStages(project: PlanProject): StageTemplate[] {
  const items = pipelineOf(project);
  const live = items.filter((x) => x.on);
  const stages = live.flatMap((x) => {
    const t = slotTemplate(project, x);
    return t ? [{ ...t, upstream: liveUpstreamKeys(items, x.key) }] : [];
  });
  // 标准模板没动过：说明照原文；动过的、专业流程的，照连线写。
  if (!project.pipeline && !usesProNames(project)) return stages;
  return stages.map((t) => ({ ...t, handTo: stages.filter((d) => d.upstream.includes(t.key)).map((d) => d.name).join("、") || "—" }));
}

/** 人员表里现在用得上的职位：模板里的职位，对应的环节全关着、又没填人的，先不显示。 */
export function positionsInUse(project: PlanProject & Pick<ProjectRow, "staff" | "status">): StaffPosition[] {
  const staff = project.staff ?? [];
  if (project.status !== "zero") return staff;
  const live = new Set(plannedStages(project).map((x) => x.key));
  return staff.filter((pos) => pos.people.length > 0 || !pos.stageKeys.length || !positionTemplate(project.template, pos.key) || pos.stageKeys.some((k) => live.has(k)));
}
