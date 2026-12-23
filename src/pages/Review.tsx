/**
 * P7 审核台：待审队列（按等待时间）· 打开一版：链接、文件名、上一版的意见 →
 * 通过（选质量 0.5 / 1.0 / 1.2）/ 退回（加意见：层 · 张号 · 标签 · 文字）/ 自修（填新版本链接）后通过。
 * 「交了就生效」的项目（SPEC §31.2）：稿子已经算数了，在「待复看」里看：没问题 / 打回重做（下游一起收回）。
 */
import { Icon } from "@/components/ui/icons";
import { useMemo, useState } from "react";
import { Hint } from "@/components/ui/Hint";
import { DropZone } from "@/components/library/intake";
import { LinkList } from "@/components/app/links";
import { FileTile } from "@/components/library/tiles";
import { Viewer } from "@/components/library/Viewer";
import { useFiles } from "@/lib/files/FilesProvider";
import { filesOfTask } from "@/domain/queries";
import { Button } from "@/components/ui/Button";
import { Empty, SelectField, Tag, TextArea, TextField } from "@/components/app/bits";
import { isReviewer } from "@/domain/commands/core";
import { formatPoints } from "@/domain/labels";
import { Joined, U, useI18n } from "@/i18n/I18n";
import type { Id, Quality } from "@/domain/model";
import { fileNameFor } from "@/domain/naming";
import { deliveryQueue, downstreamOf, reviewQueue, type ReviewItem } from "@/domain/queries";
import { ArtworkFile, TaskPill } from "@/components/app/handoff";
import { QUALITY_OPTIONS, RETURN_TAGS, SELF_FIX_HOURS_PER_CUT } from "@/domain/rules";
import { Link, navigate, useRoute } from "@/lib/router";
import { useGuild } from "@/lib/store";

export function ReviewPage() {
  const { world, me } = useGuild();
  const { L, r: rich, ph, waited } = useI18n();
  const route = useRoute();
  const reviews = useMemo(() => (isReviewer(me) ? reviewQueue(world, me.id) : []), [world, me]);
  const deliveries = useMemo(() => (isReviewer(me) ? deliveryQueue(world, me.id) : []), [world, me]);
  const wanted = route.query.get("task");
  // 待审 = 审核通过才算的项目；待复看 = 交了就生效的项目。链接点名了哪张就开哪一栏
  const asked = route.query.get("tab");
  const tab: "review" | "delivered" = deliveries.some((i) => i.view.task.id === wanted) ? "delivered" : reviews.some((i) => i.view.task.id === wanted) ? "review" : asked === "delivered" || asked === "review" ? asked : !reviews.length && deliveries.length ? "delivered" : "review";
  const all = tab === "delivered" ? deliveries : reviews;
  const assigned = all.filter((i) => i.reviewerId === me.id);
  // 归我审的 / 全部待审：有指定给我的就先看我的。
  const [scope, setScope] = useState<"mine" | "all">(() => (route.query.get("scope") === "all" || !assigned.length ? "all" : "mine"));
  const queue = scope === "mine" ? assigned : all;
  // 链接里点名的那一张，就算不在当前这一栏也打开。
  const current = queue.find((i) => i.view.task.id === wanted) ?? all.find((i) => i.view.task.id === wanted) ?? queue[0] ?? null;
  if (!isReviewer(me)) {
    return (
      <section className="card">
        <h1 className="t-section-24">{L.review.notForYou}</h1>
        <p className="muted">{L.review.notForYouLead}</p>
        <div className="form-actions">
          <Link to="/hall" className="ui-button" data-style="Accent" data-size="Medium">
            {L.review.backToHall}
          </Link>
        </div>
      </section>
    );
  }
  return (
    <>
      <div className="page-head">
        <div className="page-head-text">
          <span className="label">{L.review.title}</span>
          <div className="title-row">
            <h1 className="t-title-32">
              {tab === "delivered" ? L.handoff.tabDelivered : L.review.waiting} <span className="num">{queue.length}</span>
            </h1>
            <Hint>{tab === "delivered" ? L.handoff.deliveredLead : L.review.lead}</Hint>
          </div>
        </div>
        <div className="page-head-actions">
          <div className="seg" role="radiogroup" aria-label={L.review.scope}>
            {(
              [
                ["mine", L.review.scopeMine, assigned.length],
                ["all", L.review.scopeAll, all.length],
              ] as const
            ).map(([k, label, n]) => (
              <button key={k} type="button" role="radio" aria-checked={scope === k} aria-pressed={scope === k} onClick={() => setScope(k)} data-testid={`review-scope-${k}`}>
                {label} <span className="num">{n}</span>
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="tabs" role="tablist" aria-label={L.review.title}>
        {(
          [
            ["review", L.handoff.tabReview, "eye", reviews.length],
            ["delivered", L.handoff.tabDelivered, "send", deliveries.length],
          ] as const
        ).map(([k, label, icon, n]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => navigate(`/review?tab=${k}`, { replace: true })} data-testid={`review-tab-${k}`}>
            <Icon of={icon} />
            {label} <span className="num">{n}</span>
          </button>
        ))}
      </div>
      {queue.length === 0 && !current ? (
        <section className="card">
          <Empty>{scope === "mine" && all.length ? L.review.mineEmpty : tab === "delivered" ? L.handoff.deliveredEmpty : L.review.empty}</Empty>
        </section>
      ) : (
        <div className="review-layout">
          <div className="queue" aria-label={L.review.queue}>
            {queue.map((item) => (
              <button
                key={item.view.task.id}
                type="button"
                className="queue-item"
                aria-pressed={item.view.task.id === current?.view.task.id}
                onClick={() => navigate(`/review?task=${item.view.task.id}`, { replace: true })}
              >
                <span className="row" data-justify="between">
                  <span className="t-body-14m">{ph(item.view.labelP)}</span>
                  <span className="num label">v{String(item.submission.versionNo).padStart(2, "0")}</span>
                </span>
                <span className="label">
                  <U>{item.view.project.name}</U> ·{" "}
                  {rich(L.review.queueMeta, {
                    who: item.submitter ? <U>{item.submitter.nickname}</U> : item.view.task.outsourced ? rich(L.review.outsourced, { name: <U>{item.view.task.outsourceName ?? ""}</U> }) : L.review.someone,
                    waited: waited(item.waitingMs),
                  })}{" "}
                  · {item.reviewerId ? rich(L.review.reviewerIs, { name: <U>{world.members[item.reviewerId]?.nickname ?? ""}</U> }) : L.review.reviewerAdmin}
                </span>
              </button>
            ))}
          </div>
          {current ? <ReviewPanel key={`${current.view.task.id}:${current.submission.id}`} item={current} next={queue.find((i) => i !== current) ?? null} delivered={tab === "delivered"} /> : null}
        </div>
      )}
    </>
  );
}

interface CommentDraft {
  layer: string;
  sheets: string;
  tag: string;
  text: string;
}

const blank = (): CommentDraft => ({ layer: "", sheets: "", tag: "", text: "" });

function ReviewPanel({ item, next, delivered }: { item: ReviewItem; next: ReviewItem | null; delivered: boolean }) {
  const { world, dispatch, notify } = useGuild();
  const { L, f, r: rich, ph, pt, err, dateTime, tag } = useI18n();
  const { view, submission } = item;
  const [mode, setMode] = useState<"pass" | "ask" | "return" | "fix_pass">("pass");
  const [question, setQuestion] = useState("");
  const [quality, setQuality] = useState<Quality>(1);
  const [comments, setComments] = useState<CommentDraft[]>([blank()]);
  const [fixLink, setFixLink] = useState(submission.link ?? "");
  const [fixNote, setFixNote] = useState("");
  const [fixName, setFixName] = useState(fileNameFor(view.project, view.stage, view.cut, view.task.layer, submission.versionNo + 1));
  const [error, setError] = useState<string | null>(null);
  const layers = view.cut?.layers.map((l) => l.name) ?? [];
  // 打回会一起收回后面哪几张：先让人看清楚再点
  const after = delivered ? downstreamOf(world, view.task).filter((v) => v.task.status !== "open") : [];
  const lastReview = item.history.length ? item.history[item.history.length - 1].review : null;

  const done = (text: string) => {
    notify(text);
    navigate(next ? `/review?task=${next.view.task.id}` : `/review?tab=${delivered ? "delivered" : "review"}`, { replace: true });
  };

  const send = () => {
    const filled = comments.filter((c) => c.text.trim() || c.sheets.trim() || c.tag);
    const payload = filled.map((c) => ({ layer: c.layer || null, sheets: c.sheets || null, tag: c.tag || null, text: c.text || c.tag }));
    if (mode === "ask") {
      const to = item.submitter?.id;
      const r = dispatch("thread.open", { subjectType: "task", subjectId: view.task.id, kind: "ask", ...(to ? { askMemberId: to } : { askStageKey: view.stage.templateKey }), text: question }, { quiet: true });
      if (!r.ok) return setError(err(r.error));
      setQuestion("");
      setError(null);
      setMode("pass");
      return notify(f(L.handoff.asked, { name: item.submitter?.nickname ?? L.review.submitter }));
    }
    if (delivered) {
      const r = mode === "return" ? dispatch("task.veto", { taskId: view.task.id, comments: payload }, { quiet: true }) : dispatch("task.confirm", { taskId: view.task.id, quality }, { quiet: true });
      if (!r.ok) return setError(err(r.error));
      return done(mode === "return" ? f(L.handoff.vetoDone, { label: pt(view.labelP), name: item.submitter?.nickname ?? L.review.submitter }) : f(L.handoff.okDone, { label: pt(view.labelP) }));
    }
    if (mode === "return") {
      const r = dispatch("task.review", { taskId: view.task.id, verdict: "return", comments: payload }, { quiet: true });
      if (!r.ok) return setError(err(r.error));
      return done(f(L.review.returned, { label: pt(view.labelP), name: item.submitter?.nickname ?? L.review.submitter }));
    }
    const r = dispatch(
      "task.review",
      { taskId: view.task.id, verdict: mode, quality, comments: payload, ...(mode === "fix_pass" ? { fix: { link: fixLink, note: fixNote, fileName: fixName } } : {}) },
      { quiet: true }
    );
    if (!r.ok) return setError(err(r.error));
    const led = r.created.ledgerId ? r.state.ledger[r.created.ledgerId] : undefined;
    const who = item.submitter?.nickname;
    done(led && who ? f(L.review.passedPoints, { label: pt(view.labelP), name: who, points: formatPoints(led.points, true) }) : f(L.review.passed, { label: pt(view.labelP) }));
  };

  return (
    <section className="card" aria-label={f(L.review.reviewAria, { title: pt(view.titleP) })}>
      <div className="card-head">
        <div className="stack" data-gap="small">
          <span className="label">
            <U>{view.project.name}</U> · {view.project.code}
          </span>
          <h2 className="t-section-24">{ph(view.labelP)}</h2>
        </div>
        {delivered ? <TaskPill task={view.task} /> : <Tag tone="warning">{f(L.review.inReview, { v: `v${String(submission.versionNo).padStart(2, "0")}` })}</Tag>}
      </div>
      <dl className="stack" data-gap="small" style={{ margin: 0 }}>
        <div>
          <dt className="label">{L.review.fileName}</dt>
          <dd className="num break" style={{ margin: 0 }}>
            <U>{submission.fileName}</U>
          </dd>
        </div>
        <div>
          <dt className="label title-row">
            {L.review.links}
            <Hint>{L.review.linksHint}</Hint>
          </dt>
          <dd style={{ margin: 0 }}>
            <LinkList submission={submission} />
          </dd>
        </div>
        {submission.note ? (
          <div>
            <dt className="label">{L.review.note}</dt>
            <dd className="break" style={{ margin: 0 }}>
              <U>{submission.note}</U>
            </dd>
          </div>
        ) : null}
        <div>
          <dt className="label">{L.review.byWhen}</dt>
          <dd style={{ margin: 0 }}>
            {item.submitter ? <U>{item.submitter.nickname}</U> : view.task.outsourced ? rich(L.review.outsourced, { name: <U>{view.task.outsourceName ?? ""}</U> }) : "—"} · {dateTime(submission.at)}
            {submission.onTime ? "" : L.review.late}
            {submission.recordedById ? L.review.byAdmin : ""}
          </dd>
        </div>
      </dl>
      <ReviewImages taskId={view.task.id} submissionId={submission.id} />
      {lastReview && lastReview.comments.length ? (
        <div className="stack" data-gap="small">
          <span className="label">{f(L.review.lastNotes, { v: `v${String(item.history[item.history.length - 1].submission.versionNo).padStart(2, "0")}`, verdict: L.labels.verdict[lastReview.verdict] })}</span>
          <ul className="comments note-block" data-tone="danger" data-testid="review-last-notes">
            {lastReview.comments.map((c, i) => (
              <li key={i}>
                <span className="label"><Joined parts={[c.layer ? f(L.review.layerOpt, { layer: c.layer }) : null, c.sheets ? rich(L.review.sheetNo, { n: <U>{c.sheets}</U> }) : null, c.tag ? tag(c.tag) : null]} fallback={L.review.comment} /></span>
                <span className="break">
                  <U>{c.text}</U>
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {item.todos.length ? (
        <div className="stack" data-gap="small">
          <span className="label">{L.review.todosTitle}</span>
          <ul className="comments note-block" data-tone="warning" data-testid="review-todos">
            {item.todos.map((t) => (
              <li key={t.id}>
                <span className="break">{rich(L.review.todoLine, { text: <U>{t.text.replace(/^要补：/, "")}</U> })}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="tabs" role="tablist" aria-label={L.review.verdict}>
        {(delivered
          ? ([
              ["pass", L.handoff.ok, "check"],
              ["ask", L.handoff.ask, "chat"],
              ["return", L.handoff.veto, "return"],
            ] as const)
          : ([
              ["pass", L.review.pass, "check"],
              ["return", L.review.return, "return"],
              ["fix_pass", L.review.fixPass, "pen"],
            ] as const)
        ).map(([k, label, icon]) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={mode === k}
            data-testid={`verdict-${k}`}
            onClick={() => {
              setMode(k);
              setError(null);
            }}
          >
            <Icon of={icon} />
            {label}
          </button>
        ))}
      </div>

      {mode === "ask" ? (
        <TextArea label={L.handoff.askLabel} hint={L.handoff.askHint} value={question} onChange={(e) => setQuestion(e.target.value)} data-testid="ask-text" />
      ) : null}

      {mode !== "return" && mode !== "ask" ? (
        <div className="stack" data-gap="small">
          <span className="label">{L.review.quality}</span>
          <div className="chips quality-pills" role="radiogroup" aria-label={L.review.quality}>
            {QUALITY_OPTIONS.map((q) => (
              <button key={q.value} type="button" className="ui-chip" role="radio" aria-checked={quality === q.value} aria-pressed={quality === q.value} onClick={() => setQuality(q.value)} data-testid={`quality-${q.label}`}>
                {f(L.review.qualityPill, { q: q.label, hint: L.review.qualityHint[q.label as "0.5" | "1.0" | "1.2"] ?? q.hint })}
              </button>
            ))}
          </div>
          <PointsLine item={item} quality={quality} selfFix={mode === "fix_pass"} />
          {delivered ? <p className="label">{L.handoff.qualityLead}</p> : null}
        </div>
      ) : null}

      {delivered && mode === "return" ? (
        <div className="stack note-block" data-gap="small" data-tone="warning" data-testid="veto-after">
          <span className="t-body-14m">{after.length ? f(L.handoff.vetoCount, { n: after.length }) : L.handoff.vetoNone}</span>
          {after.length ? (
            <ul className="comments">
              {after.map((v) => (
                <li key={v.task.id}>
                  <span>
                    {ph(v.labelP)}
                    {v.assignee ? (
                      <>
                        {" · "}
                        <U>{v.assignee.nickname}</U>
                      </>
                    ) : null}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
          {after.length ? <span className="label">{L.handoff.vetoLost}</span> : null}
          <span className="label">{L.handoff.vetoMoney}</span>
        </div>
      ) : null}

      {mode === "fix_pass" ? (
        <div className="stack" data-gap="small">
          <p className="label">{L.review.fixLead}</p>
          <TextField label={L.review.fixLink} type="url" placeholder="https://…" value={fixLink} onChange={(e) => setFixLink(e.target.value)} />
          <TextArea label={L.review.fixNote} value={fixNote} onChange={(e) => setFixNote(e.target.value)} />
          <TextField label={L.review.fileName} value={fixName} onChange={(e) => setFixName(e.target.value)} />
        </div>
      ) : null}

      {/* 没问题就不写意见；打回要写 */}
      {delivered && mode !== "return" ? null : (
        <div className="stack" data-gap="small">
          <span className="label">{mode === "return" ? L.review.returnNotes : L.review.notesOptional}</span>
          {comments.map((c, i) => (
            <div key={i} className="comment-row">
              <SelectField label={L.review.layer} value={c.layer} onChange={(e) => setComments(comments.map((x, j) => (j === i ? { ...x, layer: e.target.value } : x)))}>
                <option value="">—</option>
                {layers.map((l) => (
                  <option key={l} value={l}>
                    {f(L.review.layerOpt, { layer: l })}
                  </option>
                ))}
              </SelectField>
              <TextField label={L.review.sheets} placeholder={L.review.sheetsPlaceholder} value={c.sheets} onChange={(e) => setComments(comments.map((x, j) => (j === i ? { ...x, sheets: e.target.value } : x)))} />
              <SelectField label={L.review.tag} value={c.tag} onChange={(e) => setComments(comments.map((x, j) => (j === i ? { ...x, tag: e.target.value } : x)))}>
                <option value="">—</option>
                {RETURN_TAGS.map((t) => (
                  <option key={t} value={t}>
                    {tag(t)}
                  </option>
                ))}
              </SelectField>
              <TextField label={L.review.say} placeholder={L.review.sayPlaceholder} value={c.text} onChange={(e) => setComments(comments.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))} data-testid={`comment-text-${i}`} />
              <Button Label={L.review.remove} Size="Small" Style="Ghost" onClick={() => setComments(comments.length > 1 ? comments.filter((_, j) => j !== i) : [blank()])} />
            </div>
          ))}
          <div className="form-actions">
            <Button Label={L.review.addNote} Icon="plus" Size="Small" Style="Secondary" onClick={() => setComments([...comments, blank()])} />
          </div>
        </div>
      )}
      {error ? (
        <p className="error-text" role="alert">
          {error}
        </p>
      ) : null}
      <div className="form-actions">
        <Button Label={delivered ? (mode === "return" ? L.handoff.vetoGo : mode === "ask" ? L.handoff.askGo : f(L.handoff.okGo, { q: quality.toFixed(1) })) : mode === "pass" ? f(L.review.passGo, { q: quality.toFixed(1) }) : mode === "return" ? L.review.returnGo : f(L.review.fixPassGo, { q: quality.toFixed(1) })} Icon="check" Style={mode === "return" ? "Primary" : "Accent"} onClick={send} data-testid="review-submit" />
        {view.cut ? (
          <Link to={`/cut/${view.cut.id}`} className="label">
            {L.review.cutTimeline}
          </Link>
        ) : null}
      </div>
    </section>
  );
}

/** 通过前公开活力点怎么算（随质量系数实时变）：「北窗 会拿到 +36.0 活力点 = 1.5h × 20 张 ×（1 掌控 + 0.2 熟练度）× 1 质量」。 */
function PointsLine({ item, quality, selfFix }: { item: ReviewItem; quality: number; selfFix: boolean }) {
  const { L, f, r: rich, num, unit } = useI18n();
  const p = item.points;
  const q = num(quality);
  const pts = formatPoints(p.pointsAt(quality), true);
  const calc =
    p.fixed !== null
      ? f(L.review.calcFixed, { fixed: num(p.fixed), q })
      : f(L.review.calc, {
          rate: p.per === 1 ? f(L.review.calcRate, { tn: num(p.tn) }) : f(L.review.calcRatePer, { tn: num(p.tn), per: num(p.per) }),
          w: num(p.workload),
          unit: unit(p.unit, p.group, p.workload),
          control: num(p.control),
          sign: p.skill < 0 ? "−" : "+",
          skill: num(Math.abs(p.skill)),
          q,
        });
  return (
    <div className="points-line" data-testid="review-points">
      {p.outsourced || !p.member ? (
        <span>{L.review.outsourcedNoPoints}</span>
      ) : (
        <span>{rich(L.review.pointsLine, { who: <U>{p.member.nickname}</U>, points: <strong className="num">{pts}</strong>, calc })}</span>
      )}
      {selfFix ? <span>{f(L.review.selfFixLine, { points: formatPoints(SELF_FIX_HOURS_PER_CUT, true), h: num(SELF_FIX_HOURS_PER_CUT) })}</span> : null}
    </div>
  );
}

/** 交的版本上的图；审核员能附截图、在图上钉（就是群里「截图 + 红圈」那一步），钉的算审核意见。 */
function ReviewImages({ taskId, submissionId }: { taskId: Id; submissionId: Id }) {
  const { world, notify } = useGuild();
  const { L, f } = useI18n();
  const files = useFiles();
  const [open, setOpen] = useState<Id | null>(null);
  const list = filesOfTask(world, taskId).filter((f) => !f.archivedAt);
  const current = list.filter((f) => f.subjectType === "submission" && f.subjectId === submissionId);
  return (
    <div className="stack" data-gap="small" data-testid="review-images">
      <span className="label">
        {L.review.images}
        {current.length ? f(L.review.imagesThis, { n: current.length }) : L.review.imagesNone}
        {list.length > current.length ? f(L.review.imagesEarlier, { n: list.length - current.length }) : ""}
        <Hint>{L.review.imagesLead}</Hint>
      </span>
      {list.length ? (
        <div className="file-grid">
          {list.map((f) => (
            <FileTile key={f.id} file={f} onOpen={() => setOpen(f.id)} />
          ))}
        </div>
      ) : null}
      {current.map((x) => (
        <ArtworkFile key={x.id} file={x} />
      ))}
      <DropZone
        testId="review-drop"
        hint={L.review.dropHint}
        onFiles={(picked) =>
          void files.addFiles(picked, { subjectType: "submission", subjectId: submissionId }).then((r) => {
            if (r.errors.length) notify(r.errors[0], "Error");
            else if (r.fileIds.length) {
              notify(f(L.review.attached, { n: r.fileIds.length }));
              setOpen(r.fileIds[0]);
            }
          })
        }
      />
      {open ? <Viewer files={list} startId={open} forReview onClose={() => setOpen(null)} /> : null}
    </div>
  );
}
