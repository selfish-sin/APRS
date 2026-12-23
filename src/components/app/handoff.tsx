/**
 * 2.0 接稿（SPEC §31）：悬赏板 · 上层画稿（签收、下载）· 交付了等复看的（撤回）· 交分镜时拆镜头 · 接稿方式的选择 · 任务状态胶囊。
 */
import { useEffect, useMemo, useState } from "react";
import { Hint } from "@/components/ui/Hint";
import { Icon } from "@/components/ui/icons";
import { Button } from "@/components/ui/Button";
import { Drawer } from "@/components/ui/Drawer";
import { StatusPill } from "@/components/ui/StatusPill";
import { formatPoints } from "@/domain/labels";
import { CURRENCY, HANDOFF, PHASE, type Currency, type FileRow, type Handoff, type Id, type Phase, type TaskRow } from "@/domain/model";
import { bountyOf, cutsOf, downstreamOf, myDeliveries, sizeLabel, submissionLinks, upstreamArt, type Bounty, type TaskView } from "@/domain/queries";
import { hoursOf, taskRate } from "@/domain/rules";
import { uc } from "@/domain/text";
import { U, useI18n } from "@/i18n/I18n";
import type { Msg } from "@/i18n/core";
import { useArtwork } from "@/lib/files/ArtworkProvider";
import { useGuild } from "@/lib/store";
import { Empty, SelectField, Tag, TextField } from "./bits";

/** 任务的状态：和 StatusPill 一样，多认两种——交付了还没复看的、上游在重做先锁上的。 */
export function TaskPill({ task }: { task: TaskRow }) {
  const { L } = useI18n();
  const label = task.status === "passed" && task.delivery && !task.delivery.checkedAt ? L.handoff.delivered : task.status === "locked" && task.pulled ? L.handoff.held : undefined;
  return <StatusPill Status={task.status} Label={label} />;
}

// ---------------------------------------------------------------------------
// 悬赏板
// ---------------------------------------------------------------------------

type Sort = "price" | "newest" | "cut" | "time";
const PAGE = 6;

function hoursFor(v: TaskView): number {
  return hoursOf(taskRate(v.stage, v.task), v.task.workload);
}

export function BountyBoard({ onTaken }: { onTaken: (taskId: Id) => void }) {
  const { world, me, dispatch, notify } = useGuild();
  const { L, f, pt } = useI18n();
  const all = useMemo(() => bountyOf(world, me.id), [world, me.id]);
  const [phase, setPhase] = useState<Phase | null>(null);
  const [sort, setSort] = useState<Sort>("price");
  const [shown, setShown] = useState(PAGE);
  const count = (p: Phase) => all.filter((b) => b.view.stage.phase === p).length;
  const list = all.filter((b) => !phase || b.view.stage.phase === phase);
  // 不同币种不能比大小：先按币种分开，再比金额
  if (sort === "price") list.sort((a, b) => Number(!a.price) - Number(!b.price) || (a.price && b.price && a.price.currency !== b.price.currency ? (a.price.currency < b.price.currency ? -1 : 1) : (b.price?.amount ?? 0) - (a.price?.amount ?? 0)));
  // 打开的那一刻就是可接任务最后一次变动
  if (sort === "newest") list.sort((a, b) => (a.view.task.updatedAt < b.view.task.updatedAt ? 1 : a.view.task.updatedAt > b.view.task.updatedAt ? -1 : 0));
  if (sort === "time") list.sort((a, b) => hoursFor(a.view) - hoursFor(b.view));
  const take = (b: Bounty) => {
    const r = dispatch("task.claim", { taskId: b.id });
    if (!r.ok) return;
    notify(f(L.handoff.taken, { label: pt(b.view.labelP) }));
    onTaken(b.id);
  };
  return (
    <section className="card" aria-labelledby="bounty-title" data-testid="bounty-board">
      <div className="card-head">
        <div className="title-row">
          <h2 id="bounty-title" className="t-heading-18">
            <Icon of="flag" className="h-icon" />
            {L.handoff.board} <span className="count">{all.length}</span>
          </h2>
          <Hint>{L.handoff.boardLead}</Hint>
        </div>
        {all.length > 1 ? (
          <div className="seg" role="radiogroup" aria-label={L.handoff.sort}>
            {(
              [
                ["price", L.handoff.sortPrice],
                ["newest", L.handoff.sortNewest],
                ["cut", L.handoff.sortCut],
                ["time", L.handoff.sortTime],
              ] as const
            ).map(([k, label]) => (
              <button key={k} type="button" role="radio" aria-checked={sort === k} aria-pressed={sort === k} onClick={() => setSort(k)} data-testid={`bounty-sort-${k}`}>
                {label}
              </button>
            ))}
          </div>
        ) : null}
      </div>
      <div className="bounty-phases" role="group" aria-label={L.handoff.board}>
        {PHASE.map((p) => (
          <button
            key={p}
            type="button"
            className="bounty-phase"
            data-phase={p}
            aria-pressed={phase === p}
            onClick={() => {
              setPhase(phase === p ? null : p);
              setShown(PAGE);
            }}
            data-testid={`bounty-${p}`}
          >
            <span className="bounty-phase-n num">{count(p)}</span>
            <span className="label">{L.labels.phase[p]}</span>
          </button>
        ))}
      </div>
      {list.length === 0 ? (
        <Empty>{L.handoff.boardEmpty}</Empty>
      ) : (
        <ul className="list">
          {list.slice(0, shown).map((b) => (
            <BountyRow key={b.id} bounty={b} onTake={() => take(b)} />
          ))}
        </ul>
      )}
      {list.length > shown ? <Button Label={f(L.handoff.more, { n: Math.min(PAGE * 2, list.length - shown) })} Size="Small" Style="Ghost" onClick={() => setShown(shown + PAGE * 2)} data-testid="bounty-more" /> : null}
    </section>
  );
}

function BountyRow({ bounty: b, onTake }: { bounty: Bounty; onTake: () => void }) {
  const { L, f, ph, num } = useI18n();
  const hours = hoursFor(b.view);
  return (
    <li data-testid="bounty-row">
      <span className="phase-bar" data-phase={b.view.stage.phase} aria-hidden="true" />
      <div className="list-main">
        <span className="t-body-14m">
          {ph(b.view.labelP)} {b.enrolled ? null : <Tag>{L.handoff.newStage}</Tag>}
        </span>
        <span className="label break">
          <U>{b.view.project.name}</U> · {ph(b.view.workloadP)}
          {hours > 0 ? ` · ${f(L.handoff.hours, { n: num(hours) })}` : ""}
        </span>
      </div>
      <span className="bounty-worth">
        <span className="t-body-14m num" data-testid="bounty-price">
          {b.price ? b.price.text : <span className="muted">{L.handoff.noPrice}</span>}
        </span>
        <span className="label num">{f(L.handoff.points, { p: formatPoints(b.reward, true) })}</span>
      </span>
      <Button Label={L.handoff.take} Icon="contract" Size="Small" Style="Secondary" onClick={onTake} data-testid="bounty-take" />
    </li>
  );
}

// ---------------------------------------------------------------------------
// 交付了，等负责人看
// ---------------------------------------------------------------------------

/** 打回或撤回会先收回后面哪几张：点之前让人看清楚。没有人接就写一句 none，不给就什么都不出。 */
export function PulledList({ task, lead, none }: { task: TaskRow; lead: Msg; none?: string }) {
  const { world } = useGuild();
  const { L, f, ph } = useI18n();
  const after = downstreamOf(world, task).filter((v) => v.task.status !== "open");
  if (!after.length) return none ? <span className="t-body-14m">{none}</span> : null;
  return (
    <div className="stack" data-gap="small" data-testid="pulled-list">
      <span className="t-body-14m">{f(lead, { n: after.length })}</span>
      <ul className="comments">
        {after.map((v) => (
          <li key={v.task.id}>
            <span>
              {ph(v.labelP)}
              {v.assignee ? (
                <>
                  {" · "}
                  <U>{v.assignee.nickname}</U>
                </>
              ) : null}
            </span>
          </li>
        ))}
      </ul>
      <span className="label">{L.handoff.vetoLost}</span>
    </div>
  );
}

export function DeliveredCard() {
  const { world, me, dispatch, notify } = useGuild();
  const { L, f, ph, pt, dateTime } = useI18n();
  const list = useMemo(() => myDeliveries(world, me.id), [world, me.id]);
  const [asking, setAsking] = useState<TaskView | null>(null);
  if (!list.length) return null;
  return (
    <section className="card" aria-labelledby="delivered-title" data-testid="hall-delivered">
      <div className="card-head">
        <div className="title-row">
          <h2 id="delivered-title" className="t-heading-18">
            <Icon of="send" className="h-icon" />
            {L.handoff.mine}
          </h2>
          <Hint>{L.handoff.mineLead}</Hint>
        </div>
        <span className="label num">{list.length}</span>
      </div>
      <ul className="list">
        {list.slice(0, 12).map((view) => (
          <li key={view.task.id}>
            <TaskPill task={view.task} />
            <div className="list-main">
              <span className="t-body-14m">
                {ph(view.labelP)}
                {view.versionTag ? ` · ${view.versionTag}` : ""}
              </span>
              <span className="label">
                <U>{view.project.name}</U> · {f(L.handoff.deliveredAt, { at: dateTime(view.task.delivery!.at) })}
              </span>
            </div>
            <Button Label={L.handoff.withdraw} Icon="return" Size="Small" Style="Secondary" onClick={() => setAsking(view)} data-testid="withdraw" />
          </li>
        ))}
      </ul>
      {asking ? (
        <Drawer
          Type="Dialog"
          Title={f(L.handoff.withdrawTitle, { label: pt(asking.labelP) })}
          Body={L.handoff.withdrawBody}
          open
          onClose={() => setAsking(null)}
          actions={
            <>
              <Button Label={L.handoff.keep} Style="Secondary" onClick={() => setAsking(null)} />
              <Button
                Label={L.handoff.withdraw}
                Icon="return"
                onClick={() => {
                  const r = dispatch("task.withdraw", { taskId: asking.task.id });
                  if (r.ok) notify(f(L.handoff.withdrawn, { label: pt(asking.labelP) }), "Neutral");
                  setAsking(null);
                }}
                data-testid="withdraw-confirm"
              />
            </>
          }
        >
          <PulledList task={asking.task} lead={L.handoff.withdrawCount} />
        </Drawer>
      ) : null}
    </section>
  );
}

// ---------------------------------------------------------------------------
// 上层画稿
// ---------------------------------------------------------------------------

/** 一个文件：名字 · 大小 · 能不能下 · 在传的进度。 */
export function ArtworkFile({ file, locked = false }: { file: FileRow; locked?: boolean }) {
  const { me, notify } = useGuild();
  const { L, f, say } = useI18n();
  const art = useArtwork();
  const [busy, setBusy] = useState(false);
  const here = art.has(file.sha256);
  const s = art.sending.get(file.sha256);
  const mine = file.byMemberId === me.id;
  const state = s?.kind === "sending" ? f(L.handoff.uploading, { n: Math.round(s.share * 100) }) : s?.kind === "failed" ? L.handoff.uploadFailed : mine && art.remote && !art.onServer.has(file.sha256) ? L.handoff.notUploaded : here ? null : art.remote ? L.handoff.waitingFile : L.handoff.notHere;
  return (
    <div className="art-file" data-testid="art-file">
      <Icon of="artwork" size={16} />
      <span className="art-file-name break">
        <U>{file.name}</U>
        <span className="label">
          {" "}
          {sizeLabel(file.size)}
          {state ? ` · ${state}` : ""}
        </span>
      </span>
      {mine && art.remote && s?.kind !== "sending" && !art.onServer.has(file.sha256) ? (
        <Button
          Label={L.handoff.uploadAgain}
          Icon="upload"
          Size="Small"
          Style="Secondary"
          onClick={() =>
            void art.send([file.id]).then((r) => {
              if (r.failed[0]) notify(say((d) => d.handoff.uploadProblem, { name: uc(r.failed[0].name), why: r.failed[0].why }), "Error");
              else if (r.sent) notify(f(L.handoff.uploadedOk, { n: r.sent }));
            })
          }
          data-testid="art-upload"
        />
      ) : null}
      {here && !locked ? (
        <Button
          Label={busy ? L.handoff.downloading : L.handoff.download}
          Icon="download"
          Size="Small"
          Style="Secondary"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            const r = await art.take(file);
            setBusy(false);
            if (!r.ok) notify(r.why, "Error");
          }}
          data-testid="art-download"
        />
      ) : null}
    </div>
  );
}

/** 任务单里的「上层画稿」：上游每一张最新的一版；接了的人签收以后能下载。 */
export function UpstreamArtwork({ task, canReceive }: { task: TaskRow; canReceive: boolean }) {
  const { world, dispatch, notify } = useGuild();
  const { L, f, ph, dateTime } = useI18n();
  const art = useArtwork();
  const list = useMemo(() => upstreamArt(world, task.id), [world, task.id]);
  // 上游的人还在传：隔一会儿再问一遍
  const missing = art.remote && list.some((u) => u.files.some((x) => !art.has(x.sha256)));
  const { refresh } = art;
  useEffect(() => {
    if (!missing) return;
    const t = setInterval(refresh, 20_000);
    return () => clearInterval(t);
  }, [missing, refresh]);
  if (!list.length) return null;
  const fresh = list.some((u) => !u.receivedAt);
  const before = new Set((task.received ?? []).map((r) => world.submissions[r.submissionId]?.taskId));
  return (
    <section className="quest-art" aria-label={L.handoff.art} data-testid="upstream-art">
      <div className="quest-art-head">
        <span className="title-row">
          <Icon of="layers" size={16} />
          <span className="t-body-14m">{L.handoff.art}</span>
          <Hint>{L.handoff.artLead}</Hint>
        </span>
        {fresh && canReceive ? (
          <Button
            Label={L.handoff.receive}
            Icon="check"
            Size="Small"
            Style="Accent"
            onClick={() => {
              const r = dispatch("task.receive", { taskId: task.id });
              if (r.ok) notify(L.handoff.receivedOk);
            }}
            data-testid="art-receive"
          />
        ) : null}
      </div>
      {list.map((u) => (
        <div key={u.view.task.id} className="quest-art-row">
          <span>
            {ph(u.view.labelP)} · v{String(u.submission.versionNo).padStart(2, "0")}
            {u.by ? (
              <>
                {" · "}
                <U>{u.by.nickname}</U>
              </>
            ) : null}
            <span className="quest-sub"> · {u.receivedAt ? f(L.handoff.receivedAt, { at: dateTime(u.receivedAt) }) : before.has(u.view.task.id) ? L.handoff.newVersion : L.handoff.notReceived}</span>
          </span>
          {u.submission.note ? (
            <span className="quest-sub break">
              <U>{u.submission.note}</U>
            </span>
          ) : null}
          {submissionLinks(u.submission).map((l) => (
            <a key={l.id} href={l.url} target="_blank" rel="noreferrer noopener" className="break">
              {l.name ? <U>{l.name}</U> : L.quest.openLink}
            </a>
          ))}
          {u.files.length ? u.files.map((x) => <ArtworkFile key={x.id} file={x} locked={canReceive && !u.receivedAt} />) : <span className="quest-sub">{L.handoff.noFile}</span>}
        </div>
      ))}
    </section>
  );
}

// ---------------------------------------------------------------------------
// 交分镜时拆镜头
// ---------------------------------------------------------------------------

export interface SplitDraft {
  scene: string;
  cuts: string;
}

/** 现在每场几个镜头（填表的起点）。没分场的卡不列。 */
export function useSplitStart(projectId: Id): SplitDraft[] {
  const { world } = useGuild();
  const n = new Map<string, number>();
  for (const c of cutsOf(world, projectId)) if (c.scene && !c.disabled) n.set(c.scene, (n.get(c.scene) ?? 0) + 1);
  const rows = Array.from(n, ([scene, cuts]) => ({ scene, cuts: String(cuts) })).sort((a, b) => (a.scene < b.scene ? -1 : 1));
  return rows.length ? rows : [{ scene: "SC001", cuts: "" }];
}

export function SplitEditor({ value, onChange }: { value: SplitDraft[]; onChange: (v: SplitDraft[]) => void }) {
  const { L } = useI18n();
  const set = (i: number, patch: Partial<SplitDraft>) => onChange(value.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const next = `SC${String(Math.max(0, ...value.map((v) => Number(v.scene.replace(/\D/g, "")) || 0)) + 1).padStart(3, "0")}`;
  return (
    <div className="stack" data-gap="small" data-testid="split-editor">
      <span className="title-row">
        <span className="field-label">{L.handoff.splitTitle}</span>
        <Hint>{L.handoff.splitLead}</Hint>
      </span>
      {value.map((row, i) => (
        <div key={i} className="split-row">
          <TextField label={L.handoff.scene} value={row.scene} onChange={(e) => set(i, { scene: e.target.value.toUpperCase() })} data-testid={`split-scene-${i}`} />
          <TextField label={L.handoff.cuts} type="number" min={1} max={200} value={row.cuts} onChange={(e) => set(i, { cuts: e.target.value })} data-testid={`split-cuts-${i}`} />
          {value.length > 1 ? <Button Label={L.handoff.removeScene} Size="Small" Style="Ghost" onClick={() => onChange(value.filter((_, j) => j !== i))} /> : null}
        </div>
      ))}
      <div className="form-actions">
        <Button Label={L.handoff.addScene} Icon="plus" Size="Small" Style="Secondary" onClick={() => onChange([...value, { scene: next, cuts: "" }])} data-testid="split-add" />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 接稿方式 · 币种 · 预算（建项目和项目档案都用）
// ---------------------------------------------------------------------------

export function HandoffPicker({ value, onChange }: { value: Handoff; onChange: (v: Handoff) => void }) {
  const { L } = useI18n();
  return (
    <>
      <span className="label">{L.handoff.mode}</span>
      <div className="roles" role="radiogroup" aria-label={L.handoff.mode}>
        {HANDOFF.map((k) => (
          <button key={k} type="button" className="role-card" role="radio" aria-checked={value === k} aria-pressed={value === k} onClick={() => onChange(k)} data-testid={`handoff-${k}`}>
            <span className="role-card-name">{L.handoff[k]}</span>
            <span className="muted label">{L.handoff[k === "deliver" ? "deliverHint" : "reviewHint"]}</span>
          </button>
        ))}
      </div>
    </>
  );
}

export function MoneyFields({ currency, budget, locked = false, onCurrency, onBudget }: { currency: Currency; budget: string; locked?: boolean; onCurrency: (c: Currency) => void; onBudget: (b: string) => void }) {
  const { L } = useI18n();
  return (
    <div className="form-grid">
      <SelectField label={L.handoff.currency} value={currency} disabled={locked} hint={locked ? L.handoff.currencyLocked : undefined} onChange={(e) => onCurrency(e.target.value as Currency)} data-testid="money-currency">
        {CURRENCY.map((c) => (
          <option key={c} value={c}>
            {L.handoff.currencies[c]}
          </option>
        ))}
      </SelectField>
      <TextField label={L.handoff.budget} hint={L.handoff.budgetHint} type="number" min={0} step="0.01" value={budget} onChange={(e) => onBudget(e.target.value)} data-testid="money-budget" />
    </div>
  );
}
