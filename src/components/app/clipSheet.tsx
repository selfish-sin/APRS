/**
 * 卡页「律表 · 对账」（SPEC §25）：选这一卡的一个 .clip（资料库里挂在这一卡上的，或者直接拖进来只看不存）→
 * 读出每层张数和律表 → 跟卡表比（张数 · 秒数），对不上标出来，管理员一键按文件改；隐藏的旧版本 / 别的动画层另列；律表能导出 Excel。
 */
import { useEffect, useMemo, useState } from "react";
import { Hint } from "@/components/ui/Hint";
import { Icon } from "@/components/ui/icons";
import { Button } from "@/components/ui/Button";
import { Tag } from "@/components/app/bits";
import { DropZone } from "@/components/library/intake";
import { isAdmin } from "@/domain/commands/core";
import type { CutRow, FileRow, ProjectRow } from "@/domain/model";
import type { ReportTable } from "@/domain/report";
import { groupTemplate } from "@/domain/templates";
import { filesOfCut } from "@/domain/queries";
import { U, useI18n } from "@/i18n/I18n";
import { blobSource } from "@/lib/audit/bytes";
import { readClipAnimation } from "@/lib/audit/clipAnim";
import { clipSheet, compareWithCut, type ClipSheet, type SheetLayer } from "@/lib/audit/clipSheet";
import { saveToDevice } from "@/lib/download";
import { useFiles } from "@/lib/files/FilesProvider";
import { useGuild } from "@/lib/store";

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

type Source = { kind: "file"; file: FileRow } | { kind: "local"; file: File };

const isClip = (name: string) => name.toLowerCase().endsWith(".clip");

/** 律表 → Excel：一帧一行，每层一列，换张的那一帧写张号（和纸上的摄影表一样）；第二张表是各层张数。 */
export function sheetTables(sheet: ClipSheet, title: string, lang: "zh" | "en"): ReportTable[] {
  const zh = lang === "zh";
  const header = [zh ? "帧" : "Frame", zh ? "秒+帧" : "Sec+frame", ...sheet.layers.map((l) => l.name)];
  const rows: (string | number | null)[][] = [];
  for (let f = 1; f <= sheet.frames; f++) {
    const sec = Math.floor((f - 1) / sheet.fps);
    const k = ((f - 1) % sheet.fps) + 1;
    rows.push([f, `${sec}+${k}`, ...sheet.layers.map((l) => {
      const seg = l.segments.find((s) => s.from === f);
      return seg ? (seg.cel ?? "×") : null;
    })]);
  }
  const sum: ReportTable = {
    key: "layers",
    name: zh ? "各层张数" : "Layers",
    header: [zh ? "层" : "Layer", zh ? "张数" : "Cels", zh ? "用到" : "Used", zh ? "在哪" : "Folder"],
    rows: [...sheet.layers.map((l) => [l.name, l.cels, l.used, l.path]), [zh ? "帧率" : "fps", sheet.fps, null, null], [zh ? "帧数" : "Frames", sheet.frames, null, null], [zh ? "秒" : "Seconds", sheet.seconds, null, null]],
    widths: [10, 8, 8, 24],
    styles: [],
    freezeCols: 1,
  };
  return [{ key: "timesheet", name: (zh ? `律表 ${title}` : `Timesheet ${title}`).slice(0, 31), header, rows, widths: [6, 8, ...sheet.layers.map(() => 6)], styles: [], freezeCols: 2 }, sum];
}

function SegmentBar({ layer, frames }: { layer: SheetLayer; frames: number }) {
  return (
    <div className="sheet-bar" role="img" aria-label={layer.segments.map((s) => `${s.cel ?? "×"} ${s.from}-${s.to}`).join(", ")}>
      {layer.segments.map((s, i) => {
        const w = ((s.to - s.from + 1) / Math.max(1, frames)) * 100;
        return (
          <span key={i} className="sheet-seg" data-empty={s.cel === null ? "yes" : undefined} data-odd={i % 2 ? "yes" : undefined} style={{ width: `${w}%` }} title={`${s.cel ?? "×"} · ${s.from}–${s.to}`}>
            {w >= 3 ? (s.cel ?? "") : ""}
          </span>
        );
      })}
    </div>
  );
}

export function ClipSheetCard({ project, cut }: { project: ProjectRow; cut: CutRow }) {
  const { world, me, dispatch, notify } = useGuild();
  const i18n = useI18n();
  const { L, f, err, lang } = i18n;
  const files = useFiles();
  const clips = useMemo(() => filesOfCut(world, cut.id).filter((x) => !x.archivedAt && isClip(x.name)).sort((a, b) => b.createdAt.localeCompare(a.createdAt)), [world, cut.id]);
  const [source, setSource] = useState<Source | null>(null);
  const [sheet, setSheet] = useState<ClipSheet | null>(null);
  const [state, setState] = useState<"idle" | "reading" | "failed" | "missing">("idle");
  const cur: Source | null = source ?? (clips[0] ? { kind: "file", file: clips[0] } : null);
  const curKey = cur ? (cur.kind === "file" ? cur.file.id : `local:${cur.file.name}:${cur.file.size}`) : null;

  useEffect(() => {
    let off = false;
    setSheet(null);
    if (!cur) return;
    setState("reading");
    void (async () => {
      const blob = cur.kind === "local" ? cur.file : await files.getBlob(cur.file.sha256);
      if (!blob) return !off && setState("missing");
      const anim = await readClipAnimation(blobSource(blob)).catch(() => null);
      if (off) return;
      if (!anim) return setState("failed");
      setSheet(clipSheet(anim));
      setState("idle");
    })();
    return () => {
      off = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [curKey]);

  const hasLayers = groupTemplate(project.group).hasLayers;
  const cmp = sheet ? compareWithCut(sheet, { layers: hasLayers ? cut.layers : [], seconds: cut.seconds }) : null;
  const name = cur ? cur.file.name : "";
  const apply = () => {
    if (!cmp || !sheet) return;
    const r = dispatch("cut.update", { cutId: cut.id, ...(hasLayers ? { layers: cmp.layers } : {}), seconds: sheet.seconds, reason: f(L.sheet.applyReason, { file: name }) }, { quiet: true });
    if (!r.ok) return notify(err(r.error), "Error");
    notify(L.sheet.appliedToast);
  };
  const exportIt = async () => {
    if (!sheet) return;
    const { tablesToXlsx } = await import("@/lib/sheets/write");
    const code = i18n.cut(cut, project.group);
    const bytes = await tablesToXlsx(sheetTables(sheet, code, lang));
    const r = await saveToDevice(`${project.code}-${code}-${lang === "en" ? "timesheet" : "律表"}.xlsx`, new Blob([new Uint8Array(bytes)], { type: XLSX_MIME }));
    if (!r.ok && r.reason !== "declined") notify(i18n.pt(r.message), "Error");
  };

  return (
    <section className="card clip-sheet" aria-labelledby="clip-sheet-title" data-testid="clip-sheet">
      <div className="card-head">
        <div className="stack" data-gap="tight">
          <div className="title-row">
            <h2 id="clip-sheet-title" className="t-heading-18">
              <Icon of="grid" className="h-icon" />
              {L.sheet.title}
            </h2>
            <Hint>{L.sheet.lead}</Hint>
          </div>
        </div>
        {sheet ? <Button Label={L.sheet.export} Icon="download" Size="Small" Style="Secondary" onClick={() => void exportIt()} data-testid="clip-sheet-export" /> : null}
      </div>
      <div className="row">
        {clips.length ? (
          <select
            className="field-control"
            value={cur?.kind === "file" ? cur.file.id : ""}
            onChange={(e) => {
              const file = clips.find((x) => x.id === e.target.value);
              if (file) setSource({ kind: "file", file });
            }}
            aria-label={L.sheet.pick}
            data-testid="clip-sheet-pick"
          >
            {cur?.kind === "local" ? <option value="">{cur.file.name}</option> : null}
            {clips.map((x) => (
              <option key={x.id} value={x.id} data-uc="">
                {x.name}
              </option>
            ))}
          </select>
        ) : null}
      </div>
      <DropZone
        testId="clip-sheet-drop"
        paste={false}
        hint={clips.length ? L.sheet.dropHintMore : L.sheet.dropHint}
        onFiles={(picked) => {
          const c = picked.find((x) => isClip(x.name));
          if (!c) return notify(L.sheet.notClip, "Error");
          setSource({ kind: "local", file: c });
        }}
      />
      {state === "reading" ? <p className="label">{L.sheet.reading}</p> : null}
      {state === "failed" ? <p className="label" data-tone="danger">{L.sheet.failed}</p> : null}
      {state === "missing" ? <p className="label" data-tone="danger">{L.sheet.missing}</p> : null}
      {sheet && cmp ? (
        <div className="stack" data-gap="small" data-testid="clip-sheet-result">
          <p className="label">
            <U>{name}</U> · {f(L.sheet.meta, { fps: sheet.fps, frames: sheet.frames, seconds: sheet.seconds })}
          </p>
          <div className="table-scroll">
            <table className="data sheet-compare" data-testid="clip-sheet-compare">
              <thead>
                <tr>
                  <th>{L.sheet.colLayer}</th>
                  <th>{L.sheet.colCard}</th>
                  <th>{L.sheet.colFile}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {hasLayers
                  ? cmp.rows.map((r) => (
                      <tr key={r.name} data-ok={r.ok ? "yes" : "no"} data-layer={r.name}>
                        <td>{r.name}</td>
                        <td className="num">{r.card ?? "—"}</td>
                        <td className="num">{r.file ?? "—"}</td>
                        <td>{r.ok ? <Tag tone="success">{L.sheet.ok}</Tag> : <Tag tone="warning">{r.card === null ? L.sheet.notOnCard : r.file === null ? L.sheet.notInFile : L.sheet.differ}</Tag>}</td>
                      </tr>
                    ))
                  : null}
                <tr data-ok={cmp.seconds.ok ? "yes" : "no"} data-layer="seconds">
                  <td>{L.sheet.seconds}</td>
                  <td className="num">{cmp.seconds.card}</td>
                  <td className="num">{cmp.seconds.file}</td>
                  <td>{cmp.seconds.ok ? <Tag tone="success">{L.sheet.ok}</Tag> : <Tag tone="warning">{L.sheet.differ}</Tag>}</td>
                </tr>
              </tbody>
            </table>
          </div>
          {cmp.ok ? (
            <p className="label" data-testid="clip-sheet-ok">
              {L.sheet.allOk}
            </p>
          ) : isAdmin(me) ? (
            <div className="row">
              <Button Label={L.sheet.apply} Size="Small" onClick={apply} data-testid="clip-sheet-apply" />
              <span className="label">{L.sheet.applyLead}</span>
            </div>
          ) : (
            <p className="label">{L.sheet.askAdmin}</p>
          )}

          <h3 className="t-body-14m">{L.sheet.timesheet}</h3>
          <div className="sheet-rows" data-testid="clip-sheet-rows">
            {sheet.layers.map((l) => (
              <div key={l.name} className="sheet-row" data-layer={l.name}>
                <span className="t-body-14m">{l.name}</span>
                <span className="label num">{l.used !== l.cels ? f(L.sheet.celsUsed, { n: l.cels, used: l.used }) : f(L.sheet.cels, { n: l.cels })}</span>
                <SegmentBar layer={l} frames={sheet.frames} />
              </div>
            ))}
          </div>

          {sheet.duplicates.length ? <p className="label" data-tone="warning">{f(L.sheet.duplicates, { names: sheet.duplicates.join(" · ") })}</p> : null}
          {sheet.extras.length ? (
            <p className="label" data-testid="clip-sheet-extras">
              {L.sheet.extras} {sheet.extras.map((l) => f(L.sheet.extraItem, { name: l.name, n: l.cels })).join(" · ")}
            </p>
          ) : null}
          {sheet.hidden.length ? (
            <div className="stack sheet-hidden" data-gap="tight" data-testid="clip-sheet-hidden">
              <span className="t-body-14m">{f(L.sheet.hiddenTitle, { n: sheet.hidden.length })}</span>
              <span className="label">{L.sheet.hiddenLead}</span>
              <ul className="list">
                {sheet.hidden.map((g) => (
                  <li key={g.path} data-testid="clip-sheet-hidden-group">
                    <span className="t-body-14m">
                      <U>{g.path}</U>
                    </span>
                    <span className="label">
                      {g.layers.map((l, i) => (
                        <span key={i}>
                          {i ? " · " : ""}
                          <U>{l.name}</U> {f(L.sheet.cels, { n: l.cels })} <span data-tone={l.match === "different" ? "warning" : undefined}>{L.sheet.match[l.match]}</span>
                        </span>
                      ))}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
