/**
 * 第一层 · 项目页（SPEC §17.1）：默认是环节路线；页内标签：
 *   环节（默认）· 卡 × 环节（原来的三关地图 + 网格）· 排期 · 资料库 · 项目动态 · 项目档案。
 * 零日的项目进开局向导（§17.4）。点路线上任何一行 → 第二层环节页。
 */
import { Hint } from "@/components/ui/Hint";
import { Icon, type IconName } from "@/components/ui/icons";
import { SpecialPanel } from "@/components/app/special";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/Button";
import { StatusPill } from "@/components/ui/StatusPill";
import { TaskPill } from "@/components/app/handoff";
import { Empty, MemberAvatar, Tag } from "@/components/app/bits";
import { Board, StatusLegend } from "@/components/app/board";
import { MapLegend, StageMap } from "@/components/app/stage";
import { TaskDrawer } from "@/components/app/task";
import { ScheduleView } from "@/components/app/flex";
import { ReportDialog } from "@/components/app/report";
import { BriefDialog, WorkTab } from "@/components/app/work";
import { RouteHeadline, StageRouteView } from "@/components/app/route";
import { ThreadBody } from "@/components/app/thread";
import { ProjectTimelineCard } from "./ProjectSetup";
import { ProjectProfile } from "./ProjectProfile";
import { ZeroWizard } from "./ZeroWizard";
import { LibraryPage } from "./Library";
import { isAdmin, isReviewer } from "@/domain/commands/core";
import { AuditTab } from "./Audit";
import { periodsPath } from "./AuditPeriods";
import { unalignedWrites } from "@/domain/check/align";
import { memoryReadModel } from "@/domain/readmodel";
import { DeliveryWall, useDeliveries, WallViewer, type WallPick } from "@/components/audit/wall";
import type { DeliveryMark } from "@/domain/audit/deliveries";
import type { ProjectRow, TaskRow } from "@/domain/model";
import { gridOf, pipelineOf, projectById, type GridFilter } from "@/domain/queries";
import { U, useI18n } from "@/i18n/I18n";
import { Link, navigate, useRoute } from "@/lib/router";
import { useGuild } from "@/lib/store";
import { NotFound } from "./NotFound";

const FILTERS: GridFilter[] = ["all", "mine", "review", "stuck"];
export const PROJECT_TABS = ["route", "grid", "schedule", "work", "library", "activity", "profile", "audit"] as const;
export type ProjectTab = (typeof PROJECT_TABS)[number];
const TAB_ICON: Record<ProjectTab, IconName> = { route: "workflow", grid: "grid", schedule: "calendar", work: "clock", library: "folder", activity: "pulse", profile: "contract", audit: "checklist" };

export function ProjectPage() {
  const { world, me, now } = useGuild();
  const { L, f, date } = useI18n();
  const route = useRoute();
  const id = route.segments[1];
  const [reporting, setReporting] = useState(false);
  const [briefing, setBriefing] = useState(false);
  const project = projectById(world, id);
  const pipeline = useMemo(() => (project ? pipelineOf(world, project.id) : null), [world, project]);
  // 写回了、那一期还没对齐的（§20.7）：项目页上标「待对齐」
  const unaligned = useMemo(() => (project && me ? unalignedWrites(memoryReadModel(world), project.id, me.id, now) : []), [world, project, me, now]);
  if (!project || !pipeline) return <NotFound what="project" />;
  if (project.status === "zero") return <ZeroWizard project={project} />;
  const q = route.query.get("tab");
  const inAudit = route.segments[2] === "audit";
  const auditId = inAudit ? route.segments[3] ?? null : null;
  const tab: ProjectTab = inAudit ? "audit" : PROJECT_TABS.find((t) => t === q) ?? (route.query.get("view") === "schedule" ? "schedule" : "route");
  const admin = isAdmin(me);
  // 「盘点」管理员 · 审核员看得到（SPEC §18.2）
  const tabs = PROJECT_TABS;
  // 特殊需求（§24）：在「环节」页一直在；别的页有没处理好的才显示
  const hasOpenSpecial = (project.specials ?? []).some((e) => !e.done);
  const label: Record<ProjectTab, string> = { route: L.route.tabs.route, grid: L.route.tabs.grid, schedule: L.route.tabs.schedule, work: L.work.workTitle, library: L.route.tabs.library, activity: L.route.tabs.activity, profile: L.route.tabs.profile, audit: L.audit.tab };
  const tabHref = (t: ProjectTab) => (t === "route" ? `/project/${project.id}` : t === "audit" ? `/project/${project.id}/audit` : `/project/${project.id}?tab=${t}`);

  return (
    <>
      <div className="page-head">
        <div className="page-head-text">
          <div className="crumbs">
            <Link to="/projects">{L.project.projects}</Link>
            <span>/</span>
            <span>{project.code}</span>
          </div>
          <h1 className="t-title-32">
            <U>{project.name}</U>
          </h1>
          <div className="row">
            <Tag>{L.labels.group[project.group]}</Tag>
            <span className="num t-body-14m">{project.code}</span>
            <span className="label">
              {project.episode} · {project.scene} · {date(project.startOn)} → {date(project.planEndOn)}
            </span>
            {pipeline.overdue ? <Tag tone="danger">{L.project.overdue}</Tag> : null}
            <Tag tone={project.status === "active" ? "sky" : undefined}>{L.labels.projectStatus[project.status]}</Tag>
            {unaligned.map((a) =>
              isReviewer(me) ? (
                <Link key={a.period.id} to={periodsPath(project.id, a.period.id)} className="tag" data-tone="warning" data-testid="project-check-pending" aria-label={f(L.check.pendingTagAria, { period: a.period.id })}>
                  {f(L.check.pendingTag, { period: a.period.id })}
                </Link>
              ) : (
                <Tag key={a.period.id} tone="warning">
                  {f(L.check.pendingTag, { period: a.period.id })}
                </Tag>
              )
            )}
          </div>
          {tab !== "route" ? <RouteHeadline projectId={project.id} /> : null}
        </div>
        <div className="page-head-actions">
          {project.feishuRoot ? (
            <a href={project.feishuRoot} target="_blank" rel="noreferrer noopener" className="ui-button" data-style="Secondary" data-size="Medium">
              {L.project.feishuRoot}
            </a>
          ) : null}
          <Button Label={L.work.brief} Icon="page" Style="Secondary" onClick={() => setBriefing(true)} data-testid="brief-open" />
          <Button Label={L.project.exportReport} Icon="download" Style="Secondary" onClick={() => setReporting(true)} data-testid="report-open" />
        </div>
      </div>

      <div className="tabs project-tabs" role="tablist" aria-label={L.project.views}>
        {tabs.map((t) => (
          <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => navigate(tabHref(t), { replace: !(t === "audit" || inAudit) })} data-testid={`ptab-${t}`}>
            <Icon of={TAB_ICON[t]} />
            {label[t]}
          </button>
        ))}
      </div>

      {tab === "route" || hasOpenSpecial ? <SpecialPanel projectId={project.id} /> : null}
      {tab === "route" ? <StageRouteView projectId={project.id} /> : null}
      {tab === "grid" ? <GridTab project={project} /> : null}
      {tab === "schedule" ? (
        <section className="card" aria-labelledby="schedule-title">
          <div className="title-row">
            <h2 id="schedule-title" className="t-section-24">
              <Icon of="calendar" className="h-icon" />
              {L.project.scheduleTitle}
            </h2>
            <Hint>
              {L.project.scheduleLead}
              {admin ? L.project.scheduleAdmin : ""}
            </Hint>
          </div>
          <ScheduleView projectId={project.id} />
        </section>
      ) : null}
      {tab === "work" ? <WorkTab projectId={project.id} /> : null}
      {tab === "library" ? <LibraryPage projectId={project.id} embedded /> : null}
      {tab === "activity" ? <ActivityTab project={project} /> : null}
      {tab === "profile" ? <ProjectProfile project={project} /> : null}
      {tab === "audit" ? <AuditTab project={project} auditId={auditId} /> : null}

      {reporting ? <ReportDialog projectId={project.id} onClose={() => setReporting(false)} /> : null}
      {briefing ? <BriefDialog projectId={project.id} onClose={() => setBriefing(false)} /> : null}
    </>
  );
}

/** 「卡 × 环节」：原来的三关地图（点一个环节 → 环节页）+ 卡 × 环节网格。 */
function GridTab({ project }: { project: ProjectRow }) {
  const { world, me } = useGuild();
  const { L, f, r: rich, stageName, stage: stageEl } = useI18n();
  const [filter, setFilter] = useState<GridFilter>("all");
  const [task, setTask] = useState<TaskRow | null>(null);
  const pipeline = useMemo(() => pipelineOf(world, project.id), [world, project.id]);
  const grid = useMemo(() => gridOf(world, project.id, filter, me.id), [world, project.id, filter, me.id]);
  const route = useRoute();
  const deliveries = useDeliveries(project.id);
  const [mark, setMark] = useState<DeliveryMark | "all">("all");
  const [viewer, setViewer] = useState<WallPick | null>(null);
  if (!pipeline || !grid) return null;
  // 「卡 × 环节」默认是交付物墙（SPEC §18.6），能切回原来的文字网格
  const textGrid = route.query.get("grid") === "text";
  const switcher = (
    <div className="chips grid-switch" role="group" aria-label={L.audit.wallTitle}>
      <button type="button" className="ui-chip" aria-pressed={!textGrid} onClick={() => navigate(`/project/${project.id}?tab=grid`, { replace: true })} data-testid="grid-wall">
        {L.audit.wallView}
      </button>
      <button type="button" className="ui-chip" aria-pressed={textGrid} onClick={() => navigate(`/project/${project.id}?tab=grid&grid=text`, { replace: true })} data-testid="grid-text">
        {L.audit.textGrid}
      </button>
    </div>
  );
  if (!textGrid && deliveries)
    return (
      <>
        {switcher}
        <DeliveryWall d={deliveries} group={project.group} filter={mark} onFilter={setMark} onOpen={setViewer} initialSize="m" testId="project-wall" />
        {viewer ? <WallViewer d={deliveries} group={project.group} pick={viewer} onClose={() => setViewer(null)} /> : null}
      </>
    );
  const liveTask = task ? world.tasks[task.id] ?? null : null;
  const filterLabel: Record<GridFilter, string> = { all: L.project.filterAll, mine: L.project.filterMine, review: L.project.filterReview, stuck: L.project.filterStuck };
  return (
    <>
      {switcher}
      <section className="stack" data-gap="small" aria-labelledby="map-title">
        <div className="card-head">
          <h2 id="map-title" className="t-section-24">
            <Icon of="workflow" className="h-icon" />
            {rich(L.project.mapTitle, { pct: <span className="num">{Math.round(pipeline.progress * 100)}%</span> })}
          </h2>
          <MapLegend />
        </div>
        <StageMap pipeline={pipeline} onPick={(node) => navigate(`/project/${project.id}/stage/${node.stage.templateKey}`)} />
      </section>

      <section className="card" aria-labelledby="grid-title">
        <div className="card-head">
          <h2 id="grid-title" className="t-section-24">
            <Icon of="grid" className="h-icon" />
            {f(L.project.gridTitle, { unit: L.project.gridUnit[project.group] })}
          </h2>
          <div className="chips" role="tablist" aria-label={L.project.filter}>
            {FILTERS.map((id) => (
              <button key={id} type="button" className="ui-chip" aria-pressed={filter === id} onClick={() => setFilter(id)}>
                {filterLabel[id]}
              </button>
            ))}
          </div>
        </div>
        {grid.projectCells.length ? (
          <div className="stack" data-gap="small">
            <span className="label">{L.project.projectStages}</span>
            <div className="project-strip">
              {grid.projectCells.map((c) =>
                c.tasks.map((t) => (
                  <button
                    key={t.task.id}
                    type="button"
                    className="strip-item"
                    onClick={() => setTask(t.task)}
                    aria-label={f(L.project.stripAria, { stage: stageName(project.group, c.stage), status: L.labels.taskStatus[t.task.status] }) + (c.extras.length ? f(L.project.stripExtras, { n: c.extras.length }) : "")}
                  >
                    <TaskPill task={t.task} />
                    <span>{stageEl(project.group, c.stage)}</span>
                    {t.assignee ? <MemberAvatar member={t.assignee} size="20" /> : null}
                    {c.extras.length ? (
                      <span className="extra-count" title={f(L.project.extrasTitle, { n: c.extras.length })}>
                        {c.extras.length}
                      </span>
                    ) : null}
                  </button>
                ))
              )}
            </div>
          </div>
        ) : null}
        {grid.rows.length === 0 ? (
          <Empty action={<Button Label={L.project.seeAll} Size="Small" Style="Secondary" onClick={() => setFilter("all")} />}>
            {filter === "mine" ? L.project.emptyMine : filter === "review" ? L.project.emptyReview : filter === "stuck" ? L.project.emptyStuck : L.project.emptyCuts}
          </Empty>
        ) : (
          <Board grid={grid} />
        )}
        <div className="row" data-justify="between">
          <StatusLegend />
          {grid.hidden ? <span className="label">{f(L.project.hidden, { n: grid.hidden })}</span> : null}
        </div>
      </section>
      {liveTask ? <TaskDrawer task={liveTask} onClose={() => setTask(null)} /> : null}
    </>
  );
}

/** 「项目动态」：项目时间线（改项目的每一步）+ 项目上的意见和设定问题。 */
function ActivityTab({ project }: { project: ProjectRow }) {
  const { world } = useGuild();
  const { L } = useI18n();
  const threads = Object.values(world.threads).filter((t) => t.projectId === project.id && t.subjectType === "project" && !t.archivedAt);
  threads.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  return (
    <>
      <section className="card" aria-labelledby="pthreads-title">
        <h2 id="pthreads-title" className="t-heading-18">
          <Icon of="chat" className="h-icon" />
          {L.project.threadsTitle} <span className="count">{threads.length}</span>
        </h2>
        <ProjectThreadComposer projectId={project.id} />
        {threads.length === 0 ? (
          <Empty>{L.project.threadsEmpty}</Empty>
        ) : (
          <ul className="list">
            {threads.map((t) => (
              <li key={t.id}>
                <div className="list-main">
                  <ThreadBody thread={t} />
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
      <ProjectTimelineCard projectId={project.id} />
    </>
  );
}

function ProjectThreadComposer({ projectId }: { projectId: string }) {
  const { dispatch, notify } = useGuild();
  const { L, err } = useI18n();
  const [kind, setKind] = useState<"comment" | "setting">("comment");
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="stack"
      data-gap="small"
      onSubmit={(e) => {
        e.preventDefault();
        const r = dispatch("thread.open", { subjectType: "project", subjectId: projectId, kind, text }, { quiet: true });
        if (!r.ok) setError(err(r.error));
        else {
          setText("");
          setError(null);
          notify(kind === "setting" ? L.project.settingSent : L.project.left, "Neutral");
        }
      }}
    >
      <div className="row">
        <div className="chips">
          <button type="button" className="ui-chip" aria-pressed={kind === "comment"} onClick={() => setKind("comment")}>
            {L.project.comment}
          </button>
          <button type="button" className="ui-chip" aria-pressed={kind === "setting"} onClick={() => setKind("setting")}>
            {L.project.setting}
          </button>
        </div>
      </div>
      <textarea className="field-control" aria-label={L.project.writeComment} placeholder={kind === "setting" ? L.project.settingPlaceholder : L.project.commentPlaceholder} value={text} onChange={(e) => setText(e.target.value)} />
      {error ? <p className="error-text">{error}</p> : null}
      <div className="form-actions">
        <Button Label={L.project.leave} Size="Small" Style="Accent" type="submit" />
      </div>
    </form>
  );
}
