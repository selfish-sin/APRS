/** 桌面版「连接服务器」（SPEC §27.3）：连上 / 断开 · 我在画的文件 · 自查。 */
import { useState } from "react";
import { Hint } from "@/components/ui/Hint";
import { Icon } from "@/components/ui/icons";
import { Button } from "@/components/ui/Button";
import { Drawer } from "@/components/ui/Drawer";
import { Tag, TextField } from "@/components/app/bits";
import { LinkStateLine } from "@/components/app/linkStrip";
import { MyFiles } from "@/components/app/localFiles";
import type { DomainError } from "@/domain/commands";
import { uc } from "@/domain/text";
import { U, useI18n } from "@/i18n/I18n";
import { DEFAULT_SERVER } from "@/lib/link/client";
import { osName, useLink } from "@/lib/link/LinkProvider";
import type { CheckResult } from "@/lib/link/protocol";
import { useGuild } from "@/lib/store";
import { NotFound } from "./NotFound";

export function LinkPage() {
  const link = useLink();
  const { L } = useI18n();
  if (!link) return <NotFound />;
  const connected = !!link.snap.link && link.snap.state !== "gone";
  return (
    <>
      <div className="page-head">
        <div className="page-head-text">
          <h1 className="t-title-32">{L.link.linkTitle}</h1>
          <span className="muted">{L.link.linkLead}</span>
        </div>
      </div>
      <div className="grid-2">
        <div className="stack">
          {connected ? <ConnectedCard /> : <ConnectCard />}
          <MyFiles />
        </div>
        <div className="stack">
          <ChecksCard checks={link.snap.checks} />
        </div>
      </div>
    </>
  );
}

function ConnectCard() {
  const { client, snap } = useLink()!;
  const { me, notify } = useGuild();
  const { L, f, err } = useI18n();
  const [url, setUrl] = useState(snap.link?.url ?? DEFAULT_SERVER);
  const [code, setCode] = useState("");
  const [name, setName] = useState(snap.link?.deviceName ?? f(L.link.computerNameDefault, { name: me.nickname }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<DomainError | null>(null);
  const go = async () => {
    if (busy || !code.trim()) return;
    setBusy(true);
    setError(null);
    const r = await client.connect({ url, code, name: name.trim(), os: osName() });
    setBusy(false);
    if (!r.ok) return setError(r.error);
    notify(L.link.connected);
  };
  return (
    <section className="card" aria-label={L.link.linkTitle} data-testid="link-connect">
      <LinkStateLine />
      <form
        className="stack"
        data-gap="small"
        onSubmit={(e) => {
          e.preventDefault();
          void go();
        }}
      >
        <TextField label={L.link.code} hint={L.link.codeHint} value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" data-testid="link-code" />
        <TextField label={L.link.computerName} hint={L.link.computerNameHint} value={name} maxLength={40} onChange={(e) => setName(e.target.value)} data-testid="link-name" />
        <TextField label={L.link.server} value={url} onChange={(e) => setUrl(e.target.value)} data-testid="link-url" />
        {error ? (
          <p className="error-text" role="alert">
            {err(error)}
          </p>
        ) : null}
        <p className="label">{L.link.noClip}</p>
        <div className="form-actions">
          <Button Label={busy ? L.link.connecting : L.link.connect} Icon="link" Style="Accent" type="submit" disabled={busy || !code.trim()} data-testid="link-go" />
        </div>
      </form>
    </section>
  );
}

function ConnectedCard() {
  const { client, snap } = useLink()!;
  const { notify } = useGuild();
  const { L, r } = useI18n();
  const [ask, setAsk] = useState(false);
  const link = snap.link!;
  return (
    <section className="card" aria-label={L.link.linkTitle} data-testid="link-connected">
      <LinkStateLine />
      <p>{r(L.link.asMember, { name: uc(link.memberName) })}</p>
      <p>{r(L.link.asComputer, { name: uc(link.deviceName) })}</p>
      <p className="label break">
        <U>{link.url}</U>
      </p>
      <p className="label">{L.link.noClip}</p>
      <div className="form-actions">
        <Button Label={L.link.reportNow} Icon="send" Style="Secondary" onClick={() => void client.retry()} />
        <Button Label={L.link.disconnect} Style="Ghost" onClick={() => setAsk(true)} data-testid="link-off" />
      </div>
      <Drawer
        Type="Dialog"
        Title={L.link.disconnectTitle}
        Body={L.link.disconnectLead}
        open={ask}
        onClose={() => setAsk(false)}
        actions={
          <>
            <Button Label={L.link.cancel} Style="Secondary" onClick={() => setAsk(false)} />
            <Button
              Label={L.link.disconnect}
              Style="Primary"
              data-testid="link-off-yes"
              onClick={async () => {
                setAsk(false);
                await client.disconnect();
                notify(L.link.disconnected, "Neutral");
              }}
            />
          </>
        }
      />
    </section>
  );
}

/** 自查的一项一项（桌面版自己看 · 网页上看每台电脑的）。onlyBad = 只列有问题的和修好的。 */
export function CheckList({ checks, onlyBad = false }: { checks: CheckResult[]; onlyBad?: boolean }) {
  const { L, f } = useI18n();
  const names = L.link.checkName as Record<string, string>;
  const okText = L.link.checkOk as Record<string, string>;
  const badText = L.link.checkBad as Record<string, string>;
  const fixedText = L.link.checkFixed as Record<string, string>;
  const list = checks.filter((c) => names[c.key] && (!onlyBad || !c.ok || c.fixed));
  if (!list.length) return null;
  return (
    <ul className="list">
      {list.map((c) => (
        <li key={c.key} data-check={c.key} data-ok={c.ok}>
          <div className="list-main">
            <span className="t-body-14m">{names[c.key]}</span>
            <span className="label">{!c.ok ? f(badText[c.key] ?? "", { n: c.n ?? 0 }) : c.fixed && fixedText[c.key] ? fixedText[c.key] : okText[c.key]}</span>
          </div>
          {c.ok ? c.fixed ? <Tag tone="info">↻ {L.link.fixed}</Tag> : <Tag tone="success">✓</Tag> : <Tag tone="danger">!</Tag>}
        </li>
      ))}
    </ul>
  );
}

function ChecksCard({ checks }: { checks: CheckResult[] }) {
  const { L, f } = useI18n();
  const bad = checks.filter((c) => !c.ok).length;
  return (
    <section className="card" aria-label={L.link.checksTitle} data-testid="checks">
      <div className="title-row">
        <h2 className="t-heading-18">
          <Icon of="checklist" className="h-icon" />
          {L.link.checksTitle}
        </h2>
        <Hint>{L.link.checksLead}</Hint>
      </div>
      {checks.length ? <p>{bad ? f(L.link.checksBad, { n: bad }) : f(L.link.checksAllOk, { n: checks.length })}</p> : null}
      <CheckList checks={checks} />
    </section>
  );
}
