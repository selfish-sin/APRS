/**
 * 特殊需求 · 应急（SPEC §24）：项目页顶上 · 卡页 一整块（能记能改），任务卡 · 任务详情 一小条（只看没处理好的）。
 */
import { useMemo, useState } from "react";
import { Hint } from "@/components/ui/Hint";
import { Icon } from "@/components/ui/icons";
import { Button } from "@/components/ui/Button";
import { Tag } from "@/components/app/bits";
import { DropZone } from "@/components/library/intake";
import { FileTile } from "@/components/library/tiles";
import { Viewer } from "@/components/library/Viewer";
import { isReviewer } from "@/domain/commands/core";
import { localDate } from "@/domain/clock";
import { SPECIAL_SOURCE, type CutRow, type FileRow, type Id, type SpecialEntry, type SpecialSource, type WorldState } from "@/domain/model";
import { memberById } from "@/domain/queries";
import { U, useI18n } from "@/i18n/I18n";
import { useFiles } from "@/lib/files/FilesProvider";
import { Link } from "@/lib/router";
import { useGuild } from "@/lib/store";

export interface SpecialItem {
  entry: SpecialEntry;
  /** 写在哪一卡上（项目上的为空）。 */
  cut: CutRow | null;
}

const order = (a: SpecialItem, b: SpecialItem) => Number(!!a.entry.done) - Number(!!b.entry.done) || Number(b.entry.urgent) - Number(a.entry.urgent) || b.entry.at.localeCompare(a.entry.at);

/** 一个项目（和它的一卡）上的特殊需求。cutId 给了：项目上的 + 这一卡的；没给：只要项目上的。 */
export function specialsOf(world: WorldState, projectId: Id, cutId: Id | null = null): SpecialItem[] {
  const out: SpecialItem[] = (world.projects[projectId]?.specials ?? []).map((entry) => ({ entry, cut: null }));
  const cut = cutId ? world.cuts[cutId] : null;
  if (cut && !cut.archivedAt) for (const entry of cut.specials ?? []) out.push({ entry, cut });
  return out.sort(order);
}

/** 这个项目里还有没处理好的特殊需求的卡。 */
export function cutsWithOpenSpecials(world: WorldState, projectId: Id): { cut: CutRow; open: number; urgent: number }[] {
  return Object.values(world.cuts)
    .filter((c) => c.projectId === projectId && !c.archivedAt)
    .map((cut) => {
      const open = (cut.specials ?? []).filter((e) => !e.done);
      return { cut, open: open.length, urgent: open.filter((e) => e.urgent).length };
    })
    .filter((x) => x.open)
    .sort((a, b) => a.cut.number - b.cut.number);
}

function filesOf(world: WorldState, ids: Id[]): FileRow[] {
  return ids.map((id) => world.files[id]).filter((f): f is FileRow => !!f && !f.archivedAt);
}

/** 任务卡 · 任务详情里那一小条：没处理好的，紧急的排前面。 */
export function SpecialStrip({ projectId, cutId }: { projectId: Id; cutId: Id | null }) {
  const { world } = useGuild();
  const { L, f, cut: cutCode } = useI18n();
  const project = world.projects[projectId];
  const open = specialsOf(world, projectId, cutId).filter((x) => !x.entry.done);
  if (!open.length || !project) return null;
  return (
    <ul className="special-strip" aria-label={L.special.title} data-testid="special-strip">
      {open.map(({ entry, cut }) => (
        <li key={entry.id} data-urgent={entry.urgent ? "yes" : undefined}>
          <span className="label">
            {entry.urgent ? L.special.urgent : L.special.title}
            {" · "}
            {cut ? cutCode(cut, project.group) : L.special.wholeProject}
            {entry.fileIds.length ? ` · ${f(L.special.images, { n: entry.fileIds.length })}` : ""}
          </span>
          <span className="special-text">
            <U>{entry.text}</U>
          </span>
          {entry.fileIds.length ? (
            <Link to={cut ? `/cut/${cut.id}` : `/project/${projectId}`} className="label inline-link">
              {L.special.seeImages}
            </Link>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

/** 项目页 · 卡页的一整块：列出来、记一条、改、处理好了、拿掉。 */
export function SpecialPanel({ projectId, cutId = null }: { projectId: Id; cutId?: Id | null }) {
  const { world, me, dispatch, notify } = useGuild();
  const i18n = useI18n();
  const { L, f, err } = i18n;
  const [adding, setAdding] = useState(false);
  const [showDone, setShowDone] = useState(false);
  const [viewer, setViewer] = useState<{ files: FileRow[]; start: Id } | null>(null);
  const project = world.projects[projectId];
  const items = useMemo(() => {
    const all = specialsOf(world, projectId, cutId);
    // 卡页：项目上的也列出来（只看），这一卡的能改
    return all;
  }, [world, projectId, cutId]);
  if (!project || !me) return null;
  const open = items.filter((x) => !x.entry.done);
  const done = items.filter((x) => x.entry.done);
  const otherCuts = cutId ? [] : cutsWithOpenSpecials(world, projectId);
  const target = cutId ? { cutId } : { projectId };
  const canEdit = (e: SpecialEntry) => e.byMemberId === me.id || isReviewer(me);
  const run = (name: "special.update" | "special.remove", input: Record<string, unknown>, ok: string) => {
    const r = dispatch(name, input as never, { quiet: true });
    if (!r.ok) notify(err(r.error), "Error");
    else notify(ok);
  };
  const row = ({ entry, cut }: SpecialItem) => {
    const who = memberById(world, entry.byMemberId);
    const t = cut ? { cutId: cut.id } : { projectId };
    const editable = canEdit(entry) && (!cutId || !!cut);
    const imgs = filesOf(world, entry.fileIds);
    return (
      <li key={entry.id} className="special-item" data-urgent={entry.urgent ? "yes" : undefined} data-done={entry.done ? "yes" : undefined} data-testid="special-item">
        <div className="row" data-justify="between">
          <span className="row">
            {entry.urgent ? <Tag tone="danger">{L.special.urgent}</Tag> : null}
            {entry.done ? <Tag tone="success">{L.special.doneTag}</Tag> : null}
            {cutId && !cut ? <Tag>{L.special.wholeProject}</Tag> : null}
            {entry.source ? <Tag>{L.special.source[entry.source]}</Tag> : null}
          </span>
          <span className="label">
            {i18n.r(L.special.meta, { who: who ? <U>{who.nickname}</U> : "—", date: i18n.monthDay(localDate(entry.at)) })}
            {entry.editedAt ? ` · ${L.special.edited}` : ""}
          </span>
        </div>
        <p className="special-text">
          <U>{entry.text}</U>
        </p>
        {imgs.length ? (
          <div className="file-grid special-files">
            {imgs.map((file) => (
              <FileTile key={file.id} file={file} onOpen={() => setViewer({ files: imgs, start: file.id })} />
            ))}
          </div>
        ) : null}
        {entry.done ? (
          <span className="label">{i18n.r(L.special.doneBy, { who: <U>{memberById(world, entry.done.byMemberId)?.nickname ?? "—"}</U>, date: i18n.monthDay(localDate(entry.done.at)) })}</span>
        ) : null}
        {editable ? (
          <div className="row">
            <Button Label={entry.done ? L.special.reopen : L.special.markDone} Icon="check" Size="Small" Style={entry.done ? "Ghost" : "Secondary"} onClick={() => run("special.update", { ...t, specialId: entry.id, done: !entry.done }, entry.done ? L.special.reopenedToast : L.special.doneToast)} data-testid="special-done" />
            {!entry.done ? <Button Label={entry.urgent ? L.special.notUrgent : L.special.makeUrgent} Size="Small" Style="Ghost" onClick={() => run("special.update", { ...t, specialId: entry.id, urgent: !entry.urgent }, L.special.savedToast)} data-testid="special-urgent" /> : null}
            <Button Label={L.special.remove} Size="Small" Style="Ghost" onClick={() => run("special.remove", { ...t, specialId: entry.id }, L.special.removedToast)} data-testid="special-remove" />
          </div>
        ) : null}
      </li>
    );
  };
  return (
    <section className="card special-panel" aria-labelledby={`special-title-${cutId ?? projectId}`} data-testid="special-panel" data-has-urgent={open.some((x) => x.entry.urgent) ? "yes" : undefined}>
      <div className="card-head">
        <div className="stack" data-gap="tight">
          <div className="title-row">
            <h2 id={`special-title-${cutId ?? projectId}`} className="t-heading-18">
              <Icon of="alert" className="h-icon" />
              {L.special.title} <span className="count">{open.length}</span>
            </h2>
            <Hint>{cutId ? L.special.leadCut : L.special.leadProject}</Hint>
          </div>
        </div>
        {!adding ? <Button Label={L.special.add} Icon="plus" Size="Small" onClick={() => setAdding(true)} data-testid="special-add" /> : null}
      </div>
      {adding ? <SpecialForm projectId={projectId} target={target} onDone={() => setAdding(false)} /> : null}
      {open.length ? <ul className="special-list">{open.map(row)}</ul> : !adding ? <p className="label">{L.special.none}</p> : null}
      {otherCuts.length ? (
        <p className="label" data-testid="special-other-cuts">
          {L.special.otherCuts}{" "}
          {otherCuts.map(({ cut, open: n, urgent }, i) => (
            <span key={cut.id}>
              {i ? " · " : ""}
              <Link to={`/cut/${cut.id}`} className="inline-link" data-tone={urgent ? "danger" : undefined}>
                {i18n.cut(cut, project.group)}
                {n > 1 ? ` ×${n}` : ""}
              </Link>
            </span>
          ))}
        </p>
      ) : null}
      {done.length ? (
        <>
          <button type="button" className="inline-link label" onClick={() => setShowDone((v) => !v)} data-testid="special-show-done">
            {showDone ? L.special.hideDone : f(L.special.showDone, { n: done.length })}
          </button>
          {showDone ? <ul className="special-list">{done.map(row)}</ul> : null}
        </>
      ) : null}
      {viewer ? <Viewer files={viewer.files} startId={viewer.start} onClose={() => setViewer(null)} /> : null}
    </section>
  );
}

function SpecialForm({ projectId, target, onDone }: { projectId: Id; target: { projectId: Id } | { cutId: Id }; onDone: () => void }) {
  const { world, dispatch, notify } = useGuild();
  const { L, f, err } = useI18n();
  const files = useFiles();
  const [text, setText] = useState("");
  const [urgent, setUrgent] = useState(true);
  const [source, setSource] = useState<SpecialSource | "">("chat");
  const [fileIds, setFileIds] = useState<Id[]>([]);
  const [busy, setBusy] = useState(false);
  const subject = "cutId" in target ? { subjectType: "cut" as const, subjectId: target.cutId } : { subjectType: "project" as const, subjectId: projectId };
  const imgs = filesOf(world, fileIds);
  const save = () => {
    const r = dispatch("special.add", { ...target, text, urgent, source: source || null, fileIds }, { quiet: true });
    if (!r.ok) return notify(err(r.error), "Error");
    notify(urgent ? L.special.addedUrgentToast : L.special.addedToast);
    onDone();
  };
  return (
    <form
      className="stack special-form"
      data-gap="small"
      data-testid="special-form"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <label className="field">
        <span className="field-label">{L.special.textLabel}</span>
        <textarea className="field-control" rows={4} value={text} onChange={(e) => setText(e.target.value)} placeholder={L.special.textPh} data-testid="special-text" />
      </label>
      <div className="row">
        <label className="audit-check-row">
          <input type="checkbox" checked={urgent} onChange={(e) => setUrgent(e.target.checked)} data-testid="special-form-urgent" />
          <span className="t-body-14m">{L.special.urgentAsk}</span>
        </label>
        <label className="row">
          <span className="label">{L.special.sourceLabel}</span>
          <select className="field-control" value={source} onChange={(e) => setSource(e.target.value as SpecialSource | "")} data-testid="special-source">
            <option value="">{L.special.sourceNone}</option>
            {SPECIAL_SOURCE.map((s) => (
              <option key={s} value={s}>
                {L.special.source[s]}
              </option>
            ))}
          </select>
        </label>
      </div>
      <DropZone
        testId="special-drop"
        hint={L.special.dropHint}
        onFiles={(picked) => {
          setBusy(true);
          void files.addFiles(picked, subject).then((r) => {
            setBusy(false);
            if (r.errors.length) notify(r.errors[0], "Error");
            const ids = [...r.fileIds, ...((r as { existing?: Id[] }).existing ?? [])];
            if (ids.length) setFileIds((x) => Array.from(new Set([...x, ...ids])));
          });
        }}
      />
      {imgs.length ? (
        <div className="file-grid special-files" data-testid="special-form-files">
          {imgs.map((file) => (
            <FileTile key={file.id} file={file} onOpen={() => undefined} onMore={() => setFileIds((x) => x.filter((id) => id !== file.id))} />
          ))}
        </div>
      ) : null}
      {imgs.length ? <span className="label">{f(L.special.attached, { n: imgs.length })}</span> : null}
      <div className="row">
        <Button Label={L.special.save} type="submit" disabled={busy || !text.trim()} data-testid="special-save" />
        <Button Label={L.special.cancel} Style="Ghost" onClick={onDone} />
      </div>
    </form>
  );
}
