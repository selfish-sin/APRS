/**
 * v1.5（SPEC §22）的界面：工种选择 · 工时登记 / 核实 · 项目的「工期」页 · 进度简报。
 */
import { Hint } from "@/components/ui/Hint";
import { useMemo, useState } from "react";
import { Icon } from "@/components/ui/icons";
import { Button } from "@/components/ui/Button";
import { Drawer } from "@/components/ui/Drawer";
import { StatusPill } from "@/components/ui/StatusPill";
import { TaskPill } from "./handoff";
import { isAdmin, isReviewer } from "@/domain/commands/core";
import type { Id, Phase, TaskRow } from "@/domain/model";
import { CRAFTS, MAX_CRAFTS, POSITION_GROUPS, POSITION_GROUP_LABEL, craftOf } from "@/domain/positions";
import { projectById, taskView, todayOf } from "@/domain/queries";
import { allBriefTable, briefTable, briefText, workTable } from "@/domain/report";
import { briefOf, workOf, workOfMember, workOfProject, type WorkSummary } from "@/domain/work";
import { U, useI18n } from "@/i18n/I18n";
import { saveToDevice } from "@/lib/download";
import { Link } from "@/lib/router";
import { useGuild } from "@/lib/store";
import { Empty, MemberLink, Stat, Tag, TextField, copyText } from "./bits";

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

// ---------------------------------------------------------------------------
// 工种
// ---------------------------------------------------------------------------

/** 工种的小标签（第一个标「主」）。 */
export function CraftChips({ crafts, max }: { crafts: string[] | undefined; max?: number }) {
  const { L, t2 } = useI18n();
  const list = (crafts ?? []).map((k) => craftOf(k)).filter((c): c is NonNullable<typeof c> => !!c);
  if (!list.length) return <span className="label">{L.work.craftsNone}</span>;
  const shown = max ? list.slice(0, max) : list;
  return (
    <span className="chips craft-chips" data-testid="craft-chips">
      {shown.map((c, i) => (
        <Tag key={c.key} tone={i === 0 ? "inverse" : undefined}>
          {i === 0 ? `${L.work.craftMain} · ` : ""}
          {t2(c.name)}
        </Tag>
      ))}
      {max && list.length > max ? <span className="label">+{list.length - max}</span> : null}
    </span>
  );
}

/** 选工种：按 统筹 / 前期 / 中期 / 后期 分组，点一下加 / 去掉；先点的排前面（第一个 = 主工种）。 */
export function CraftPicker({ value, onChange }: { value: string[]; onChange: (next: string[]) => void }) {
  const { L, t2 } = useI18n();
  return (
    <div className="stack" data-gap="small" data-testid="craft-picker">
      <span className="label">{L.work.craftsLead}</span>
      {POSITION_GROUPS.map((g) => (
        <div key={g} className="stack" data-gap="small">
          <span className="label">{t2(POSITION_GROUP_LABEL[g])}</span>
          <div className="chips">
            {CRAFTS.filter((c) => c.group === g).map((c) => {
              const i = value.indexOf(c.key);
              return (
                <button
                  key={c.key}
                  type="button"
                  className="ui-chip"
                  aria-pressed={i >= 0}
                  title={t2(c.desc)}
                  disabled={i < 0 && value.length >= MAX_CRAFTS}
                  onClick={() => onChange(i >= 0 ? value.filter((k) => k !== c.key) : [...value, c.key])}
                  data-testid={`craft-${c.key}`}
                >
                  {i === 0 ? `${L.work.craftMain} · ` : ""}
                  {t2(c.name)}
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

/** 管理员改别人的工种（自己的在「改资料」里改）。 */
export function CraftsDialog({ memberId, onClose }: { memberId: Id; onClose: () => void }) {
  const { world, dispatch, notify } = useGuild();
  const { L, f, err } = useI18n();
  const m = world.members[memberId];
  const [crafts, setCrafts] = useState<string[]>(m?.crafts ?? []);
  const [bio, setBio] = useState(m?.bio ?? "");
  const [error, setError] = useState<string | null>(null);
  if (!m) return null;
  return (
    <Drawer
      Type="Dialog"
      Title={f(L.work.editCraftsTitle, { name: m.nickname })}
      open
      onClose={onClose}
      actions={
        <>
          <Button Label={L.work.cancel} Style="Secondary" onClick={onClose} />
          <Button
            Label={L.work.save}
            Style="Accent"
            data-testid="crafts-save"
            onClick={() => {
              const r = dispatch("member.update", { memberId, crafts, bio }, { quiet: true });
              if (!r.ok) return setError(err(r.error));
              notify(L.member.saved, "Neutral");
              onClose();
            }}
          />
        </>
      }
    >
      <div className="stack" data-gap="small">
        <CraftPicker value={crafts} onChange={setCrafts} />
        <TextField label={L.work.bio} hint={L.work.bioHint} value={bio} maxLength={80} onChange={(e) => setBio(e.target.value)} />
        {error ? <p className="error-text">{error}</p> : null}
      </div>
    </Drawer>
  );
}

// ---------------------------------------------------------------------------
// 工时登记 · 核实
// ---------------------------------------------------------------------------

/** 能不能给这张任务登记：做的人（接着的 · 交过版本的）或管理员。 */
export function canLogWork(task: TaskRow, meId: Id, admin: boolean, submittedBy: (Id | null)[]): boolean {
  if (admin) return !!task.assigneeId || submittedBy.length > 0 || task.status === "passed";
  return task.assigneeId === meId || submittedBy.includes(meId);
}

export function LogWorkDialog({ taskId, onClose }: { taskId: Id; onClose: () => void }) {
  const { world, me, dispatch, notify } = useGuild();
  const { L, f, pt, err, date: fmtDate, num } = useI18n();
  const task = world.tasks[taskId];
  const view = task ? taskView(world, task) : null;
  const [day, setDay] = useState(todayOf(world));
  const [hours, setHours] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  if (!task || !view) return null;
  const admin = isAdmin(me);
  const doer = task.assigneeId ?? (Object.values(world.submissions).find((s) => s.taskId === task.id && s.byMemberId)?.byMemberId ?? null);
  const forOther = admin && doer && doer !== me.id ? doer : undefined;
  const entries = task.worklog ?? [];
  const label = pt(view.labelP);
  const add = () => {
    const r = dispatch("task.log_work", { taskId, date: day, hours: Number(hours), note: note || null, ...(forOther ? { memberId: forOther } : {}) }, { quiet: true });
    if (!r.ok) return setError(err(r.error));
    setError(null);
    notify(f(L.work.logged, { date: fmtDate(day), hours: num(Number(hours)) }));
    setHours("");
    setNote("");
  };
  return (
    <Drawer Type="Dialog" Title={f(L.work.logWorkTitle, { label })} Body={L.work.logWorkBody} open onClose={onClose} actions={<Button Label={L.work.close} Style="Secondary" onClick={onClose} />}>
      <div className="stack" data-gap="small" data-testid="log-work">
        <form
          className="stack"
          data-gap="small"
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
        >
          <div className="row" data-wrap="yes">
            <TextField label={L.work.date} type="date" value={day} max={todayOf(world)} onChange={(e) => setDay(e.target.value)} data-testid="work-date" />
            <TextField label={L.work.hours} hint={L.work.hoursHint} type="number" inputMode="decimal" min={0.1} max={24} step={0.1} value={hours} onChange={(e) => setHours(e.target.value)} data-testid="work-hours" />
          </div>
          <TextField label={L.work.whatDid} value={note} maxLength={60} onChange={(e) => setNote(e.target.value)} data-testid="work-note" />
          <div className="form-actions">
            <Button Label={L.work.add} Style="Accent" type="submit" disabled={!hours} data-testid="work-add" />
          </div>
          {error ? <p className="error-text">{error}</p> : null}
        </form>
        <span className="label">{L.work.entries}</span>
        {entries.length === 0 ? (
          <p className="muted">{L.work.entriesEmpty}</p>
        ) : (
          <ul className="list" data-testid="work-entries">
            {[...entries].reverse().map((e) => (
              <li key={e.id}>
                <div className="list-main">
                  <span className="t-body-14m">
                    {fmtDate(e.date)} · <span className="num">{f(L.work.hoursN, { n: num(e.hours) })}</span>
                  </span>
                  <span className="label">
                    <MemberLink member={world.members[e.memberId]} />
                    {e.note ? (
                      <>
                        {" · "}
                        <U>{e.note}</U>
                      </>
                    ) : null}
                  </span>
                </div>
                {e.memberId === me.id || admin ? (
                  <Button
                    Label={L.work.remove}
                    Size="Small"
                    Style="Ghost"
                    onClick={() => {
                      const r = dispatch("task.unlog_work", { taskId, entryId: e.id }, { quiet: true });
                      if (r.ok) notify(L.work.removed, "Neutral");
                      else setError(err(r.error));
                    }}
                  />
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Drawer>
  );
}

function ConfirmWorkDialog({ w, onClose }: { w: WorkSummary; onClose: () => void }) {
  const { world, dispatch, notify } = useGuild();
  const { L, f, pt, err, num } = useI18n();
  const view = taskView(world, w.task);
  const [hours, setHours] = useState(String(w.check?.hours ?? w.final ?? w.estimate));
  const [note, setNote] = useState(w.check?.note ?? "");
  const [error, setError] = useState<string | null>(null);
  const h = (n: number | null | undefined) => (n === null || n === undefined ? "—" : f(L.work.h, { n: num(n) }));
  return (
    <Drawer
      Type="Dialog"
      Title={f(L.work.confirmTitle, { label: view ? pt(view.labelP) : "" })}
      Body={f(L.work.confirmBody, { estimate: h(w.estimate), logged: w.entries ? h(w.logged) : "—", software: h(w.software?.hours) })}
      open
      onClose={onClose}
      actions={
        <>
          {w.check ? (
            <Button
              Label={L.work.unconfirm}
              Style="Ghost"
              onClick={() => {
                const r = dispatch("task.check_work", { taskId: w.task.id, hours: null }, { quiet: true });
                if (!r.ok) return setError(err(r.error));
                onClose();
              }}
            />
          ) : null}
          <Button Label={L.work.cancel} Style="Secondary" onClick={onClose} />
          <Button
            Label={L.work.confirm}
            Style="Accent"
            data-testid="work-confirm-save"
            onClick={() => {
              const r = dispatch("task.check_work", { taskId: w.task.id, hours: Number(hours), note: note || null }, { quiet: true });
              if (!r.ok) return setError(err(r.error));
              notify(f(L.work.confirmed, { hours: num(Number(hours)) }));
              onClose();
            }}
          />
        </>
      }
    >
      <div className="stack" data-gap="small">
        <TextField label={L.work.hours} type="number" inputMode="decimal" min={0} step={0.1} value={hours} onChange={(e) => setHours(e.target.value)} data-testid="work-confirm-hours" />
        <TextField label={L.work.confirmNote} value={note} maxLength={120} onChange={(e) => setNote(e.target.value)} />
        {error ? <p className="error-text">{error}</p> : null}
      </div>
    </Drawer>
  );
}

type WorkFilter = "all" | "flagged" | "unlogged" | "checked";

/** 项目页「工期」标签：每张碰过的任务一行。 */
export function WorkTab({ projectId }: { projectId: Id }) {
  const { world, me } = useGuild();
  const { L, f, ph, pt, num, date: fmtDate, stage: stageEl, lang } = useI18n();
  const data = useMemo(() => workOfProject(world, projectId), [world, projectId]);
  const project = projectById(world, projectId);
  const [filter, setFilter] = useState<WorkFilter>("all");
  const [logging, setLogging] = useState<Id | null>(null);
  const [confirming, setConfirming] = useState<WorkSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!project) return null;
  const reviewer = isReviewer(me);
  const admin = isAdmin(me);
  const rows = data.rows.filter((w) => (filter === "all" ? true : filter === "flagged" ? w.flags.some((x) => x !== "unlogged") : filter === "unlogged" ? w.flags.includes("unlogged") : !!w.check));
  const h = (n: number | null | undefined) => (n === null || n === undefined ? "—" : f(L.work.h, { n: num(n) }));
  const t = data.totals;
  const exportIt = async () => {
    setError(null);
    const table = workTable(world, projectId, lang);
    if (!table) return;
    const { tablesToXlsx } = await import("@/lib/sheets/write");
    const bytes = await tablesToXlsx([table]);
    const name = `${project.code}-${lang === "en" ? "hours" : "工期核实"}-${todayOf(world)}.xlsx`;
    const r = await saveToDevice(name, new Blob([new Uint8Array(bytes)], { type: XLSX_MIME }));
    if (!r.ok && r.reason !== "declined") setError(pt(r.message));
  };
  return (
    <section className="card" aria-labelledby="work-title" data-testid="work-tab">
      <div className="row" data-justify="between">
        <div className="title-row">
          <h2 id="work-title" className="t-section-24">
            <Icon of="clock" className="h-icon" />
            {L.work.workTitle}
          </h2>
          <Hint>
            {L.work.workLead}
            <br />
            {L.work.workRules}
          </Hint>
        </div>
        <Button Label={L.work.exportXlsx} Icon="download" Size="Small" Style="Secondary" onClick={exportIt} data-testid="work-export" />
      </div>
      <div className="stats">
        <Stat label={L.work.estimate} icon="layers" value={h(t.estimate)} />
        <Stat label={L.work.loggedH} icon="clock" value={h(t.logged)} />
        <Stat label={L.work.checked} icon="check" value={h(t.checked)} />
        <Stat label={L.work.flags} icon="alert" value={f(L.work.tasksFlagged, { n: t.flagged })} testId="work-flagged" />
        <Stat label={L.work.filterUnlogged} icon="question" value={f(L.work.tasksN, { n: t.unlogged })} />
      </div>
      <div className="chips" role="group">
        {(["all", "flagged", "unlogged", "checked"] as WorkFilter[]).map((k) => (
          <button key={k} type="button" className="ui-chip" aria-pressed={filter === k} onClick={() => setFilter(k)} data-testid={`work-filter-${k}`}>
            {k === "all" ? L.work.filterAll : k === "flagged" ? L.work.filterFlagged : k === "unlogged" ? L.work.filterUnlogged : L.work.filterChecked}
          </button>
        ))}
      </div>
      {error ? <p className="error-text">{error}</p> : null}
      {data.rows.length === 0 ? (
        <Empty>{L.work.workEmpty}</Empty>
      ) : rows.length === 0 ? (
        <Empty>{L.work.workNone}</Empty>
      ) : (
        <div className="table-scroll">
          <table className="data" data-testid="work-table">
            <thead>
              <tr>
                <th>{L.work.task}</th>
                <th>{L.work.doer}</th>
                <th>{L.work.status}</th>
                <th className="num">{L.work.estimate}</th>
                <th className="num">{L.work.loggedH}</th>
                <th className="num">{L.work.software}</th>
                <th className="num">{L.work.checked}</th>
                <th>{L.work.flags}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((w) => {
                const v = taskView(world, w.task);
                const subsBy = Object.values(world.submissions)
                  .filter((s) => s.taskId === w.task.id)
                  .map((s) => s.byMemberId);
                const doerId = w.task.assigneeId ?? subsBy.find(Boolean) ?? null;
                return (
                  <tr key={w.task.id} data-testid="work-row">
                    <td>
                      {v?.cut ? <Link to={`/cut/${v.cut.id}`}>{ph(v.labelP)}</Link> : v ? ph(v.labelP) : stageEl(project.group, w.stage)}
                    </td>
                    <td>{w.task.outsourced ? <U>{w.task.outsourceName ?? ""}</U> : <MemberLink member={doerId ? world.members[doerId] : null} />}</td>
                    <td>
                      <TaskPill task={w.task} />
                    </td>
                    <td className="num">{h(w.estimate)}</td>
                    <td className="num">
                      {w.entries ? h(w.logged) : "—"}
                      {w.lastLogged ? <span className="label"> · {fmtDate(w.lastLogged)}</span> : null}
                    </td>
                    <td className="num" title={w.software ? f(L.work.softwareNote, { file: w.software.fileName }) : undefined}>
                      {h(w.software?.hours)}
                      {w.software?.delta ? <span className="label"> · {f(L.work.softwareDelta, { n: num(w.software.delta) })}</span> : null}
                    </td>
                    <td className="num">
                      {w.check ? (
                        <span title={f(L.work.byWho, { name: world.members[w.check.byMemberId]?.nickname ?? "" })}>
                          {h(w.check.hours)}
                          {w.check.note ? (
                            <span className="label">
                              {" · "}
                              <U>{w.check.note}</U>
                            </span>
                          ) : null}
                        </span>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td>
                      {w.flags.map((fl) => (
                        <Tag key={fl} tone={fl === "unlogged" ? "warning" : "danger"}>
                          {L.work.flag[fl]}
                        </Tag>
                      ))}
                    </td>
                    <td>
                      <div className="row" data-wrap="yes">
                        {canLogWork(w.task, me.id, admin, subsBy) ? <Button Label={L.work.logWork} Icon="clock" Size="Small" Style="Ghost" onClick={() => setLogging(w.task.id)} /> : null}
                        {reviewer ? <Button Label={L.work.confirm} Size="Small" Style="Secondary" onClick={() => setConfirming(w)} data-testid="work-confirm" /> : null}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {logging ? <LogWorkDialog taskId={logging} onClose={() => setLogging(null)} /> : null}
      {confirming ? <ConfirmWorkDialog w={workOf(world, world.tasks[confirming.task.id]) ?? confirming} onClose={() => setConfirming(null)} /> : null}
    </section>
  );
}

/** 成员页：登记的工时（这个月 · 一共 · 最近几条）。 */
export function MemberWorkCard({ memberId, self }: { memberId: Id; self: boolean }) {
  const { world } = useGuild();
  const { L, f, ph, num, date: fmtDate } = useI18n();
  const list = useMemo(() => workOfMember(world, memberId), [world, memberId]);
  const month = todayOf(world).slice(0, 7);
  const sum = (xs: typeof list) => Math.round(xs.reduce((s, x) => s + x.entry.hours, 0) * 10) / 10;
  const days = new Set(list.map((x) => x.entry.date)).size;
  return (
    <section className="card" aria-labelledby="mywork-title" data-testid="member-work">
      <h2 id="mywork-title" className="t-heading-18">
        <Icon of="clock" className="h-icon" />
        {self ? L.work.myWork : L.work.memberWork}
      </h2>
      {list.length === 0 ? (
        <Empty>{L.work.myWorkEmpty}</Empty>
      ) : (
        <>
          <div className="stats">
            <Stat label={L.work.thisMonth} icon="calendar" value={f(L.work.h, { n: num(sum(list.filter((x) => x.entry.date.startsWith(month)))) })} />
            <Stat label={L.work.total} icon="clock" value={f(L.work.h, { n: num(sum(list)) })} />
            <Stat label={L.work.date} icon="calendar" value={f(L.work.daysN, { n: days })} />
          </div>
          <ul className="list">
            {list.slice(0, 8).map(({ taskId, entry }) => {
              const t = world.tasks[taskId];
              const v = t ? taskView(world, t) : null;
              return (
                <li key={`${taskId}:${entry.id}`}>
                  <div className="list-main">
                    <span>
                      {v ? (
                        <Link to={v.cut ? `/cut/${v.cut.id}` : `/project/${v.project.id}`}>
                          {v.project.code} {ph(v.labelP)}
                        </Link>
                      ) : (
                        "—"
                      )}
                    </span>
                    <span className="label">
                      {fmtDate(entry.date)}
                      {entry.note ? (
                        <>
                          {" · "}
                          <U>{entry.note}</U>
                        </>
                      ) : null}
                    </span>
                  </div>
                  <span className="list-meta num">{f(L.work.h, { n: num(entry.hours) })}</span>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// 进度简报
// ---------------------------------------------------------------------------

export function BriefDialog({ projectId, onClose }: { projectId: Id; onClose: () => void }) {
  const { world, notify } = useGuild();
  const { L, f, pt, num, date: fmtDate, monthDay, stage: stageEl, lang } = useI18n();
  const b = useMemo(() => briefOf(world, projectId), [world, projectId]);
  const project = projectById(world, projectId);
  const text = useMemo(() => briefText(world, projectId, lang) ?? "", [world, projectId, lang]);
  const [error, setError] = useState<string | null>(null);
  if (!b || !project) return null;
  const overall = b.counts.tasks ? b.counts.passed / b.counts.tasks : 0;
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  const copy = async () => {
    if (await copyText(text)) notify(L.work.copied);
    else setError(L.work.copyFailed);
  };
  const exportIt = async () => {
    setError(null);
    const tables = [briefTable(world, projectId, lang), workTable(world, projectId, lang)].filter((x): x is NonNullable<typeof x> => !!x);
    const { tablesToXlsx } = await import("@/lib/sheets/write");
    const bytes = await tablesToXlsx(tables);
    const name = `${project.code}-${lang === "en" ? "brief" : "进度简报"}-${b.today}.xlsx`;
    const r = await saveToDevice(name, new Blob([new Uint8Array(bytes)], { type: XLSX_MIME }));
    if (!r.ok) {
      if (r.reason !== "declined") setError(pt(r.message));
      return;
    }
    notify(f(L.work.exportedBrief, { name }));
  };
  return (
    <Drawer
      Type="Dialog"
      Title={f(L.work.briefTitle, { project: project.name })}
      Body={L.work.briefLead}
      open
      onClose={onClose}
      actions={
        <>
          <Button Label={L.work.close} Style="Secondary" onClick={onClose} />
          <Button Label={L.work.copyText} Icon="copy" Style="Secondary" onClick={copy} data-testid="brief-copy" />
          <Button Label={L.work.exportXlsx} Icon="download" Style="Accent" onClick={exportIt} data-testid="brief-export" />
        </>
      }
    >
      <div className="stack" data-gap="small" data-testid="brief">
        <div className="stats">
          <Stat label={L.work.phaseNow} icon="workflow" value={L.work.phase[b.phase]} testId="brief-phase" />
          <Stat label={L.work.overallLabel} icon="clock" value={pct(overall)} />
          <Stat label={L.work.lastEntry} icon="calendar" value={b.lastDate ? monthDay(b.lastDate) : L.work.lastEntryNone} testId="brief-last" />
          <Stat label={L.work.sinceLabel} icon="calendar" value={b.sinceLast === null ? "—" : b.sinceLast === 0 ? L.work.today : f(L.work.daysAgo, { n: b.sinceLast })} />
        </div>
        <div className="brief-phases">
          {b.phases.map((p) => (
            <div key={p.phase} className="stack" data-gap="small">
              <div className="row" data-justify="between">
                <span className="t-body-14m">{L.work.phase[p.phase as Phase]}</span>
                <span className="label num">
                  {p.passed} / {p.total} · {pct(p.progress)}
                </span>
              </div>
              <div className="xp-bar" aria-hidden="true">
                <div className="xp-fill" style={{ width: pct(p.progress) }} />
              </div>
            </div>
          ))}
        </div>
        <span className="label">
          {f(L.work.waiting, { submitted: b.counts.submitted, returned: b.counts.returned, stuck: b.counts.stuck })} · {f(L.work.plan, { start: fmtDate(b.plan.startOn), end: fmtDate(b.plan.planEndOn) })} ·{" "}
          {b.plan.overdue ? L.work.pastPlan : f(L.work.planWeek, { week: b.plan.week, weeks: b.plan.weeks })}
        </span>
        <span className="label">{f(L.work.workLine, { estimate: num(b.work.estimate), logged: num(b.work.logged), checked: num(b.work.checked) })}</span>
        <span className="t-body-14m">{L.work.inProgress}</span>
        {b.current.length === 0 ? (
          <p className="muted">{L.work.inProgressNone}</p>
        ) : (
          <ul className="list">
            {b.current.map((s) => (
              <li key={s.stage.id}>
                <div className="list-main">
                  <span>
                    {stageEl(project.group, s.stage)} {s.late ? <Tag tone="danger">{L.work.behind}</Tag> : null}
                  </span>
                  <span className="label">{s.lastDate ? f(L.work.stageLast, { date: fmtDate(s.lastDate) }) : L.work.lastEntryNone}</span>
                </div>
                <span className="list-meta num">
                  {s.passed} / {s.total}
                </span>
              </li>
            ))}
          </ul>
        )}
        <details>
          <summary className="label">{L.work.copyText}</summary>
          <pre className="brief-text" data-testid="brief-text">
            {text}
          </pre>
        </details>
        {error ? <p className="error-text">{error}</p> : null}
      </div>
    </Drawer>
  );
}

/** 项目列表：所有项目一张表。 */
export function ExportAllBriefs() {
  const { world, notify } = useGuild();
  const { L, f, pt, lang } = useI18n();
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <Button
        Label={L.work.exportAll}
        Icon="download"
        Style="Secondary"
        data-testid="brief-export-all"
        onClick={async () => {
          setError(null);
          const { tablesToXlsx } = await import("@/lib/sheets/write");
          const tables = [allBriefTable(world, lang)];
          for (const p of Object.values(world.projects)) {
            if (p.archivedAt) continue;
            const t = briefTable(world, p.id, lang);
            if (t) tables.push({ ...t, name: `${p.code} ${t.name}`.replace(/[\\/?*[\]:]/g, " ").slice(0, 31) });
          }
          const bytes = await tablesToXlsx(tables);
          const name = `${lang === "en" ? "all-briefs" : "全部项目简报"}-${todayOf(world)}.xlsx`;
          const r = await saveToDevice(name, new Blob([new Uint8Array(bytes)], { type: XLSX_MIME }));
          if (!r.ok) {
            if (r.reason !== "declined") setError(pt(r.message));
            return;
          }
          notify(f(L.work.exportedBrief, { name }));
        }}
      />
      {error ? <span className="error-text">{error}</span> : null}
    </>
  );
}
