/** 管理「排错」（SPEC §27.6）：连着的电脑自查出来的 · 程序自己记下来的错。 */
import { useCallback, useEffect, useState } from "react";
import { Hint } from "@/components/ui/Hint";
import { Icon } from "@/components/ui/icons";
import { Button } from "@/components/ui/Button";
import { Empty, Tag, copyText } from "@/components/app/bits";
import type { DomainError } from "@/domain/commands";
import { memberById } from "@/domain/queries";
import { Joined, U, useI18n } from "@/i18n/I18n";
import type { DeviceView, ProblemView } from "@/lib/link/protocol";
import { Link } from "@/lib/router";
import { wireToDomain } from "@/lib/server/api";
import { useServer } from "@/lib/server/ServerStore";
import { useGuild } from "@/lib/store";
import { CheckList } from "./Link";

export function ProblemsTab() {
  const { world, notify } = useGuild();
  const server = useServer()!;
  const { L, f, err, dateTime } = useI18n();
  const [problems, setProblems] = useState<ProblemView[] | null>(null);
  const [devices, setDevices] = useState<DeviceView[]>([]);
  const [error, setError] = useState<DomainError | null>(null);
  const load = useCallback(async () => {
    const [p, d] = await Promise.all([server.api.problems(), server.api.localVersions()]);
    if (p.ok) setProblems(p.problems);
    else setError(wireToDomain(p.error));
    if (d.ok) setDevices(d.devices);
  }, [server.api]);
  useEffect(() => {
    void load();
  }, [load]);
  const bad = devices.filter((d) => d.checks.some((c) => !c.ok));
  return (
    <div className="stack">
      <section className="card" aria-label={L.link.computerChecks} data-testid="computer-checks">
        <h2 className="t-heading-18">
          <Icon of="monitor" className="h-icon" />
          {L.link.computerChecks}
        </h2>
        {bad.length ? (
          bad.map((d) => (
            <div key={d.id} className="stack" data-gap="small">
              <Link to={`/local/${d.id}`} className="t-body-14m">
                <U>{f(L.link.computerOf, { name: d.name, member: memberById(world, d.member_id)?.nickname ?? "?" })}</U>
              </Link>
              <CheckList checks={d.checks.filter((c) => !c.ok)} />
            </div>
          ))
        ) : (
          <Empty>{L.link.computerChecksOk}</Empty>
        )}
      </section>
      <section className="card" aria-label={L.link.problemsTitle} data-testid="problems">
        <div className="title-row">
          <h2 className="t-heading-18">
            <Icon of="alert" className="h-icon" />
            {L.link.problemsTitle} <span className="count">{problems?.length ?? 0}</span>
          </h2>
          <Hint>{L.link.problemsLead}</Hint>
        </div>
        {error ? <p className="error-text">{err(error)}</p> : null}
        {problems && !problems.length ? <Empty>{L.link.problemsEmpty}</Empty> : null}
        <ul className="list">
          {problems?.map((p) => (
            <li key={p.id} data-testid="problem">
              <div className="list-main">
                <span className="break">
                  <U>{p.message}</U>
                </span>
                <span className="label">
                  <Joined parts={[memberById(world, p.member_id ?? "") ? <U>{memberById(world, p.member_id ?? "")!.nickname}</U> : null, p.page ? <U>{p.page}</U> : null, p.version ? `v${p.version}` : null, f(L.link.times, { n: p.count }), f(L.link.lastAt, { at: dateTime(p.last_at) })]} />
                </span>
              </div>
              <Tag>{p.where === "desktop" ? L.link.whereDesktop : L.link.whereWeb}</Tag>
              <Button
                Label={L.link.copyProblem}
                Icon="copy"
                Size="Small"
                Style="Ghost"
                onClick={() => void copyText([p.message, p.where, p.page, p.version, `×${p.count}`, p.last_at].filter(Boolean).join("\n")).then((ok) => ok && notify(L.link.copied, "Neutral"))}
              />
              <Button
                Label={L.link.clearProblem}
                Size="Small"
                Style="Ghost"
                onClick={async () => {
                  const r = await server.api.clearProblem(p.id);
                  if (!r.ok) setError(wireToDomain(r.error));
                  void load();
                }}
              />
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
