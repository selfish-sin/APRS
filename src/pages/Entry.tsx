/** P1 进门：进示范制作组看看 · 建自己的空制作组（建的人是管理员）· 导入备份 · 这台设备上的制作组。 */
import { useMemo, useState } from "react";
import { Icon } from "@/components/ui/icons";
import { Button } from "@/components/ui/Button";
import { useStorageUi } from "@/components/storage";
import { TextField, Empty, Tag } from "@/components/app/bits";
import { LangSwitch, U, useI18n } from "@/i18n/I18n";
import type { Say } from "@/domain/text";
import { passcodeProblem } from "@/lib/passcode";
import { navigate } from "@/lib/router";
import { useStore } from "@/lib/store";
import { desktopVault, folderName, isDesktop, pickFolder } from "@/lib/desktop/vault";
import { isDemoTitle } from "@/lib/worlds";
import { demoSummary } from "@/lib/worlds";

export function EntryPage() {
  return isDesktop() ? <DesktopEntry /> : <BrowserEntry />;
}

/** 桌面版的进门（SPEC §21）：先选制作组文件夹，像 Obsidian 选库；再到登录页选账号。 */
function DesktopEntry() {
  const { guilds, openDemo, openGuild, openFolder, forgetGuild, createGuild } = useStore();
  const { L, f, ph } = useI18n();
  const vault = desktopVault();
  const [openError, setOpenError] = useState<Say | null>(null);
  const [folder, setFolder] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [nickname, setNickname] = useState("");
  const [login, setLogin] = useState("admin");
  const [passcode, setPasscode] = useState("");
  const [again, setAgain] = useState("");
  const [error, setError] = useState<Say | null>(null);
  const [busy, setBusy] = useState(false);
  const missing = new Set((vault?.missing ?? []).map((m) => m.worldId));

  const openPicked = async () => {
    setOpenError(null);
    const path = await pickFolder(L.entry.pickFolderTitle as string);
    if (!path) return;
    const r = await openFolder(path);
    if (r.ok) navigate("/login", { replace: true });
    else setOpenError(r.reason === "not_a_guild" ? L.entry.vaultNotGuild : L.entry.vaultFailed);
  };

  const pickNew = async () => {
    setError(null);
    const path = await pickFolder(L.entry.pickFolderTitle as string);
    if (!path) return;
    if (await vault?.hasGuild(path)) {
      setFolder(null);
      setError(L.entry.vaultHasGuild);
      return;
    }
    setFolder(path);
    if (!title.trim()) setTitle(folderName(path).slice(0, 24));
  };

  const create = async () => {
    const problem = !folder ? L.entry.vaultNeedFolder : !title.trim() ? L.entry.needTitle : !nickname.trim() ? L.entry.needNickname : passcodeProblem(passcode, again);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    const res = await createGuild({ title, nickname, login, passcode, folder: folder ?? undefined });
    setBusy(false);
    if (!res.ok) setError(res.message);
    else navigate("/hall", { replace: true });
  };

  const own = guilds.filter((g) => vault?.pathOf(g.id));

  return (
    <div className="door">
      <LangSwitch className="page-lang" />
      <div className="door-inner">
        <header className="door-hero">
          <span className="label">{L.nav.appName}</span>
          <h1 className="t-title-32">{L.entry.vaultHeroTitle}</h1>
          <p className="muted t-body-14">{L.entry.vaultHeroLead}</p>
        </header>

        <section className="card" aria-labelledby="recent-title">
          <h2 id="recent-title" className="t-heading-18">
            <Icon of="monitor" className="h-icon" />
            {L.entry.vaultRecentTitle}
          </h2>
          {own.length === 0 ? (
            <Empty>{L.entry.vaultRecentEmpty}</Empty>
          ) : (
            <ul className="list" data-testid="vault-list">
              {own.map((g) => {
                const path = vault?.pathOf(g.id) ?? "";
                const gone = missing.has(g.id);
                return (
                  <li key={g.id}>
                    <div className="list-main">
                      <span className="t-body-14m">{g.title ? <U>{g.title}</U> : L.entry.unnamed}</span>
                      <span className="label">{gone ? L.entry.vaultMissing : <U>{path}</U>}</span>
                    </div>
                    <div className="row" data-gap="small">
                      {gone ? null : (
                        <Button
                          Label={L.entry.enter}
                          Size="Small"
                          Style="Secondary"
                          onClick={() => {
                            if (openGuild(g.id)) navigate("/login", { replace: true });
                          }}
                        />
                      )}
                      <Button Label={L.entry.vaultForget} Size="Small" Style="Ghost" onClick={() => forgetGuild(g.id)} />
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          <p className="label">{L.entry.vaultLocalNote}</p>
        </section>

        <div className="cards">
          <section className="card" aria-labelledby="open-title">
            <h2 id="open-title" className="t-heading-18">
              <Icon of="folder" className="h-icon" />
              {L.entry.vaultOpenTitle}
            </h2>
            <p className="muted">{L.entry.vaultOpenLead}</p>
            {openError ? (
              <p className="error-text" role="alert">
                {ph(openError)}
              </p>
            ) : null}
            <div className="form-actions">
              <Button Label={L.entry.vaultOpen} Icon="folder" Style="Accent" data-testid="open-folder" onClick={() => void openPicked()} />
            </div>
          </section>

          <section className="card" aria-labelledby="demo-title">
            <div className="card-head">
              <h2 id="demo-title" className="t-heading-18">
                <Icon of="show" className="h-icon" />
                {L.entry.demoTitle}
              </h2>
              <Tag tone="sky">{L.entry.demoTag}</Tag>
            </div>
            <p className="muted">{L.entry.vaultDemoNote}</p>
            <div className="form-actions">
              <Button
                Label={L.entry.openDemo}
                Icon="show"
                Style="Secondary"
                data-testid="open-demo"
                onClick={() => {
                  openDemo();
                  navigate("/login", { replace: true });
                }}
              />
            </div>
          </section>
        </div>

        <section className="card" aria-labelledby="new-title">
          <div className="card-head">
            <h2 id="new-title" className="t-heading-18">
              <Icon of="plus" className="h-icon" />
              {L.entry.newTitle}
            </h2>
            <span className="label">{L.entry.newCreatorAdmin}</span>
          </div>
          <p className="muted">{L.entry.vaultNewLead}</p>
          <div className="form-actions">
            <Button Label={folder ? L.entry.vaultPickAgain : L.entry.vaultPickNew} Icon="folder" Style={folder ? "Ghost" : "Secondary"} onClick={() => void pickNew()} />
            {folder ? <span className="label">{f(L.entry.vaultPicked, { path: folder })}</span> : null}
          </div>
          <form
            className="stack"
            data-gap="small"
            onSubmit={(e) => {
              e.preventDefault();
              void create();
            }}
          >
            <div className="form-grid">
              <TextField label={L.entry.guildName} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={24} placeholder={L.entry.guildNamePlaceholder} />
              <TextField label={L.entry.yourNickname} value={nickname} onChange={(e) => setNickname(e.target.value)} maxLength={16} />
              <TextField label={L.entry.loginName} value={login} onChange={(e) => setLogin(e.target.value)} autoComplete="username" hint={L.entry.loginNameHint} />
              <TextField label={L.entry.passcode} type="password" value={passcode} onChange={(e) => setPasscode(e.target.value)} autoComplete="new-password" hint={L.entry.passcodeHint} />
              <TextField label={L.entry.again} type="password" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" />
            </div>
            {error ? (
              <p className="error-text" role="alert">
                {ph(error)}
              </p>
            ) : null}
            <div className="form-actions">
              <Button Label={busy ? L.entry.creating : L.entry.create} Style="Primary" type="submit" disabled={busy} />
              <span className="label">{L.entry.passcodeNote}</span>
            </div>
          </form>
        </section>
      </div>
    </div>
  );
}

function BrowserEntry() {
  const { guilds, openDemo, openGuild, createGuild } = useStore();
  const { L, f, r, ph, dateTime } = useI18n();
  const ui = useStorageUi();
  const demo = useMemo(() => demoSummary(), []);
  const [title, setTitle] = useState("");
  const [nickname, setNickname] = useState("");
  const [login, setLogin] = useState("admin");
  const [passcode, setPasscode] = useState("");
  const [again, setAgain] = useState("");
  const [error, setError] = useState<Say | null>(null);
  const [busy, setBusy] = useState(false);

  const create = async () => {
    const problem = !title.trim() ? L.entry.needTitle : !nickname.trim() ? L.entry.needNickname : passcodeProblem(passcode, again);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    const res = await createGuild({ title, nickname, login, passcode });
    setBusy(false);
    if (!res.ok) setError(res.message);
    else navigate("/hall", { replace: true });
  };

  return (
    <div className="door">
      <LangSwitch className="page-lang" />
      <div className="door-inner">
        <header className="door-hero">
          <span className="label">{L.nav.appName}</span>
          <h1 className="t-title-32">{L.entry.heroTitle}</h1>
          <p className="muted t-body-14">{L.entry.heroLead}</p>
        </header>

        <div className="cards">
          <section className="card" aria-labelledby="demo-title">
            <div className="card-head">
              <h2 id="demo-title" className="t-heading-18">
                <Icon of="show" className="h-icon" />
                {L.entry.demoTitle}
              </h2>
              <Tag tone="sky">{L.entry.demoTag}</Tag>
            </div>
            <p className="muted">
              {r(L.entry.demoLead, {
                n: demo.projects.length,
                m: demo.members,
                names: (
                  <>
                    {demo.projects.map((name, i) => (
                      <span key={name}>
                        {i ? (L.common.listSep as string) : null}
                        <U>{name}</U>
                      </span>
                    ))}
                  </>
                ),
              })}
            </p>
            <div className="form-actions">
              <Button
                Label={L.entry.openDemo}
                Icon="show"
                Style="Accent"
                data-testid="open-demo"
                onClick={() => {
                  openDemo();
                  navigate("/login", { replace: true });
                }}
              />
            </div>
          </section>

          <section className="card" aria-labelledby="import-title">
            <h2 id="import-title" className="t-heading-18">
              <Icon of="upload" className="h-icon" />
              {L.entry.importTitle}
            </h2>
            <p className="muted">{L.entry.importLead}</p>
            <div className="form-actions">
              <Button Label={L.entry.pickBackup} Icon="upload" Style="Secondary" onClick={ui.pickImport} />
            </div>
          </section>
        </div>

        <section className="card" aria-labelledby="new-title">
          <div className="card-head">
            <h2 id="new-title" className="t-heading-18">
              <Icon of="plus" className="h-icon" />
              {L.entry.newTitle}
            </h2>
            <span className="label">{L.entry.newCreatorAdmin}</span>
          </div>
          <form
            className="stack"
            data-gap="small"
            onSubmit={(e) => {
              e.preventDefault();
              void create();
            }}
          >
            <div className="form-grid">
              <TextField label={L.entry.guildName} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={24} placeholder={L.entry.guildNamePlaceholder} />
              <TextField label={L.entry.yourNickname} value={nickname} onChange={(e) => setNickname(e.target.value)} maxLength={16} />
              <TextField label={L.entry.loginName} value={login} onChange={(e) => setLogin(e.target.value)} autoComplete="username" hint={L.entry.loginNameHint} />
              <TextField label={L.entry.passcode} type="password" value={passcode} onChange={(e) => setPasscode(e.target.value)} autoComplete="new-password" hint={L.entry.passcodeHint} />
              <TextField label={L.entry.again} type="password" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" />
            </div>
            {error ? (
              <p className="error-text" role="alert">
                {ph(error)}
              </p>
            ) : null}
            <div className="form-actions">
              <Button Label={busy ? L.entry.creating : L.entry.create} Style="Primary" type="submit" disabled={busy} />
              <span className="label">{L.entry.passcodeNote}</span>
            </div>
          </form>
        </section>

        <section className="card" aria-labelledby="here-title">
          <h2 id="here-title" className="t-heading-18">
            <Icon of="monitor" className="h-icon" />
            {L.entry.hereTitle}
          </h2>
          {guilds.length === 0 ? (
            <Empty>{L.entry.hereEmpty}</Empty>
          ) : (
            <ul className="list">
              {guilds.map((g) => (
                <li key={g.id}>
                  <div className="list-main">
                    <span className="t-body-14m">{g.kind === "demo" && isDemoTitle(g.title) ? L.entry.kindDemo : g.title ? <U>{g.title}</U> : L.entry.unnamed}</span>
                    <span className="label">
                      {g.kind === "demo" ? L.entry.kindDemo : L.entry.kindOwn} · {f(L.entry.steps, { n: g.steps ?? 0 })} · {g.lastBackupAt ? f(L.entry.lastBackup, { at: dateTime(g.lastBackupAt) }) : L.entry.neverBackedUp}
                    </span>
                  </div>
                  <Button
                    Label={L.entry.enter}
                    Size="Small"
                    Style="Secondary"
                    onClick={() => {
                      if (openGuild(g.id)) navigate("/login", { replace: true });
                    }}
                  />
                </li>
              ))}
            </ul>
          )}
          <p className="label">{L.entry.localNote}</p>
        </section>
      </div>
    </div>
  );
}
