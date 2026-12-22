/**
 * 跟着看的画稿文件（SPEC §27.5）：进行中 / 定稿 两个标签，字 + 颜色 + 图形三样都有。
 *   FileMark        标签（网页和桌面版都用）
 *   MyFiles         桌面版「我在画的文件」：选文件 · 贴标签 · 不看了
 *   QuestFiles      任务单（黑卡）上这张任务的文件
 */
import { useState } from "react";
import { Hint } from "@/components/ui/Hint";
import { Icon } from "@/components/ui/icons";
import { Button } from "@/components/ui/Button";
import { Empty, Tag } from "@/components/app/bits";
import type { Id } from "@/domain/model";
import { taskViewById } from "@/domain/queries";
import { U, useI18n } from "@/i18n/I18n";
import { pickPaths } from "@/lib/desktop/vault";
import type { WatchedFile } from "@/lib/link/client";
import { useLink } from "@/lib/link/LinkProvider";
import { changedAfterFinal, FILE_LABEL, type LocalFile } from "@/lib/link/protocol";
import { useGuild } from "@/lib/store";

export function FileGlyph({ label }: { label: LocalFile["label"] }) {
  return (
    <svg className="route-icon" width={12} height={12} viewBox="0 0 16 16" aria-hidden="true">
      {label === "final" ? (
        <>
          <circle cx="8" cy="8" r="7" className="solid" />
          <path d="M4.8 8.2 7 10.4 11.4 5.8" fill="none" className="on-solid" />
        </>
      ) : (
        <>
          <circle cx="8" cy="8" r="6" fill="none" />
          <path d="M8 2a6 6 0 0 1 0 12Z" className="solid" />
        </>
      )}
    </svg>
  );
}

export function FileMark({ file }: { file: Pick<LocalFile, "label" | "sha256" | "final_sha256" | "missing"> }) {
  const { L } = useI18n();
  return (
    <>
      <Tag tone={file.label === "final" ? "success" : "info"}>
        <FileGlyph label={file.label} /> {L.link.label[file.label]}
      </Tag>
      {changedAfterFinal(file) ? <Tag tone="warning">△ {L.link.changedAfterFinal}</Tag> : null}
      {file.missing ? <Tag tone="danger">✕ {L.link.missing}</Tag> : null}
    </>
  );
}

export function FileTask({ taskId }: { taskId: Id | null }) {
  const { world } = useGuild();
  const { L, r, ph } = useI18n();
  const v = taskViewById(world, taskId);
  return <span className="label">{v ? r(L.link.forTask, { label: <>{v.project.code} {ph(v.labelP)}</> }) : L.link.noTask}</span>;
}

function useFileActions() {
  const link = useLink();
  const { notify } = useGuild();
  const { L, say } = useI18n();
  const [busy, setBusy] = useState<string | null>(null);
  return {
    busy,
    add: async (taskId: Id | null) => {
      if (!link) return;
      const paths = await pickPaths(L.link.addFile);
      if (!paths.length) return;
      const n = link.client.addFiles(paths, taskId);
      notify(say((d) => d.link.fileAdded, { n }), "Neutral");
    },
    label: async (f: WatchedFile, label: LocalFile["label"]) => {
      if (!link || busy) return;
      setBusy(f.id);
      const ok = await link.client.setLabel(f.id, label);
      setBusy(null);
      if (!ok) notify(say((d) => d.link.labelFailed), "Error");
    },
    remove: (f: WatchedFile) => link?.client.removeFile(f.id),
  };
}

function LabelSwitch({ file, busy, onPick }: { file: WatchedFile; busy: boolean; onPick: (l: LocalFile["label"]) => void }) {
  const { L, f } = useI18n();
  return (
    <span className="chips" role="group" aria-label={f(L.link.labelAria, { name: file.name })}>
      {FILE_LABEL.map((l) => {
        // 定稿以后又改过：再点一次「定稿」= 现在这个样子才是定稿
        const on = file.label === l;
        return (
          <button key={l} type="button" className="ui-chip" aria-pressed={on} disabled={busy} onClick={() => (!on || changedAfterFinal(file)) && onPick(l)} data-testid={`label-${l}`}>
            <FileGlyph label={l} /> {L.link.label[l]}
          </button>
        );
      })}
    </span>
  );
}

export function MyFiles() {
  const link = useLink();
  const { L, f, dateTime } = useI18n();
  const act = useFileActions();
  if (!link) return null;
  const files = link.snap.files;
  return (
    <section className="card" aria-label={L.link.filesTitle} data-testid="my-files">
      <div className="title-row">
        <h2 className="t-heading-18">
          <Icon of="page" className="h-icon" />
          {L.link.filesTitle} <span className="count">{files.length}</span>
        </h2>
        <Hint>{L.link.filesLead}</Hint>
      </div>
      {files.length ? (
        <ul className="list">
          {files.map((x) => (
            <li key={x.id} className="local-file" data-testid="my-file">
              <div className="list-main">
                <span className="t-body-14m break">
                  <U>{x.name}</U>
                </span>
                <FileTask taskId={x.task_id} />
                <span className="label">{x.missing ? L.link.missing : x.sha256 && x.modified_at ? f(L.link.savedAt, { at: dateTime(x.modified_at) }) : L.link.hashing}</span>
                {changedAfterFinal(x) ? (
                  <span>
                    <Tag tone="warning">△ {L.link.changedAfterFinal}</Tag>
                  </span>
                ) : null}
              </div>
              <LabelSwitch file={x} busy={act.busy === x.id} onPick={(l) => void act.label(x, l)} />
              <Button Label={L.link.stopWatching} Size="Small" Style="Ghost" aria-label={f(L.link.stopWatchingAria, { name: x.name })} onClick={() => act.remove(x)} />
            </li>
          ))}
        </ul>
      ) : (
        <Empty>{L.link.filesEmpty}</Empty>
      )}
      <div className="form-actions">
        <Button Label={L.link.addFile} Icon="plus" Style="Secondary" onClick={() => void act.add(null)} data-testid="pick-files" />
      </div>
    </section>
  );
}

/** 任务单上：这张任务我在画的文件（只有桌面版有）。 */
export function QuestFiles({ taskId }: { taskId: Id }) {
  const link = useLink();
  const { L } = useI18n();
  const act = useFileActions();
  if (!link) return null;
  const files = link.snap.files.filter((x) => x.task_id === taskId);
  return (
    <div className="quest-files" aria-label={L.link.filesTitle} role="group" data-testid="quest-files">
      {files.map((x) => (
        <div key={x.id} className="quest-file">
          <span className="break">
            <U>{x.name}</U>
            {changedAfterFinal(x) ? <span className="quest-sub"> △ {L.link.changedAfterFinal}</span> : null}
            {x.missing ? <span className="quest-sub"> ✕ {L.link.missing}</span> : null}
          </span>
          <LabelSwitch file={x} busy={act.busy === x.id} onPick={(l) => void act.label(x, l)} />
        </div>
      ))}
      <Button Label={L.link.addFileForTask} Size="Small" Style="Secondary" onClick={() => void act.add(taskId)} data-testid="quest-pick-file" />
    </div>
  );
}
