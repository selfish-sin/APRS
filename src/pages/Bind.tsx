/**
 * 登录页（SPEC §19.5 · §19.6 · §19.10）：服务器模式下没有会话时进这里。电脑端和手机 H5 共用。
 *   - 平常：昵称 + 密码，第一次的密码是邀请码。从机器人深链进来的带着 link，登录时一起把 QQ 身份绑上。
 *   - 邀请码是几个人共用的：服务器说 password_needed，这里多出两格，当场设自己的密码。
 *   - 空服务器 + SETUP_TOKEN：输一次性口令 + 制作组名字 + 昵称 + 自己的密码，建第一个管理员。
 *   - 空服务器、没配口令：只说「还没初始化」，没有注册入口。
 *   - 连不上、这台设备上也没存过：说一句，给「再试一次」。
 */
import { useState } from "react";
import { Icon } from "@/components/ui/icons";
import { Button } from "@/components/ui/Button";
import { TextField } from "@/components/app/bits";
import type { DomainError } from "@/domain/commands";
import { LangSwitch, U, useI18n } from "@/i18n/I18n";
import { navigate, useRoute } from "@/lib/router";
import { useServer } from "@/lib/server/ServerStore";

export function BindPage({ home = "/hall" }: { home?: string }) {
  const server = useServer()!;
  const { L, err } = useI18n();
  const route = useRoute();
  const link = route.query.get("link") ?? "";
  const expired = route.query.get("expired") === "1";
  const [code, setCode] = useState("");
  const [nickname, setNickname] = useState("");
  const [guildName, setGuildName] = useState("");
  const [needPassword, setNeedPassword] = useState(false);
  const [own, setOwn] = useState("");
  const [again, setAgain] = useState("");
  const [shown, setShown] = useState(false);
  const [error, setError] = useState<DomainError | null>(null);
  const [busy, setBusy] = useState(false);
  const setup = server.health?.setup ?? "ready";

  const isSetup = setup === "token";
  const askPassword = isSetup || needPassword;
  const differs = askPassword && !!again && own !== again;

  const submit = async () => {
    if (askPassword && own !== again) return;
    setBusy(true);
    setError(null);
    const r = await server.bind({
      code,
      nickname: nickname.trim(),
      ...(askPassword ? { new_password: own } : {}),
      ...(isSetup ? { guild_name: guildName.trim() } : {}),
      ...(link ? { link } : {}),
    });
    setBusy(false);
    if (!r.ok) {
      if (r.error.key === "password_needed" && !needPassword) {
        setNeedPassword(true);
        return;
      }
      setError(r.error);
      return;
    }
    navigate(home, { replace: true });
  };

  let body;
  if (server.unreachable) {
    body = (
      <section className="card bind-state" data-testid="bind-offline">
        <h2 className="t-heading-18">
          <Icon of="globe" className="h-icon" />
          {L.server.offlineTitle}
        </h2>
        <p className="muted">{L.server.offlineLead}</p>
        <div className="form-actions">
          <Button Label={L.server.retry} Style="Accent" onClick={() => void server.retry()} />
        </div>
      </section>
    );
  } else if (setup === "uninitialized") {
    body = (
      <section className="card bind-state" data-testid="bind-uninitialized">
        <h2 className="t-heading-18">
          <Icon of="alert" className="h-icon" />
          {L.server.uninitTitle}
        </h2>
        <p className="muted">{L.server.uninitLead}</p>
      </section>
    );
  } else {
    body = (
      <form
        className="card"
        data-testid={isSetup ? "setup-form" : "bind-form"}
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {server.sessionGone ? <p className="error-text">{L.server.sessionGone}</p> : null}
        {expired ? <p className="muted">{L.server.linkExpired}</p> : link ? <p className="muted">{L.server.linkNote}</p> : null}
        <TextField
          label={L.server.nickname}
          hint={L.server.nicknameHint}
          value={nickname}
          onChange={(e) => {
            setNickname(e.target.value);
            setNeedPassword(false);
            setError(null);
          }}
          name="username"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={16}
          required
          data-testid="bind-nickname"
        />
        <TextField
          label={isSetup ? L.server.setupToken : L.server.password}
          hint={isSetup ? undefined : L.server.passwordHint}
          value={code}
          onChange={(e) => {
            setCode(e.target.value);
            setNeedPassword(false);
            setError(null);
          }}
          type={shown ? "text" : "password"}
          name="password"
          autoComplete={isSetup ? "off" : "current-password"}
          autoCapitalize="none"
          spellCheck={false}
          required
          data-testid="bind-code"
        />
        {isSetup ? <TextField label={L.server.guildName} value={guildName} onChange={(e) => setGuildName(e.target.value)} maxLength={30} required data-testid="bind-guild" /> : null}
        {needPassword && !isSetup ? <p className="muted">{L.server.sharedLead}</p> : null}
        {askPassword ? (
          <>
            <TextField label={L.server.newPassword} hint={L.server.newPasswordHint} value={own} onChange={(e) => setOwn(e.target.value)} type={shown ? "text" : "password"} autoComplete="new-password" minLength={8} required data-testid="bind-new-password" />
            <TextField label={L.server.newPasswordAgain} error={differs ? L.server.passwordsDiffer : undefined} value={again} onChange={(e) => setAgain(e.target.value)} type={shown ? "text" : "password"} autoComplete="new-password" required data-testid="bind-new-password-again" />
          </>
        ) : null}
        <label className="row">
          <input type="checkbox" checked={shown} onChange={(e) => setShown(e.target.checked)} />
          <span>{L.server.showPassword}</span>
        </label>
        {error ? (
          <p className="error-text" role="alert" data-testid="bind-error">
            {err(error)}
          </p>
        ) : null}
        <div className="form-actions">
          <Button Label={busy ? L.server.binding : isSetup ? L.server.setupGo : L.server.bindGo} Style="Accent" type="submit" disabled={busy || !code.trim() || !nickname.trim() || (askPassword && (!own || own !== again))} data-testid="bind-submit" />
        </div>
      </form>
    );
  }

  const title = isSetup ? L.server.setupTitle : L.server.bindTitle;
  const lead = isSetup ? L.server.setupLead : L.server.bindLead;
  return (
    <div className="door">
      <LangSwitch className="page-lang" />
      <div className="door-inner" style={{ maxWidth: 560 }}>
        <header className="door-hero">
          {server.health?.guild ? (
            <span className="label">
              <U>{server.health.guild.name}</U>
            </span>
          ) : (
            <span className="label">{L.nav.appName}</span>
          )}
          <h1 className="t-title-32">{setup === "uninitialized" ? L.server.uninitTitle : title}</h1>
          {setup === "uninitialized" || server.unreachable ? null : <p className="muted">{lead}</p>}
        </header>
        {body}
      </div>
    </div>
  );
}

/** 从服务器读制作组时（第一次、还没读到）。 */
export function ServerLoading() {
  const { L } = useI18n();
  const server = useServer();
  return (
    <div className="door">
      <div className="door-inner" style={{ maxWidth: 560 }}>
        {server && !server.status.online ? (
          <section className="card bind-state" data-testid="bind-offline">
            <h2 className="t-heading-18">
              <Icon of="globe" className="h-icon" />
              {L.server.offlineTitle}
            </h2>
            <p className="muted">{L.server.offlineLead}</p>
            <div className="form-actions">
              <Button Label={L.server.retry} Style="Accent" onClick={() => server.syncNow()} />
            </div>
          </section>
        ) : (
          <p className="muted" role="status">
            {L.server.loadingGuild}
          </p>
        )}
      </div>
    </div>
  );
}
