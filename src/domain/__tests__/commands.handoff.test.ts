/** 2.0（SPEC §31）：交了就生效 · 复看 / 打回 / 撤回 · 签收 · 单价和应付 · 交分镜时拆镜头。 */
import { describe, expect, it } from "vitest";
import type { Id } from "@/domain/model";
import { moneyText, roundMoney } from "@/domain/money";
import * as q from "@/domain/queries";
import { briefOf } from "@/domain/work";
import { TestGuild } from "./helpers";

function setup(handoff: "deliver" | "review" = "deliver") {
  const g = new TestGuild();
  const a = g.member("画师甲");
  const b = g.member("画师乙");
  const rev = g.member("审核", "reviewer");
  const p = g.run(g.admin, "project.draft", { template: "anim_standard", name: "试片", code: "TRY", handoff, budget: 5000 }).projectId;
  g.run(g.admin, "project.set_structure", { projectId: p, structure: { cutsPerScene: 2, layers: ["A"], sheetsPerLayer: 4 } });
  g.run(g.admin, "project.start", { projectId: p });
  const price = (key: string, n: number | null) => g.run(g.admin, "stage.set_price", { projectId: p, prices: [{ stageId: g.stage(p, key).id, price: n }] });
  const take = (m: Id, key: string, cut: number | null = null, layer: string | null = null) => {
    const t = g.task(p, key, cut, layer);
    g.run(m, "task.claim", { taskId: t.id });
    return t.id;
  };
  const hand = (m: Id, key: string, cut: number | null = null, layer: string | null = null) => {
    const id = take(m, key, cut, layer);
    g.run(m, "task.submit", { taskId: id, note: "好了" });
    return id;
  };
  const st = (id: Id) => g.state.tasks[id];
  const owed = (id: Id) => Object.values(g.state.payables).filter((x) => x.taskId === id && x.status !== "void");
  const points = (m: Id) => q.growthOf(g.state, m)!.points;
  return { g, a, b, rev, p, price, take, hand, st, owed, points };
}

describe("交了就生效", () => {
  it("交上去马上放出下一环节，活力点和应付各记一笔", () => {
    const { g, a, p, price, hand, st, owed, points } = setup();
    price("plan", 300);
    const id = hand(a, "plan");
    expect(st(id).status).toBe("passed");
    expect(st(id).delivery).toMatchObject({ checkedAt: null });
    expect(g.task(p, "script").status).toBe("open");
    expect(points(a)).toBeGreaterThan(0);
    expect(owed(id)).toMatchObject([{ memberId: a, amount: roundMoney(300 * st(id).workload), status: "pending", currency: "CNY" }]);
  });

  it("审核制照旧：交了等审，通过才开放，才记应付", () => {
    const { g, a, rev, p, price, hand, st, owed } = setup("review");
    price("plan", 300);
    const id = hand(a, "plan");
    expect(st(id).status).toBe("submitted");
    expect(g.task(p, "script").status).toBe("locked");
    expect(owed(id)).toEqual([]);
    g.run(rev, "task.review", { taskId: id, verdict: "pass", quality: 1.2 });
    expect(g.task(p, "script").status).toBe("open");
    expect(owed(id)).toHaveLength(1);
  });

  it("负责人确认：质量系数改活力点，钱不变；不能看自己的，不能看两遍", () => {
    const { g, a, rev, price, hand, st, owed, points } = setup();
    price("plan", 100);
    const id = hand(a, "plan");
    const before = points(a);
    const amount = owed(id)[0].amount;
    expect(q.deliveryQueue(g.state, rev).map((x) => x.view.task.id)).toEqual([id]);
    expect(g.reject(a, "task.confirm", { taskId: id })).toContain("审核员");
    g.run(rev, "task.confirm", { taskId: id, quality: 0.5 });
    expect(points(a)).toBeCloseTo(before / 2, 1);
    expect(owed(id)[0].amount).toBe(amount);
    expect(st(id).delivery?.checkedById).toBe(rev);
    expect(q.deliveryQueue(g.state, rev)).toEqual([]);
    expect(g.reject(rev, "task.confirm", { taskId: id })).toContain("看过");
    const own = hand(rev, "script");
    expect(g.reject(rev, "task.veto", { taskId: own, comments: [{ text: "不行" }] })).toContain("你交的");
  });

  it("打回：退给原来的人，活力点和应付收回，下游从别人手上收回，重新交了再还给 TA", () => {
    const { g, a, b, rev, p, price, take, hand, st, owed, points } = setup();
    price("plan", 100);
    const plan = hand(a, "plan");
    const script = take(b, "script");
    expect(g.reject(rev, "task.veto", { taskId: plan, comments: [] })).toMatch(/意见|写/);
    expect(q.downstreamOf(g.state, st(plan)).map((v) => v.task.id)).toContain(script);
    g.run(rev, "task.veto", { taskId: plan, comments: [{ text: "主题不对" }] });
    expect(st(plan)).toMatchObject({ status: "returned", assigneeId: a, delivery: null });
    expect(points(a)).toBe(0);
    expect(owed(plan)).toEqual([]);
    expect(st(script)).toMatchObject({ status: "locked", assigneeId: null });
    expect(q.questOf(g.state, st(plan))?.lastReturn?.comments[0].text).toBe("主题不对");
    g.run(a, "task.submit", { taskId: plan, note: "改好了" });
    expect(st(plan).versions).toBe(2);
    expect(st(script)).toMatchObject({ status: "claimed", assigneeId: b, pulled: null });
    expect(owed(plan)).toHaveLength(1);
    expect(g.task(p, "script").id).toBe(script);
  });

  it("打回会连着收回已经交付的下游；下游的钱确认过了就先不让打回", () => {
    const { g, a, b, rev, price, hand, st, owed } = setup();
    price("script", 80);
    const plan = hand(a, "plan");
    const script = hand(b, "script");
    g.run(g.admin, "payable.set", { payableIds: [owed(script)[0].id], status: "confirmed" });
    expect(g.reject(rev, "task.veto", { taskId: plan, comments: [{ text: "重来" }] })).toContain("应付");
    g.run(g.admin, "payable.set", { payableIds: [owed(script)[0].id], status: "pending" });
    g.run(g.admin, "task.reopen", { taskId: plan, comments: [{ text: "重来" }] });
    expect(st(script)).toMatchObject({ status: "locked", delivery: null, passedAt: null });
    expect(q.growthOf(g.state, b)!.points).toBe(0);
    expect(q.submissionsOf(g.state, script)).toHaveLength(1);
  });

  it("自己撤回：没人接下一环节、负责人没看过才行", () => {
    const { g, a, b, rev, hand, take, st } = setup();
    const plan = hand(a, "plan");
    expect(g.reject(b, "task.withdraw", { taskId: plan })).toContain("自己");
    expect(q.myDeliveries(g.state, a)).toMatchObject([{ canWithdraw: true }]);
    g.run(a, "task.withdraw", { taskId: plan });
    expect(st(plan)).toMatchObject({ status: "claimed", assigneeId: a });
    g.run(a, "task.submit", { taskId: plan, note: "再交" });
    take(b, "script");
    expect(q.myDeliveries(g.state, a)).toMatchObject([{ canWithdraw: false }]);
    expect(g.reject(a, "task.withdraw", { taskId: plan })).toContain("下一环节");
    const g2 = setup();
    const p2 = g2.hand(g2.a, "plan");
    g2.g.run(g2.rev, "task.confirm", { taskId: p2 });
    expect(g2.g.reject(g2.a, "task.withdraw", { taskId: p2 })).toContain("看过");
    void rev;
  });

  it("提疑问：稿子照样算数，问到交的人，TA 能回", () => {
    const { g, a, rev, hand, st } = setup();
    const plan = hand(a, "plan");
    const thread = g.run(rev, "thread.open", { subjectType: "task", subjectId: plan, kind: "ask", askMemberId: a, text: "第二场为什么这么短" }).threadId;
    expect(st(plan)).toMatchObject({ status: "passed", delivery: { checkedAt: null } });
    g.run(a, "thread.reply", { threadId: thread, text: "下一版加长" });
    expect(g.state.threads[thread].status).toBe("answered");
  });

  it("人走了：从 TA 手上收回的不再还给 TA", () => {
    const { g, a, b, rev, take, hand, st } = setup();
    const plan = hand(a, "plan");
    const script = take(b, "script");
    g.run(rev, "task.veto", { taskId: plan, comments: [{ text: "重来" }] });
    g.run(g.admin, "member.deactivate", { memberId: b });
    g.run(a, "task.submit", { taskId: plan, note: "v2" });
    expect(st(script)).toMatchObject({ status: "open", assigneeId: null });
  });

  it("老项目不变，改设置以后才按新的来", () => {
    const { g, a, p, hand, st } = setup("review");
    const plan = hand(a, "plan");
    g.run(g.admin, "project.update", { projectId: p, handoff: "deliver" });
    expect(st(plan).status).toBe("submitted");
    const g2 = new TestGuild();
    const old = g2.project();
    expect(g2.state.projects[old].handoff).toBeUndefined();
  });
});

describe("交分镜时拆镜头", () => {
  it("只补缺的卡，新卡的任务马上按上游开放", () => {
    const { g, a, p, hand, take } = setup();
    hand(a, "plan");
    hand(a, "script");
    const board = take(a, "storyboard");
    const have = q.cutsOf(g.state, p);
    const scene = have[0].scene ?? "SC001";
    expect(g.reject(a, "task.submit", { taskId: board, note: "x", split: [{ scene: "第一场", cuts: 2 }] })).toContain("SC001");
    expect(g.reject(a, "task.submit", { taskId: board, note: "x", split: [{ scene: "SC002", cuts: 2 }, { scene: "sc002", cuts: 1 }] })).toContain("两次");
    g.run(a, "task.submit", { taskId: board, note: "分镜", split: [{ scene, cuts: 2 }, { scene: "SC002", cuts: 3 }] });
    const cuts = q.cutsOf(g.state, p);
    expect(cuts.filter((c) => c.scene === "SC002")).toHaveLength(3);
    expect(cuts.filter((c) => c.scene === scene).length).toBe(have.filter((c) => c.scene === scene).length || 2);
    expect(new Set(cuts.map((c) => c.number)).size).toBe(cuts.length);
    const layout = (n: number) => g.task(p, "layout", n).status;
    expect(layout(cuts[cuts.length - 1].number)).toBe(layout(cuts[0].number));
    expect(g.reject(a, "task.submit", { taskId: take(a, "sound"), note: "x", split: [{ scene, cuts: 2 }] })).toContain("分镜");
  });
});

describe("上层画稿", () => {
  it("签收：只有接了的人能签，签过以后能下；上游换版本要再签一次", () => {
    const { g, a, b, rev, hand, take, st } = setup();
    const plan = hand(a, "plan");
    const sub = q.submissionsOf(g.state, plan)[0];
    const sha = "ab".repeat(32);
    g.run(a, "file.add", { sha256: sha, name: "TRY_策划_v01.clip", size: 1000, subjectType: "submission", subjectId: sub.id });
    const script = take(b, "script");
    expect(q.upstreamArt(g.state, script)).toMatchObject([{ receivedAt: null, files: [{ sha256: sha }] }]);
    expect(q.canTakeFile(g.state, b, sha)).toBe(false);
    expect(q.canTakeFile(g.state, a, sha)).toBe(true);
    expect(q.canTakeFile(g.state, rev, sha)).toBe(true);
    expect(g.reject(a, "task.receive", { taskId: script })).toContain("接了");
    g.run(b, "task.receive", { taskId: script });
    expect(q.canTakeFile(g.state, b, sha)).toBe(true);
    expect(g.reject(b, "task.receive", { taskId: script })).toContain("没有新的");
    g.run(rev, "task.veto", { taskId: plan, comments: [{ text: "改" }] });
    g.run(a, "task.submit", { taskId: plan, note: "v2" });
    expect(st(script).status).toBe("claimed");
    expect(q.upstreamArt(g.state, script)[0].receivedAt).toBeNull();
    g.run(b, "task.receive", { taskId: script });
    expect(st(script).received).toHaveLength(2);
  });
});

describe("更早的画稿", () => {
  it("接了原画检查：同一卡的 Layout 和原画都签得到、下得到；别的卡、项目级的不带上", () => {
    const { g, a, b, p, hand } = setup();
    for (const k of ["plan", "script", "storyboard", "art"]) hand(a, k);
    const sha = (n: number) => String(n).repeat(64);
    const file = (taskId: Id, n: number) => g.run(a, "file.add", { sha256: sha(n), name: `稿${n}.clip`, size: 10, subjectType: "submission", subjectId: q.submissionsOf(g.state, taskId)[0].id });
    const [c1, c2] = q.cutsOf(g.state, p).map((c) => c.number);
    const lo = hand(a, "layout", c1);
    file(lo, 1);
    file(hand(a, "layout", c2), 2);
    const key = hand(a, "key", c1);
    file(key, 3);
    const second = g.task(p, "key_check", c1).id;
    g.run(g.admin, "task.assign", { taskId: second, memberId: b });
    const art = q.upstreamArt(g.state, second);
    expect(art.map((x) => x.view.task.id)).toEqual([key, lo]);
    expect(q.canTakeFile(g.state, b, sha(1))).toBe(false);
    g.run(b, "task.receive", { taskId: second });
    expect([1, 2, 3].map((n) => q.canTakeFile(g.state, b, sha(n)))).toEqual([true, false, true]);
  });
});

describe("钱", () => {
  it("接的时候的单价算数；没定价不记；一口价按整张", () => {
    const { g, a, p, price, take, st, owed } = setup();
    price("plan", 100);
    const plan = take(a, "plan");
    price("plan", 999);
    g.run(a, "task.submit", { taskId: plan, note: "好" });
    expect(owed(plan)[0].unitPrice).toBe(100);
    const script = take(a, "script");
    g.run(a, "task.submit", { taskId: script, note: "好" });
    expect(owed(script)).toEqual([]);
    const board = take(a, "storyboard");
    expect(q.taskPrice(g.state, st(board))).toBeNull();
    const extra = g.run(g.admin, "task.publish", { stageId: g.stage(p, "plan").id, kind: "extra", title: "加急海报", workload: 1, deadlineHours: 48, fixedPrice: 250.5 }).taskId;
    g.run(a, "task.claim", { taskId: extra });
    g.run(a, "task.submit", { taskId: extra, note: "好" });
    expect(owed(extra)).toMatchObject([{ amount: 250.5, unitPrice: null }]);
  });

  it("待确认 → 已确认 → 已付，一步一步；只有管理员能动；别人只看得到自己的", () => {
    const { g, a, b, p, price, hand, owed } = setup();
    price("plan", 100);
    price("script", 60);
    const plan = hand(a, "plan");
    hand(b, "script");
    const id = owed(plan)[0].id;
    expect(g.reject(a, "payable.set", { payableIds: [id], status: "confirmed" })).toContain("管理员");
    expect(g.reject(g.admin, "payable.set", { payableIds: [id], status: "paid" })).toContain("一步");
    g.run(g.admin, "payable.set", { payableIds: [id], status: "confirmed" });
    g.run(g.admin, "payable.set", { payableIds: [id], status: "paid", note: "12 月" });
    expect(g.state.payables[id]).toMatchObject({ status: "paid", paidById: g.admin, note: "12 月" });
    expect(q.payablesFor(g.state, a).map((x) => x.row.memberId)).toEqual([a]);
    expect(q.payablesFor(g.state, g.admin)).toHaveLength(2);
    const m = q.projectMoney(g.state, p)!;
    expect(m.budget).toBe(5000);
    expect(m.forecast).toBe(roundMoney(m.sums.pending + m.sums.confirmed + m.sums.paid + m.toCome));
    expect(g.reject(g.admin, "project.update", { projectId: p, currency: "USD" })).toContain("币种");
    expect(g.reject(a, "stage.set_price", { projectId: p, prices: [] })).toContain("管理员");
  });

  it("外包记名字；金额写法", () => {
    const { g, p, price, owed } = setup();
    price("plan", 12.5);
    const t = g.task(p, "plan");
    g.run(g.admin, "task.assign", { taskId: t.id, outsourceName: "云外社" });
    g.run(g.admin, "task.submit", { taskId: t.id, note: "代交" });
    expect(owed(t.id)).toMatchObject([{ memberId: null, payeeName: "云外社" }]);
    expect(moneyText(1280)).toBe("¥1,280");
    expect(moneyText(12.5, "USD")).toBe("US$12.50");
  });
});

describe("悬赏板", () => {
  it("列出能接的，带活力点和价钱；接走就不在了", () => {
    const { g, a, price, take } = setup();
    price("plan", 100);
    const one = q.bountyOf(g.state, a).find((x) => x.view.stage.templateKey === "plan")!;
    expect(one.price?.text).toMatch(/^¥/);
    expect(one.reward).toBeGreaterThan(0);
    take(a, "plan");
    expect(q.bountyOf(g.state, a).some((x) => x.id === one.id)).toBe(false);
  });
});

describe("两种接稿方式，统计同一套数", () => {
  const numbers = (mode: "deliver" | "review", look: boolean) => {
    const { g, a, rev, p, price, hand } = setup(mode);
    price("plan", 300);
    const id = hand(a, "plan");
    if (look) g.run(rev, mode === "deliver" ? "task.confirm" : "task.review", { taskId: id, verdict: "pass", quality: 1.2 } as never);
    const growth = q.growthOf(g.state, a)!;
    return {
      waiting: [q.pendingReviewCount(g.state), q.pipelineOf(g.state, p)!.pendingReview, briefOf(g.state, p)!.counts.waiting, q.stagePageOf(g.state, p, "plan")!.pendingReview.n, q.stageRouteOf(g.state, p)!.rows.find((r) => r.stage.templateKey === "plan")!.alerts.pending],
      queue: q.reviewQueue(g.state, rev).length + q.deliveryQueue(g.state, rev).length,
      settled: look ? { points: growth.points, tasks: growth.passedTasks, onTime: growth.onTime, progress: q.pipelineOf(g.state, p)!.progress, money: q.projectMoney(g.state, p)!.sums } : null,
    };
  };

  it("没人看之前，每一处的「待审」都是 1", () => {
    for (const mode of ["deliver", "review"] as const) expect(numbers(mode, false)).toMatchObject({ waiting: [1, 1, 1, 1, 1], queue: 1 });
  });

  it("看过以后，活力点、件数、按时率、进度、应付都一样", () => {
    expect(numbers("deliver", true)).toEqual(numbers("review", true));
    expect(numbers("deliver", true).waiting).toEqual([0, 0, 0, 0, 0]);
  });
});
