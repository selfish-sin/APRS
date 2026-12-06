/** v1.5（SPEC §22）：工种 · 文件标注和来源 · 工时登记和核实 · 进度简报。 */
import { describe, expect, it } from "vitest";
import { briefOf, softwareTimeOf, workOf, workOfMember, workOfProject } from "@/domain/work";
import { briefTable, briefText, buildReport, memberRecord, workTable, allBriefTable } from "@/domain/report";
import { TestGuild } from "./helpers";

const SHA = (n: number) => n.toString(16).padStart(64, "b");

function setup() {
  const g = new TestGuild();
  const p = g.project(2, 4);
  const reviewer = g.member("审审", "reviewer");
  const worker = g.member("小甲");
  const other = g.member("小乙");
  return { g, p, reviewer, worker, other };
}

describe("工种（member.join · member.update）", () => {
  it("只收职位表里的 key，第一个是主工种，最多 6 个；自己能改，别人不能", () => {
    const { g, worker, other } = setup();
    const m = g.run(g.admin, "member.join", { nickname: "画画", crafts: ["key", "inbetween", "key"] }).memberId;
    expect(g.state.members[m].crafts).toEqual(["key", "inbetween"]);
    g.run(worker, "member.update", { memberId: worker, crafts: ["paint"], bio: "  上色，晚上在线 " });
    expect(g.state.members[worker]).toMatchObject({ crafts: ["paint"], bio: "上色，晚上在线" });
    expect(g.reject(worker, "member.update", { memberId: worker, crafts: ["nope"] })).toBe("没有这个工种");
    expect(g.reject(worker, "member.update", { memberId: worker, crafts: ["key", "inbetween", "paint", "layout", "director", "producer", "editing"] })).toBe("工种最多选 6 个");
    expect(g.reject(other, "member.update", { memberId: worker, crafts: ["key"] })).toMatch(/自己/);
    g.run(g.admin, "member.update", { memberId: worker, crafts: [] });
    expect(g.state.members[worker].crafts).toEqual([]);
  });
});

describe("文件标注和来源（file.add · file.annotate）", () => {
  it("放进来时记下来源路径和 CSP 时间，之后能改标注", () => {
    const { g, p, worker, other, reviewer } = setup();
    const id = g.run(worker, "file.add", {
      sha256: SHA(1),
      name: "CUT005_A_ANI_v04.clip",
      size: 1000,
      subjectType: "project",
      subjectId: p,
      note: "中割最终版",
      source: { kind: "qq", path: "QQ 群文件 / 中割 / CUT005", modifiedAt: "2026-09-30T08:00:00.000Z" },
      workHours: 43.333,
    }).fileId;
    expect(g.state.files[id]).toMatchObject({ note: "中割最终版", source: { kind: "qq", path: "QQ 群文件 / 中割 / CUT005", modifiedAt: "2026-09-30T08:00:00.000Z" }, workHours: 43.33 });
    g.run(worker, "file.annotate", { fileId: id, note: "", source: { kind: "local", path: "D:/安娜/EP01/ANI", modifiedAt: null } });
    expect(g.state.files[id]).toMatchObject({ note: null, source: { kind: "local", path: "D:/安娜/EP01/ANI" } });
    expect(g.reject(other, "file.annotate", { fileId: id, note: "x" })).toMatch(/只有传的人/);
    g.run(reviewer, "file.annotate", { fileId: id, note: "审过" });
    expect(g.state.files[id].note).toBe("审过");
    expect(g.reject(worker, "file.annotate", { fileId: id, source: { kind: "ftp" as never, path: null, modifiedAt: null } })).toMatch(/来源/);
  });
});

describe("工时登记和核实（task.log_work · task.unlog_work · task.check_work）", () => {
  function claimed() {
    const s = setup();
    const { g, p, reviewer, worker } = s;
    const hub = g.stage(p, "key_check");
    const rows = Object.values(g.state.tasks)
      .filter((x) => x.stageId === g.stage(p, "inbetween").id)
      .map((x) => ({ taskId: x.id, workload: x.workload }));
    g.run(g.admin, "hub.dispatch", { hubStageId: hub.id, rows, release: "all" });
    void reviewer;
    const t = g.task(p, "inbetween", 1, "A");
    g.run(worker, "task.claim", { taskId: t.id });
    return { ...s, t };
  }

  it("做的人登记；估算 = 工作量 × Tn；软件时间取最新一版和几版之间的差", () => {
    const { g, p, worker, t } = claimed();
    const w0 = workOf(g.state, g.state.tasks[t.id])!;
    expect(w0.estimate).toBe(6); // 4 张 × 1.5h
    g.run(worker, "task.log_work", { taskId: t.id, date: "2026-10-01", hours: 2.5, note: "A 层 1–2 张" });
    g.run(worker, "task.log_work", { taskId: t.id, date: "2026-10-01", hours: 1 });
    expect(g.state.tasks[t.id].worklog!.map((e) => e.id)).toEqual(["w1", "w2"]);
    g.run(worker, "file.add", { sha256: SHA(2), name: "v01.clip", size: 10, subjectType: "task", subjectId: t.id, workHours: 2 });
    g.advance(1);
    g.run(worker, "file.add", { sha256: SHA(3), name: "v02.clip", size: 10, subjectType: "task", subjectId: t.id, workHours: 3.5 });
    expect(softwareTimeOf(g.state, t.id)).toEqual({ hours: 3.5, files: 2, delta: 1.5, fileName: "v02.clip" });
    const w = workOf(g.state, g.state.tasks[t.id])!;
    expect(w).toMatchObject({ logged: 3.5, entries: 2, lastLogged: "2026-10-01", final: 3.5, flags: [] });
    expect(workOfMember(g.state, worker)).toHaveLength(2);
    expect(workOfProject(g.state, p).totals).toMatchObject({ logged: 3.5, loggedTasks: 1 });
  });

  it("不能给别人的任务登记、不能登记以后的日子；管理员能代登、能删", () => {
    const { g, worker, other, t } = claimed();
    expect(g.reject(other, "task.log_work", { taskId: t.id, date: "2026-10-01", hours: 1 })).toMatch(/只能给自己做的任务登记/);
    expect(g.reject(worker, "task.log_work", { taskId: t.id, date: "2026-10-09", hours: 1 })).toBe("日期不能晚于今天");
    expect(g.reject(worker, "task.log_work", { taskId: t.id, date: "2026-10-01", hours: 30 })).toMatch(/小时/);
    g.run(g.admin, "task.log_work", { taskId: t.id, date: "2026-10-01", hours: 2, memberId: worker });
    expect(g.state.tasks[t.id].worklog![0].memberId).toBe(worker);
    expect(g.reject(other, "task.unlog_work", { taskId: t.id, entryId: "w1" })).toMatch(/只能给自己/);
    g.run(worker, "task.unlog_work", { taskId: t.id, entryId: "w1" });
    expect(g.state.tasks[t.id].worklog).toEqual([]);
    expect(g.reject(worker, "task.unlog_work", { taskId: t.id, entryId: "w1" })).toBe("找不到这条登记");
  });

  it("提醒：交了没登记 · 比估算多 · 比软件记的多；核实以后以核实为准", () => {
    const { g, worker, reviewer, t } = claimed();
    g.run(worker, "task.submit", { taskId: t.id, note: "好了" });
    expect(workOf(g.state, g.state.tasks[t.id])!.flags).toEqual(["unlogged"]);
    g.run(worker, "task.log_work", { taskId: t.id, date: "2026-10-01", hours: 10 });
    g.run(worker, "file.add", { sha256: SHA(4), name: "v01.clip", size: 10, subjectType: "task", subjectId: t.id, workHours: 4 });
    expect(workOf(g.state, g.state.tasks[t.id])!.flags).toEqual(["over", "beyond_software"]);
    expect(g.reject(worker, "task.check_work", { taskId: t.id, hours: 5 })).toBe("只有审核员或管理员能核实工时");
    g.run(reviewer, "task.check_work", { taskId: t.id, hours: 5, note: "按软件时间算" });
    const w = workOf(g.state, g.state.tasks[t.id])!;
    expect(w.final).toBe(5);
    expect(w.check).toMatchObject({ hours: 5, byMemberId: reviewer });
    g.run(reviewer, "task.check_work", { taskId: t.id, hours: null });
    expect(g.state.tasks[t.id].workCheck).toBeNull();
  });
});

describe("进度简报", () => {
  it("说到哪一段、正在做什么、最后登记是哪天；导出表格和文字", () => {
    const { g, p, reviewer, worker } = setup();
    expect(briefOf(g.state, p)!.phase).toBe("pre");
    g.passStage(p, "plan", worker, reviewer);
    g.advance(48);
    g.passStage(p, "script", worker, reviewer);
    const b = briefOf(g.state, p)!;
    expect(b.phase).toBe("pre");
    expect(b.lastDate).toBe("2026-10-03");
    expect(b.sinceLast).toBe(0);
    expect(b.counts.passed).toBe(2);
    expect(b.cuts).toHaveLength(2);
    const t = briefTable(g.state, p, "zh")!;
    expect(t.rows[2]).toEqual(["现在到哪一段", "前期", expect.stringMatching(/%$/), "2026-10-03", "离今天 0 天"]);
    expect(briefText(g.state, p, "zh")).toMatch(/现在到：前期/);
    expect(briefText(g.state, p, "en")).toMatch(/Now in: Pre-production/);
    expect(workTable(g.state, p, "zh")!.rows.at(-1)![0]).toBe("合计");
    expect(buildReport(g.state, p, ["brief", "work"]).map((x) => x.key)).toEqual(["brief", "work"]);
    expect(allBriefTable(g.state, "zh").rows[0][2]).toBe("前期");
    expect(memberRecord(g.state, worker).map((x) => x.key)).toContain("myWork");
  });
});
