/**
 * H5「交一版」（SPEC §19.6）：选文件或贴链接。
 *   - 文件只在手机上读：文件名按命名规范认出卡号、层、环节、版本（§18 的读名字）；.clip / 图片读出预览图（§18 的读取器），
 *     缩到长边 640 像素的 JPEG。原文件不上传，只传这张预览图。
 *   - 然后 task.submit（链接 + 说明 + 文件名）；有预览图再 file.add 挂在这一版上（命令进队列前先把图放进缓存，
 *     传命令之前先传图）。断网时一样：排上队，联网自动交。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { SelectField, Tag, TextArea, TextField } from "@/components/app/bits";
import { guessPlace, nameContext, projectFacts } from "@/domain/audit/check";
import { parseName, type ParsedName } from "@/domain/audit/names";
import type { Id } from "@/domain/model";
import { questFor, type Quest } from "@/domain/queries";
import { memoryReadModel } from "@/domain/readmodel";
import { U, useI18n } from "@/i18n/I18n";
import { readOne } from "@/lib/audit/intake";
import { useFiles } from "@/lib/files/FilesProvider";
import { imageInfo } from "@/lib/files/image";
import { sha256OfBytes } from "@/lib/files/sha";
import { navigate, useRoute } from "@/lib/router";
import { useServer } from "@/lib/server/ServerStore";
import { useGuild } from "@/lib/store";

interface Thumb {
  sha: string;
  bytes: Uint8Array;
  mime: string;
  width: number;
  height: number;
  url: string;
  /** ≤ 20KB 的小图（dataURL），文件不在设备上时也能看个大概。 */
  inline: string | null;
}

interface ReadResult {
  file: File;
  thumb: Thumb | null;
  parsed: ParsedName | null;
  /** 名字对上了哪一张（手上的）。 */
  matched: Id | null;
}

/** 照名字找手上的那一张：按每一张的项目读名字，环节 · 卡 · 层都对上才算。 */
function matchName(world: Parameters<typeof memoryReadModel>[0], quests: Quest[], name: string): { parsed: ParsedName | null; matched: Id | null } {
  const rm = memoryReadModel(world);
  let first: ParsedName | null = null;
  const seen = new Set<Id>();
  for (const q of quests) {
    const pid = q.view.project.id;
    if (seen.has(pid)) continue;
    seen.add(pid);
    const facts = projectFacts(rm, pid);
    if (!facts) continue;
    const parsed = parseName(name, nameContext(facts));
    first ??= parsed;
    if (parsed.kind === "none" || parsed.foreign) continue;
    const place = guessPlace(facts, parsed);
    const hit = quests.find((x) => x.view.project.id === pid && x.view.stage.templateKey === place.stageKey && (x.view.cut?.id ?? null) === place.cutId && (x.view.stage.grain !== "layer" || x.view.task.layer === place.layer));
    if (hit) return { parsed, matched: hit.view.task.id };
    first = parsed;
  }
  return { parsed: first, matched: null };
}

export function SubmitPage() {
  const { world, me, dispatch, notify } = useGuild();
  const server = useServer();
  const files = useFiles();
  const { L, f, pt, err } = useI18n();
  const route = useRoute();
  const quests = useMemo(() => questFor(world, me.id).filter((q) => q.view.task.status === "claimed" || q.view.task.status === "returned"), [world, me.id]);
  const [taskId, setTaskId] = useState<Id | null>((route.segments[1] as Id | undefined) ?? null);
  const quest = quests.find((q) => q.view.task.id === taskId) ?? quests[0] ?? null;
  const [read, setRead] = useState<ReadResult | null>(null);
  const [reading, setReading] = useState(false);
  const [link, setLink] = useState("");
  const [note, setNote] = useState("");
  const [fileName, setFileName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (quest) setFileName(quest.indicator.deliver.fileName);
  }, [quest?.view.task.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => (read?.thumb ? URL.revokeObjectURL(read.thumb.url) : undefined), [read]);

  if (!quest) {
    return (
      <div className="stack">
        <h1 className="t-section-24">{L.h5.submitTitle}</h1>
        <section className="card" data-testid="h5-submit-none">
          <p className="muted">{L.h5.noTaskToSubmit}</p>
          <div className="form-actions">
            <Button Label={L.h5.tabTasks} Style="Secondary" onClick={() => navigate("/tasks")} />
          </div>
        </section>
      </div>
    );
  }

  const pick = async (file: File) => {
    setReading(true);
    setError(null);
    const captured = new Map<string, { bytes: Uint8Array; mime: string }>();
    const store = {
      put: async (bytes: Uint8Array, mime: string) => {
        const sha = await sha256OfBytes(bytes);
        captured.set(sha, { bytes, mime });
        return sha;
      },
    };
    let thumb: Thumb | null = null;
    try {
      const { items } = await readOne({ file, path: null }, { store, keep: "thumbs" });
      const t = items[0]?.thumb;
      const got = t ? captured.get(t.sha256) : undefined;
      if (t && got) {
        const blob = new Blob([got.bytes as BlobPart], { type: got.mime });
        const info = await imageInfo(blob);
        thumb = { sha: t.sha256, bytes: got.bytes, mime: got.mime, width: t.width, height: t.height, url: URL.createObjectURL(blob), inline: info?.thumb ?? null };
      }
    } catch {
      thumb = null;
    }
    const m = matchName(world, quests, file.name);
    if (m.matched && m.matched !== quest.view.task.id) setTaskId(m.matched);
    const target = quests.find((q) => q.view.task.id === (m.matched ?? quest.view.task.id))!;
    setFileName(m.matched && m.parsed?.canonical ? m.parsed.canonical : target.indicator.deliver.fileName);
    if (!note.trim()) setNote(file.name);
    setRead({ file, thumb, parsed: m.parsed, matched: m.matched });
    setReading(false);
  };

  const submit = async () => {
    if (busy) return;
    const links = link.trim() ? [{ url: link.trim() }] : [];
    if (!links.length && !note.trim()) {
      setError(L.h5.needLinkOrNote);
      return;
    }
    setBusy(true);
    setError(null);
    const label = pt(quest.view.labelP);
    const v = `v${String(quest.indicator.deliver.version).padStart(2, "0")}`;
    const r = dispatch("task.submit", { taskId: quest.view.task.id, links, note, fileName }, { quiet: true });
    if (!r.ok) {
      setBusy(false);
      setError(err(r.error));
      return;
    }
    const submissionId = r.created.submissionId;
    const t = read?.thumb;
    if (t && submissionId && server) {
      // 这台设备上先放一份（自己马上看得到），再排队：传图 → file.add
      await files.putBytes(t.bytes, t.mime).catch(() => undefined);
      await server.runWithUploads(
        "file.add",
        { sha256: t.sha, name: read!.file.name, mime: t.mime, size: t.bytes.length, width: t.width, height: t.height, thumb: t.inline, subjectType: "submission", subjectId: submissionId, tags: [] },
        [{ sha: t.sha, bytes: t.bytes, mime: t.mime }]
      );
    }
    setBusy(false);
    notify(f(server?.status.online === false ? L.h5.queued : L.h5.submitted, { label, v }));
    navigate("/tasks");
  };

  const parts = read?.parsed;
  const nameState = !read ? null : read.matched === quest.view.task.id ? "ok" : read.matched ? "other" : "mismatch";

  return (
    <div className="stack">
      <div className="stack" data-gap="small">
        <h1 className="t-section-24">{L.h5.submitTitle}</h1>
        <p className="label">{L.h5.submitLead}</p>
      </div>
      <form
        className="card"
        data-testid="h5-submit-form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <SelectField label={L.h5.whichTask} value={quest.view.task.id} onChange={(e) => setTaskId(e.target.value as Id)} data-testid="h5-submit-task">
          {quests.map((q) => (
            <option key={q.view.task.id} value={q.view.task.id} data-uc="">
              {pt(q.view.titleP)}
            </option>
          ))}
        </SelectField>
        <div className="field">
          <span className="field-label">{L.h5.pickFile}</span>
          {/* 浏览器自带的文件按钮文字跟系统语言走（中文界面里会出现 Choose File），所以藏起来，用自己的按钮。 */}
          <span className="row">
            <Button Label={read ? L.h5.changeFile : L.h5.pickFile} Icon="upload" Size="Small" Style="Secondary" disabled={reading} onClick={() => input.current?.click()} data-testid="h5-file-button" />
          </span>
          <input
            ref={input}
            type="file"
            hidden
            accept=".clip,image/*"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void pick(file);
            }}
            data-testid="h5-file"
          />
          <span className="field-hint">{reading ? L.h5.reading : L.h5.pickFileHint}</span>
        </div>
        {read ? (
          <div className="h5-read" data-testid="h5-read">
            {read.thumb ? (
              <img className="h5-preview" src={read.thumb.url} alt={L.h5.previewAlt} width={read.thumb.width} height={read.thumb.height} data-testid="h5-preview" />
            ) : (
              <p className="label">{L.h5.noPreview}</p>
            )}
            <div className="stack" data-gap="small">
              <span className="t-body-14m break">
                <U>{read.file.name}</U>
              </span>
              {parts && parts.kind !== "none" ? (
                <span className="row" data-gap="small" aria-label={L.h5.recognized}>
                  {parts.cut ? <Tag>{`${L.h5.partCut} C${String(parts.cut.number).padStart(3, "0")}${parts.cut.suffix}`}</Tag> : null}
                  {parts.layer ? <Tag>{`${L.h5.partLayer} ${parts.layer}`}</Tag> : null}
                  {parts.code ? <Tag>{`${L.h5.partCode} ${parts.code}`}</Tag> : null}
                  {parts.version !== null ? <Tag>{`${L.h5.partVersion} v${String(parts.version).padStart(2, "0")}`}</Tag> : null}
                </span>
              ) : (
                <Tag tone="warning">{L.h5.partNone}</Tag>
              )}
              {nameState === "ok" ? (
                <span className="label" data-testid="h5-name-ok">
                  <Tag tone="success">{L.h5.nameOk}</Tag>
                </span>
              ) : nameState === "other" ? (
                <span className="label">{f(L.h5.nameOther, { label: pt(quest.view.labelP) })}</span>
              ) : (
                <span className="label" data-testid="h5-name-mismatch">
                  <Tag tone="warning">{f(L.h5.nameMismatch, { want: quest.indicator.deliver.fileName })}</Tag>
                </span>
              )}
            </div>
          </div>
        ) : null}
        <TextField label={L.h5.links} type="url" inputMode="url" placeholder={L.h5.linkPlaceholder} value={link} onChange={(e) => setLink(e.target.value)} data-testid="h5-link" />
        <TextArea label={L.h5.note} placeholder={L.h5.notePlaceholder} value={note} onChange={(e) => setNote(e.target.value)} data-testid="h5-note" />
        <TextField label={L.h5.fileName} value={fileName} onChange={(e) => setFileName(e.target.value)} data-testid="h5-filename" />
        {error ? (
          <p className="error-text" role="alert">
            {error}
          </p>
        ) : null}
        <div className="form-actions">
          <Button Label={L.h5.submitGo} Icon="upload" Style="Accent" type="submit" disabled={busy || reading} data-testid="h5-submit" />
        </div>
      </form>
    </div>
  );
}
