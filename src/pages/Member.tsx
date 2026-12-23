/** P9 成员页：Lv · 经验 · 活力点流水 · 准时率 · 做过的环节 · 和谁合作过 · 加入多久。外加成员名单。 */
import { useMemo, useState } from "react";
import { Hint } from "@/components/ui/Hint";
import { Icon } from "@/components/ui/icons";
import { Button } from "@/components/ui/Button";
import { Drawer } from "@/components/ui/Drawer";
import { Empty, Level, MemberAvatar, Stat, Tag, TextField, XpBar } from "@/components/app/bits";
import { localDate } from "@/domain/clock";
import { formatPoints, skillLabel } from "@/domain/labels";
import { U, useI18n } from "@/i18n/I18n";
import { AVATAR_TONE, type AvatarToneName } from "@/domain/model";
import { accountOfMember, collaboratorsOf, enrollmentsOf, growthOf, memberRoles, members, memberById, shownStages, taskViewById } from "@/domain/queries";
import { isAdmin } from "@/domain/commands/core";
import { ExportMyRecord } from "@/components/app/report";
import { CraftChips, CraftPicker, CraftsDialog, MemberWorkCard } from "@/components/app/work";
import { StatusPill } from "@/components/ui/StatusPill";
import { TaskPill } from "@/components/app/handoff";
import { memberProjects, tasksInHand } from "@/domain/work";
import { CRAFTS, POSITION_GROUPS, POSITION_GROUP_LABEL } from "@/domain/positions";
import { SelectField } from "@/components/app/bits";
import type { Group } from "@/domain/model";
import { GROUPS } from "@/domain/templates";
import { makePasscode, passcodeProblem } from "@/lib/passcode";
import { Link, useRoute } from "@/lib/router";
import { useGuild } from "@/lib/store";
import { useServer } from "@/lib/server/ServerStore";
import { AccountCard } from "./AdminServer";
import { NotFound } from "./NotFound";

export function MemberPage() {
  const { world, me } = useGuild();
  const server = useServer();
  const { L, f, r: rich, ph, date, dateTime, num, stage: stageEl } = useI18n();
  const route = useRoute();
  const id = route.path === "/me" ? me.id : route.segments[1];
  const member = memberById(world, id);
  const growth = useMemo(() => (member ? growthOf(world, member.id) : null), [world, member]);
  const collaborators = useMemo(() => (member ? collaboratorsOf(world, member.id) : []), [world, member]);
  const [editing, setEditing] = useState<"profile" | "passcode" | "crafts" | null>(null);
  if (!member || !growth) return <NotFound what="member" />;
  const self = member.id === me.id;
  const enrollments = enrollmentsOf(world, member.id);
  const maxCount = Math.max(1, ...growth.stages.map((s) => s.count));

  return (
    <>
      <div className="page-head">
        <div className="page-head-text">
          <div className="crumbs">
            <Link to="/members">{L.member.members}</Link>
            <span>/</span>
            <span>
              <U>{member.nickname}</U>
            </span>
          </div>
          <h1 className="t-title-32">{self ? L.member.me : <U>{member.nickname}</U>}</h1>
        </div>
        {self ? (
          <div className="page-head-actions">
            <Button Label={server && me.role !== "admin" ? L.member.editProfileLocked : L.member.editProfile} Icon="pen" Style="Secondary" onClick={() => setEditing("profile")} />
            {accountOfMember(world, me.id) && !server ? <Button Label={L.member.changePasscode} Icon="key" Style="Secondary" onClick={() => setEditing("passcode")} /> : null}
          </div>
        ) : isAdmin(me) ? (
          <div className="page-head-actions">
            <Button Label={L.work.editCrafts} Icon="pen" Style="Secondary" onClick={() => setEditing("crafts")} data-testid="crafts-edit" />
          </div>
        ) : null}
      </div>

      <div className="grid-2">
        <div className="stack">
          <section className="card" aria-label={L.member.levelAria}>
            <div className="me-card-top">
              <MemberAvatar member={member} size="64" />
              <div className="me-card-name">
                <h2 className="t-section-24">
                  <U>{member.nickname}</U>
                </h2>
                <span className="label">
                  {f(L.work.permissionIs, { role: L.labels.role[member.role] })} · {f(L.member.joined, { date: date(localDate(member.joinedAt)) })}
                </span>
              </div>
              <Level level={growth.level.level} />
            </div>
            <div className="stack" data-gap="small">
              <span className="label">{L.work.crafts}</span>
              <CraftChips crafts={member.crafts} />
              {member.bio ? (
                <p className="muted">
                  <U>{member.bio}</U>
                </p>
              ) : null}
            </div>
            <XpBar points={growth.points} level={growth.level} />
            <div className="stats">
              <Stat label={L.member.totalPoints} icon="bolt" value={formatPoints(growth.points)} testId="points" />
              <Stat label={L.member.thisWeek} icon="bolt" value={formatPoints(growth.weekPoints)} />
              <Stat label={L.member.onTime} icon="clock" value={growth.onTime.rate === null ? "—" : `${Math.round(growth.onTime.rate * 100)}%`} />
              <Stat label={L.member.joinedFor} icon="calendar" value={f(L.member.days, { n: growth.joinedDays })} />
              <Stat label={L.member.mainStage} icon="workflow" value={growth.mainStage ? stageEl(growth.mainStage.group, { templateKey: growth.mainStage.key, name: growth.mainStage.name }) : L.member.none} zh />
              <Stat label={L.member.done} icon="check" value={f(L.member.tasksN, { n: growth.passedTasks })} />
            </div>
            {growth.onTime.total ? <p className="label">{f(L.member.onTimeNote, { total: growth.onTime.total, n: growth.onTime.onTime })}</p> : null}
          </section>
          {self && server ? <AccountCard /> : null}
          <InHandCard memberId={member.id} />
          <MemberWorkCard memberId={member.id} self={self} />

          <section className="card" aria-labelledby="ledger-title">
            <h2 id="ledger-title" className="t-heading-18">
              <Icon of="bolt" className="h-icon" />
              {L.member.ledger} <span className="count">{growth.ledger.length}</span>
            </h2>
            {growth.ledger.length === 0 ? (
              <Empty>{L.member.ledgerEmpty}</Empty>
            ) : (
              <div className="table-scroll">
                <table className="data">
                  <thead>
                    <tr>
                      <th>{L.member.when}</th>
                      <th>{L.member.task}</th>
                      <th className="num">{L.member.formula}</th>
                      <th className="num">{L.member.points}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {growth.ledger.slice(0, 80).map((l) => {
                      const v = taskViewById(world, l.taskId);
                      return (
                        <tr key={l.id}>
                          <td className="label">{dateTime(l.at)}</td>
                          <td>
                            {v ? (
                              v.cut ? (
                                <Link to={`/cut/${v.cut.id}`}>
                                  {v.project.code} {ph(v.labelP)}
                                </Link>
                              ) : (
                                <Link to={`/project/${v.project.id}`}>
                                  {v.project.code} {ph(v.labelP)}
                                </Link>
                              )
                            ) : (
                              "—"
                            )}
                            {l.kind !== "task" ? <Tag tone={l.kind === "penalty" ? "danger" : "lilac"}>{L.labels.ledgerKind[l.kind]}</Tag> : null}
                          </td>
                          <td className="num label">{l.kind === "penalty" ? (v ? rich(L.member.penaltyNote, { label: v.labelP }) : l.note ? <U>{l.note}</U> : "") : `${num(l.hours)} × ${num(l.factor)} × ${l.quality.toFixed(1)}`}</td>
                          <td className="num t-body-14m">{formatPoints(l.points, true)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            {growth.ledger.length > 80 ? <p className="label">{L.member.ledgerMore}</p> : null}
          </section>
        </div>

        <div className="stack">
          <section className="card" aria-labelledby="stages-title">
            <h2 id="stages-title" className="t-heading-18">
              <Icon of="workflow" className="h-icon" />
              {L.member.stagesDone}
            </h2>
            {growth.stages.length === 0 ? (
              <Empty>{L.member.stagesEmpty}</Empty>
            ) : (
              <ul className="list">
                {growth.stages.map((s) => (
                  <li key={`${s.group}:${s.key}`} style={{ flexDirection: "column", alignItems: "stretch" }}>
                    <div className="row" data-justify="between">
                      <span className="t-body-14m">{stageEl(s.group, { templateKey: s.key, name: s.name })}</span>
                      <span className="label">{rich(L.member.stageCount, { n: s.count, points: <span className="num">{formatPoints(s.points)}</span> })}</span>
                    </div>
                    <div className="xp-bar" aria-hidden="true">
                      <div className="xp-fill" style={{ width: `${Math.round((s.count / maxCount) * 100)}%` }} />
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="card" aria-labelledby="collab-title">
            <h2 id="collab-title" className="t-heading-18">
              <Icon of="people" className="h-icon" />
              {L.member.collaborators}
            </h2>
            {collaborators.length === 0 ? (
              <Empty>{L.member.collaboratorsEmpty}</Empty>
            ) : (
              <ul className="list">
                {collaborators.slice(0, 12).map((c) => (
                  <li key={c.member.id}>
                    <MemberAvatar member={c.member} />
                    <div className="list-main">
                      <Link to={`/member/${c.member.id}`} className="t-body-14m">
                        <U>{c.member.nickname}</U>
                      </Link>
                      <span className="label">{L.labels.role[c.member.role]}</span>
                    </div>
                    <span className="list-meta">{f(L.member.togetherCuts, { n: c.cuts })}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <ProjectsInCard memberId={member.id} />
          <MemberRolesCard memberId={member.id} self={self} />
          {self || isAdmin(me) ? (
            <section className="card" aria-label={L.member.exportTitle}>
              <div className="title-row">
                <h2 className="t-heading-18">
                  <Icon of="download" className="h-icon" />
                  {L.member.exportTitle}
                </h2>
                <Hint>{L.member.exportLead}</Hint>
              </div>
              <div className="form-actions">
                <ExportMyRecord memberId={member.id} />
              </div>
            </section>
          ) : null}
        </div>
      </div>
      {editing === "profile" ? <ProfileDialog onClose={() => setEditing(null)} /> : null}
      {editing === "passcode" ? <MyPasscodeDialog onClose={() => setEditing(null)} /> : null}
      {editing === "crafts" ? <CraftsDialog memberId={member.id} onClose={() => setEditing(null)} /> : null}
    </>
  );
}

function ProfileDialog({ onClose }: { onClose: () => void }) {
  const { me, dispatch, notify } = useGuild();
  // 服务器模式：昵称是登录的账号，要和 QQ 名一样，只有管理员能改（服务器也会拦）
  const locked = !!useServer() && me.role !== "admin";
  const { L, err } = useI18n();
  const [nickname, setNickname] = useState(me.nickname);
  const [tone, setTone] = useState<AvatarToneName>(me.tone);
  const [crafts, setCrafts] = useState<string[]>(me.crafts ?? []);
  const [bio, setBio] = useState(me.bio ?? "");
  const [error, setError] = useState<string | null>(null);
  return (
    <Drawer
      Type="Dialog"
      Title={locked ? L.member.editProfileLocked : L.member.editProfile}
      open
      onClose={onClose}
      actions={
        <>
          <Button Label={L.member.cancel} Style="Secondary" onClick={onClose} />
          <Button
            Label={L.member.save}
            Style="Accent"
            onClick={() => {
              const r = dispatch("member.update", { memberId: me.id, ...(locked ? {} : { nickname }), tone, crafts, bio }, { quiet: true });
              if (!r.ok) return setError(err(r.error));
              notify(L.member.saved, "Neutral");
              onClose();
            }}
          />
        </>
      }
    >
      <div className="stack" data-gap="small">
        <TextField label={L.member.nickname} value={nickname} onChange={(e) => setNickname(e.target.value)} maxLength={16} disabled={locked} hint={locked ? L.server.nicknameLocked : undefined} data-testid="profile-nickname" />
        <span className="label">{L.member.avatarColor}</span>
        <div className="chips">
          {AVATAR_TONE.map((t) => (
            <button key={t} type="button" className="ui-chip" aria-pressed={tone === t} onClick={() => setTone(t)}>
              <MemberAvatar member={{ ...me, tone: t }} size="20" />
              {L.member.tone[t]}
            </button>
          ))}
        </div>
        <TextField label={L.work.bio} hint={L.work.bioHint} value={bio} maxLength={80} onChange={(e) => setBio(e.target.value)} />
        <span className="label">{L.work.crafts}</span>
        <CraftPicker value={crafts} onChange={setCrafts} />
        {error ? <p className="error-text">{error}</p> : null}
      </div>
    </Drawer>
  );
}

function MyPasscodeDialog({ onClose }: { onClose: () => void }) {
  const { world, me, dispatch, notify } = useGuild();
  const { L, t2, err } = useI18n();
  const account = accountOfMember(world, me.id);
  const [a, setA] = useState("");
  const [b, setB] = useState("");
  const [error, setError] = useState<string | null>(null);
  if (!account) return null;
  return (
    <Drawer
      Type="Dialog"
      Title={L.member.myPasscode}
      Body={L.member.myPasscodeBody}
      open
      onClose={onClose}
      actions={
        <>
          <Button Label={L.member.cancel} Style="Secondary" onClick={onClose} />
          <Button
            Label={L.member.save}
            Style="Accent"
            onClick={async () => {
              const p = passcodeProblem(a, b);
              if (p) return setError(t2(p));
              const { salt, hash } = await makePasscode(a);
              const r = dispatch("account.set_passcode", { accountId: account.id, salt, hash }, { quiet: true });
              if (!r.ok) return setError(err(r.error));
              notify(L.member.passcodeChanged);
              onClose();
            }}
          />
        </>
      }
    >
      <div className="stack" data-gap="small">
        <TextField label={L.member.newPasscode} type="password" autoComplete="new-password" value={a} onChange={(e) => setA(e.target.value)} hint={L.member.passcodeHint} />
        <TextField label={L.member.again} type="password" autoComplete="new-password" value={b} onChange={(e) => setB(e.target.value)} />
        {error ? <p className="error-text">{error}</p> : null}
      </div>
    </Drawer>
  );
}

export function MembersPage() {
  const { world } = useGuild();
  const { L, t2, r: rich, stage: stageEl } = useI18n();
  const [group, setGroup] = useState<string>("all");
  const all = members(world).map((m) => ({ m, g: growthOf(world, m.id)! }));
  const list = group === "all" ? all : all.filter(({ m }) => (m.crafts ?? []).some((k) => CRAFTS.find((c) => c.key === k)?.group === group));
  return (
    <>
      <div className="page-head">
        <div className="page-head-text">
          <h1 className="t-title-32">
            {L.member.members} <span className="num">{all.length}</span>
          </h1>
        </div>
      </div>
      <div className="chips" role="group" aria-label={L.work.crafts}>
        {["all", ...POSITION_GROUPS].map((g) => (
          <button key={g} type="button" className="ui-chip" aria-pressed={group === g} onClick={() => setGroup(g)} data-testid={`members-filter-${g}`}>
            {g === "all" ? L.work.allCrafts : t2(POSITION_GROUP_LABEL[g as (typeof POSITION_GROUPS)[number]])}
          </button>
        ))}
      </div>
      {list.length === 0 ? <Empty>{L.work.noMemberInCraft}</Empty> : null}
      <div className="cards">
        {list.map(({ m, g }) => (
          <Link key={m.id} to={`/member/${m.id}`} className="card project-card" aria-label={m.nickname}>
            <div className="me-card-top">
              <MemberAvatar member={m} size="40" />
              <div className="me-card-name">
                <span className="t-heading-18">
                  <U>{m.nickname}</U>
                </span>
                <span className="label">
                  {L.labels.role[m.role]} · {rich(L.member.mainStageOf, { stage: g.mainStage ? stageEl(g.mainStage.group, { templateKey: g.mainStage.key, name: g.mainStage.name }) : L.member.none })}
                </span>
              </div>
              <Level level={g.level.level} />
            </div>
            <CraftChips crafts={m.crafts} max={3} />
            <XpBar points={g.points} level={g.level} />
          </Link>
        ))}
      </div>
    </>
  );
}

/** 成员的两部分（SPEC §13.1）：指派的职位 · 自己报到 / 认领做过的环节。管理员能在这里指派、撤掉职位。 */
function MemberRolesCard({ memberId, self }: { memberId: string; self: boolean }) {
  const { world, me, dispatch, notify } = useGuild();
  const { L, f, err, stageName, stage: stageEl } = useI18n();
  const roles = memberRoles(world, memberId);
  const admin = isAdmin(me);
  const [pick, setPick] = useState("");
  const [error, setError] = useState<string | null>(null);
  const member = world.members[memberId];
  const options = (Object.keys(GROUPS) as Group[]).flatMap((g) => shownStages(world, g).map((s) => ({ value: `${g}:${s.key}`, label: `${L.labels.group[g]} · ${stageName(g, { templateKey: s.key, name: s.name })}` })));
  return (
    <section className="card" aria-labelledby="roles-title" data-testid="member-roles">
      <h2 id="roles-title" className="t-heading-18">
        <Icon of="tag" className="h-icon" />
        {L.member.rolesTitle}
      </h2>
      <div className="stack" data-gap="small">
        <span className="label">{L.member.assignedRoles}</span>
        {roles.assigned.length === 0 ? (
          <p className="muted">{L.member.noAssigned}</p>
        ) : (
          <ul className="list">
            {roles.assigned.map((r) => (
              <li key={r.enrollment.id} data-testid="role-assigned">
                <div className="list-main">
                  <span>
                    {stageEl(r.enrollment.group, { templateKey: r.enrollment.stageKey, name: r.name })} <Tag tone="inverse">{L.member.assignedTag}</Tag>
                  </span>
                  <span className="label">
                    {L.labels.group[r.enrollment.group]} · {f(L.member.skill, { skill: skillLabel(r.enrollment.skill) })}
                  </span>
                </div>
                {admin ? (
                  <Button
                    Label={L.member.remove}
                    Size="Small"
                    Style="Ghost"
                    onClick={() => {
                      const res = dispatch("role.unassign", { memberId, group: r.enrollment.group, stageKey: r.enrollment.stageKey });
                      if (res.ok) notify(f(L.member.removed, { name: member?.nickname ?? "", stage: stageName(r.enrollment.group, { templateKey: r.enrollment.stageKey, name: r.name }) }), "Neutral");
                    }}
                  />
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {admin ? (
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault();
              const [group, stageKey] = pick.split(":");
              const res = dispatch("role.assign", { memberId, group: group as Group, stageKey }, { quiet: true });
              if (!res.ok) setError(err(res.error));
              else {
                setError(null);
                setPick("");
                notify(f(L.member.assigned, { name: member?.nickname ?? "" }));
              }
            }}
          >
            <SelectField label={L.member.pickRole} value={pick} onChange={(e) => setPick(e.target.value)} data-testid="role-pick">
              <option value="">{L.member.pickStage}</option>
              {options.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </SelectField>
            <Button Label={L.member.assign} Icon="person" Size="Small" Style="Accent" type="submit" disabled={!pick} data-testid="role-assign" />
          </form>
        ) : null}
        {error ? <p className="error-text">{error}</p> : null}
      </div>
      <div className="stack" data-gap="small">
        <span className="label">{L.member.ownRoles}</span>
        {roles.own.length === 0 ? (
          <Empty action={self ? <Link to="/enroll">{L.member.goEnroll}</Link> : undefined}>{L.member.noneYet}</Empty>
        ) : (
          <ul className="list">
            {roles.own.map((r) => (
              <li key={r.enrollment.id} data-testid="role-own">
                <div className="list-main">
                  <span>
                    {stageEl(r.enrollment.group, { templateKey: r.enrollment.stageKey, name: r.name })} {r.claimed ? <Tag tone="sky">{L.member.claimedTag}</Tag> : null}
                  </span>
                  <span className="label">
                    {L.labels.group[r.enrollment.group]} · {f(L.member.skill, { skill: skillLabel(r.enrollment.skill) })} · {f(L.member.doneN, { n: r.done })}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

/** 手上的任务（已接 · 退回 · 在等审）。 */
function InHandCard({ memberId }: { memberId: string }) {
  const { world } = useGuild();
  const { L, ph } = useI18n();
  const list = tasksInHand(world, memberId);
  return (
    <section className="card" aria-labelledby="inhand-title" data-testid="member-inhand">
      <h2 id="inhand-title" className="t-heading-18">
        <Icon of="contract" className="h-icon" />
        {L.work.nowDoing} <span className="count">{list.length}</span>
      </h2>
      {list.length === 0 ? (
        <Empty>{L.work.nowDoingEmpty}</Empty>
      ) : (
        <ul className="list">
          {list.map((t) => {
            const v = taskViewById(world, t.id);
            if (!v) return null;
            return (
              <li key={t.id}>
                <div className="list-main">
                  <Link to={v.cut ? `/cut/${v.cut.id}` : `/project/${v.project.id}`} className="t-body-14m">
                    {v.project.code} {ph(v.labelP)}
                  </Link>
                  <span className="label">{ph(v.workloadP)}</span>
                </div>
                <TaskPill task={t} />
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** 参与的项目：人员表里的职位 + 做过几张。 */
function ProjectsInCard({ memberId }: { memberId: string }) {
  const { world } = useGuild();
  const { L, f, t2 } = useI18n();
  const list = memberProjects(world, memberId);
  return (
    <section className="card" aria-labelledby="pin-title" data-testid="member-projects">
      <h2 id="pin-title" className="t-heading-18">
        <Icon of="folder" className="h-icon" />
        {L.work.projectsIn}
      </h2>
      {list.length === 0 ? (
        <Empty>{L.work.projectsInEmpty}</Empty>
      ) : (
        <ul className="list">
          {list.map((x) => {
            const p = world.projects[x.projectId];
            return (
              <li key={x.projectId}>
                <div className="list-main">
                  <Link to={`/project/${p.id}`} className="t-body-14m">
                    <U>{p.name}</U>
                  </Link>
                  <span className="label">
                    {x.positions.map((pos, i) => (
                      <span key={i}>
                        {i ? " · " : ""}
                        {typeof pos === "string" ? <U>{pos}</U> : t2(pos)}
                      </span>
                    ))}
                  </span>
                </div>
                <span className="list-meta">{f(L.member.tasksN, { n: x.tasks })}</span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
