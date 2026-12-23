/**
 * 专业流程的数据（SPEC §30）：照专业动画制作流程图来的环节库、同一个环节在专业流程里的叫法、两套动画流程怎么连。
 * 纯数据。怎么从这里算出一个项目的环节在 pipeline.ts。
 *
 *   前期：剧本 → 道具 / 角色 / 场景设定 → 分镜 → Layout 构图；色彩设计 · 气氛图 · 3D · 场景 · 场景修正 · 色指定
 *   中期（作画）：原画 → 原画修正 → 第二原画 → 第二原画修正 → 动画 → 动检 → 上色 → 色检；线摄
 *   后期：后期合成 · 摄影 → 剪辑 → 音乐
 */
import type { Grain, Phase, StageKind, Unit } from "./model";
import type { DefaultWorkload, StageEn, StageTemplate } from "./templates";

function s(key: string, name: string, phase: Phase, kind: StageKind, grain: Grain, unit: Unit, tn: number, code: string | null, fileCode: string, folder: string, upstream: string[], workload: DefaultWorkload, receive: string, deliver: string, handTo: string, note?: string): StageTemplate {
  return { key, name, phase, kind, hub: false, grain, unit, tn, per: unit === "second" ? 10 : 1, adminSet: true, code, fileCode, folder, upstream, workload, receive, deliver, handTo, ...(note ? { note } : {}) };
}

/** 标准模板里没有、专业流程要用的环节（工时都是占位数，管理员能改）。 */
export const PRO_STAGES: StageTemplate[] = [
  s("prop_design", "道具设定", "pre", "transit", "project", "item", 6, null, "PRP", "道具设定", ["script"], "one", "剧本", "道具设定图", "分镜、色彩设计"),
  s("character_design", "角色设定", "pre", "transit", "project", "item", 8, null, "CHR", "角色设定", ["script"], "one", "剧本", "角色设定图（正面、侧面、表情）", "分镜、色彩设计"),
  s("scene_design", "场景设定", "pre", "transit", "project", "item", 8, null, "SCN", "场景设定", ["script"], "one", "剧本", "场景设定图", "分镜、气氛图"),
  s("mood", "气氛图", "pre", "transit", "project", "item", 6, null, "MOOD", "气氛图", ["scene_design"], "one", "场景设定图", "气氛图：每个场景的光和色调", "场景、色指定"),
  s("layout3d", "3D Layout", "pre", "transit", "cut", "cut", 2, "CGL", "CGL", "CGL", ["layout"], "one", "这一卡的 Layout 稿", "这一卡的 3D 构图和机位", "场景、3D 素材", "没有 3D 的项目可以关掉"),
  s("asset3d", "3D 素材", "pre", "transit", "cut", "cut", 4, "CG", "CG", "CG", ["layout3d"], "one", "这一卡的 3D 构图", "渲染好的 3D 素材", "原画修正、后期合成", "没有 3D 的项目可以关掉"),
  s("background_check", "场景修正", "pre", "review", "cut", "cut", 0.5, "BG", "BG", "BG", ["background"], "one", "这一卡的场景图", "修正过的场景图", "色指定、后期合成"),
  s("color_spec", "色指定", "pre", "transit", "cut", "cut", 0.5, null, "CSP", "色指定单", ["color_design", "mood", "background_check"], "one", "色彩设计、气氛图和这一卡的场景图", "这一卡每个部分用什么颜色", "上色"),
  s("key2_check", "第二原画修正", "mid", "review", "cut", "cut", 0.5, "CLN", "CLN", "CLN", ["clean"], "one", "这一卡的第二原画", "修正过的第二原画", "动画、线摄"),
  s("linetest", "线摄", "mid", "transit", "cut", "cut", 0.5, "LT", "LT", "LT", ["key2_check"], "one", "修正过的第二原画", "线稿拍成的动态预览", "后期合成", "不做线摄的项目可以关掉"),
  s("edit", "剪辑", "post", "transit", "project", "second", 1, null, "EDT", "剪辑", ["composite"], "projectSeconds", "合成好的全部镜头", "剪好的片子", "音乐"),
  s("music", "音乐", "post", "transit", "project", "second", 1, null, "MUS", "音乐", ["edit"], "projectSeconds", "剪好的片子", "配好音乐的片子", "—"),
];

export const PRO_STAGE_EN: Record<string, StageEn> = {
  prop_design: { name: "Prop design", receive: "Script", deliver: "Prop sheets", handTo: "Storyboard, Color design" },
  character_design: { name: "Character design", receive: "Script", deliver: "Character sheets (front, side, expressions)", handTo: "Storyboard, Color design" },
  scene_design: { name: "Setting design", receive: "Script", deliver: "Setting sheets", handTo: "Storyboard, Mood boards" },
  mood: { name: "Mood boards", receive: "Setting sheets", deliver: "Mood boards: light and color for each location", handTo: "Backgrounds, Color specification" },
  layout3d: { name: "3D layout", receive: "Layout for this cut", deliver: "3D composition and camera for this cut", handTo: "Backgrounds, 3D assets", note: "Turn this off if the project has no 3D" },
  asset3d: { name: "3D assets", receive: "3D composition for this cut", deliver: "Rendered 3D assets", handTo: "Key animation correction, Compositing", note: "Turn this off if the project has no 3D" },
  background_check: { name: "Background correction", receive: "Background art for this cut", deliver: "Corrected background art", handTo: "Color specification, Compositing" },
  color_spec: { name: "Color specification", receive: "Color design, mood boards and the background for this cut", deliver: "Which color goes on each part of this cut", handTo: "Coloring" },
  key2_check: { name: "Second key correction", receive: "Second key animation for this cut", deliver: "Corrected second keys", handTo: "In-between, Line test" },
  linetest: { name: "Line test", receive: "Corrected second keys", deliver: "Motion preview shot from the line art", handTo: "Compositing", note: "Turn this off if the project skips line tests" },
  edit: { name: "Editing", receive: "All composited shots", deliver: "Edited film", handTo: "Music" },
  music: { name: "Music", receive: "Edited film", deliver: "Film with music", handTo: "—" },
};

/** 标准模板里也有的环节，在专业流程里的叫法和说明（key 一样，报到和工时是同一份）。 */
export interface StageVariant {
  zh: Partial<Pick<StageTemplate, "name" | "receive" | "deliver" | "phase">>;
  en: Partial<StageEn>;
}

export const PRO_VARIANTS: Record<string, StageVariant> = {
  script: { zh: { receive: "项目的想法和参考" }, en: { receive: "Ideas and references" } },
  storyboard: { zh: { receive: "剧本和道具、角色、场景设定" }, en: { receive: "Script and the prop, character and setting sheets" } },
  layout: { zh: { name: "Layout 构图", receive: "分镜表" }, en: { name: "Layout (L/O)", receive: "Storyboard" } },
  color_design: { zh: { name: "色彩设计", receive: "道具设定和角色设定", deliver: "色彩设计表：角色和道具的基本用色" }, en: { name: "Color design (palette)", receive: "Prop and character sheets", deliver: "Color design sheets: base colors for characters and props" } },
  background: { zh: { name: "场景", phase: "pre", receive: "这一卡的 Layout 稿和气氛图" }, en: { name: "Background art", receive: "Layout for this cut and the mood boards" } },
  key_check: { zh: { name: "原画修正" }, en: { name: "Key animation correction" } },
  clean: { zh: { name: "第二原画", receive: "修正过的原画", deliver: "第二原画，每层一个文件" }, en: { name: "Second key animation", receive: "Corrected keys", deliver: "Second keys, one file per layer" } },
  inbetween: { zh: { name: "动画", receive: "修正过的第二原画和动画轨目" }, en: { name: "In-between animation", receive: "Corrected second keys and the timing sheet" } },
  inbetween_check: { zh: { name: "动检" }, en: { name: "Animation check" } },
  paint: { zh: { name: "上色", phase: "mid", receive: "检查过的动画和色指定" }, en: { name: "Coloring", receive: "Checked animation and the color specification" } },
  paint_check: { zh: { name: "色检", phase: "mid" }, en: { name: "Coloring check" } },
  composite: { zh: { name: "后期合成 · 摄影", receive: "上好色的动画、场景图和 3D 素材" }, en: { name: "Compositing · photography", receive: "Colored animation, backgrounds and 3D assets" } },
};

/** 流程里的一格：哪个环节、等谁、一开始开不开。关着的绕过去，看它的上游。 */
export interface PipelineSlot {
  key: string;
  upstream: string[];
  on: boolean;
}

const on = (key: string, ...upstream: string[]): PipelineSlot => ({ key, upstream, on: true });
const off = (key: string, ...upstream: string[]): PipelineSlot => ({ key, upstream, on: false });

/** 专业流程（照流程图连的线）。off 的是图上没有、可以加上的。 */
export const PRO_PIPELINE: PipelineSlot[] = [
  off("plan"),
  on("script", "plan"),
  on("prop_design", "script"),
  on("character_design", "script"),
  on("scene_design", "script"),
  on("storyboard", "prop_design", "character_design", "scene_design"),
  on("layout", "storyboard"),
  on("color_design", "prop_design", "character_design"),
  on("mood", "scene_design"),
  on("layout3d", "layout"),
  on("asset3d", "layout3d"),
  on("background", "layout", "mood", "layout3d"),
  on("background_check", "background"),
  on("color_spec", "color_design", "mood", "background_check"),
  on("key", "layout"),
  on("key_check", "key", "asset3d"),
  on("clean", "key_check"),
  on("key2_check", "clean"),
  on("linetest", "key2_check"),
  on("inbetween", "key2_check"),
  on("inbetween_check", "inbetween"),
  off("color_out", "inbetween_check"),
  on("paint", "color_out", "color_spec"),
  on("paint_check", "paint"),
  off("export", "paint_check"),
  on("composite", "background_check", "asset3d", "linetest", "export"),
  off("fx", "composite"),
  on("edit", "fx"),
  on("music", "edit"),
  off("sound", "storyboard"),
  off("final", "music", "sound"),
];

/** 标准模板：二十个环节照旧；off 的是可以加上的。全关着的时候，算出来和原来的标准模板一模一样（测试查）。 */
export const STANDARD_PIPELINE: PipelineSlot[] = [
  on("plan"),
  on("script", "plan"),
  on("storyboard", "script"),
  on("art", "plan"),
  on("color_design", "art"),
  off("mood", "art"),
  on("layout", "storyboard", "art"),
  off("layout3d", "layout"),
  off("asset3d", "layout3d"),
  on("key", "layout"),
  on("key_check", "key", "asset3d"),
  on("clean", "key_check"),
  off("key2_check", "clean"),
  off("linetest", "key2_check"),
  on("inbetween", "key2_check"),
  on("inbetween_check", "inbetween"),
  on("color_out", "inbetween_check"),
  off("color_spec", "color_design"),
  on("paint", "color_out", "color_spec"),
  on("paint_check", "paint"),
  on("export", "paint_check"),
  on("background", "layout", "mood", "layout3d"),
  off("background_check", "background"),
  on("composite", "export", "background_check", "asset3d", "linetest"),
  on("fx", "composite"),
  on("sound", "storyboard"),
  off("edit", "fx"),
  off("music", "edit"),
  on("final", "music", "sound"),
];
