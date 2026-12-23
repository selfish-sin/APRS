/** 结算（SPEC §31.3）：预算和预计 · 应付（待确认 → 已确认 → 已付）· 环节单价。只记账，不经手钱。 */
import { useMemo, useState } from "react";
import { Hint } from "@/components/ui/Hint";
import { Icon } from "@/components/ui/icons";
import { Button } from "@/components/ui/Button";
import { Drawer } from "@/components/ui/Drawer";
import { Empty, SelectField, Stat, Tag, TextField } from "@/components/app/bits";
import { isAdmin } from "@/domain/commands/core";
import type { Id, PayableStatus, ProjectRow } from "@/domain/model";
import { moneyText } from "@/domain/money";
import { moneyTotals, payablesFor, projectMoney, projects as projectsOf, stagesOf, type PayableView } from "@/domain/queries";
import { U, useI18n } from "@/i18n/I18n";
import { useRoute } from "@/lib/router";
import { useGuild } from "@/lib/store";

const TONE: Record<PayableStatus, "warning" | "info" | "success" | undefined> = { pending: "warning", confirmed: "info", paid: "success", void: undefined };

export function MoneyPage() {
  const { world, me } = useGuild();
  const { L } = useI18n();
  const route = useRoute();
  const admin = isAdmin(me);
  // 定了价的排前面
  const list = projectsOf(world);
  const hasPrice = (id: Id) => stagesOf(world, id).some((s) => s.price);
  const all = [...list.filter((p) => hasPrice(p.id)), ...list.filter((p) => !hasPrice(p.id))];
  const [project, setProject] = useState<Id | "">(() => (all.some((p) => p.id === route.query.get("project")) ? (route.query.get("project") as Id) : ""));
  const [scope, setScope] = useState<"all" | "mine">(admin ? "all" : "mine");
  const rows = useMemo(() => payablesFor(world, me.id, project || null).filter((v) => scope === "all" || v.row.memberId === me.id), [world, me.id, project, scope]);
  const totals = moneyTotals(rows.map((v) => v.row));
  const picked = all.find((p) => p.id === project) ?? null;
  return (
    <>
      <div className="page-head">
        <div className="page-head-text">
          <div className="title-row">
            <h1 className="t-title-32">{L.money.title}</h1>
            <Hint>{admin ? L.money.lead : L.money.leadMember}</Hint>
          </div>
          <span className="muted">{L.money.privacy}</span>
        </div>
        <div className="page-head-actions">
          {admin ? (
            <div className="seg" role="radiogroup" aria-label={L.money.who}>
              {(["all", "mine"] as const).map((k) => (
                <button key={k} type="button" role="radio" aria-checked={scope === k} aria-pressed={scope === k} onClick={() => setScope(k)} data-testid={`money-scope-${k}`}>
                  {k === "all" ? L.money.everyone : L.money.mine}
                </button>
              ))}
            </div>
          ) : null}
          {all.length > 1 ? (
            <SelectField label={L.money.project} value={project} onChange={(e) => setProject(e.target.value as Id)} data-testid="money-project">
              <option value="">{L.money.allProjects}</option>
              {all.map((p) => (
                <option key={p.id} value={p.id} data-uc="">
                  {p.name}
                </option>
              ))}
            </SelectField>
          ) : null}
        </div>
      </div>
      {totals.map((t) => (
        <section key={t.currency} className="card stats" data-testid="money-totals" aria-label={L.money.title}>
          <Stat label={L.money.status.pending} icon="clock" value={moneyText(t.sums.pending, t.currency)} />
          <Stat label={L.money.status.confirmed} icon="check" value={moneyText(t.sums.confirmed, t.currency)} />
          <Stat label={L.money.status.paid} icon="archive" value={moneyText(t.sums.paid, t.currency)} />
        </section>
      ))}
      <PayableTable rows={rows} admin={admin && scope === "all"} />
      {(picked ? [picked] : all).map((p) => (
        <ProjectMoneyCard key={p.id} project={p} admin={admin} />
      ))}
    </>
  );
}

function PayableTable({ rows, admin }: { rows: PayableView[]; admin: boolean }) {
  const { dispatch, notify } = useGuild();
  const { L, f, r: rich, ph, date, num } = useI18n();
  const [picked, setPicked] = useState<ReadonlySet<Id>>(new Set());
  const [paying, setPaying] = useState<PayableView[] | null>(null);
  const [note, setNote] = useState("");
  const chosen = rows.filter((v) => picked.has(v.row.id));
  const pending = chosen.filter((v) => v.row.status === "pending");
  const confirmed = chosen.filter((v) => v.row.status === "confirmed");
  const move = (list: PayableView[], status: "pending" | "confirmed" | "paid", text?: string) => {
    const r = dispatch("payable.set", { payableIds: list.map((v) => v.row.id), status, ...(text ? { note: text } : {}) });
    if (!r.ok) return;
    notify(f(L.money.moved, { n: list.length }));
    setPicked(new Set());
  };
  const open = rows.filter((v) => v.row.status !== "paid");
  if (!rows.length)
    return (
      <section className="card" data-testid="payables">
        <Empty>{admin ? L.money.empty : L.money.emptyMine}</Empty>
      </section>
    );
  return (
    <section className="card" data-testid="payables">
      <div className="table-scroll">
        <table className="data money-table">
          <thead>
            <tr>
              {admin ? (
                <th>
                  <input type="checkbox" aria-label={L.money.pickAll} checked={open.length > 0 && open.every((v) => picked.has(v.row.id))} onChange={(e) => setPicked(new Set(e.target.checked ? open.map((v) => v.row.id) : []))} data-testid="payable-all" />
                </th>
              ) : null}
              <th>{L.money.who}</th>
              <th>{L.money.task}</th>
              <th className="num">{L.money.amount}</th>
              <th>{L.money.state}</th>
              <th>{L.money.when}</th>
              {admin ? <th /> : null}
            </tr>
          </thead>
          <tbody>
            {rows.map((v) => (
              <tr key={v.row.id} data-testid="payable-row">
                {admin ? (
                  <td>
                    {v.row.status !== "paid" ? (
                      <input
                        type="checkbox"
                        aria-label={L.money.pick}
                        checked={picked.has(v.row.id)}
                        onChange={() => setPicked((s) => new Set(s.has(v.row.id) ? Array.from(s).filter((x) => x !== v.row.id) : [...Array.from(s), v.row.id]))}
                        data-testid="payable-pick"
                      />
                    ) : null}
                  </td>
                ) : null}
                <td>{v.member ? <U>{v.member.nickname}</U> : rich(L.money.outsourced, { name: <U>{v.row.payeeName ?? ""}</U> })}</td>
                <td>
                  {v.view ? ph(v.view.labelP) : "—"}
                  {v.view ? (
                    <span className="label">
                      {" "}
                      <U>{v.view.project.name}</U>
                    </span>
                  ) : null}
                </td>
                <td className="num">
                  <span className="t-body-14m">{v.text}</span>
                  <br />
                  <span className="label">{v.row.unitPrice === null ? L.money.flat : f(L.money.each, { unit: moneyText(v.row.unitPrice, v.row.currency), n: num(v.row.workload) })}</span>
                </td>
                <td>
                  <Tag tone={TONE[v.row.status]}>{L.money.status[v.row.status]}</Tag>
                  {v.row.note ? (
                    <span className="label break">
                      {" "}
                      <U>{v.row.note}</U>
                    </span>
                  ) : null}
                </td>
                <td className="label">{date((v.row.paidAt ?? v.row.confirmedAt ?? v.row.at).slice(0, 10))}</td>
                {admin ? (
                  <td>
                    <span className="row" data-gap="small">
                      {v.row.status === "pending" ? <Button Label={L.money.confirm} Size="Small" Style="Secondary" onClick={() => move([v], "confirmed")} data-testid="payable-confirm" /> : null}
                      {v.row.status === "confirmed" ? <Button Label={L.money.pay} Size="Small" Style="Secondary" onClick={() => setPaying([v])} data-testid="payable-pay" /> : null}
                      {v.row.status !== "pending" ? <Button Label={L.money.back} Size="Small" Style="Ghost" onClick={() => move([v], v.row.status === "paid" ? "confirmed" : "pending")} data-testid="payable-back" /> : null}
                    </span>
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {admin && chosen.length ? (
        <div className="form-actions">
          {pending.length ? <Button Label={f(L.money.confirmAll, { n: pending.length })} Icon="check" Style="Accent" onClick={() => move(pending, "confirmed")} data-testid="payables-confirm" /> : null}
          {confirmed.length ? <Button Label={f(L.money.payAll, { n: confirmed.length })} Icon="archive" Style="Secondary" onClick={() => setPaying(confirmed)} data-testid="payables-pay" /> : null}
        </div>
      ) : null}
      {paying ? (
        <Drawer
          Type="Dialog"
          Title={L.money.payTitle}
          Body={f(L.money.payBody, {
            sum: moneyTotals(paying.map((v) => v.row))
              .map((t) => moneyText(t.sums.confirmed, t.currency))
              .join(" + "),
            n: paying.length,
          })}
          open
          onClose={() => setPaying(null)}
          actions={
            <>
              <Button Label={L.money.cancel} Style="Secondary" onClick={() => setPaying(null)} />
              <Button
                Label={L.money.pay}
                Style="Accent"
                onClick={() => {
                  move(paying, "paid", note.trim());
                  setPaying(null);
                  setNote("");
                }}
                data-testid="pay-confirm"
              />
            </>
          }
        >
          <TextField label={L.money.payNote} value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} data-testid="pay-note" />
        </Drawer>
      ) : null}
    </section>
  );
}

function ProjectMoneyCard({ project, admin }: { project: ProjectRow; admin: boolean }) {
  const { world } = useGuild();
  const { L, f, stage: stageEl, unit } = useI18n();
  const [editing, setEditing] = useState(false);
  const m = projectMoney(world, project.id)!;
  const stages = stagesOf(world, project.id).filter((s) => !s.disabled);
  const priced = stages.filter((s) => s.price);
  const left = m.budget === null ? 0 : Math.abs(m.budget - m.forecast);
  if (!stages.length) return null;
  return (
    <section className="card" aria-label={project.name} data-testid="project-money">
      <div className="card-head">
        <div className="title-row">
          <h2 className="t-heading-18">
            <Icon of="tag" className="h-icon" />
            <U>{project.name}</U> <span className="label">{L.money.priceTitle}</span>
          </h2>
          <Hint>{L.money.priceLead}</Hint>
        </div>
        {admin && !editing ? <Button Label={L.money.edit} Icon="pen" Size="Small" Style="Secondary" onClick={() => setEditing(true)} data-testid="price-edit" /> : null}
      </div>
      {admin && (priced.length || m.budget !== null) ? (
        <div className="stats">
          <Stat label={L.money.budget} value={m.budget === null ? L.handoff.noBudget : moneyText(m.budget, m.currency)} zh={m.budget === null} />
          <Stat label={L.money.forecast} value={moneyText(m.forecast, m.currency)} />
          <Stat label={L.money.toCome} value={moneyText(m.toCome, m.currency)} />
        </div>
      ) : null}
      {admin && m.budget !== null ? (
        <p>
          <Tag tone={m.over ? "danger" : "success"}>{f(m.over ? L.money.over : L.money.within, { n: moneyText(left, m.currency) })}</Tag>
        </p>
      ) : null}
      {editing ? (
        <PriceForm project={project} onDone={() => setEditing(false)} />
      ) : (
        <div className="chips">
          {priced.map((s) => (
            <Tag key={s.id}>
              {stageEl(project.group, s)} {moneyText(s.price!, m.currency)} / {unit(s.unit, project.group, 1)}
            </Tag>
          ))}
          {m.unpriced ? <span className="label">{f(L.money.unpriced, { n: m.unpriced })}</span> : null}
        </div>
      )}
    </section>
  );
}

function PriceForm({ project, onDone }: { project: ProjectRow; onDone: () => void }) {
  const { world, dispatch, notify } = useGuild();
  const { L, f, err, stageName, unit } = useI18n();
  const stages = stagesOf(world, project.id).filter((s) => !s.disabled);
  const [v, setV] = useState<Record<Id, string>>(() => Object.fromEntries(stages.map((s) => [s.id, s.price ? String(s.price) : ""])));
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="stack"
      data-gap="small"
      data-testid="price-form"
      onSubmit={(e) => {
        e.preventDefault();
        const r = dispatch("stage.set_price", { projectId: project.id, prices: stages.map((s) => ({ stageId: s.id, price: v[s.id].trim() ? Number(v[s.id]) : null })) }, { quiet: true });
        if (!r.ok) return setError(err(r.error));
        notify(L.money.priceSaved, "Neutral");
        onDone();
      }}
    >
      <div className="price-grid">
        {stages.map((s) => (
          <TextField
            key={s.id}
            label={
              <>
                {stageName(project.group, s)} <span className="label">{f(L.money.pricePer, { unit: unit(s.unit, project.group, 1) })}</span>
              </>
            }
            type="number"
            min={0}
            step="0.01"
            inputMode="decimal"
            value={v[s.id]}
            onChange={(e) => setV({ ...v, [s.id]: e.target.value })}
            data-testid={`price-${s.templateKey}`}
          />
        ))}
      </div>
      {error ? (
        <p className="error-text" role="alert">
          {error}
        </p>
      ) : null}
      <div className="form-actions">
        <Button Label={L.money.priceSave} Style="Accent" type="submit" data-testid="price-save" />
        <Button Label={L.money.cancel} Style="Ghost" onClick={onDone} />
      </div>
    </form>
  );
}
