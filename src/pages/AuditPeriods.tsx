/**
 * 盘点页的「核对周期」视图（SPEC §20.5）：`#/project/<id>/audit?view=periods`。
 *   每期一行：进行中 · 等对齐 · 已对齐；点开是这一期的对照表（`&period=<编号>`）：
 *   我（和主检查员）· 导入的别人的那几份，每个作品 key 一行，归成 对不上 · 有新内容 · 没人对应 · 只核了名字 · 对应上了；
 *   「现在结束这一期」（管理员）·「导出核对文件」（.json + .md 一次两个）·「导入核对文件」（.json，也能粘贴文字）；
 *   对不上 / 写回了没对应上的：拍板 · 留着（写一句为什么）· 撤销这一条（管理员）。
 *   每次导出 / 导入 / 结束 / 处理，资料库里「核对记录 · <周期>」那一页加一段（复用资料页的命令）。
 * 导入不改项目；只有管理员（主检查员）能结束一期、拍板。
 */
import { useMemo, useRef, useState, type ReactNode } from "react";
import { Hint } from "@/components/ui/Hint";
import { Icon } from "@/components/ui/icons";
import { Button } from "@/components/ui/Button";
import { Drawer } from "@/components/ui/Drawer";
import { Empty, Tag } from "@/components/app/bits";
import { CheckBadge, PeriodStatusBadge } from "@/components/check/parts";
import { isAdmin, isReviewer } from "@/domain/commands/core";
import { alignmentOf, checkPeriodsOf, currentPeriod, CHECK_CLASSES, periodAlignments, type AlignRow, type Alignment, type CheckClass, type CheckSheet } from "@/domain/check/align";
import { buildCheckFile, checkCounts, checkFileName, checkFileText, clockWarnings, conclusionKey, liveEntries, readCheckFile, type CheckFile } from "@/domain/check/file";
import { checkBrief, type CheckBriefWords } from "@/domain/check/brief";
import { checkPeriodRules, kindAt, pendingSegment, periodDays } from "@/domain/check/period";
import { projectFacts } from "@/domain/audit/check";
import { shortContentHash } from "@/domain/audit/contentHash";
import { localDate, worldNow } from "@/domain/clock";
import type { CheckConclusion, CheckEntry, CheckPeriodRef, CheckRulingRow, Id, ProjectRow, WorldState } from "@/domain/model";
import { theWorld } from "@/domain/queries";
import { uc } from "@/domain/text";
import { memoryReadModel } from "@/domain/readmodel";
import { DICTS, U, useI18n } from "@/i18n/I18n";
import { fmt } from "@/i18n/core";
import { saveToDevice } from "@/lib/download";
import { appendCheckLog } from "@/lib/checkLog";
import { Link, navigate, useRoute } from "@/lib/router";
import { useGuild } from "@/lib/store";

type I18n = ReturnType<typeof useI18n>;

/** 「核对记录 · <周期>」两种语言的页名（找这一页时都认）。 */
const logTitles = (periodId: string) => (["zh", "en"] as const).map((l) => fmt(DICTS[l].check.log.pageTitle, { period: periodId }, l));

const periodsPath = (projectId: Id, periodId?: string) => `/project/${projectId}/audit?view=periods${periodId ? `&period=${encodeURIComponent(periodId)}` : ""}`;

export function CheckPeriodsView({ project }: { project: ProjectRow }) {
  const route = useRoute();
  const periodId = route.query.get("period");
  if (periodId) return <PeriodDetail project={project} periodId={periodId} />;
  return <PeriodList project={project} />;
}

/** 「每周一期」/「从 11月9日 起每天一期」。 */
function usePeriodKind(world: WorldState, now: string) {
  const rules = checkPeriodRules(theWorld(world));
  return { rules, kind: kindAt(rules, now), pending: pendingSegment(rules, now) };
}

// ---------------------------------------------------------------------------
// 周期列表
// ---------------------------------------------------------------------------

function PeriodList({ project }: { project: ProjectRow }) {
  const { world, me, now } = useGuild();
  const { L, f, monthDay } = useI18n();
  const list = useMemo(() => periodAlignments(memoryReadModel(world), project.id, me.id, now), [world, project.id, me.id, now]);
  const cur = useMemo(() => currentPeriod(memoryReadModel(world), project.id, now), [world, project.id, now]);
  const { kind, pending } = usePeriodKind(world, now);
  return (
    <section className="card check-periods" aria-labelledby="check-periods-title" data-testid="check-periods">
      <div className="card-head">
        <div className="stack" data-gap="tight">
          <div className="title-row">
            <h2 id="check-periods-title" className="t-section-24">
              <Icon of="calendar" className="h-icon" />
              {L.check.periodsTitle}
            </h2>
            <Hint>{L.check.periodsLead}</Hint>
          </div>
        </div>
        <div className="stack check-kind" data-gap="tight">
          <span className="t-body-14m" data-testid="check-kind-now">
            {f(L.check.kindNow, { kind: L.check.kind[kind] })}
          </span>
          {pending?.from ? <span className="label">{f(L.check.kindPending, { date: monthDay(localDate(pending.from)), kind: L.check.kind[pending.kind] })}</span> : null}
          {isAdmin(me) ? (
            <Link to="/admin?tab=rates" className="label" data-testid="check-kind-change">
              {L.check.changeKind} ›
            </Link>
          ) : null}
        </div>
      </div>
      {list.length ? (
        <ul className="check-period-list" aria-label={L.check.listAria}>
          {list.map((a) => (
            <PeriodRowItem key={a.period.id} project={project} a={a} current={a.period.id === cur.id} meId={me.id} />
          ))}
        </ul>
      ) : (
        <Empty>{L.check.periodsEmpty}</Empty>
      )}
    </section>
  );
}

function PeriodRowItem({ project, a, current, meId }: { project: ProjectRow; a: Alignment; current: boolean; meId: Id }) {
  const { L, f, monthDay } = useI18n();
  const days = periodDays(a.period);
  const mine = a.sheets.find((s) => s.inspectorId === meId)?.entries.length ?? 0;
  const imported = a.sheets.filter((s) => s.source === "import").length;
  const same = a.sheets.length > 1 && a.sameCode.every(Boolean);
  return (
    <li className="check-period-row" data-testid="check-period-row" data-period={a.period.id} data-status={a.status}>
      <div className="stack" data-gap="tight">
        <span className="row">
          <span className="t-heading-18 num">{a.period.id}</span>
          <PeriodStatusBadge status={a.status} />
          {current ? <Tag tone="sky">{L.check.current}</Tag> : null}
        </span>
        <span className="label">{f(L.check.periodRange, { from: monthDay(days.from), to: monthDay(days.to) })}</span>
        <span className="label check-period-counts">
          {[f(L.check.rowMine, { n: mine }), f(L.check.rowWritten, { n: a.written }), f(L.check.rowSheets, { n: imported })].join(" · ")}
          {a.pending ? <span data-tone="warning"> · {f(L.check.rowPending, { n: a.pending })}</span> : null}
          {same ? <span data-tone="success"> · {L.check.rowSame}</span> : null}
        </span>
      </div>
      <Link to={periodsPath(project.id, a.period.id)} className="ui-button" data-style="Secondary" data-size="Small" data-testid="check-period-open">
        {L.check.openTable}
      </Link>
    </li>
  );
}

// ---------------------------------------------------------------------------
// 一期的对照表
// ---------------------------------------------------------------------------

function conclusionText(c: CheckConclusion, project: ProjectRow, world: WorldState, i18n: I18n): string {
  const { L, f, stageName, cut } = i18n;
  if (c.verdict === "ok") return L.check.verdict.ok;
  if (c.verdict === "wrong") return `${L.check.verdict.wrong}${L.check.brief.parenOpen}${L.check.reason[c.reason ?? "other"]}${L.check.brief.parenClose}`;
  const p = c.place;
  const stage = p?.stageKey ? Object.values(world.stages).find((s) => s.projectId === project.id && s.templateKey === p.stageKey && !s.archivedAt) : undefined;
  const parts = [
    p?.cut != null ? cut({ number: p.cut, suffix: p.cutSuffix || null }, project.group) : null,
    stage ? stageName(project.group, stage) : p?.stageKey ?? null,
    p?.layer ? f(L.audit.layerTab, { layer: p.layer }) : null,
    p?.version != null ? `v${String(p.version).padStart(2, "0")}` : null,
  ].filter(Boolean);
  return `${L.check.verdict.moved} → ${parts.join(" · ")}`;
}

function briefWords(L: I18n["L"]): CheckBriefWords {
  const b = L.check.brief;
  return { ...b, reasons: L.check.reason, notes: [b.note1, b.note2] };
}

function timeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

interface ExportResult {
  jsonName: string;
  mdName: string;
  json: string;
  md: string;
  blocked: boolean;
}

function PeriodDetail({ project, periodId }: { project: ProjectRow; periodId: string }) {
  const { world, me, now, dispatch, notify } = useGuild();
  const i18n = useI18n();
  const { L, f, err, monthDay, dateTime } = i18n;
  const rm = useMemo(() => memoryReadModel(world), [world]);
  const period = useMemo(() => checkPeriodsOf(rm, project.id, now).find((p) => p.id === periodId) ?? null, [rm, project.id, now, periodId]);
  const al = useMemo(() => (period ? alignmentOf(rm, project.id, period, me.id, now) : null), [rm, project.id, period, me.id, now]);
  const [filter, setFilter] = useState<CheckClass | "all">("all");
  const [exported, setExported] = useState<ExportResult | null>(null);
  const [warn, setWarn] = useState<string | null>(null);
  const [paste, setPaste] = useState("");
  const [closing, setClosing] = useState(false);
  const [ruling, setRuling] = useState<{ row: AlignRow; action: "decide" | "keep" | "undo" } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const admin = isAdmin(me);
  const inspector = isReviewer(me);
  if (!period || !al) {
    return (
      <section className="card">
        <Empty action={<Link to={periodsPath(project.id)}>{L.check.back}</Link>}>{L.check.notFound}</Empty>
      </section>
    );
  }
  const days = periodDays(period);
  const cur = currentPeriod(rm, project.id, now);
  /** 这一刻的世界时间（store 里的 now 只在数据变了才更新；记录和导出要用点按钮的那一刻）。 */
  const freshNow = () => worldNow(theWorld(world));
  const isCurrent = cur.id === period.id;
  const log = (heading: string, texts: string[], state?: WorldState) => appendCheckLog({ dispatch, world: state ?? world, projectId: project.id, title: f(L.check.log.pageTitle, { period: period.id }), titles: logTitles(period.id), heading, texts });
  const who = (s: CheckSheet) => s.nickname;

  const doExport = async () => {
    const entries = liveEntries(rm, project.id, me.id, period);
    const at = freshNow();
    const file = buildCheckFile({ project: { id: project.id, code: project.code, name: project.name }, period, inspector: { memberId: me.id, nickname: me.nickname }, generatedAt: at, timeZone: timeZone(), entries });
    const jsonName = checkFileName(L.check.filePrefix, file, "json");
    const mdName = checkFileName(L.check.filePrefix, file, "md");
    const facts = projectFacts(rm, project.id);
    const md = checkBrief(file, jsonName, { cuts: facts?.cuts ?? [], stages: facts?.stages ?? [] }, briefWords(L));
    const json = checkFileText(file);
    const r1 = await saveToDevice(jsonName, new Blob([json], { type: "application/json" }));
    const r2 = r1.ok ? await saveToDevice(mdName, new Blob([md], { type: "text/markdown" })) : r1;
    const declined = !r2.ok && r2.reason === "declined";
    setExported({ jsonName, mdName, json, md, blocked: !r2.ok && !declined });
    if (!r2.ok) {
      notify(r2.message, declined ? "Neutral" : "Error");
      if (declined) return;
    } else notify(i18n.say((d) => d.check.exported, { json: uc(jsonName), md: uc(mdName) }));
    const c = checkCounts(file.entries);
    log(f(L.check.log.exportHead, { time: dateTime(at), who: me.nickname }), [f(L.check.log.exportBody, { code: file.checkCode, ...c, n: c.total, json: jsonName, md: mdName })]);
  };

  const importText = (text: string, fileName: string | null) => {
    const read = readCheckFile(text);
    if (!read.ok) return notify(err({ key: `check_file_${read.reason}`, message: L.check.readFail }), "Error");
    const file: CheckFile = read.file;
    const r = dispatch("check.import", { projectId: project.id, file, fileName }, { quiet: true });
    if (!r.ok) return notify(err(r.error), "Error");
    const at = r.entry?.worldAt ?? freshNow();
    const w = clockWarnings(file, at);
    setWarn(w.late || w.early ? f(L.check.clockWarn, w) : null);
    notify(i18n.say((d) => (r.created.replaced ? d.check.importedReplaced : d.check.imported), { who: uc(file.inspector.nickname), period: file.period.id }));
    // 记一笔：这一份和主检查员的比，对上了几条
    const target = checkPeriodsOf(memoryReadModel(r.state), project.id, at).find((p) => p.id === file.period.id);
    if (target) {
      const next = alignmentOf(memoryReadModel(r.state), project.id, target, me.id, at);
      const i = next.sheets.findIndex((s) => s.importId === r.created.importId);
      const keysOf = (cls: CheckClass) => next.rows.filter((x) => x.cls === cls && x.cells[i]).map((x) => x.key);
      const list = (keys: string[]) => keys.slice(0, 20).join(" · ") + (keys.length > 20 ? ` ${f(L.check.log.more, { n: keys.length - 20 })}` : "");
      const counts = { matched: 0, conflict: 0, newer: 0, alone: 0, nameOnly: 0 } as Record<CheckClass, number>;
      for (const x of next.rows) if (x.cells[i]) counts[x.cls] += 1;
      const texts = [f(L.check.log.importBody, { who: file.inspector.nickname, code: file.checkCode, same: next.sameCode[i] ? L.check.log.sameYes : L.check.log.sameNo, n: file.entries.length, ...counts })];
      if (keysOf("conflict").length) texts.push(f(L.check.log.conflictList, { list: list(keysOf("conflict")) }));
      if (keysOf("newer").length) texts.push(f(L.check.log.newerList, { list: list(keysOf("newer")) }));
      appendCheckLog({ dispatch, world: r.state, projectId: project.id, title: f(L.check.log.pageTitle, { period: file.period.id }), titles: logTitles(file.period.id), heading: f(L.check.log.importHead, { who: file.inspector.nickname, time: dateTime(at) }), texts });
    }
    if (file.period.id !== period.id) {
      notify(f(L.check.importedOther, { period: file.period.id }), "Neutral");
      navigate(periodsPath(project.id, file.period.id));
    }
  };

  const onPick = async (list: FileList | null) => {
    const file = list?.[0];
    if (!file) return;
    try {
      importText(await file.text(), file.name);
    } catch {
      notify(L.check.readFail, "Error");
    }
  };

  const doClose = () => {
    const r = dispatch("check.closePeriod", {}, { quiet: true });
    setClosing(false);
    if (!r.ok) return notify(err(r.error), "Error");
    notify(f(L.check.closed, { period: period.id }));
    const at = r.entry?.worldAt ?? freshNow();
    log(f(L.check.log.closeHead, { time: dateTime(at), who: me.nickname }), [f(L.check.log.closeBody, { period: period.id, time: dateTime(at) })], r.state);
  };

  const shown = al.rows.filter((r) => filter === "all" || r.cls === filter);
  const next = `${cur.baseId}.${cur.part + 1}`;
  return (
    <section className="stack check-detail" data-testid="check-detail" data-period={period.id} data-status={al.status}>
      <div className="check-detail-head">
        <div className="stack" data-gap="tight">
          <Link to={periodsPath(project.id)} className="label" data-testid="check-back">
            {L.check.back}
          </Link>
          <h2 className="t-section-24">
            <Icon of="calendar" className="h-icon" />
            <span className="num">{f(L.check.detailTitle, { period: period.id })}</span>
          </h2>
          <span className="row">
            <PeriodStatusBadge status={al.status} />
            <span className="label">{f(L.check.periodRange, { from: monthDay(days.from), to: monthDay(days.to) })}</span>
            {al.pending ? <Tag tone="warning">{f(L.check.rowPending, { n: al.pending })}</Tag> : null}
          </span>
          <span className="label">{L.check.statusLong[al.status]}</span>
        </div>
        {admin && isCurrent && !al.ended ? <Button Label={L.check.closeNow} Style="Secondary" onClick={() => setClosing(true)} data-testid="check-close" /> : null}
      </div>

      <div className="check-actions">
        {inspector ? (
          <section className="card" aria-labelledby="check-export-title" data-testid="check-export-card">
            <div className="title-row">
              <h3 id="check-export-title" className="t-heading-18">
                <Icon of="download" className="h-icon" />
                {L.check.exportTitle}
              </h3>
              <Hint>{L.check.exportLead}</Hint>
            </div>
            {!al.ended ? <p className="label" data-tone="warning">{L.check.exportOpen}</p> : null}
            <div className="form-actions">
              <Button Label={L.check.exportGo} Icon="download" Style="Accent" onClick={() => void doExport()} data-testid="check-export" />
            </div>
          </section>
        ) : null}
        {inspector ? (
          <section className="card" aria-labelledby="check-import-title" data-testid="check-import-card">
            <div className="title-row">
              <h3 id="check-import-title" className="t-heading-18">
                <Icon of="upload" className="h-icon" />
                {L.check.importTitle}
              </h3>
              <Hint>{L.check.importLead}</Hint>
            </div>
            <div className="form-actions">
              <Button Label={L.check.importPick} Icon="upload" Style="Secondary" onClick={() => fileInput.current?.click()} data-testid="check-import-pick" />
            </div>
            <input
              ref={fileInput}
              type="file"
              accept=".json,application/json"
              className="sr-only"
              tabIndex={-1}
              aria-hidden="true"
              data-testid="check-import-file"
              onChange={(e) => {
                void onPick(e.target.files);
                e.target.value = "";
              }}
            />
            <textarea className="field-control" rows={3} value={paste} onChange={(e) => setPaste(e.target.value)} aria-label={L.check.importPaste} placeholder={L.check.importPaste} data-testid="check-import-paste" />
            <div className="form-actions">
              <Button
                Label={L.check.importPasteGo}
                Style="Secondary"
                Size="Small"
                disabled={!paste.trim()}
                onClick={() => {
                  importText(paste, null);
                  setPaste("");
                }}
                data-testid="check-import-paste-go"
              />
            </div>
            {warn ? (
              <p className="label" data-tone="warning" role="status" data-testid="check-clock-warn">
                {warn}
              </p>
            ) : null}
          </section>
        ) : null}
      </div>

      {exported ? <ExportPreview result={exported} /> : null}

      <section className="card" aria-labelledby="check-sheets-title" data-testid="check-sheets">
        <h3 id="check-sheets-title" className="t-heading-18">
          <Icon of="checklist" className="h-icon" />
          {L.check.sheetsTitle}
        </h3>
        <ul className="check-sheets">
          {al.sheets.map((s, i) => (
            <li key={s.inspectorId} className="check-sheet" data-testid="check-sheet" data-source={s.source}>
              <span className="row">
                <span className="t-body-14m">
                  <U>{who(s)}</U>
                </span>
                {i === al.mainIndex ? <Tag tone="inverse">{L.check.sheetMain}</Tag> : null}
                <span className="label">{s.source === "live" ? L.check.sheetLive : f(L.check.sheetImport, { when: s.generatedAt ? dateTime(s.generatedAt) : "—", tz: s.timeZone ?? "—" })}</span>
              </span>
              <span className="row">
                <span className="label">{L.check.sheetCode}</span>
                <code className="check-code num" data-testid="check-code">
                  {s.checkCode}
                </code>
                <span className="label">{f(L.check.sheetCount, { n: s.entries.length })}</span>
                {i !== al.mainIndex ? (
                  al.sameCode[i] ? (
                    <Tag tone="success">{L.check.same}</Tag>
                  ) : (
                    <Tag>{L.check.notSame}</Tag>
                  )
                ) : null}
              </span>
            </li>
          ))}
        </ul>
        {al.sheets.length < 2 && al.written ? <p className="label">{L.check.onlyMine}</p> : null}
      </section>

      <section className="card check-table-card" aria-label={f(L.check.tableAria, { period: period.id })} data-testid="check-table-card">
        <div className="chips" role="group" aria-label={L.check.colCls}>
          <button type="button" className="ui-chip" aria-pressed={filter === "all"} onClick={() => setFilter("all")} data-testid="check-filter-all">
            {f(L.check.allFilter, { n: al.rows.length })}
          </button>
          {CHECK_CLASSES.map((c) => (
            <button key={c} type="button" className="ui-chip" aria-pressed={filter === c} onClick={() => setFilter(c)} data-testid={`check-filter-${c}`} title={L.check.clsLong[c]}>
              <CheckBadge kind={c} compact /> {L.check.cls[c]} <span className="num" data-testid={`check-count-${c}`}>{al.counts[c]}</span>
            </button>
          ))}
        </div>
        {al.rows.length ? (
          <div className="table-scroll">
            <table className="check-table" data-testid="check-table">
              <thead>
                <tr>
                  <th scope="col">{L.check.colKey}</th>
                  {al.sheets.map((s, i) => (
                    <th key={s.inspectorId} scope="col">
                      <U>{who(s)}</U>
                      {i === al.mainIndex ? <span className="label"> · {L.check.sheetMain}</span> : null}
                    </th>
                  ))}
                  <th scope="col">{L.check.colCls}</th>
                  <th scope="col">{L.check.colHandle}</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((row) => (
                  <tr key={row.key} data-testid="check-row" data-key={row.key} data-cls={row.cls} data-needs={row.needs ? "yes" : "no"} data-handled={row.handled ? "yes" : "no"}>
                    <th scope="row" className="check-key">
                      <span className="num" data-uc="">
                        {row.key}
                      </span>
                    </th>
                    {row.cells.map((c, i) => (
                      <td key={al.sheets[i].inspectorId}>
                        <CellView entry={c} project={project} world={world} />
                      </td>
                    ))}
                    <td>
                      <span className="stack" data-gap="tight">
                        <CheckBadge kind={row.cls} testId="check-row-cls" />
                        {row.cls === "newer" && row.newest !== null ? (
                          <span className="label" data-tone="warning">
                            {row.newest === al.mainIndex ? L.check.newerMine : i18n.r(L.check.newerTheirs, { who: <U>{al.sheets[row.newest].nickname}</U> })} · {L.check.oldNotCount}
                          </span>
                        ) : null}
                      </span>
                    </td>
                    <td>
                      <Handling row={row} project={project} admin={admin} onRule={(action) => setRuling({ row, action })} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty>{L.check.rowsEmpty}</Empty>
        )}
      </section>

      {closing ? (
        <Drawer
          Type="Dialog"
          Title={f(L.check.closeTitle, { period: period.id })}
          Body={f(L.check.closeBody, { next })}
          open
          onClose={() => setClosing(false)}
          actions={
            <>
              <Button Label={L.common.cancel} Style="Secondary" onClick={() => setClosing(false)} />
              <Button Label={L.check.closeGo} onClick={doClose} data-testid="check-close-go" />
            </>
          }
        />
      ) : null}
      {ruling ? <RuleDialog project={project} period={period} al={al} row={ruling.row} action={ruling.action} onClose={() => setRuling(null)} log={log} /> : null}
    </section>
  );
}

function CellView({ entry, project, world }: { entry: CheckEntry | null; project: ProjectRow; world: WorldState }) {
  const i18n = useI18n();
  const { L, f, dateTime } = i18n;
  if (!entry) return <span className="label check-cell-none">{L.check.cellNone}</span>;
  const tone = entry.verdict === "wrong" ? "danger" : entry.verdict === "moved" ? "warning" : "success";
  return (
    <span className="stack check-cell" data-gap="tight" data-verdict={entry.verdict}>
      <span className="t-body-14m" data-tone={tone}>
        {conclusionText(entry, project, world, i18n)}
      </span>
      <span className="label">{entry.contentHash ? f(L.check.cellHash, { h: shortContentHash(entry.contentHash) ?? "" }) : L.check.cellNameOnly}</span>
      <span className="label">{f(L.check.cellAt, { time: dateTime(entry.at) })}</span>
      {entry.mtime ? <span className="label">{f(L.check.cellMtime, { time: dateTime(entry.mtime) })}</span> : null}
      {entry.written ? <span className="label" data-tone="info">{f(L.check.cellWritten, { action: L.check.writtenAction[entry.written.action], time: dateTime(entry.written.at) })}</span> : null}
      {entry.note ? (
        <span className="label">
          <U>{entry.note}</U>
        </span>
      ) : null}
    </span>
  );
}

function rulingLine(r: CheckRulingRow, project: ProjectRow, world: WorldState, i18n: I18n): ReactNode {
  const { L, r: rich, dateTime } = i18n;
  const who = world.members[r.byMemberId]?.nickname ?? "—";
  const c = r.decided ? conclusionText(r.decided, project, world, i18n) : "";
  return (
    <span className="stack" data-gap="tight" data-testid="check-ruling">
      <span className="label">
        {rich(L.check.ruled[r.action], { who: <U>{who}</U>, c })} · {dateTime(r.at)}
      </span>
      {r.why ? (
        <span className="label">
          {L.check.why}
          {L.common.colon}
          <U>{r.why}</U>
        </span>
      ) : null}
    </span>
  );
}

function Handling({ row, project, admin, onRule }: { row: AlignRow; project: ProjectRow; admin: boolean; onRule: (action: "decide" | "keep" | "undo") => void }) {
  const i18n = useI18n();
  const { L } = i18n;
  const { world } = useGuild();
  if (!row.needs && !row.ruling) return <span className="label">—</span>;
  const stale = !!row.ruling && !row.handled;
  return (
    <span className="stack" data-gap="tight">
      {row.needs ? row.handled ? <Tag tone="success">{L.check.handledTag}</Tag> : <Tag tone="warning">{L.check.needs}</Tag> : null}
      {row.ruling ? rulingLine(row.ruling, project, world, i18n) : null}
      {stale ? <span className="label" data-tone="warning">{L.check.stale}</span> : null}
      {admin && row.needs && (!row.handled || stale) ? (
        <span className="row">
          {row.cls === "conflict" ? <Button Label={L.check.decide} Size="Small" onClick={() => onRule("decide")} data-testid="check-decide" /> : null}
          {row.written ? <Button Label={L.check.keep} Size="Small" Style="Secondary" onClick={() => onRule("keep")} data-testid="check-keep" /> : null}
          {row.written ? <Button Label={L.check.undo} Icon="return" Size="Small" Style="Ghost" onClick={() => onRule("undo")} data-testid="check-undo" /> : null}
        </span>
      ) : null}
    </span>
  );
}

function RuleDialog({ project, period, al, row, action, onClose, log }: { project: ProjectRow; period: CheckPeriodRef; al: Alignment; row: AlignRow; action: "decide" | "keep" | "undo"; onClose: () => void; log: (heading: string, texts: string[], state?: WorldState) => void }) {
  const { world, me, now, dispatch, notify } = useGuild();
  const i18n = useI18n();
  const { L, f, err, dateTime } = i18n;
  // 拍板：几个人的结论（一样的合成一个，写上是谁的）
  const options = useMemo(() => {
    const map = new Map<string, { c: CheckConclusion; who: string[] }>();
    row.cells.forEach((c, i) => {
      if (!c) return;
      const k = conclusionKey(c);
      const cur = map.get(k);
      if (cur) cur.who.push(al.sheets[i].nickname);
      else map.set(k, { c: { verdict: c.verdict, reason: c.reason, place: c.place }, who: [al.sheets[i].nickname] });
    });
    return Array.from(map.entries());
  }, [row, al.sheets]);
  const [pick, setPick] = useState<string>(options[0]?.[0] ?? "");
  const [why, setWhy] = useState("");
  const [error, setError] = useState<string | null>(null);
  const title = action === "decide" ? f(L.check.decideTitle, { key: row.key }) : action === "keep" ? f(L.check.keepTitle, { key: row.key }) : f(L.check.undoTitle, { key: row.key });
  const go = () => {
    const decided = action === "decide" ? options.find(([k]) => k === pick)?.[1].c ?? null : null;
    const r = dispatch("check.rule", { projectId: project.id, periodId: period.id, key: row.key, action, decided, why: why.trim() || null }, { quiet: true });
    if (!r.ok) return setError(err(r.error));
    notify(action === "decide" ? L.check.decidedToast : action === "keep" ? L.check.keptToast : L.check.undoneToast);
    const c = decided ? conclusionText(decided, project, world, i18n) : "";
    const body = action === "decide" ? f(L.check.log.ruleDecide, { key: row.key, c }) : action === "keep" ? f(L.check.log.ruleKeep, { key: row.key }) : f(L.check.log.ruleUndo, { key: row.key });
    const texts = [body, ...(why.trim() ? [f(L.check.log.ruleWhy, { why: why.trim() })] : [])];
    const at = r.entry?.worldAt ?? now;
    const after = alignmentOf(memoryReadModel(r.state), project.id, period, me.id, at);
    if (after.status === "aligned" && al.status !== "aligned") {
      texts.push(L.check.log.aligned);
      notify(f(L.check.alignedToast, { period: period.id }));
    }
    log(f(L.check.log.ruleHead, { action: action === "decide" ? L.check.decide : action === "keep" ? L.check.keep : L.check.undo, time: dateTime(at), who: me.nickname }), texts, r.state);
    onClose();
  };
  return (
    <Drawer
      Type="Dialog"
      Title={<span data-uc="">{title}</span>}
      open
      onClose={onClose}
      actions={
        <>
          <Button Label={L.common.cancel} Style="Secondary" onClick={onClose} />
          <Button Label={action === "undo" ? L.check.undo : L.check.go} Icon="return" onClick={go} data-testid="check-rule-go" />
        </>
      }
    >
      <div className="stack" data-gap="small" data-testid="check-rule-dialog">
        {action === "undo" ? <p className="label">{L.check.undoBody}</p> : null}
        {action === "decide" ? (
          <fieldset className="stack check-decide" data-gap="tight">
            <legend className="label">{L.check.decidePick}</legend>
            {options.map(([k, o]) => (
              <label key={k} className="audit-radio" data-on={pick === k ? "yes" : undefined}>
                <input type="radio" name="check-decide" checked={pick === k} onChange={() => setPick(k)} data-testid="check-decide-option" data-conclusion={k} />
                <span className="t-body-14m">{i18n.r(L.check.decideAs, { who: <U>{o.who.join(L.common.listSep)}</U>, c: conclusionText(o.c, project, world, i18n) })}</span>
              </label>
            ))}
          </fieldset>
        ) : null}
        <textarea className="field-control" rows={3} value={why} onChange={(e) => setWhy(e.target.value)} aria-label={L.check.why} placeholder={action === "keep" ? L.check.whyRequired : L.check.whyOptional} data-testid="check-rule-why" />
        {error ? (
          <p className="error-text" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </Drawer>
  );
}

function ExportPreview({ result }: { result: ExportResult }) {
  const { L, f } = useI18n();
  const { notify } = useGuild();
  const copy = (text: string) => {
    try {
      navigator.clipboard.writeText(text).then(
        () => notify(L.check.copied),
        () => undefined
      );
    } catch {
      /* 文字就在下面，能自己选 */
    }
  };
  return (
    <section className="card" aria-labelledby="check-preview-title" data-testid="check-brief-preview">
      <div className="card-head">
        <h3 id="check-preview-title" className="t-heading-18">
          <Icon of="eye" className="h-icon" />
          {L.check.previewTitle}
        </h3>
        <span className="label" data-uc="">
          {f(L.check.previewName, { name: result.mdName })}
        </span>
      </div>
      {result.blocked ? (
        <div className="stack" data-gap="small" data-testid="check-export-blocked">
          <p className="label" data-tone="warning">
            {L.check.exportBlocked}
          </p>
          <div className="row">
            <Button Label={L.check.copyJson} Icon="copy" Size="Small" Style="Secondary" onClick={() => copy(result.json)} />
            <Button Label={L.check.copyMd} Icon="copy" Size="Small" Style="Secondary" onClick={() => copy(result.md)} />
          </div>
          <textarea className="field-control" readOnly rows={4} value={result.json} aria-label={result.jsonName} onFocus={(e) => e.currentTarget.select()} data-testid="check-export-json-text" />
        </div>
      ) : null}
      <pre className="check-brief" data-uc="" data-testid="check-brief-md">
        {result.md}
      </pre>
    </section>
  );
}

export { periodsPath };
