/**
 * 网页「本地版本」（SPEC §27.4）：每台电脑里现在是什么样 · 正在发生什么 · 和制作组版本差在哪。只看，不改。
 *   /local        全部电脑
 *   /local/<id>   一台电脑
 */
import { useCallback, useEffect, useState } from "react";
import { Icon, type IconName } from "@/components/ui/icons";
import { Button } from "@/components/ui/Button";
import { Drawer } from "@/components/ui/Drawer";
import { StatusPill } from "@/components/ui/StatusPill";
import { Empty, MemberAvatar, Tag } from "@/components/app/bits";
import { FileMark, FileTask } from "@/components/app/localFiles";
import type { StepLine, TaskSide, VersionCompare } from "@/domain/compareVersions";
import { isAdmin } from "@/domain/commands/core";
import type { DomainError } from "@/domain/commands";
import { memberById } from "@/domain/queries";
import { uc } from "@/domain/text";
import { Joined, U, useI18n } from "@/i18n/I18n";
import type { DeviceView, LocalEvent } from "@/lib/link/protocol";
import { Link, navigate, useRoute } from "@/lib/router";
import { wireToDomain } from "@/lib/server/api";
import { useServer } from "@/lib/server/ServerStore";
import { useGuild } from "@/lib/store";
import { CheckList } from "./Link";
import { NotFound } from "./NotFound";

const REFRESH_MS = 5000;

/** 每几秒拉一次（页面在前台时）；换了 key 重新来。 */
function usePolled<T>(key: string, load: () => Promise<{ ok: true; data: T } | { ok: false; error: DomainError }>) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<DomainError | null>(null);
  useEffect(() => {
    let alive = true;
    setData(null);
    const go = async () => {
      if (document.visibilityState === "hidden") return;
      const r = await load();
      if (!alive) return;
      if (r.ok) setData(r.data);
      setError(r.ok ? null : r.error);
    };
    void go();
    const timer = setInterval(() => void go(), REFRESH_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
    // load 每次都是新的函数，只看 key
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return { data, error };
}

export function LocalPage() {
  const server = useServer();
  const route = useRoute();
  if (!server) return <NotFound />;
  return route.segments[1] ? <OneComputer id={route.segments[1]} /> : <AllComputers />;
}

function Presence({ d, now }: { d: DeviceView; now: string }) {
  const { L, f, relative } = useI18n();
  return d.online ? <Tag tone="success">● {L.link.online}</Tag> : <Tag>○ {f(L.link.offlineSince, { at: relative(d.last_seen_at, now) })}</Tag>;
}

/** 一句话：和制作组版本差几步。 */
function Gap({ d }: { d: DeviceView }) {
  const { L, f } = useI18n();
  if (d.arriving) return <span>{f(L.link.arriving, d.arriving)}</span>;
  if (!d.local_only && !d.crew_only) return <span>{L.link.same}</span>;
  return <Joined parts={[d.local_only ? f(L.link.localAhead, { n: d.local_only }) : null, d.crew_only ? f(L.link.crewAhead, { n: d.crew_only }) : null]} />;
}

function EventLine({ e, now }: { e: LocalEvent; now: string }) {
  const { L, r, relative } = useI18n();
  return (
    <>
      {r(L.link.event[e.kind], { name: uc(e.name ?? "") })} <span className="label">{relative(e.at, now)}</span>
    </>
  );
}

function Owner({ d }: { d: DeviceView }) {
  const { world } = useGuild();
  const { L, r } = useI18n();
  const m = memberById(world, d.member_id);
  const local = d.local_member_id && d.local_member_id !== d.member_id ? memberById(world, d.local_member_id) : null;
  return (
    <span className="label">
      <Joined parts={[m ? <U>{m.nickname}</U> : null, d.os, d.app_version ? `v${d.app_version}` : null, local ? r(L.link.localMemberDiffers, { name: uc(local.nickname) }) : null]} />
    </span>
  );
}

function AllComputers() {
  const { world } = useGuild();
  const server = useServer()!;
  const { L, f, err } = useI18n();
  const { data, error } = usePolled("all", async () => {
    const r = await server.api.localVersions();
    return r.ok ? { ok: true as const, data: r } : { ok: false as const, error: wireToDomain(r.error) };
  });
  return (
    <>
      <div className="page-head">
        <div className="page-head-text">
          <h1 className="t-title-32">{L.link.localTitle}</h1>
          <span className="muted">{L.link.localLead}</span>
        </div>
      </div>
      {error ? <p className="error-text">{err(error)}</p> : null}
      {data && !data.devices.length ? (
        <section className="card">
          <Empty>{L.link.localEmpty}</Empty>
        </section>
      ) : null}
      <div className="stack">
        {data?.devices.map((d) => (
          <section key={d.id} className="card" aria-label={d.name} data-testid="computer">
            <div className="row" data-justify="between">
              <div className="row">
                <MemberAvatar member={memberById(world, d.member_id)} size="40" />
                <div className="stack" data-gap="small">
                  <h2 className="t-heading-18">
                    <U>{d.name}</U>
                  </h2>
                  <Owner d={d} />
                </div>
              </div>
              <Presence d={d} now={data.now} />
            </div>
            <p data-testid="gap">
              <Gap d={d} />
              {d.files.length ? ` · ${f(L.link.filesN, { n: d.files.length })}` : ""}
            </p>
            {d.events[0] ? (
              <p className="muted" data-testid="latest-event">
                <EventLine e={d.events[0]} now={data.now} />
              </p>
            ) : null}
            <CheckList checks={d.checks} onlyBad />
            <div className="form-actions">
              <Link to={`/local/${d.id}`} className="ui-button" data-style="Secondary" data-size="Small" data-testid="open-computer">
                {L.link.open}
              </Link>
            </div>
          </section>
        ))}
      </div>
    </>
  );
}

function OneComputer({ id }: { id: string }) {
  const { me, notify } = useGuild();
  const server = useServer()!;
  const { L, f, err, dateTime } = useI18n();
  const [ask, setAsk] = useState(false);
  const load = useCallback(async () => {
    const r = await server.api.localVersion(id);
    return r.ok ? { ok: true as const, data: r } : { ok: false as const, error: wireToDomain(r.error) };
  }, [server.api, id]);
  const { data, error } = usePolled(id, load);
  const d = data?.device;
  const back = (
    <div className="crumbs">
      <Link to="/local">{L.link.back}</Link>
    </div>
  );
  if (!d || !data)
    return (
      <>
        {back}
        {error ? <p className="error-text">{err(error)}</p> : null}
      </>
    );
  return (
    <>
      <div className="page-head">
        <div className="page-head-text">
          {back}
          <h1 className="t-title-32">
            <U>{d.name}</U>
          </h1>
          <Owner d={d} />
          <span className="muted">
            <Gap d={d} />
          </span>
        </div>
        <div className="page-head-actions">
          <Presence d={d} now={data.now} />
          {d.member_id === me.id || isAdmin(me) ? <Button Label={L.link.removeComputer} Style="Ghost" Size="Small" onClick={() => setAsk(true)} data-testid="remove-computer" /> : null}
        </div>
      </div>
      {error ? <p className="error-text">{err(error)}</p> : null}
      <div className="grid-2">
        <div className="stack">
          {data.compare ? <Differences c={data.compare} /> : null}
        </div>
        <div className="stack">
          <section className="card" aria-label={L.link.happening} data-testid="happening">
            <h2 className="t-heading-18">
              <Icon of="pulse" className="h-icon" />
              {L.link.happening}
            </h2>
            {d.events.length ? (
              <ul className="list">
                {d.events.map((e, i) => (
                  <li key={i}>
                    <div className="list-main">
                      <span>
                        <EventLine e={e} now={data.now} />
                      </span>
                      {e.task_id ? <FileTask taskId={e.task_id} /> : null}
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <Empty>{L.link.happeningEmpty}</Empty>
            )}
          </section>
          <section className="card" aria-label={L.link.filesOn} data-testid="computer-files">
            <h2 className="t-heading-18">
              <Icon of="page" className="h-icon" />
              {L.link.filesOn} <span className="count">{d.files.length}</span>
            </h2>
            {d.files.length ? (
              <ul className="list">
                {d.files.map((x) => (
                  <li key={x.id}>
                    <div className="list-main">
                      <span className="t-body-14m break">
                        <U>{x.name}</U>
                      </span>
                      <FileTask taskId={x.task_id} />
                      <span className="label">
                        <Joined parts={[x.modified_at ? f(L.link.savedAt, { at: dateTime(x.modified_at) }) : null, x.sha256 ? <span title={x.sha256}>{f(L.link.sha, { sha: x.sha256.slice(0, 12) })}</span> : null]} />
                      </span>
                      <span className="chips">
                        <FileMark file={x} />
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <Empty>{L.link.filesOnEmpty}</Empty>
            )}
            <p className="label">{L.link.noClip}</p>
          </section>
          {d.checks.length ? (
            <section className="card" aria-label={L.link.checksTitle}>
              <h2 className="t-heading-18">
                <Icon of="checklist" className="h-icon" />
                {L.link.checksTitle}
              </h2>
              <CheckList checks={d.checks} />
            </section>
          ) : null}
        </div>
      </div>
      <Drawer
        Type="Dialog"
        Title={f(L.link.removeComputerTitle, { name: d.name })}
        Body={L.link.removeComputerLead}
        open={ask}
        onClose={() => setAsk(false)}
        actions={
          <>
            <Button Label={L.link.cancel} Style="Secondary" onClick={() => setAsk(false)} />
            <Button
              Label={L.link.removeComputer}
              Style="Primary"
              data-testid="remove-computer-yes"
              onClick={async () => {
                setAsk(false);
                const r = await server.api.removeDevice(d.id);
                if (!r.ok) return notify(err(wireToDomain(r.error)), "Error");
                void server.refreshMe();
                notify(L.link.removed, "Neutral");
                navigate("/local");
              }}
            />
          </>
        }
      />
    </>
  );
}

function Differences({ c }: { c: VersionCompare & { skipped: number } }) {
  const { L, f, ph } = useI18n();
  const tables = L.link.tables as Record<string, string>;
  return (
    <>
      <section className="card" aria-label={L.link.tasksDiff} data-testid="tasks-diff">
        <h2 className="t-heading-18">
          <Icon of="swap" className="h-icon" />
          {L.link.tasksDiff} <span className="count">{c.tasksTotal}</span>
        </h2>
        {c.skipped ? <p className="error-text">{f(L.link.skippedN, { n: c.skipped })}</p> : null}
        {c.tasks.length ? (
          <div className="table-scroll">
            <table className="data">
              <thead>
                <tr>
                  <th>{L.link.colTask}</th>
                  <th>{L.link.colLocal}</th>
                  <th>{L.link.colCrew}</th>
                </tr>
              </thead>
              <tbody>
                {c.tasks.map((t) => (
                  <tr key={t.id} data-both={t.both}>
                    <td>
                      {t.projectCode} {ph(t.label)} {t.both ? <Tag tone="warning">⇄ {L.link.both}</Tag> : null}
                    </td>
                    <td>
                      <Side s={t.local} />
                    </td>
                    <td>
                      <Side s={t.crew} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty>{L.link.tasksDiffEmpty}</Empty>
        )}
        {c.others.length ? <p className="label">{f(L.link.othersDiff, { list: c.others.map((o) => f(L.link.otherItem, { name: tables[o.table], n: o.n })).join(" · ") })}</p> : null}
      </section>
      <Steps icon="monitor" title={L.link.onlyLocal} empty={L.link.onlyLocalEmpty} list={c.localSteps} n={c.localOnly} testId="only-local" />
      <Steps icon="people" title={L.link.onlyCrew} empty={L.link.onlyCrewEmpty} list={c.crewSteps} n={c.crewOnly} testId="only-crew" />
    </>
  );
}

function Side({ s }: { s: TaskSide | null }) {
  const { L, f } = useI18n();
  if (!s) return <span className="muted">{L.link.notThere}</span>;
  return (
    <div className="stack" data-gap="small">
      <span>
        <StatusPill Status={s.status} />
      </span>
      <span className="label">
        <Joined parts={[s.assignee ? <U>{s.assignee}</U> : L.link.nobody, s.versions ? f(L.link.versionN, { n: String(s.versions).padStart(2, "0") }) : null]} />
      </span>
    </div>
  );
}

function Steps({ icon, title, empty, list, n, testId }: { icon: IconName; title: string; empty: string; list: StepLine[]; n: number; testId: string }) {
  const { L, f, ph, dateTime } = useI18n();
  return (
    <section className="card" aria-label={title} data-testid={testId}>
      <h2 className="t-heading-18">
        <Icon of={icon} className="h-icon" />
        {title} <span className="count">{n}</span>
      </h2>
      {list.length ? (
        <ul className="list">
          {list.map((s) => (
            <li key={s.id}>
              <div className="list-main">
                <span>{s.text ? ph(s.text) : <U>{s.command}</U>}</span>
                <span className="label">{dateTime(s.at)}</span>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <Empty>{empty}</Empty>
      )}
      {n > list.length ? <p className="label">{f(L.link.latestOf, { shown: list.length, n })}</p> : null}
    </section>
  );
}
