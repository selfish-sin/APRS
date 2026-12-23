/**
 * 管理页里只在服务器模式出现的几块（SPEC §19.5）：邀请成员 · QQ 群 · 成员的「发邀请码 / 重置登录 / 停用」。
 * 这些都是直接调服务器接口（邀请码、会话、群不是制作组日志里的东西）；停用成员是命令 member.deactivate。
 */
import { useCallback, useEffect, useState } from "react";
import { Hint } from "@/components/ui/Hint";
import { Icon } from "@/components/ui/icons";
import { Button } from "@/components/ui/Button";
import { Drawer } from "@/components/ui/Drawer";
import { Empty, SelectField, Tag, TextField, copyText } from "@/components/app/bits";
import type { DomainError } from "@/domain/commands";
import { ROLE, type Id, type MemberRow, type Role } from "@/domain/model";
import { members as membersOf, projects as projectsOf, sizeLabel } from "@/domain/queries";
import { useArtwork } from "@/lib/files/ArtworkProvider";
import { U, useI18n } from "@/i18n/I18n";
import { navigate, useRoute } from "@/lib/router";
import { wireToDomain, type GroupView, type InviteView } from "@/lib/server/api";
import { useServer } from "@/lib/server/ServerStore";
import { useGuild } from "@/lib/store";

const STATE_TONE: Record<InviteView["state"], "success" | "info" | "danger" | undefined> = { active: "success", used: undefined, expired: undefined, revoked: "danger" };

export function InvitesTab() {
  const { world, notify } = useGuild();
  const server = useServer()!;
  const { L, f, err, dateTime } = useI18n();
  const route = useRoute();
  const list = membersOf(world);
  const [forWho, setForWho] = useState<string>(route.query.get("member") ?? "new");
  const [role, setRole] = useState<Role>("member");
  const [uses, setUses] = useState("1");
  const [days, setDays] = useState("7");
  const [note, setNote] = useState("");
  const [made, setMade] = useState<{ code: string; who: string; name: string | null } | null>(null);
  const [invites, setInvites] = useState<InviteView[] | null>(null);
  const [error, setError] = useState<DomainError | null>(null);

  const load = useCallback(async () => {
    const r = await server.api.invites();
    if (r.ok) setInvites(r.invites);
    else setError(wireToDomain(r.error));
  }, [server.api]);

  useEffect(() => {
    void load();
  }, [load]);

  const make = async () => {
    setError(null);
    const memberId = forWho === "new" ? null : forWho;
    const r = await server.api.createInvite({ member_id: memberId, role: memberId ? null : role, uses: Number(uses) || 1, expires_in_days: Number(days) || 7, note: note.trim() || undefined });
    if (!r.ok) return setError(wireToDomain(r.error));
    const who = memberId ? world.members[memberId]?.nickname ?? "" : L.labels.role[role];
    setMade({ code: r.code, who, name: memberId ? who : null });
    setNote("");
    void load();
  };

  const nameOf = (i: InviteView) => (i.member_id ? f(L.server.inviteForMember, { name: world.members[i.member_id]?.nickname ?? "?" }) : f(L.server.inviteForRole, { role: L.labels.role[(i.role ?? "member") as Role] }));
  const origin = typeof location !== "undefined" ? location.origin : "";

  return (
    <div className="stack">
      <section className="card" aria-label={L.server.tabInvites}>
        <div className="title-row">
          <h2 className="t-heading-18">
            <Icon of="key" className="h-icon" />
            {L.server.tabInvites}
          </h2>
          <Hint>{L.server.invitesLead}</Hint>
        </div>
        <div className="form-grid">
          <SelectField label={L.server.inviteFor} value={forWho} onChange={(e) => setForWho(e.target.value)} data-testid="invite-for">
            <option value="new">{L.server.inviteNew}</option>
            {list.map((m) => (
              <option key={m.id} value={m.id} data-uc="">
                {f(L.server.inviteExisting, { name: m.nickname })}
              </option>
            ))}
          </SelectField>
          {forWho === "new" ? (
            <>
              <SelectField label={L.server.inviteRole} value={role} onChange={(e) => setRole(e.target.value as Role)} data-testid="invite-role">
                {ROLE.map((r) => (
                  <option key={r} value={r}>
                    {L.labels.role[r]}
                  </option>
                ))}
              </SelectField>
              <TextField label={L.server.inviteUses} type="number" min={1} max={100} value={uses} onChange={(e) => setUses(e.target.value)} />
            </>
          ) : null}
          <TextField label={L.server.inviteDays} type="number" min={1} max={30} value={days} onChange={(e) => setDays(e.target.value)} />
          <TextField label={L.server.inviteNote} value={note} onChange={(e) => setNote(e.target.value)} maxLength={60} />
        </div>
        {error ? <p className="error-text">{err(error)}</p> : null}
        <div className="form-actions">
          <Button Label={L.server.inviteGo} Style="Accent" onClick={() => void make()} data-testid="invite-make" />
        </div>
        {made ? (
          <div className="invite-code" data-testid="invite-made">
            <div className="stack" data-gap="small">
              <span className="label">
                {L.server.inviteMade} · <U>{made.who}</U>
              </span>
              <span className="t-num-20 invite-code-value" data-testid="invite-code">
                {made.code}
              </span>
              <span className="label">
                {made.name ? f(L.server.inviteMadeFor, { name: made.name, url: origin }) : f(L.server.inviteMadeNew, { url: origin })}
              </span>
            </div>
            <Button
              Label={L.server.copy}
              Icon="copy"
              Style="Secondary"
              Size="Small"
              onClick={() => {
                void copyText([origin, made.name ? f(L.server.copyName, { name: made.name }) : L.server.copyNameNew, f(L.server.copyCode, { code: made.code })].join("\n")).then((ok) => ok && notify(L.server.copied));
              }}
            />
          </div>
        ) : null}
      </section>
      <section className="card" aria-label={L.server.invitesList}>
        <h2 className="t-heading-18">
          <Icon of="link" className="h-icon" />
          {L.server.invitesList} <span className="count">{invites?.length ?? 0}</span>
        </h2>
        {invites && !invites.length ? <Empty>{L.server.invitesEmpty}</Empty> : null}
        {invites?.length ? (
          <div className="table-scroll">
            <table className="data" data-testid="invites-table">
              <thead>
                <tr>
                  <th>{L.server.inviteFor}</th>
                  <th>{L.server.inviteStatus}</th>
                  <th />
                  <th />
                </tr>
              </thead>
              <tbody>
                {invites.map((i) => (
                  <tr key={i.id}>
                    <td>
                      <U>{nameOf(i)}</U>
                      {i.note ? (
                        <span className="label">
                          {" · "}
                          <U>{i.note}</U>
                        </span>
                      ) : null}
                    </td>
                    <td>
                      <Tag tone={STATE_TONE[i.state]}>{L.server.inviteState[i.state]}</Tag>
                    </td>
                    <td className="label">
                      {i.state === "active" ? (
                        <>
                          {f(L.server.inviteUsesLeft, { n: i.uses_left })}
                          {i.expires_at ? ` · ${f(L.server.inviteExpires, { at: dateTime(i.expires_at) })}` : null}
                        </>
                      ) : null}
                    </td>
                    <td>
                      {i.state === "active" ? (
                        <Button
                          Label={L.server.revoke}
                          Size="Small"
                          Style="Ghost"
                          onClick={async () => {
                            const r = await server.api.revokeInvite(i.id);
                            if (r.ok) {
                              notify(L.server.revoked, "Neutral");
                              void load();
                            } else setError(wireToDomain(r.error));
                          }}
                        />
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </section>
    </div>
  );
}

/** 服务器上的画稿（SPEC §31.4）：用了多少、谁传的什么，能清掉。 */
export function ArtworkTab() {
  const { world, notify } = useGuild();
  const { L, f, dateTime } = useI18n();
  const art = useArtwork();
  const [asking, setAsking] = useState<{ sha: string; name: string } | null>(null);
  const { refresh } = art;
  useEffect(() => refresh(), [refresh]);
  // 同一个文件挂在几处只列一次（服务器上也只有一份）
  const rows = Object.values(world.files)
    .filter((x) => art.onServer.has(x.sha256))
    .sort((a, b) => (a.at < b.at ? 1 : -1))
    .filter((x, i, xs) => xs.findIndex((y) => y.sha256 === x.sha256) === i);
  return (
    <section className="card" data-testid="artwork-store">
      <div className="card-head">
        <div className="title-row">
          <h2 className="t-heading-18">
            <Icon of="artwork" className="h-icon" />
            {L.handoff.storeTitle}
          </h2>
          <Hint>{L.handoff.storeLead}</Hint>
        </div>
        {art.usage && !art.hashOnly ? <span className="label num">{f(L.handoff.storeUsed, { used: sizeLabel(art.usage.used), total: sizeLabel(art.usage.total) })}</span> : null}
      </div>
      {rows.length ? (
        <ul className="list">
          {rows.map((x) => (
            <li key={x.sha256}>
              <div className="list-main">
                <span className="break">
                  <U>{x.name}</U>
                </span>
                <span className="label">
                  {sizeLabel(x.size)} · <U>{world.members[x.byMemberId]?.nickname ?? "—"}</U> · {dateTime(x.at)}
                </span>
              </div>
              <Button Label={L.handoff.storeRemove} Size="Small" Style="Ghost" onClick={() => setAsking({ sha: x.sha256, name: x.name })} data-testid="artwork-remove" />
            </li>
          ))}
        </ul>
      ) : (
        <Empty>{art.hashOnly ? L.handoff.storeOff : L.handoff.storeEmpty}</Empty>
      )}
      {asking ? (
        <Drawer
          Type="Dialog"
          Title={f(L.handoff.storeRemoveTitle, { name: asking.name })}
          Body={L.handoff.storeRemoveBody}
          open
          onClose={() => setAsking(null)}
          actions={
            <>
              <Button Label={L.handoff.cancel} Style="Secondary" onClick={() => setAsking(null)} />
              <Button
                Label={L.handoff.storeRemove}
                onClick={() => {
                  setAsking(null);
                  void art.remove(asking.sha).then((r) => (r.ok ? notify(L.handoff.storeRemoved, "Neutral") : notify(r.why, "Error")));
                }}
                data-testid="artwork-remove-confirm"
              />
            </>
          }
        />
      ) : null}
    </section>
  );
}

export function QqTab() {
  const { world, notify } = useGuild();
  const server = useServer()!;
  const { L, f, err, dateTime } = useI18n();
  const [data, setData] = useState<{ enabled: boolean; push: boolean; groups: GroupView[] } | null>(null);
  const [error, setError] = useState<DomainError | null>(null);
  const list = projectsOf(world);

  const load = useCallback(async () => {
    const r = await server.api.groups();
    if (r.ok) setData({ enabled: r.enabled, push: r.push, groups: r.groups });
    else setError(wireToDomain(r.error));
  }, [server.api]);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async (id: string, body: { project_id?: Id | null; label?: string | null; push?: boolean }) => {
    const r = await server.api.updateGroup(id, body);
    if (r.ok) {
      notify(L.server.qqSaved);
      void load();
    } else setError(wireToDomain(r.error));
  };

  return (
    <section className="card" aria-label={L.server.tabQq} data-testid="qq-groups">
      <div className="title-row">
        <h2 className="t-heading-18">
          <Icon of="link" className="h-icon" />
          {L.server.tabQq}
        </h2>
        <Hint>{L.server.qqLead}</Hint>
      </div>
      {data && !data.enabled ? <p className="muted">{L.server.qqOff}</p> : null}
      {data && data.enabled && !data.push ? <p className="label">{L.server.qqPushOff}</p> : null}
      {error ? <p className="error-text">{err(error)}</p> : null}
      {data && !data.groups.length ? <Empty>{L.server.qqEmpty}</Empty> : null}
      {data?.groups.length ? (
        <div className="table-scroll">
          <table className="data">
            <thead>
              <tr>
                <th>{L.server.qqGroup}</th>
                <th>{L.server.qqProject}</th>
                <th>{L.server.qqPush}</th>
              </tr>
            </thead>
            <tbody>
              {data.groups.map((g, i) => (
                <tr key={g.id}>
                  <td>
                    <TextField
                      label={L.server.qqLabel}
                      defaultValue={g.label ?? ""}
                      placeholder={f(L.server.qqUnnamed, { n: i + 1 })}
                      maxLength={30}
                      onBlur={(e) => {
                        const v = e.target.value.trim();
                        if (v !== (g.label ?? "")) void save(g.id, { label: v || null });
                      }}
                      hint={f(L.server.qqSeen, { at: dateTime(g.last_seen_at) })}
                    />
                  </td>
                  <td>
                    <SelectField label={L.server.qqProject} value={g.project_id ?? ""} onChange={(e) => void save(g.id, { project_id: e.target.value || null })}>
                      <option value="">{L.server.qqNoProject}</option>
                      {list.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </SelectField>
                  </td>
                  <td>
                    <label className="row">
                      <input type="checkbox" checked={g.push} disabled={!data.push} onChange={(e) => void save(g.id, { push: e.target.checked })} />
                      <span>{L.server.qqPush}</span>
                    </label>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}

/** 成员表里服务器模式多的几个动作：发邀请码 · 重置登录 · 停用（不能对自己）。 */
export function ServerMemberActions({ member }: { member: MemberRow }) {
  const { me, dispatch, notify } = useGuild();
  const server = useServer()!;
  const { L, f, err } = useI18n();
  const [confirm, setConfirm] = useState<"reset" | "deactivate" | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const self = member.id === me.id;
  const close = () => {
    setConfirm(null);
    setError(null);
  };
  return (
    <span className="row" data-gap="small">
      <Button Label={L.server.sendInvite} Icon="send" Size="Small" Style="Secondary" onClick={() => navigate(`/admin?tab=invites&member=${member.id}`)} />
      <Button Label={L.server.rename} Icon="pen" Size="Small" Style="Ghost" onClick={() => setRenaming(member.nickname)} data-testid={`rename-${member.id}`} />
      {renaming === null ? null : (
        <Drawer
          Type="Dialog"
          Title={f(L.server.renameTitle, { name: member.nickname })}
          Body={L.server.renameLead}
          open
          onClose={() => {
            setRenaming(null);
            setError(null);
          }}
          actions={
            <>
              <Button
                Label={L.admin.cancel}
                Style="Secondary"
                onClick={() => {
                  setRenaming(null);
                  setError(null);
                }}
              />
              <Button
                Label={L.server.rename}
                Style="Primary"
                disabled={!renaming.trim()}
                data-testid="confirm-rename"
                onClick={() => {
                  const r = dispatch("member.update", { memberId: member.id, nickname: renaming }, { quiet: true });
                  if (!r.ok) return setError(err(r.error));
                  notify(f(L.server.renamed, { name: renaming.trim() }));
                  setRenaming(null);
                  setError(null);
                }}
              />
            </>
          }
        >
          <TextField label={L.server.nickname} value={renaming} onChange={(e) => setRenaming(e.target.value)} maxLength={16} error={error ?? undefined} data-testid="rename-nickname" />
        </Drawer>
      )}
      {self ? null : (
        <>
          <Button Label={L.server.resetLogin} Icon="key" Size="Small" Style="Ghost" onClick={() => setConfirm("reset")} data-testid={`reset-${member.id}`} />
          <Button Label={L.server.deactivate} Size="Small" Style="Ghost" onClick={() => setConfirm("deactivate")} data-testid={`deactivate-${member.id}`} />
        </>
      )}
      <Drawer
        Type="Dialog"
        Title={confirm === "reset" ? f(L.server.resetLoginTitle, { name: member.nickname }) : f(L.server.deactivateTitle, { name: member.nickname })}
        Body={confirm === "reset" ? L.server.resetLoginLead : L.server.deactivateLead}
        open={!!confirm}
        onClose={close}
        actions={
          <>
            <Button Label={L.admin.cancel} Style="Secondary" onClick={close} />
            <Button
              Label={confirm === "reset" ? L.server.resetLogin : L.server.deactivate}
              Icon="key"
              Style="Primary"
              data-testid="confirm-member-action"
              onClick={async () => {
                if (confirm === "reset") {
                  const r = await server.api.resetMember(member.id);
                  if (!r.ok) return setError(err(wireToDomain(r.error)));
                  notify(f(L.server.resetDone, { name: member.nickname, n: r.revoked }));
                } else {
                  const r = dispatch("member.deactivate", { memberId: member.id }, { quiet: true });
                  if (!r.ok) return setError(err(r.error));
                  notify(f(L.server.deactivated, { name: member.nickname }));
                }
                close();
              }}
            />
          </>
        }
      >
        {error ? <p className="error-text">{error}</p> : null}
      </Drawer>
    </span>
  );
}

/** 桌面版连上来用的连接码（SPEC §27.2）：一次一个，10 分钟有效。 */
function ConnectComputer() {
  const server = useServer();
  const { L, f, err, dateTime } = useI18n();
  const [made, setMade] = useState<{ code: string; expires_at: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!server?.me) return null;
  const n = server.me.computers ?? 0;
  return (
    <div className="stack" data-gap="small" data-testid="connect-computer">
      <h3 className="t-body-14m">{L.link.connectComputer}</h3>
      <p className="label">
        {L.link.connectComputerLead} {n ? f(L.link.computersN, { n }) : null}
      </p>
      {made ? (
        <div>
          <p className="label">{f(L.link.codeMade, { at: dateTime(made.expires_at) })}</p>
          <p className="t-title-32" data-testid="connect-code">
            <U>{made.code}</U>
          </p>
        </div>
      ) : null}
      {error ? <p className="error-text">{error}</p> : null}
      <div className="form-actions">
        <Button
          Label={L.link.getCode}
          Icon="key"
          Style="Secondary"
          data-testid="get-connect-code"
          onClick={async () => {
            const r = await server.api.deviceCode();
            if (!r.ok) return setError(err(wireToDomain(r.error)));
            setError(null);
            setMade({ code: r.code, expires_at: r.expires_at });
          }}
        />
      </div>
    </div>
  );
}

/** 「我的」里换密码（SPEC §19.10）：有密码的先写现在的；换好以后别的设备要重新登录。 */
function PasswordDialog({ first, onClose }: { first: boolean; onClose: () => void }) {
  const server = useServer()!;
  const { notify } = useGuild();
  const { L, f, err } = useI18n();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const type = shown ? "text" : "password";
  const save = async () => {
    setBusy(true);
    setError(null);
    const r = await server.api.setPassword({ ...(first ? {} : { current }), password: next });
    setBusy(false);
    if (!r.ok) return setError(err(wireToDomain(r.error)));
    notify(r.revoked ? f(L.server.passwordSavedOut, { n: r.revoked }) : L.server.passwordSaved, "Neutral");
    await server.refreshMe();
    onClose();
  };
  return (
    <Drawer
      Type="Dialog"
      Title={first ? L.server.setPassword : L.server.changePassword}
      Body={L.server.changePasswordLead}
      open
      onClose={onClose}
      actions={
        <>
          <Button Label={L.admin.cancel} Style="Secondary" onClick={onClose} />
          <Button Label={L.server.savePassword} Style="Primary" disabled={busy || !next || next !== again || (!first && !current)} onClick={() => void save()} data-testid="password-save" />
        </>
      }
    >
      <div className="stack" data-gap="small">
        {first ? null : <TextField label={L.server.currentPassword} hint={server.me?.password === "code" ? L.server.currentIsCode : undefined} type={type} autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} data-testid="password-current" />}
        <TextField label={L.server.newPassword} hint={L.server.newPasswordHint} type={type} autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} data-testid="password-new" />
        <TextField label={L.server.newPasswordAgain} error={again && again !== next ? L.server.passwordsDiffer : undefined} type={type} autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} data-testid="password-again" />
        <label className="row">
          <input type="checkbox" checked={shown} onChange={(e) => setShown(e.target.checked)} />
          <span>{L.server.showPassword}</span>
        </label>
        {error ? (
          <p className="error-text" role="alert" data-testid="password-error">
            {error}
          </p>
        ) : null}
      </div>
    </Drawer>
  );
}

/** 「我的」页上：账号和密码 · 在几台设备上登录着 · QQ 绑了没有 · 退出所有设备。 */
export function AccountCard() {
  const server = useServer();
  const { notify } = useGuild();
  const { L, f, err } = useI18n();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!server?.me) return null;
  const me = server.me;
  /** 1.8 以前就登录着、还没有密码：先设一个才能退出，不然退出去就进不来了。 */
  const none = me.password === "none";
  const qq = me.bindings.some((b) => b.platform === "qq");
  return (
    <section className="card" aria-label={L.server.accountTitle} data-testid="account-card">
      <h2 className="t-heading-18">
        <Icon of="person" className="h-icon" />
        {L.server.accountTitle}
      </h2>
      <p className="label">
        {f(L.server.devices, { n: me.sessions })} · {qq ? L.server.qqBound : L.server.qqNotBound}
      </p>
      <p data-testid="account-name">
        {L.server.accountName} <U>{me.member.nickname}</U>
      </p>
      {none ? (
        <p className="error-text" data-testid="no-password">
          {L.server.noPassword}
        </p>
      ) : me.password === "code" ? (
        <p className="label">{L.server.stillCode}</p>
      ) : null}
      {password ? <PasswordDialog first={none} onClose={() => setPassword(false)} /> : null}
      <div className="form-actions">
        <Button Label={none ? L.server.setPassword : L.server.changePassword} Icon="key" Style={none ? "Accent" : "Secondary"} onClick={() => setPassword(true)} data-testid="change-password" />
        <Button Label={L.server.signOut} Style="Secondary" disabled={none} onClick={() => void server.signOut()} />
        <Button Label={L.server.signOutAll} Style="Ghost" disabled={none} onClick={() => setOpen(true)} data-testid="sign-out-all" />
      </div>
      <ConnectComputer />
      <Drawer
        Type="Dialog"
        Title={L.server.signOutAll}
        Body={L.server.signOutAllLead}
        open={open}
        onClose={() => setOpen(false)}
        actions={
          <>
            <Button Label={L.admin.cancel} Style="Secondary" onClick={() => setOpen(false)} />
            <Button
              Label={L.server.signOutAllConfirm}
              Style="Primary"
              data-testid="confirm-sign-out-all"
              onClick={async () => {
                const r = await server.signOutAll();
                if (!r.ok) return setError(err(r.error));
                notify(f(L.server.signedOutAll, { n: r.n }), "Neutral");
                setOpen(false);
              }}
            />
          </>
        }
      >
        {error ? <p className="error-text">{error}</p> : null}
      </Drawer>
    </section>
  );
}
