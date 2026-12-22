/**
 * 反向导出汇报（SPEC §15.3）：照制作组已有的表的列，把制作组里的数据排成几张表（纯函数，不碰写文件的库）。
 *   1 进度总表 · 2 项目规划表（按周的格子 + 颜色）· 3 卡 × 环节网格 · 4 必要劳动时间统计表 · 5 审核记录
 * 成员页「导出我的记录」：我的任务 · 工时 · 活力点流水。
 * 表头和表名跟着界面的语言（zh / en）。
 */
import { cmp } from "./agenda";
import { addDays, daysBetween, localDate } from "./clock";
import { LEDGER_KIND_LABEL, PHASE_LABEL, TASK_STATUS_LABEL, VERDICT_LABEL } from "./labels";
import type { Id, StageRow, TaskStatus, WorldState } from "./model";
import { gridOf, indexOf, memberById, projectById, reviewsOf, scheduleOf, submissionsOf, taskView, todayOf } from "./queries";
import { EXTRA_KIND_LABEL, EXTRA_KIND_TEXT, cutCode } from "./naming";
import { tagText } from "./rules";
import { stageText } from "./templates";
import { phraseText, type Phrase } from "./text";
import { memoryReadModel } from "./readmodel";
import { auditInputs, checkAudit } from "./audit/check";
import { auditsOfProject, deliveriesOf } from "./audit/deliveries";
import { briefOf, workOfMember, workOfProject, type Brief, type WorkFlag } from "./work";

export type Lang = "zh" | "en";
export type CellStyle = "header" | "plan" | "actual" | "over" | "today" | "phase" | "total";
export type CellValue = string | number | null;

export interface ReportTable {
  key: string;
  /** 工作表的名字（≤ 31 个字）。 */
  name: string;
  header: string[];
  rows: CellValue[][];
  /** 每列大概几个字宽。 */
  widths: number[];
  /** 数据行里要上色的格子（r 从数据第一行算起，0 起）。 */
  styles: { r: number; c: number; s: CellStyle }[];
  /** 表头的格子要另外上色的（例如「这一周」）。 */
  headerStyles?: { c: number; s: CellStyle }[];
  /** 冻结前几列（表头一行总是冻结）。 */
  freezeCols: number;
}

export const REPORT_KEYS = ["brief", "work", "progress", "plan", "grid", "hours", "reviews", "audit", "remaining"] as const;
export type ReportKey = (typeof REPORT_KEYS)[number];

const L = {
  brief: { zh: "进度简报", en: "Progress brief" },
  work: { zh: "工期核实", en: "Hours check" },
  allBrief: { zh: "全部项目简报", en: "All projects" },
  myWork: { zh: "我登记的工时", en: "Hours I logged" },
  progress: { zh: "进度总表", en: "Progress" },
  plan: { zh: "项目规划表", en: "Schedule" },
  grid: { zh: "卡 × 环节", en: "Cuts x stages" },
  hours: { zh: "必要劳动时间统计表", en: "Labor hours" },
  reviews: { zh: "审核记录", en: "Reviews" },
  audit: { zh: "交付物盘点", en: "Deliverables audit" },
  remaining: { zh: "还差多少", en: "What's missing" },
  myTasks: { zh: "我的任务", en: "My tasks" },
  myHours: { zh: "工时", en: "Hours" },
  myLedger: { zh: "活力点流水", en: "Points ledger" },
} satisfies Record<string, Record<Lang, string>>;

export const REPORT_LABEL: Record<ReportKey, Record<Lang, string>> = { brief: L.brief, work: L.work, progress: L.progress, plan: L.plan, grid: L.grid, hours: L.hours, reviews: L.reviews, audit: L.audit, remaining: L.remaining };

const H = {
  brief: { zh: ["项", "内容", "进度", "最后登记", "说明"], en: ["Item", "Value", "Progress", "Last entry", "Note"] },
  work: { zh: ["卡", "环节", "层", "做的人", "状态", "工作量", "估算（小时）", "登记（小时）", "登记几条", "最后登记", "软件读到（小时）", "几版之间（小时）", "核实（小时）", "核实人", "提醒"], en: ["Cut", "Stage", "Layer", "Done by", "Status", "Workload", "Estimate (h)", "Logged (h)", "Entries", "Last logged", "Software (h)", "Between versions (h)", "Confirmed (h)", "Confirmed by", "Flags"] },
  allBrief: { zh: ["项目", "代号", "现在到哪一段", "整体进度", "正在做的环节", "最后登记", "离今天（天）", "待审", "退回", "卡住", "计划结束", "逾期"], en: ["Project", "Code", "Current phase", "Overall", "Stages in progress", "Last entry", "Days ago", "In review", "Returned", "Stuck", "Planned end", "Overdue"] },
  myWork: { zh: ["日期", "任务", "小时", "说明"], en: ["Date", "Task", "Hours", "Note"] },
  progress: { zh: ["序号", "项目", "类型", "预计开始", "预计结束", "计划天数", "进度", "剩余天数", "状态", "实际结束"], en: ["No.", "Item", "Phase", "Planned start", "Planned end", "Planned days", "Progress", "Days left", "Status", "Actual end"] },
  plan: { zh: ["环节", "阶段", "负责人", "计划开始", "计划工期（周）", "实际开始", "实际工期（周）", "完成"], en: ["Stage", "Phase", "Owner", "Planned start", "Planned weeks", "Actual start", "Actual weeks", "Done"] },
  hours: { zh: ["人员", "导演 / 监制", "剧本 / 分镜", "LO", "原画", "中割 / 清线", "填色", "后期", "其他", "总计工时", "活力点"], en: ["Member", "Director / producer", "Script / storyboard", "Layout", "Key animation", "In-between / cleanup", "Coloring", "Post", "Other", "Total hours", "Points"] },
  reviews: { zh: ["时间", "卡", "环节", "版本", "交的人", "谁审", "结论", "质量系数", "意见"], en: ["When", "Cut", "Stage", "Version", "Submitted by", "Reviewed by", "Verdict", "Quality", "Comments"] },
  audit: { zh: ["卡", "环节", "层", "结果", "文件名", "版本", "问题", "复查人", "结论"], en: ["Cut", "Stage", "Layer", "Result", "File name", "Version", "Problems", "Checked by", "Conclusion"] },
  remaining: { zh: ["环节", "应交", "已核实", "待复查", "没文件", "有问题", "缺"], en: ["Stage", "Due", "Verified", "To check", "No file", "Problem", "Missing"] },
  myTasks: { zh: ["项目", "任务", "状态", "最新版本", "交的时间", "通过时间", "活力点"], en: ["Project", "Task", "Status", "Latest version", "Submitted", "Passed", "Points"] },
  myHours: { zh: ["环节", "通过几张", "工时", "活力点"], en: ["Stage", "Tasks passed", "Hours", "Points"] },
  myLedger: { zh: ["时间", "种类", "任务", "工时", "系数", "质量", "活力点", "说明"], en: ["When", "Kind", "Task", "Hours", "Factor", "Quality", "Points", "Note"] },
};

const STATUS_EN: Record<TaskStatus, string> = { locked: "Locked", open: "Open", claimed: "In progress", submitted: "In review", returned: "Returned", passed: "Passed", reclaimed: "Reclaimed" };
const PHASE_EN = { pre: "Pre-production", mid: "Production", post: "Post-production" } as const;
const VERDICT_EN = { pass: "Pass", return: "Return", fix_pass: "Fixed & passed" } as const;
const LEDGER_EN = { task: "Task", self_fix: "Reviewer fix", penalty: "Late penalty" } as const;

const statusText = (s: TaskStatus, lang: Lang) => (lang === "en" ? STATUS_EN[s] : TASK_STATUS_LABEL[s]);
const phaseText = (p: StageRow["phase"], lang: Lang) => (lang === "en" ? PHASE_EN[p] : PHASE_LABEL[p]);
const pct = (n: number) => `${Math.round(n * 100)}%`;
const v2 = (n: number) => `v${String(n).padStart(2, "0")}`;
/** 环节名：中文去掉括号里的说明；English 用模板的说法（管理员自己起的名字照原样）。 */
const stageName = (state: WorldState, s: StageRow, lang: Lang) =>
  lang === "en" ? stageText(projectById(state, s.projectId)?.group ?? "animation", s, "en").name : s.name.replace(/（.*?）/, "");

/** 必要劳动时间统计表：环节 → 制作组表里的列（1–8，对应 H.hours 的第 2–9 列）。 */
export const HOURS_COLUMN: Record<string, number> = {
  plan: 1,
  script: 2,
  storyboard: 2,
  layout: 3,
  key: 4,
  key_check: 4,
  clean: 5,
  inbetween: 5,
  inbetween_check: 5,
  color_out: 6,
  paint: 6,
  paint_check: 6,
  export: 7,
  composite: 7,
  fx: 7,
  final: 7,
  sound: 7,
};

function sheetName(s: string): string {
  return s.replace(/[\\/?*[\]:]/g, " ").slice(0, 31);
}

export function progressTable(state: WorldState, projectId: Id, lang: Lang): ReportTable | null {
  const sched = scheduleOf(state, projectId);
  if (!sched) return null;
  const today = todayOf(state);
  const rows: CellValue[][] = [];
  const styles: ReportTable["styles"] = [];
  let i = 0;
  for (const ph of sched.phases)
    for (const r of ph.rows) {
      const start = sched.weekStarts[r.plan.start - 1] ?? addDays(sched.project.startOn, (r.plan.start - 1) * sched.cycleDays);
      const end = addDays(addDays(sched.project.startOn, r.plan.end * sched.cycleDays), -1);
      const done = r.actual?.done ?? false;
      const left = daysBetween(today, end);
      const status = done ? (lang === "en" ? "Done" : "完成") : !r.actual ? (left < 0 ? (lang === "en" ? "Late" : "超期") : lang === "en" ? "Not started" : "未开始") : left < 0 ? (lang === "en" ? "Late" : "超期") : lang === "en" ? "In progress" : "进行中";
      const tasks = indexOf(state).tasksByStage.get(r.stage.id) ?? [];
      const lastPass = done ? tasks.map((t) => (t.passedAt ? localDate(t.passedAt) : "")).sort(cmp).pop() ?? "" : "";
      rows.push([++i, stageName(state, r.stage, lang), phaseText(r.stage.phase, lang), start, end, daysBetween(start, end) + 1, pct(r.progress), done ? 0 : left, status, lastPass || null]);
      if (!done && left < 0) styles.push({ r: rows.length - 1, c: 8, s: "over" });
    }
  return { key: "progress", name: sheetName(L.progress[lang]), header: H.progress[lang], rows, widths: [6, 22, 12, 12, 12, 10, 8, 10, 10, 12], styles, freezeCols: 2 };
}

export function planTable(state: WorldState, projectId: Id, lang: Lang): ReportTable | null {
  const sched = scheduleOf(state, projectId);
  if (!sched) return null;
  const idx = indexOf(state);
  const weeks = Array.from({ length: sched.weeks }, (_, i) => i + 1);
  const header = [...H.plan[lang], ...weeks.map((w) => `W${w} ${sched.weekStarts[w - 1].slice(5)}`)];
  const base = H.plan[lang].length;
  const rows: CellValue[][] = [];
  const styles: ReportTable["styles"] = [];
  const mark = { plan: lang === "en" ? "Plan" : "计", actual: lang === "en" ? "Actual" : "实", over: lang === "en" ? "Over" : "超" };
  for (const ph of sched.phases)
    for (const r of ph.rows) {
      // 负责人：这个环节做得最多的一两个人。
      const count = new Map<Id, number>();
      for (const t of idx.tasksByStage.get(r.stage.id) ?? []) if (t.assigneeId) count.set(t.assigneeId, (count.get(t.assigneeId) ?? 0) + 1);
      const owners = Array.from(count.entries())
        .sort((a, b) => b[1] - a[1] || cmp(a[0], b[0]))
        .slice(0, 2)
        .map(([id]) => idx.memberById.get(id)?.nickname ?? "")
        .filter(Boolean)
        .join("、");
      const row: CellValue[] = [
        stageName(state, r.stage, lang),
        phaseText(r.stage.phase, lang),
        owners || null,
        `W${r.plan.start}`,
        r.plan.end - r.plan.start + 1,
        r.actual ? `W${r.actual.start}` : null,
        r.actual ? r.actual.end - r.actual.start + 1 : null,
        pct(r.progress),
      ];
      const ri = rows.length;
      for (const w of weeks) {
        const inPlan = w >= r.plan.start && w <= r.plan.end;
        const inActual = !!r.actual && w >= r.actual.start && w <= r.actual.end;
        const over = inActual && w > r.plan.end;
        const c = base + w - 1;
        if (over) {
          row.push(mark.over);
          styles.push({ r: ri, c, s: "over" });
        } else if (inActual) {
          row.push(mark.actual);
          styles.push({ r: ri, c, s: "actual" });
        } else if (inPlan) {
          row.push(mark.plan);
          styles.push({ r: ri, c, s: "plan" });
        } else row.push(null);
      }
      rows.push(row);
    }
  return {
    key: "plan",
    name: sheetName(L.plan[lang]),
    header,
    rows,
    widths: [20, 12, 14, 10, 12, 10, 12, 8, ...weeks.map(() => 9)],
    styles,
    headerStyles: [{ c: base + sched.today - 1, s: "today" }],
    freezeCols: 1,
  };
}

export function gridTable(state: WorldState, projectId: Id, lang: Lang): ReportTable | null {
  const grid = gridOf(state, projectId);
  if (!grid) return null;
  const header = [lang === "en" ? "Cut" : "卡", ...grid.columns.map((c) => stageName(state, c, lang))];
  const rows: CellValue[][] = grid.rows.map((row) => [
    row.code,
    ...row.cells.map((cell) =>
      cell.tasks.length
        ? cell.tasks
            .map((t) => [t.task.layer ? `${t.task.layer}` : null, statusText(t.task.status, lang), t.task.outsourced ? (lang === "en" ? "outsourced" : "外包") : t.assignee?.nickname ?? null, t.versionTag].filter(Boolean).join(" · "))
            .join(" / ") + (cell.extras.length ? (lang === "en" ? ` (+${cell.extras.length} extra)` : `（另 ${cell.extras.length} 件）`) : "")
        : null
    ),
  ]);
  return { key: "grid", name: sheetName(L.grid[lang]), header, rows, widths: [8, ...grid.columns.map(() => 22)], styles: [], freezeCols: 1 };
}

/** 必要劳动时间统计表：人员 × 岗位工时。month = "2026-10" 只算那个月；不写 = 整个项目。 */
export function hoursTable(state: WorldState, projectId: Id, lang: Lang, month: string | null = null): ReportTable | null {
  const idx = indexOf(state);
  const project = idx.projectById.get(projectId);
  if (!project) return null;
  const byMember = new Map<Id, number[]>();
  for (const m of idx.members) {
    for (const l of idx.ledgerByMember.get(m.id) ?? []) {
      const t = l.taskId ? idx.taskById.get(l.taskId) : undefined;
      if (!t || t.projectId !== projectId) continue;
      if (month && !localDate(l.at).startsWith(month)) continue;
      const s = idx.stageById.get(t.stageId);
      const col = s ? HOURS_COLUMN[s.templateKey] ?? 8 : 8;
      const row = byMember.get(m.id) ?? Array(11).fill(0);
      row[col] += l.hours;
      row[9] += l.hours;
      row[10] += l.points;
      byMember.set(m.id, row);
    }
  }
  const round = (n: number) => Math.round(n * 10) / 10;
  const rows: CellValue[][] = [];
  const total = Array(11).fill(0);
  for (const m of idx.members) {
    const r = byMember.get(m.id);
    if (!r) continue;
    rows.push([m.nickname, ...r.slice(1).map(round)]);
    for (let i = 1; i < 11; i++) total[i] += r[i];
  }
  rows.push([lang === "en" ? "Total" : "合计", ...total.slice(1).map(round)]);
  const styles = H.hours[lang].map((_, c) => ({ r: rows.length - 1, c, s: "total" as CellStyle }));
  const suffix = month ? ` ${month}` : "";
  return { key: "hours", name: sheetName(`${L.hours[lang]}${suffix}`), header: H.hours[lang], rows, widths: [12, 12, 12, 8, 10, 12, 8, 8, 8, 10, 10], styles, freezeCols: 1 };
}

export function reviewsTable(state: WorldState, projectId: Id, lang: Lang): ReportTable | null {
  const idx = indexOf(state);
  if (!idx.projectById.get(projectId)) return null;
  const rows: { at: string; row: CellValue[] }[] = [];
  for (const t of idx.tasks) {
    if (t.projectId !== projectId) continue;
    const v = taskView(state, t);
    if (!v) continue;
    const subs = submissionsOf(state, t.id);
    for (const r of reviewsOf(state, t.id)) {
      const sub = subs.find((s) => s.id === r.submissionId);
      const comments = r.comments.map((c) => [c.layer ? (lang === "en" ? `layer ${c.layer}` : `${c.layer} 层`) : null, c.sheets ? (lang === "en" ? `#${c.sheets}` : `第 ${c.sheets} 张`) : null, c.tag ? tagText(c.tag, lang) : null, c.text].filter(Boolean).join(" ")).join(lang === "en" ? "; " : "；");
      rows.push({
        at: r.at,
        row: [
          localDate(r.at),
          v.cut ? cutCode(v.cut, v.project.group, lang) : null,
          t.extra
            ? lang === "en"
              ? `${stageName(state, v.stage, lang)} ${EXTRA_KIND_TEXT[t.extra.kind].en}: ${t.extra.title}`
              : `${stageName(state, v.stage, lang)} ${EXTRA_KIND_LABEL[t.extra.kind]}：${t.extra.title}`
            : `${stageName(state, v.stage, lang)}${t.layer ? ` ${t.layer}` : ""}`,
          sub ? v2(sub.versionNo) : null,
          sub?.byMemberId ? memberById(state, sub.byMemberId)?.nickname ?? null : t.outsourceName,
          memberById(state, r.byMemberId)?.nickname ?? null,
          lang === "en" ? VERDICT_EN[r.verdict] : VERDICT_LABEL[r.verdict],
          r.quality,
          comments || null,
        ],
      });
    }
  }
  // 盘点时补录的版本（没有审核，结论写「补录」）
  for (const t of idx.tasks) {
    if (t.projectId !== projectId) continue;
    const v = taskView(state, t);
    if (!v) continue;
    for (const sub of submissionsOf(state, t.id)) {
      if (!sub.backfill) continue;
      rows.push({
        at: sub.at,
        row: [
          localDate(sub.at),
          v.cut ? cutCode(v.cut, v.project.group, lang) : null,
          `${stageName(state, v.stage, lang)}${t.layer ? ` ${t.layer}` : ""}`,
          v2(sub.versionNo),
          sub.byMemberId ? memberById(state, sub.byMemberId)?.nickname ?? null : t.outsourceName,
          sub.recordedById ? memberById(state, sub.recordedById)?.nickname ?? null : null,
          lang === "en" ? "Backfill" : "补录",
          null,
          sub.fileName,
        ],
      });
    }
  }
  rows.sort((a, b) => cmp(a.at, b.at));
  return { key: "reviews", name: sheetName(L.reviews[lang]), header: H.reviews[lang], rows: rows.map((x) => x.row), widths: [12, 8, 22, 8, 10, 10, 12, 8, 50], styles: [], freezeCols: 0 };
}

export const WORK_FLAG_TEXT: Record<WorkFlag, Record<Lang, string>> = {
  unlogged: { zh: "没登记", en: "Not logged" },
  over: { zh: "比估算多", en: "Over estimate" },
  under: { zh: "比估算少", en: "Under estimate" },
  beyond_software: { zh: "比软件记的多", en: "More than the software recorded" },
};

const PHASE_NOW: Record<Brief["phase"], Record<Lang, string>> = {
  pre: { zh: "前期", en: "Pre-production" },
  mid: { zh: "中期", en: "Production" },
  post: { zh: "后期", en: "Post-production" },
  done: { zh: "全部完成", en: "All done" },
  zero: { zh: "还没开工", en: "Not started" },
};

export function phaseNowText(p: Brief["phase"], lang: Lang): string {
  return PHASE_NOW[p][lang];
}

/** 进度简报表（§22.4）：一张表，上面是概况，下面每个环节一行。 */
export function briefTable(state: WorldState, projectId: Id, lang: Lang): ReportTable | null {
  const b = briefOf(state, projectId);
  const p = projectById(state, projectId);
  if (!b || !p) return null;
  const en = lang === "en";
  const overall = b.counts.tasks ? b.counts.passed / b.counts.tasks : 0;
  const rows: CellValue[][] = [
    [en ? "Project" : "项目", `${p.name}（${p.code}）`, null, null, null],
    [en ? "Brief date" : "简报日期", b.today, null, null, null],
    [en ? "Current phase" : "现在到哪一段", phaseNowText(b.phase, lang), pct(overall), b.lastDate, b.sinceLast === null ? null : en ? `${b.sinceLast} days since the last entry` : `离今天 ${b.sinceLast} 天`],
    ...b.phases.map((x): CellValue[] => [phaseText(x.phase, lang), `${x.passed} / ${x.total}`, pct(x.progress), null, null]),
    [en ? "In progress" : "正在做", b.current.map((c) => stageName(state, c.stage, lang)).join(en ? ", " : "、") || (en ? "None" : "无"), null, null, null],
    [en ? "Waiting" : "待处理", en ? `${b.counts.submitted} in review · ${b.counts.returned} returned · ${b.counts.stuck} stuck` : `待审 ${b.counts.submitted} · 退回 ${b.counts.returned} · 卡住 ${b.counts.stuck}`, null, null, null],
    [en ? "Plan" : "计划", `${b.plan.startOn} → ${b.plan.planEndOn}`, null, null, b.plan.overdue ? (en ? "Past the planned end" : "已过计划结束") : en ? `Week ${b.plan.week} of ${b.plan.weeks}` : `第 ${b.plan.week} 周 / 共 ${b.plan.weeks} 周`],
    [en ? "Hours" : "工时", en ? `Estimate ${b.work.estimate}h · logged ${b.work.logged}h · confirmed ${b.work.checked}h` : `估算 ${b.work.estimate}h · 登记 ${b.work.logged}h · 核实 ${b.work.checked}h`, null, null, [b.work.flagged ? (en ? `${b.work.flagged} to check` : `${b.work.flagged} 张要核对`) : "", b.work.unlogged ? (en ? `${b.work.unlogged} not logged` : `${b.work.unlogged} 张没登记`) : ""].filter(Boolean).join(" · ") || null],
    [null, null, null, null, null],
    [en ? "Stage" : "环节", en ? "Passed / total" : "通过 / 总数", en ? "Progress" : "进度", en ? "Last entry" : "最后登记", en ? "Note" : "说明"],
    ...b.stages.map((x): CellValue[] => [stageName(state, x.stage, lang), `${x.passed} / ${x.total}`, pct(x.progress), x.lastDate, x.late ? (en ? "Behind plan" : "比计划晚") : x.active ? (en ? `${x.active} in progress` : `${x.active} 张在做`) : null]),
  ];
  const headRow = 3 + b.phases.length + 5;
  const styles: ReportTable["styles"] = [0, 1, 2, 3, 4].map((c) => ({ r: headRow, c, s: "header" as const }));
  b.stages.forEach((x, i) => x.late && styles.push({ r: headRow + 1 + i, c: 4, s: "over" }));
  if (b.plan.overdue) styles.push({ r: 3 + b.phases.length + 2, c: 4, s: "over" });
  return { key: "brief", name: sheetName(L.brief[lang]), header: H.brief[lang], rows, widths: [16, 40, 10, 12, 24], styles, freezeCols: 1 };
}

/** 工期核实表（§22.3）：每张碰过的任务一行。 */
export function workTable(state: WorldState, projectId: Id, lang: Lang): ReportTable | null {
  const p = projectById(state, projectId);
  if (!p) return null;
  const idx = indexOf(state);
  const { rows: list, totals } = workOfProject(state, projectId);
  const name = (id: Id | null | undefined) => (id ? idx.memberById.get(id)?.nickname ?? null : null);
  const rows: CellValue[][] = list.map((w) => {
    const cut = w.task.cutId ? idx.cutById.get(w.task.cutId) : undefined;
    const doer = w.task.assigneeId ?? (idx.subsByTask.get(w.task.id) ?? []).map((s) => s.byMemberId).find(Boolean) ?? null;
    return [
      cut ? cutCode(cut, p.group) : null,
      stageName(state, w.stage, lang),
      w.task.layer,
      w.task.outsourced ? w.task.outsourceName : name(doer),
      statusText(w.task.status, lang),
      w.task.workload,
      w.estimate,
      w.entries ? w.logged : null,
      w.entries || null,
      w.lastLogged,
      w.software?.hours ?? null,
      w.software?.delta ?? null,
      w.check?.hours ?? null,
      name(w.check?.byMemberId),
      w.flags.map((f) => WORK_FLAG_TEXT[f][lang]).join(lang === "en" ? ", " : "、") || null,
    ];
  });
  const styles: ReportTable["styles"] = [];
  list.forEach((w, i) => w.flags.length && styles.push({ r: i, c: 14, s: "over" }));
  rows.push([lang === "en" ? "Total" : "合计", null, null, null, null, null, totals.estimate, totals.logged, null, null, null, null, totals.checked, null, null]);
  styles.push({ r: rows.length - 1, c: 0, s: "total" });
  return { key: "work", name: sheetName(L.work[lang]), header: H.work[lang], rows, widths: [8, 16, 5, 10, 10, 8, 10, 10, 8, 12, 12, 12, 10, 10, 20], styles, freezeCols: 2 };
}

/** 所有项目一张表（项目列表「导出全部简报」）。 */
export function allBriefTable(state: WorldState, lang: Lang): ReportTable {
  const idx = indexOf(state);
  const rows: CellValue[][] = [];
  const styles: ReportTable["styles"] = [];
  for (const p of idx.projects) {
    const b = briefOf(state, p.id);
    if (!b) continue;
    rows.push([
      p.name,
      p.code,
      phaseNowText(b.phase, lang),
      pct(b.counts.tasks ? b.counts.passed / b.counts.tasks : 0),
      b.current.map((c) => stageName(state, c.stage, lang)).join(lang === "en" ? ", " : "、") || null,
      b.lastDate,
      b.sinceLast,
      b.counts.submitted,
      b.counts.returned,
      b.counts.stuck,
      p.planEndOn,
      b.plan.overdue ? (lang === "en" ? "Yes" : "是") : null,
    ]);
    if (b.plan.overdue) styles.push({ r: rows.length - 1, c: 11, s: "over" });
  }
  return { key: "allBrief", name: sheetName(L.allBrief[lang]), header: H.allBrief[lang], rows, widths: [16, 8, 12, 8, 30, 12, 10, 6, 6, 6, 12, 6], styles, freezeCols: 1 };
}

/** 简报的纯文字版（复制到群里）。 */
export function briefText(state: WorldState, projectId: Id, lang: Lang): string | null {
  const b = briefOf(state, projectId);
  const p = projectById(state, projectId);
  if (!b || !p) return null;
  const en = lang === "en";
  const overall = b.counts.tasks ? b.counts.passed / b.counts.tasks : 0;
  const lines: string[] = [];
  lines.push(en ? `【${p.name} · progress brief · ${b.today}】` : `【${p.name} · 进度简报 · ${b.today}】`);
  lines.push(en ? `Now in: ${phaseNowText(b.phase, lang)} (overall ${pct(overall)})` : `现在到：${phaseNowText(b.phase, lang)}（整体 ${pct(overall)}）`);
  lines.push(b.phases.map((x) => `${phaseText(x.phase, lang)} ${pct(x.progress)}`).join(" · "));
  if (b.current.length) lines.push((en ? "In progress: " : "正在做：") + b.current.map((c) => `${stageName(state, c.stage, lang)} ${c.passed}/${c.total}`).join(en ? ", " : "、"));
  lines.push(en ? `Last entry: ${b.lastDate ?? "none"}${b.sinceLast !== null ? ` (${b.sinceLast} days ago)` : ""}` : `最后登记：${b.lastDate ?? "还没有"}${b.sinceLast !== null ? `（${b.sinceLast} 天前）` : ""}`);
  lines.push(en ? `Waiting: ${b.counts.submitted} in review · ${b.counts.returned} returned · ${b.counts.stuck} stuck` : `待处理：待审 ${b.counts.submitted} · 退回 ${b.counts.returned} · 卡住 ${b.counts.stuck}`);
  lines.push(en ? `Plan: ${b.plan.startOn} → ${b.plan.planEndOn}${b.plan.overdue ? " (past the planned end)" : ""}` : `计划：${b.plan.startOn} → ${b.plan.planEndOn}${b.plan.overdue ? "（已过计划结束）" : ""}`);
  lines.push(en ? `Hours: estimate ${b.work.estimate}h · logged ${b.work.logged}h · confirmed ${b.work.checked}h` : `工时：估算 ${b.work.estimate}h · 登记 ${b.work.logged}h · 核实 ${b.work.checked}h`);
  const late = b.stages.filter((s) => s.late);
  if (late.length) lines.push((en ? "Behind plan: " : "比计划晚：") + late.map((s) => stageName(state, s.stage, lang)).join(en ? ", " : "、"));
  return lines.join("\n");
}

export function buildReport(state: WorldState, projectId: Id, keys: readonly ReportKey[], opts: { lang?: Lang; month?: string | null } = {}): ReportTable[] {
  const lang = opts.lang ?? "zh";
  const out: ReportTable[] = [];
  for (const k of keys) {
    const t =
      k === "brief"
        ? briefTable(state, projectId, lang)
        : k === "work"
          ? workTable(state, projectId, lang)
          : k === "progress"
        ? progressTable(state, projectId, lang)
        : k === "plan"
          ? planTable(state, projectId, lang)
          : k === "grid"
            ? gridTable(state, projectId, lang)
            : k === "hours"
              ? hoursTable(state, projectId, lang, opts.month ?? null)
              : k === "audit"
                ? auditTable(state, projectId, lang)
                : k === "remaining"
                  ? remainingTable(state, projectId, lang)
                  : reviewsTable(state, projectId, lang);
    if (t) out.push(t);
  }
  return out;
}

// ---------------------------------------------------------------------------
// 交付物盘点（SPEC §18.9）：最近一次盘点的每一条 · 按环节的「还差多少」
// ---------------------------------------------------------------------------

const OUTCOME_TEXT: Record<string, Record<Lang, string>> = {
  matched: { zh: "对上了", en: "Matched" },
  unrecorded: { zh: "有文件、系统里没记", en: "File, not in system" },
  nofile: { zh: "系统说交了、没找到文件", en: "In system, file not found" },
  newer: { zh: "文件比系统新", en: "File newer than system" },
  missing: { zh: "缺", en: "Missing" },
  older: { zh: "旧版本", en: "Older version" },
  foreign: { zh: "不是这个项目的", en: "Not this project" },
  none: { zh: "认不出", en: "Not recognized" },
};
const VERDICT_AUDIT: Record<string, Record<Lang, string>> = {
  ok: { zh: "确认", en: "Confirmed" },
  wrong: { zh: "不对", en: "Not right" },
  skip: { zh: "跳过", en: "Skipped" },
  add_cut: { zh: "加这一卡", en: "Add this cut" },
  drop: { zh: "不要", en: "Dropped" },
  elsewhere: { zh: "文件在别处", en: "File elsewhere" },
  missing: { zh: "确实没交", en: "Not delivered" },
};
const ISSUE_TEXT: Record<string, Record<Lang, string>> = {
  project_typo: { zh: "项目代号差一个字母", en: "Project code off by a letter" },
  not_project: { zh: "不是这个项目的", en: "Not this project" },
  no_pad: { zh: "没补零", en: "Not zero-padded" },
  case: { zh: "大小写不统一", en: "Inconsistent case" },
  unknown_code: { zh: "不认识的流程代码", en: "Unknown process code" },
  unknown_layer: { zh: "不认识的层", en: "Unknown layer" },
  order: { zh: "顺序不对", en: "Order is wrong" },
  missing: { zh: "少一段", en: "A part is missing" },
  version_note: { zh: "版本号后面带了字", en: "Text after the version" },
  extra_segment: { zh: "多出来一段", en: "Extra part" },
  no_cut: { zh: "卡不在卡表里", en: "Cut not in the cut list" },
  no_layer: { zh: "层不在这一卡里", en: "Layer not in this cut" },
  need_layer: { zh: "少了层", en: "Layer missing" },
  no_stage: { zh: "这个项目没有这个流程", en: "No stage for this code" },
  wrong_folder: { zh: "放错文件夹", en: "Wrong folder" },
  wrong_folder_code: { zh: "放错文件夹", en: "Wrong folder" },
  duplicate: { zh: "同一版有两个文件", en: "Two files for one version" },
};
const MARK_TEXT: Record<string, Record<Lang, string>> = {
  verified: { zh: "已核实", en: "Verified" },
  pending: { zh: "待复查", en: "To check" },
  nofile: { zh: "没文件", en: "No file" },
  issue: { zh: "有问题", en: "Problem" },
  missing: { zh: "缺", en: "Missing" },
};

export function auditTable(state: WorldState, projectId: Id, lang: Lang): ReportTable | null {
  const rm = memoryReadModel(state);
  const audit = auditsOfProject(rm, projectId)[0];
  if (!audit) return { key: "audit", name: sheetName(L.audit[lang]), header: H.audit[lang], rows: [], widths: [8, 16, 6, 18, 44, 8, 30, 10, 12], styles: [], freezeCols: 0 };
  const inputs = auditInputs(rm, audit.id);
  if (!inputs) return null;
  const c = checkAudit(inputs);
  const group = c.facts.project.group;
  const rows: CellValue[][] = [];
  const by = (id: Id | null | undefined) => (id ? memberById(state, id)?.nickname ?? null : null);
  for (const e of c.entries) {
    const kind = e.kind === "foreign" ? "foreign" : e.kind === "none" ? "none" : e.superseded ? "older" : e.outcome ?? "none";
    rows.push([
      e.cut ? cutCode(e.cut, group, lang) : e.place.cutNumber !== null ? `CUT${String(e.place.cutNumber).padStart(3, "0")}${e.place.cutSuffix}` : null,
      e.stage ? stageName(state, e.stage, lang) : null,
      e.place.layer,
      OUTCOME_TEXT[kind]?.[lang] ?? kind,
      e.items.map((i) => i.name).join(" + "),
      e.place.version != null ? v2(e.place.version) : null,
      Array.from(new Set(e.issues.map((x) => ISSUE_TEXT[x.code]?.[lang] ?? x.code))).join(lang === "en" ? "; " : "；") || null,
      by(e.review?.byMemberId),
      e.review ? VERDICT_AUDIT[e.review.verdict][lang] : null,
    ]);
  }
  for (const cell of c.cells) {
    if (!cell.inScope || cell.top || cell.outcome !== "nofile") continue;
    const r = cell.decision?.review ?? null;
    rows.push([cell.cut ? cutCode(cell.cut, group, lang) : null, stageName(state, cell.stage, lang), cell.layer, OUTCOME_TEXT.nofile[lang], null, cell.sysVersion ? v2(cell.sysVersion) : null, null, by(r?.byMemberId), r ? VERDICT_AUDIT[r.verdict][lang] : null]);
  }
  return { key: "audit", name: sheetName(L.audit[lang]), header: H.audit[lang], rows, widths: [8, 16, 6, 18, 44, 8, 30, 10, 12], styles: [], freezeCols: 0 };
}

export function remainingTable(state: WorldState, projectId: Id, lang: Lang): ReportTable | null {
  const d = deliveriesOf(memoryReadModel(state), projectId);
  if (!d) return null;
  const line = (name: string, r: { due: number; verified: number; pending: number; nofile: number; issue: number; missing: number }): CellValue[] => [name, r.due, r.verified, r.pending, r.nofile, r.issue, r.missing];
  const rows: CellValue[][] = [line(lang === "en" ? "Whole project" : "全项目合计", d.total), ...d.stages.map((r) => line(stageName(state, r.stage!, lang), r))];
  return { key: "remaining", name: sheetName(L.remaining[lang]), header: H.remaining[lang], rows, widths: [20, 8, 8, 8, 8, 8, 8], styles: [{ r: 0, c: 0, s: "total" }], freezeCols: 1 };
}

export { MARK_TEXT };

/** 成员页「导出我的记录」：我的任务 · 工时 · 活力点流水。 */
export function memberRecord(state: WorldState, memberId: Id, lang: Lang = "zh"): ReportTable[] {
  const idx = indexOf(state);
  const ledger = idx.ledgerByMember.get(memberId) ?? [];
  const pointsByTask = new Map<Id, number>();
  for (const l of ledger) if (l.taskId) pointsByTask.set(l.taskId, (pointsByTask.get(l.taskId) ?? 0) + l.points);
  const mine = idx.tasks.filter((t) => t.assigneeId === memberId || (idx.subsByTask.get(t.id) ?? []).some((s) => s.byMemberId === memberId));
  const tasks: CellValue[][] = mine.map((t) => {
    const v = taskView(state, t)!;
    const subs = idx.subsByTask.get(t.id) ?? [];
    const last = subs[subs.length - 1];
    return [v.project.name, phraseText(v.labelP, lang), statusText(t.status, lang), last ? v2(last.versionNo) : null, last ? localDate(last.at) : null, t.passedAt ? localDate(t.passedAt) : null, pointsByTask.get(t.id) ?? null];
  });
  const byStage = new Map<string, { n: number; hours: number; points: number }>();
  for (const l of ledger) {
    const t = l.taskId ? idx.taskById.get(l.taskId) : undefined;
    const s = t ? idx.stageById.get(t.stageId) : undefined;
    const name = s ? stageName(state, s, lang) : lang === "en" ? "Other" : "其他";
    const cur = byStage.get(name) ?? { n: 0, hours: 0, points: 0 };
    if (l.kind === "task") cur.n += 1;
    cur.hours += l.hours;
    cur.points += l.points;
    byStage.set(name, cur);
  }
  const hours: CellValue[][] = Array.from(byStage.entries()).map(([name, x]) => [name, x.n, Math.round(x.hours * 10) / 10, Math.round(x.points * 10) / 10]);
  const flow: CellValue[][] = ledger.map((l) => {
    const t = l.taskId ? idx.taskById.get(l.taskId) : undefined;
    return [localDate(l.at), lang === "en" ? LEDGER_EN[l.kind] : LEDGER_KIND_LABEL[l.kind], t ? phraseText(taskView(state, t)?.titleP ?? null, lang) || null : null, l.hours, l.factor, l.quality, l.points, ledgerNote(l.note, l.kind, t ? taskView(state, t)?.labelP ?? null : null, lang)];
  });
  const myWork: CellValue[][] = workOfMember(state, memberId).map(({ taskId, entry }) => {
    const t = idx.taskById.get(taskId);
    return [entry.date, t ? phraseText(taskView(state, t)?.titleP ?? null, lang) || null : null, entry.hours, entry.note];
  });
  return [
    { key: "myTasks", name: sheetName(L.myTasks[lang]), header: H.myTasks[lang], rows: tasks, widths: [14, 30, 10, 10, 12, 12, 8], styles: [], freezeCols: 0 },
    { key: "myHours", name: sheetName(L.myHours[lang]), header: H.myHours[lang], rows: hours, widths: [20, 10, 10, 10], styles: [], freezeCols: 0 },
    { key: "myLedger", name: sheetName(L.myLedger[lang]), header: H.myLedger[lang], rows: flow, widths: [12, 10, 36, 8, 8, 8, 8, 20], styles: [], freezeCols: 0 },
    { key: "myWork", name: sheetName(L.myWork[lang]), header: H.myWork[lang], rows: myWork, widths: [12, 36, 8, 30], styles: [], freezeCols: 0 },
  ];
}

/** 流水的备注：记的是中文（「C009 · 中割 · B 层 超时收回」「自修出 v02」），English 表里按种类重说一遍。 */
function ledgerNote(note: string | null, kind: keyof typeof LEDGER_EN, label: Phrase | null, lang: Lang): string | null {
  if (!note || lang === "zh") return note;
  if (kind === "penalty") return label ? `${phraseText(label, "en")}: reclaimed after the deadline` : "Reclaimed after the deadline";
  const v = /v\d+/.exec(note)?.[0];
  if (kind === "self_fix") return v ? `Reviewer fixed it as ${v}` : "Reviewer fixed it";
  return note;
}

/** 文件名：「安娜的旅程-汇报-2026-10-23.xlsx」。 */
export function reportFileName(state: WorldState, projectId: Id, ext: "xlsx" | "csv", lang: Lang = "zh", table?: string): string {
  const p = projectById(state, projectId);
  const base = `${p?.code ?? "project"}-${lang === "en" ? "report" : "汇报"}${table ? `-${table}` : ""}-${todayOf(state)}`;
  return `${base.replace(/[\\/:*?"<>|\s]+/g, "-")}.${ext}`;
}

export function memberFileName(state: WorldState, memberId: Id, lang: Lang = "zh"): string {
  const m = memberById(state, memberId);
  return `${(m?.nickname ?? "member").replace(/[\\/:*?"<>|\s]+/g, "-")}-${lang === "en" ? "records" : "我的记录"}-${todayOf(state)}.xlsx`;
}
