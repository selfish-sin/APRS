/**
 * 「等我处理」（SPEC §9 · §19.6）：链接打不开 · 图上的钉 · 问我的 · 要补的 · 退回的，按种类分组，每条带它自己的直接动作。
 * 电脑端的大厅和手机 H5 的「收到的意见」用同一个。
 */
import { useMemo, useState, type ReactNode } from "react";
import { Icon, type IconName } from "@/components/ui/icons";
import { Button } from "@/components/ui/Button";
import { Drawer } from "@/components/ui/Drawer";
import { StatusPill } from "@/components/ui/StatusPill";
import { Empty, MemberAvatar, Tag, TextArea } from "@/components/app/bits";
import { LinkList } from "@/components/app/links";
import { Viewer } from "@/components/library/Viewer";
import { FileImage } from "@/components/library/tiles";
import type { Id } from "@/domain/model";
import { inboxOf, type ThreadView } from "@/domain/queries";
import { U, useI18n } from "@/i18n/I18n";
import { Link } from "@/lib/router";
import { useGuild } from "@/lib/store";

const msSince = (then: string, now: string) => Math.max(0, Date.parse(now) - Date.parse(then));

/** onGoFix：退回的那一条点「去改」（大厅里跳到那张任务单；H5 里去「交一版」）。 */
export function InboxCard({ onGoFix }: { onGoFix: (taskId: Id) => void }) {
  const { world, me, now, dispatch, notify } = useGuild();
  const { L, f, r: rich, ph, relative, say, waited, lang } = useI18n();
  const inbox = useMemo(() => inboxOf(world, me.id), [world, me.id]);
  const [pinOpen, setPinOpen] = useState<{ fileId: string; pinId: string } | null>(null);
  const [replyTo, setReplyTo] = useState<ThreadView | null>(null);
  const goFix = onGoFix;
  return (
    <>
    <section className="card" aria-labelledby="inbox-title" data-testid="hall-inbox">
      <div className="card-head">
        <h2 id="inbox-title" className="t-heading-18">
          <Icon of="inbox" className="h-icon" />
          {L.hall.inbox}
        </h2>
        <span className="label num">{f(L.hall.inboxCount, { n: inbox.total })}</span>
      </div>
      {inbox.total === 0 ? <Empty>{L.hall.inboxEmpty}</Empty> : null}

      <InboxGroup icon="link" title={L.hall.groupLinks} n={inbox.links.length} testId="inbox-group-links">
        {inbox.links.map((x) => (
          <li key={`${x.submission.id}:${x.link.id}`} data-testid="inbox-broken-link" className="inbox-row" data-kind="link">
            <Tag tone="danger">{L.hall.brokenLinkTag}</Tag>
            <div className="list-main">
              <span className="t-body-14m break">
                {ph(x.view.titleP)} v{String(x.submission.versionNo).padStart(2, "0")}
              </span>
              <span className="label">{rich(L.hall.brokenBy, { who: x.by ? <U>{x.by.nickname}</U> : L.hall.reviewer })}</span>
              <LinkList submission={x.submission} compact />
            </div>
          </li>
        ))}
      </InboxGroup>

      <InboxGroup icon="pin" title={L.hall.groupPins} n={inbox.pins.length} testId="inbox-group-pins">
        {inbox.pins.map((v) => (
          <li key={v.pin.id} data-testid="inbox-pin" className="inbox-row">
            <button type="button" className="inbox-thumb" onClick={() => setPinOpen({ fileId: v.file.id, pinId: v.pin.id })} aria-label={L.hall.viewImage}>
              <FileImage file={v.file} className="inbox-thumb-img" alt="" />
              <span className="pin-num" data-status="open" aria-hidden="true">
                {v.pin.number}
              </span>
            </button>
            <div className="list-main">
              <span className="t-body-14m break">
                <U>{v.pin.text}</U>
              </span>
              <span className="label break">
                {rich(v.pin.cell ? L.hall.cellMeta : v.pin.kind === "box" ? L.hall.boxMeta : L.hall.pinMeta, { who: v.by ? <U>{v.by.nickname}</U> : L.hall.someone })} · {ph(v.whereP)} · {waited(msSince(v.pin.at, now))}
              </span>
            </div>
            <Button Label={L.hall.viewImage} Icon="eye" Size="Small" Style="Secondary" onClick={() => setPinOpen({ fileId: v.file.id, pinId: v.pin.id })} data-testid="inbox-pin-open" />
          </li>
        ))}
      </InboxGroup>

      <InboxGroup icon="question" title={L.hall.groupAsked} n={inbox.asked.length} testId="inbox-group-asked">
        {inbox.asked.map((t) => (
          <li key={t.thread.id} className="inbox-row" data-testid="inbox-asked">
            {t.by ? <MemberAvatar member={t.by} size="28" /> : <Tag tone="info">{L.hall.askedTag}</Tag>}
            <div className="list-main">
              <span className="t-body-14m break">
                <U>{t.thread.text}</U>
              </span>
              <span className="label break">
                {rich(L.hall.askedMeta, { who: t.by ? <U>{t.by.nickname}</U> : L.hall.someone })} · {t.cut ? <Link to={`/cut/${t.cut.id}`}>{ph(t.whereP)}</Link> : ph(t.whereP)} · {waited(msSince(t.thread.at, now))}
              </span>
            </div>
            <Button Label={L.hall.reply} Icon="chat" Size="Small" Style="Secondary" onClick={() => setReplyTo(t)} data-testid="inbox-reply" />
          </li>
        ))}
      </InboxGroup>

      <InboxGroup icon="checklist" title={L.hall.groupTodos} n={inbox.todos.length} testId="inbox-group-todos">
        {inbox.todos.map((t) => (
          <li key={t.thread.id} className="inbox-row" data-testid="inbox-todo">
            <Tag tone="warning">{L.hall.todoTag}</Tag>
            <div className="list-main">
              <span className="t-body-14m break">
                {t.cut ? <Link to={`/cut/${t.cut.id}`}>{ph(t.whereP)}</Link> : ph(t.whereP)} · <U>{t.thread.text.replace(/^要补：/, "")}</U>
              </span>
              <span className="label">{f(L.hall.ruledAt, { at: relative(t.thread.at, now) })}</span>
            </div>
            <Button
              Label={L.hall.fixed}
              Icon="check"
              Size="Small"
              Style="Secondary"
              data-testid="inbox-todo-fixed"
              onClick={() => {
                const r = dispatch("thread.resolve", { threadId: t.thread.id }, { quiet: true });
                if (r.ok) notify(say((d) => d.hall.markedFixed), "Neutral");
              }}
            />
          </li>
        ))}
      </InboxGroup>

      <InboxGroup icon="return" title={L.hall.groupReturned} n={inbox.returned.length} testId="inbox-group-returned">
        {inbox.returned.map((q) => (
          <li key={q.view.task.id} className="inbox-row" data-testid="inbox-returned">
            <StatusPill Status="returned" />
            <div className="list-main">
              <span className="t-body-14m">{ph(q.view.titleP)}</span>
              <span className="label break">
                {q.lastReturn && q.lastReturn.comments.length ? <U>{q.lastReturn.comments.map((c) => c.text).join(lang === "en" ? "; " : "；")}</U> : f(L.hall.returnedMeta, { v: q.view.versionTag ?? "" })}
              </span>
            </div>
            <Button Label={L.hall.goFix} Icon="pen" Size="Small" Style="Secondary" onClick={() => goFix(q.view.task.id)} data-testid="inbox-go-fix" />
          </li>
        ))}
      </InboxGroup>
    </section>
      {pinOpen && world.files[pinOpen.fileId] ? <Viewer files={[world.files[pinOpen.fileId]]} startId={pinOpen.fileId} focusPinId={pinOpen.pinId} onClose={() => setPinOpen(null)} /> : null}
      {replyTo ? <ReplyDialog view={replyTo} onClose={() => setReplyTo(null)} /> : null}
    </>
  );
}

/** 「等我处理」的一组：小标题「链接打不开 · 1」+ 列表；没有就不显示。 */
function InboxGroup({ icon, title, n, testId, children }: { icon: IconName; title: string; n: number; testId: string; children: ReactNode }) {
  if (!n) return null;
  return (
    <div className="inbox-group" data-testid={testId}>
      <p className="inbox-group-title label">
        <Icon of={icon} size={14} />
        {title} · <span className="num">{n}</span>
      </p>
      <ul className="list">{children}</ul>
    </div>
  );
}

/** 被问到的：在大厅里直接回复。 */
function ReplyDialog({ view, onClose }: { view: ThreadView; onClose: () => void }) {
  const { dispatch, notify } = useGuild();
  const { L, r: rich, err, say, ph } = useI18n();
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const send = () => {
    const r = dispatch("thread.reply", { threadId: view.thread.id, text }, { quiet: true });
    if (!r.ok) return setError(err(r.error));
    notify(say((d) => d.hall.replied));
    onClose();
  };
  return (
    <Drawer
      Type="Dialog"
      Title={rich(L.hall.replyTitle, { who: view.by ? <U>{view.by.nickname}</U> : L.hall.someone })}
      open
      onClose={onClose}
      actions={
        <>
          <Button Label={L.hall.cancel} Style="Secondary" onClick={onClose} />
          <Button Label={L.hall.reply} Icon="chat" Style="Accent" onClick={send} data-testid="inbox-reply-send" />
        </>
      }
    >
      <div className="stack" data-gap="small">
        <div className="quote">
          <span className="label">{ph(view.whereP)}</span>
          <p className="break">
            <U>{view.thread.text}</U>
          </p>
        </div>
        <TextArea label={L.hall.replyLabel} placeholder={L.hall.replyPlaceholder} value={text} onChange={(e) => setText(e.target.value)} data-testid="inbox-reply-text" />
        {error ? (
          <p className="error-text" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </Drawer>
  );
}
