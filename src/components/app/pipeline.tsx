/**
 * 开工前排流程（SPEC §30）：前期 / 中期 / 后期三段，每个环节一行——开关 · 名字 · 等谁。
 * 用不上的关掉（后面的自动接到前一个上），缺的从「可以加上的」里打开，或者自己加。改一下存一下。
 */
import { Fragment, useState } from "react";
import { Hint } from "@/components/ui/Hint";
import { Icon } from "@/components/ui/icons";
import { Button } from "@/components/ui/Button";
import { SelectField, Tag, TextField } from "@/components/app/bits";
import { GRAIN, PHASE, type Grain, type Phase, type ProjectRow } from "@/domain/model";
import { ancestorsOf, liveUpstreamKeys, pipelineOf, slotTemplate } from "@/domain/pipeline";
import { groupTemplate } from "@/domain/templates";
import { useI18n } from "@/i18n/I18n";
import { useGuild } from "@/lib/store";

export function PipelineEditor({ project, admin }: { project: ProjectRow; admin: boolean }) {
  const { dispatch } = useGuild();
  const { L, f, r: rich, err, stageName, stage: stageEl } = useI18n();
  const [editing, setEditing] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const items = pipelineOf(project);
  const rows = items.flatMap((item) => {
    const t = slotTemplate(project, item);
    return t ? [{ item, t, like: { templateKey: t.key, name: t.name } }] : [];
  });
  const byKey = new Map(rows.map((r) => [r.item.key, r]));
  const live = rows.filter((r) => r.item.on);
  const nameEl = (key: string) => {
    const r = byKey.get(key);
    return r ? stageEl(project.group, r.like) : key;
  };
  const run = (input: Omit<Parameters<typeof send>[0], "projectId">) => send({ projectId: project.id, ...input });
  function send(input: { projectId: string; set?: { key: string; on?: boolean; upstream?: string[] }[]; add?: { name: string; phase: Phase; grain: Grain; afterKey: string | null; insertBetween: boolean }; remove?: string; reset?: boolean }): boolean {
    const r = dispatch("project.set_pipeline", input, { quiet: true });
    setError(r.ok ? null : err(r.error));
    setResetting(false);
    return r.ok;
  }
  const row = ({ item, t, like }: (typeof rows)[number]) => {
    const name = stageName(project.group, like);
    const waits = liveUpstreamKeys(items, item.key);
    const open = editing === item.key;
    return (
      <li key={item.key} className="pipe-row" data-on={item.on ? "yes" : "no"} data-testid={`pipe-${item.key}`}>
        <label className="pipe-main">
          <input type="checkbox" checked={item.on} disabled={!admin} aria-label={f(item.on ? L.pipeline.turnOff : L.pipeline.turnOn, { name })} onChange={(e) => run({ set: [{ key: item.key, on: e.target.checked }] })} data-testid={`pipe-toggle-${item.key}`} />
          <span className="t-body-14m">{stageEl(project.group, like)}</span>
          {item.custom ? <Tag>{L.pipeline.custom}</Tag> : null}
        </label>
        {item.on ? (
          <span className="label pipe-waits">
            {waits.length ? rich(L.pipeline.waits, { names: waits.map((k, i) => <Fragment key={k}>{i ? L.zero.listSep : ""}{nameEl(k)}</Fragment>) }) : L.pipeline.first}
            {admin ? (
              <button type="button" className="inline-link" aria-label={f(L.pipeline.editWaits, { name })} aria-expanded={open} onClick={() => setEditing(open ? null : item.key)} data-testid={`pipe-edit-${item.key}`}>
                {L.pipeline.editWaitsShort}
              </button>
            ) : null}
          </span>
        ) : null}
        {open && item.on ? (
          <div className="stack pipe-edit" data-gap="small">
            <span className="field-label">{rich(L.pipeline.waitsTitle, { name: stageEl(project.group, like) })}</span>
            <div className="chips">
              {live
                .filter((o) => o.item.key !== item.key && !ancestorsOf(items, o.item.key).has(item.key))
                .map((o) => {
                  const picked = waits.includes(o.item.key);
                  return (
                    <button key={o.item.key} type="button" className="ui-chip" aria-pressed={picked} onClick={() => run({ set: [{ key: item.key, upstream: picked ? waits.filter((k) => k !== o.item.key) : [...waits, o.item.key] }] })} data-testid={`pipe-wait-${item.key}-${o.item.key}`}>
                      {stageEl(project.group, o.like)}
                    </button>
                  );
                })}
            </div>
            {item.custom ? (
              <div className="form-actions" data-justify="start">
                <Button Label={L.pipeline.removeShort} aria-label={f(L.pipeline.remove, { name })} Size="Small" Style="Ghost" onClick={() => run({ remove: item.key }) && setEditing(null)} data-testid={`pipe-remove-${item.key}`} />
              </div>
            ) : null}
          </div>
        ) : null}
      </li>
    );
  };
  return (
    <section className="stack pipe" data-gap="small" aria-labelledby="pipe-title" data-testid="pipeline">
      <div className="card-head">
        <div className="title-row">
          <h3 id="pipe-title" className="t-heading-18">
            <Icon of="workflow" className="h-icon" />
            {L.pipeline.title}
          </h3>
          <Hint>{admin ? L.pipeline.hint : L.pipeline.hintView}</Hint>
        </div>
        <span className="label" data-testid="pipe-count">
          {f(L.pipeline.count, { n: live.length })}
        </span>
      </div>
      <div className="pipe-lanes">
        {PHASE.map((ph) => {
          const mine = rows.filter((r) => r.t.phase === ph);
          const shown = mine.filter((r) => r.item.on);
          const more = mine.filter((r) => !r.item.on);
          return (
            <div key={ph} className="pipe-lane" data-testid={`pipe-lane-${ph}`}>
              <span className="label pipe-lane-head">
                {L.labels.phase[ph]} · {f(L.pipeline.countEach, { n: shown.length })}
              </span>
              {shown.length ? <ul className="pipe-list">{shown.map(row)}</ul> : <span className="label">{L.pipeline.empty}</span>}
              {more.length && admin ? (
                <details data-testid={`pipe-more-${ph}`}>
                  <summary className="label">{f(L.pipeline.more, { n: more.length })}</summary>
                  <ul className="pipe-list">{more.map(row)}</ul>
                </details>
              ) : null}
            </div>
          );
        })}
      </div>
      {error ? (
        <p className="error-text" role="alert">
          {error}
        </p>
      ) : null}
      {admin && adding ? <AddOwnStage project={project} options={live.map((r) => ({ key: r.item.key, name: stageName(project.group, r.like), phase: r.t.phase }))} onAdd={(add) => run({ add }) && setAdding(false)} onCancel={() => setAdding(false)} /> : null}
      {admin && !adding ? (
        <div className="form-actions" data-justify="start">
          <Button Label={L.pipeline.add} Icon="plus" Size="Small" Style="Secondary" onClick={() => setAdding(true)} data-testid="pipe-add" />
          {project.pipeline ? <Button Label={resetting ? L.pipeline.resetConfirm : L.pipeline.reset} Size="Small" Style="Ghost" onClick={() => (resetting ? run({ reset: true }) : setResetting(true))} data-testid="pipe-reset" /> : null}
        </div>
      ) : null}
    </section>
  );
}

function AddOwnStage({ project, options, onAdd, onCancel }: { project: ProjectRow; options: { key: string; name: string; phase: Phase }[]; onAdd: (add: { name: string; phase: Phase; grain: Grain; afterKey: string | null; insertBetween: boolean }) => void; onCancel: () => void }) {
  const { L } = useI18n();
  const [name, setName] = useState("");
  const [phase, setPhase] = useState<Phase>("pre");
  const [grain, setGrain] = useState<Grain>("project");
  const [after, setAfter] = useState("");
  const [between, setBetween] = useState(false);
  const grains = GRAIN.filter((g) => g !== "layer" || groupTemplate(project.group).hasLayers);
  return (
    <div className="stack flex-box" data-gap="small" data-testid="pipe-add-form">
      <div className="form-grid">
        <TextField label={L.pipeline.addName} value={name} onChange={(e) => setName(e.target.value)} data-testid="pipe-add-name" />
        <SelectField label={L.pipeline.addPhase} value={phase} onChange={(e) => setPhase(e.target.value as Phase)} data-testid="pipe-add-phase">
          {PHASE.map((p) => (
            <option key={p} value={p}>
              {L.labels.phase[p]}
            </option>
          ))}
        </SelectField>
        <SelectField
          label={L.pipeline.addAfter}
          value={after}
          onChange={(e) => {
            setAfter(e.target.value);
            const o = options.find((x) => x.key === e.target.value);
            if (o) setPhase(o.phase);
          }}
          data-testid="pipe-add-after"
        >
          <option value="">{L.pipeline.addAfterNone}</option>
          {options.map((o) => (
            <option key={o.key} value={o.key}>
              {o.name}
            </option>
          ))}
        </SelectField>
        <SelectField label={L.pipeline.addGrain} value={grain} onChange={(e) => setGrain(e.target.value as Grain)} data-testid="pipe-add-grain">
          {grains.map((g) => (
            <option key={g} value={g}>
              {L.labels.grain[g]}
            </option>
          ))}
        </SelectField>
      </div>
      {after ? (
        <label className="pipe-main">
          <input type="checkbox" checked={between} onChange={(e) => setBetween(e.target.checked)} data-testid="pipe-add-between" />
          <span>{L.pipeline.addBetween}</span>
        </label>
      ) : null}
      <div className="form-actions">
        <Button Label={L.common.cancel} Size="Small" Style="Ghost" onClick={onCancel} />
        <Button Label={L.pipeline.addGo} Size="Small" Style="Accent" onClick={() => onAdd({ name, phase, grain, afterKey: after || null, insertBetween: !!after && between })} data-testid="pipe-add-go" />
      </div>
    </div>
  );
}
