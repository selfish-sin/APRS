/** 专业流程（SPEC §30）：照流程图连的线 · 开关环节 · 谁等谁 · 自己加的 · 标准模板不变。 */
import { describe, expect, it } from "vitest";
import { ANIM_POSITIONS, PRO_POSITIONS } from "@/domain/positions";
import { hasCycle, defaultPipeline, plannedStages } from "@/domain/pipeline";
import { PRO_VARIANTS } from "@/domain/proStages";
import { ANIMATION, STAGE_EN, VIDEO, stageLibrary, stageText } from "@/domain/templates";
import * as q from "@/domain/queries";
import { TestGuild } from "./helpers";

type Tpl = "anim_standard" | "anim_pro" | "blank" | "video_standard";
function draft(template: Tpl = "anim_pro") {
  const g = new TestGuild();
  const p = g.run(g.admin, "project.draft", { template, name: "专业片", code: "PRO" }).projectId;
  const set = (input: Record<string, unknown>) => g.run(g.admin, "project.set_pipeline", { projectId: p, ...input } as never);
  const plan = () => new Map(plannedStages(g.state.projects[p]).map((t) => [t.key, t]));
  const start = () => {
    g.run(g.admin, "project.set_structure", { projectId: p, structure: { cutsPerScene: 2, layers: ["A"], sheetsPerLayer: 4 } });
    g.run(g.admin, "project.start", { projectId: p });
    return new Map(q.stagesOf(g.state, p).map((s) => [s.templateKey, s]));
  };
  return { g, p, set, plan, start };
}

describe("专业流程的模板", () => {
  it("照流程图：25 个环节，名字和连线都对得上", () => {
    const { plan } = draft();
    const edges = Array.from(plan().values()).map((t) => `${t.name} ← ${t.upstream.map((k) => plan().get(k)!.name).join(" + ")}`);
    expect(edges).toEqual([
      "剧本 ← ",
      "道具设定 ← 剧本",
      "角色设定 ← 剧本",
      "场景设定 ← 剧本",
      "分镜 ← 道具设定 + 角色设定 + 场景设定",
      "Layout 构图 ← 分镜",
      "色彩设计 ← 道具设定 + 角色设定",
      "气氛图 ← 场景设定",
      "3D Layout ← Layout 构图",
      "3D 素材 ← 3D Layout",
      "场景 ← Layout 构图 + 气氛图 + 3D Layout",
      "场景修正 ← 场景",
      "色指定 ← 色彩设计 + 气氛图 + 场景修正",
      "原画 ← Layout 构图",
      "原画修正 ← 原画 + 3D 素材",
      "第二原画 ← 原画修正",
      "第二原画修正 ← 第二原画",
      "线摄 ← 第二原画修正",
      "动画 ← 第二原画修正",
      "动检 ← 动画",
      "上色 ← 动检 + 色指定",
      "色检 ← 上色",
      "后期合成 · 摄影 ← 场景修正 + 3D 素材 + 线摄 + 色检",
      "剪辑 ← 后期合成 · 摄影",
      "音乐 ← 剪辑",
    ]);
    const count = (ph: string) => Array.from(plan().values()).filter((t) => t.phase === ph).length;
    expect([count("pre"), count("mid"), count("post")]).toEqual([13, 9, 3]);
  });

  it("标准模板和视频模板算出来和原来一模一样", () => {
    expect(plannedStages({ group: "animation", template: "anim_standard" })).toEqual(ANIMATION.stages);
    expect(plannedStages({ group: "animation", template: null })).toEqual(ANIMATION.stages);
    expect(plannedStages({ group: "video", template: "video_standard" })).toEqual(VIDEO.stages);
    for (const template of ["anim_standard", "anim_pro", "blank"] as const) expect(hasCycle(defaultPipeline({ group: "animation", template }))).toBe(false);
  });

  it("每个环节都有英文；专业流程的叫法、自动写的「交给谁」都能翻过来", () => {
    for (const t of stageLibrary("animation")) expect(STAGE_EN.animation[t.key], t.key).toBeTruthy();
    for (const v of Object.values(PRO_VARIANTS)) for (const k of ["name", "receive", "deliver"] as const) expect(!!v.zh[k]).toBe(!!v.en[k]);
    for (const t of plannedStages({ group: "animation", template: "anim_pro" })) {
      const x = stageText("animation", { templateKey: t.key, name: t.name, indicator: t, note: t.note ?? null }, "en");
      expect(x.custom, t.key).toBe(false);
      expect(x.uc, t.key).toEqual({ receive: false, deliver: false, handTo: false, note: false });
      expect(`${x.name}${x.receive}${x.deliver}${x.handTo}${x.note ?? ""}`, t.key).not.toMatch(/[一-龥]/);
    }
  });

  it("每个开着的环节都有对应的职位；和标准模板同 key 的职位名字一样", () => {
    const { plan } = draft();
    for (const k of Array.from(plan().keys())) expect(PRO_POSITIONS.some((x) => x.stageKeys.includes(k)), k).toBe(true);
    for (const x of PRO_POSITIONS) {
      const s = ANIM_POSITIONS.find((y) => y.key === x.key);
      if (s) expect(x.name).toEqual(s.name);
    }
  });

  it("开工：生成 25 个环节，只有剧本能接；一路通过能走到音乐", () => {
    const { g, p, start } = draft();
    const stages = start();
    expect(stages.size).toBe(25);
    expect(q.tasksOf(g.state, p).filter((t) => t.status === "open").map((t) => t.stageId)).toEqual([stages.get("script")!.id]);
    // 没填人、又对不上环节的职位（策划、特效……是关着的）不留在人员表里。
    const keys = g.state.projects[p].staff!.map((x) => x.key);
    expect(keys).toContain("cg");
    expect(keys).not.toContain("effects");
  });
});

describe("project.set_pipeline", () => {
  it("关掉 3D 和线摄：后面的接到前一个上，不多等一遍", () => {
    const { set, plan, start } = draft();
    set({ set: [{ key: "layout3d", on: false }, { key: "asset3d", on: false }, { key: "linetest", on: false }] });
    expect(plan().get("background")!.upstream).toEqual(["layout", "mood"]);
    expect(plan().get("key_check")!.upstream).toEqual(["key"]);
    expect(plan().get("composite")!.upstream).toEqual(["background_check", "paint_check"]);
    expect(plan().get("layout")!.handTo).toBe("场景、原画");
    expect(start().size).toBe(22);
  });

  it("加上特效：插在合成和剪辑中间；回到模板的样子", () => {
    const { g, p, set, plan } = draft();
    set({ set: [{ key: "fx", on: true }] });
    expect(plan().get("edit")!.upstream).toEqual(["fx"]);
    set({ reset: true });
    expect(g.state.projects[p].pipeline).toBeNull();
    // 关掉再打开 = 没改过
    set({ set: [{ key: "music", on: false }] });
    set({ set: [{ key: "music", on: true }] });
    expect(g.state.projects[p].pipeline).toBeNull();
  });

  it("加自己的环节、改谁等谁、拿掉", () => {
    const { g, p, set, plan, start } = draft();
    set({ add: { name: "特效作画", phase: "mid", grain: "cut", afterKey: "key_check", insertBetween: true } });
    expect(plan().get("x1")).toMatchObject({ name: "特效作画", upstream: ["key_check"] });
    expect(plan().get("clean")!.upstream).toEqual(["x1"]);
    const no = (input: Record<string, unknown>) => g.reject(g.admin, "project.set_pipeline", { projectId: p, ...input } as never);
    expect(no({ add: { name: "特效作画", phase: "mid", grain: "cut" } })).toMatch(/已经有「特效作画」/);
    expect(no({ set: [{ key: "key", upstream: ["paint"] }] })).toMatch(/绕成一圈/);
    expect(no({ set: [{ key: "nope", on: true }] })).toBeTruthy();
    expect(no({ remove: "key" })).toMatch(/不能删/);
    set({ set: [{ key: "x1", upstream: ["key"] }] });
    expect(plan().get("x1")!.upstream).toEqual(["key"]);
    set({ remove: "x1" });
    expect(plan().get("clean")!.upstream).toEqual(["key"]);
    set({ add: { name: "特效作画", phase: "mid", grain: "layer", afterKey: "key_check" } });
    const stages = start();
    expect(q.tasksOf(g.state, p).filter((t) => t.stageId === stages.get("x1")!.id)).toHaveLength(2);
    expect(no({ reset: true })).toMatch(/已经开工/);
  });

  it("只有管理员能改；从空白开始也能从环节库里打开", () => {
    const { g, p, set, start } = draft("blank");
    const a = g.member("小甲");
    expect(g.reject(a, "project.set_pipeline", { projectId: p, set: [{ key: "key", on: true }] })).toBeTruthy();
    set({ set: [{ key: "storyboard", on: true }, { key: "key", on: true }, { key: "edit", on: true }] });
    const stages = start();
    expect(Array.from(stages.values()).map((s) => `${s.name}:${s.upstream}`)).toEqual(["分镜:", "原画:storyboard", "剪辑:key"]);
  });
});

describe("开工以后也能改", () => {
  it("stage.add 从环节库里拿；stage.update 改谁等谁：多要等的锁回去，不用等的放出来；不能绕圈", () => {
    const { g, p, start } = draft("anim_standard");
    start();
    const id = g.run(g.admin, "stage.add", { projectId: p, libraryKey: "edit", afterKey: "fx" } as never).stageId;
    expect(g.state.stages[id]).toMatchObject({ templateKey: "edit", name: "剪辑", folder: "剪辑", upstream: ["fx"] });
    expect(q.stagesOf(g.state, p).find((s) => s.templateKey === "final")!.upstream).toEqual(["edit", "sound"]);
    expect(g.reject(g.admin, "stage.add", { projectId: p, libraryKey: "edit" } as never)).toMatch(/已经有/);
    const by = (k: string) => q.stagesOf(g.state, p).find((s) => s.templateKey === k)!;
    const st = (k: string) => q.tasksOf(g.state, p).filter((t) => t.stageId === by(k).id).map((t) => t.status);
    expect(st("script")).toEqual(["locked"]);
    g.run(g.admin, "stage.update", { stageId: by("script").id, upstream: [] });
    expect(st("script")).toEqual(["open"]);
    g.run(g.admin, "stage.update", { stageId: by("script").id, upstream: ["plan"] });
    expect(st("script")).toEqual(["locked"]);
    expect(g.reject(g.admin, "stage.update", { stageId: by("script").id, upstream: ["layout"] })).toMatch(/绕成一圈/);
  });

  it("staff.remove_position：空的职位能拿掉，有人的不行", () => {
    const { g, p } = draft();
    const a = g.member("小甲");
    g.run(g.admin, "staff.set", { projectId: p, positionKey: "mood", people: [{ memberId: a }] });
    expect(g.reject(g.admin, "staff.remove_position", { projectId: p, positionKey: "mood" })).toMatch(/还有人/);
    g.run(g.admin, "staff.remove_position", { projectId: p, positionKey: "cg" });
    expect(g.state.projects[p].staff!.some((x) => x.key === "cg")).toBe(false);
  });

  it("报到页只在有项目用到时多列专业环节；叫法跟着项目", () => {
    const plain = draft("anim_standard");
    expect(q.shownStages(plain.g.state, "animation")).toEqual(ANIMATION.stages);
    const { g } = draft();
    const names = q.shownStages(g.state, "animation").map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["气氛图", "第二原画", "音乐", "策划"]));
    expect(names).not.toContain("清线");
    expect(q.startPreview(g.state, Object.keys(g.state.projects)[0])!.stages).toBe(25);
  });
});
