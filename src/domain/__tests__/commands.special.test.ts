/** 特殊需求 · 应急（SPEC §24）：项目 / 卡上一条条记，能附图、标紧急、处理好了、拿掉。 */
import { describe, expect, it } from "vitest";
import { buildDemoWorld } from "@/data/demo";
import { replay } from "@/domain/dispatch";
import { feedText } from "@/domain/queries";
import { DemoRunner } from "./auditHelpers";

function setup() {
  const d = new DemoRunner();
  const p = d.project("ANDLC");
  const cut = Object.values(d.state.cuts).find((c) => c.projectId === p && c.number === 12 && !c.archivedAt)!;
  const ms = Object.values(d.state.members).filter((m) => m.role === "member").map((m) => m.id);
  const reviewer = Object.values(d.state.members).find((m) => m.role === "reviewer")!.id;
  const img = Object.values(d.state.files).find((f) => f.projectId === p && !f.archivedAt)!;
  return { d, p, cut, m1: ms[0], m2: ms[1], reviewer, img };
}

describe("特殊需求 · 应急（SPEC §24）", () => {
  it("成员能在卡上记一条紧急的（附分镜图 · 私聊来的）；项目动态里一条", () => {
    const { d, cut, m1, img } = setup();
    const id = d.run(m1, "special.add", { cutId: cut.id, text: "  导演私聊：C012 转身改成从左往右，加 2 格分镜  ", urgent: true, source: "chat", fileIds: [img.id] }).specialId;
    const e = d.state.cuts[cut.id].specials![0];
    expect(e).toMatchObject({ id, text: "导演私聊：C012 转身改成从左往右，加 2 格分镜", urgent: true, source: "chat", fileIds: [img.id], byMemberId: m1, done: null, editedAt: null });
    expect(feedText(d.state, d.state.journal[d.state.journal.length - 1])).toContain("加了一条紧急的特殊需求");
  });

  it("写在项目上和卡上二选一；空的、太长的、别的项目的图不让", () => {
    const { d, p, cut, m1 } = setup();
    const both = d.try(m1, "special.add", { projectId: p, cutId: cut.id, text: "x" });
    expect(both.ok || both.error.key).toBe("special_target");
    const empty = d.try(m1, "special.add", { projectId: p, text: "   " });
    expect(empty.ok || empty.error.key).toBe("special_empty");
    const long = d.try(m1, "special.add", { projectId: p, text: "x".repeat(2001) });
    expect(long.ok || long.error.key).toBe("special_too_long");
    const other = Object.values(d.state.files).find((f) => f.projectId !== p && !f.archivedAt);
    if (other) {
      const bad = d.try(m1, "special.add", { projectId: p, text: "x", fileIds: [other.id] });
      expect(bad.ok || bad.error.key).toBe("special_file_other");
    }
  });

  it("记的人和管理员 · 审核员能改 · 标处理好了 · 重新打开 · 拿掉；别的成员不行", () => {
    const { d, p, m1, m2, reviewer } = setup();
    const id = d.run(m1, "special.add", { projectId: p, text: "交片格式改成 ProRes 4444" }).specialId;
    const no = d.try(m2, "special.update", { projectId: p, specialId: id, done: true });
    expect(no.ok || no.error.key).toBe("special_not_yours");
    d.run(m1, "special.update", { projectId: p, specialId: id, text: "交片格式改成 ProRes 422 HQ", urgent: true });
    expect(d.state.projects[p].specials![0]).toMatchObject({ text: "交片格式改成 ProRes 422 HQ", urgent: true });
    expect(d.state.projects[p].specials![0].editedAt).not.toBeNull();
    d.run(reviewer, "special.update", { projectId: p, specialId: id, done: true });
    expect(d.state.projects[p].specials![0].done).toMatchObject({ byMemberId: reviewer });
    d.run(d.admin, "special.update", { projectId: p, specialId: id, done: false });
    expect(d.state.projects[p].specials![0].done).toBeNull();
    const rm = d.try(m2, "special.remove", { projectId: p, specialId: id });
    expect(rm.ok || rm.error.key).toBe("special_not_yours");
    d.run(m1, "special.remove", { projectId: p, specialId: id });
    expect(d.state.projects[p].specials).toEqual([]);
  });

  it("日志重放得到同一个世界", () => {
    const { d, p, cut, m1 } = setup();
    d.run(m1, "special.add", { cutId: cut.id, text: "加 2 格分镜", urgent: true });
    d.run(d.admin, "special.add", { projectId: p, text: "全片色调偏冷" });
    const base = buildDemoWorld();
    const r = replay(base, d.state.journal.slice(base.journal.length));
    expect(r.skipped).toEqual([]);
    expect(r.state.cuts[cut.id]).toEqual(d.state.cuts[cut.id]);
    expect(r.state.projects[p]).toEqual(d.state.projects[p]);
  });
});
