/** P2 大厅：概要一行 · 身份卡 · 当前任务单（黑卡）· 手上的任务 · 交上去等审的 · 等我处理（按种类分组，每行带动作）· 制作组动态。 */
import { commandIcon } from "@/components/app/commandIcon";
import { useMemo, useState } from "react";
import { Icon } from "@/components/ui/icons";
import { Button } from "@/components/ui/Button";
import { StatusPill } from "@/components/ui/StatusPill";
import { Empty, Level, MemberAvatar, Stat, XpBar } from "@/components/app/bits";
import { MiniQuest, QuestCard } from "@/components/app/quest";
import { InboxCard } from "@/components/app/inbox";
import { BountyBoard, DeliveredCard } from "@/components/app/handoff";
import { isReviewer } from "@/domain/commands/core";
import { formatPoints } from "@/domain/labels";
import { U, useI18n } from "@/i18n/I18n";
import type { Id } from "@/domain/model";
import { deliveryQueue, enrollmentsOf, feedOf, growthOf, pendingReviewCount, questFor, reviewQueue, taskViewById, todayOf } from "@/domain/queries";
import { Link, useRoute } from "@/lib/router";
import { useGuild } from "@/lib/store";

const msSince = (then: string, now: string) => Math.max(0, Date.parse(now) - Date.parse(then));

export function HallPage() {
  const { world, me, now, dispatch, notify } = useGuild();
  const { L, f, r: rich, ph, relative, say, day, waited, stage: stageEl } = useI18n();
  const growth = useMemo(() => growthOf(world, me.id), [world, me.id]);
  const quests = useMemo(() => questFor(world, me.id), [world, me.id]);
  const feed = useMemo(() => feedOf(world, 10), [world]);
  const enrolled = enrollmentsOf(world, me.id).length;
  const route = useRoute();
  const [picked, setPicked] = useState<string | null>(route.query.get("task"));
  const current = quests.find((q) => q.view.task.id === picked) ?? quests[0] ?? null;
  const canReview = isReviewer(me);
  const myQueue = canReview ? reviewQueue(world, me.id).length : 0;
  const myChecks = canReview ? deliveryQueue(world, me.id).length : 0;
  const inHand = quests.filter((q) => q.view.task.status === "claimed" || q.view.task.status === "returned");
  const waiting = quests.filter((q) => q.view.task.status === "submitted");

  const claim = () => {
    const r = dispatch("task.claim", {});
    if (r.ok && r.created.taskId) {
      setPicked(r.created.taskId);
      const v = taskViewById(r.state, r.created.taskId);
      notify(say((d) => d.hall.gotQuest, { label: v ? v.labelP : say((d) => d.hall.newTask) }));
    }
  };

  const goFix = (taskId: Id) => {
    setPicked(taskId);
    requestAnimationFrame(() => document.querySelector('[data-testid="quest-card"]')?.scrollIntoView?.({ behavior: "smooth", block: "start" }));
  };

  return (
    <>
      <div className="page-head">
        <div className="page-head-text">
          <h1 className="t-title-32">{rich(L.hall.hello, { name: <U>{me.nickname}</U> })}</h1>
          <span className="muted" data-testid="hall-summary">
            {f(L.hall.summary, { day: day(todayOf(world)), hand: inHand.length })}
            {waiting.length ? f(L.hall.summaryWaiting, { n: waiting.length }) : ""}
          </span>
        </div>
        <div className="page-head-actions">
          {canReview ? (
            <Link to="/review" className="ui-button" data-style="Secondary" data-size="Medium">
              <Icon of="eye" />
              {f(L.hall.reviewDesk, { n: myQueue + myChecks })}
            </Link>
          ) : null}
          <Link to="/enroll" className="ui-button" data-style={enrolled ? "Secondary" : "Accent"} data-size="Medium" data-testid="hall-enroll">
            <Icon of="flag" />
            {L.hall.goEnroll}
          </Link>
          {enrolled ? <Button Label={L.hall.claim} Icon="contract" Style="Accent" onClick={claim} data-testid="claim" /> : null}
        </div>
      </div>

      <div className="grid-2">
        <div className="stack">
          {current ? (
            <QuestCard quest={current} />
          ) : (
            <section className="card" aria-label={L.hall.currentQuest}>
              <h2 className="t-heading-18">
                <Icon of="inbox" className="h-icon" />
                {L.hall.noQuest}
              </h2>
              <Empty
                action={
                  enrolled ? (
                    <Button Label={L.hall.claim} Icon="contract" Style="Accent" onClick={claim} />
                  ) : (
                    <Link to="/enroll" className="ui-button" data-style="Accent" data-size="Medium">
                      <Icon of="flag" />
                      {L.hall.goEnrollStage}
                    </Link>
                  )
                }
              >
                {enrolled ? L.hall.noQuestEnrolled : L.hall.noQuestNotEnrolled}
              </Empty>
            </section>
          )}
          {quests.length > 1 ? (
            <section className="stack" data-gap="small" aria-label={L.hall.otherQuests}>
              <h2 className="t-heading-18">
                <Icon of="contract" className="h-icon" />
                {L.hall.myQuests} <span className="count">{quests.length}</span>
              </h2>
              {quests.map((q) => (
                <MiniQuest key={q.view.task.id} quest={q} selected={q.view.task.id === current?.view.task.id} onSelect={() => setPicked(q.view.task.id)} />
              ))}
            </section>
          ) : null}

          {waiting.length ? (
            <section className="card" aria-labelledby="waiting-title" data-testid="hall-waiting">
              <div className="card-head">
                <h2 id="waiting-title" className="t-heading-18">
                  <Icon of="clock" className="h-icon" />
                  {L.hall.waitingTitle}
                </h2>
                <span className="label num">{waiting.length}</span>
              </div>
              <ul className="list">
                {waiting.map((q) => (
                  <li key={q.view.task.id}>
                    <StatusPill Status="submitted" />
                    <div className="list-main">
                      <span className="t-body-14m">
                        {ph(q.view.labelP)}
                        {q.view.versionTag ? ` · ${q.view.versionTag}` : ""}
                      </span>
                      <span className="label break">
                        <U>{q.view.project.name}</U> · {q.indicator.reviewer ? rich(L.hall.waitingFor, { who: <U>{q.indicator.reviewer.nickname}</U> }) : L.hall.waitingAdmin}
                        {q.view.latest ? ` · ${waited(msSince(q.view.latest.at, now))}` : ""}
                      </span>
                    </div>
                    {q.view.cut ? (
                      <Link to={`/cut/${q.view.cut.id}`} className="label">
                        {L.hall.view}
                      </Link>
                    ) : null}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          <DeliveredCard />
          <BountyBoard onTaken={goFix} />
          <InboxCard onGoFix={goFix} />
        </div>

        <div className="stack">
          {growth ? (
            <section className="card" aria-label={L.hall.idCard}>
              <div className="me-card-top">
                <MemberAvatar member={me} size="64" />
                <div className="me-card-name">
                  <h2 className="t-section-24">
                    <U>{me.nickname}</U>
                  </h2>
                  <span className="label">
                    {L.labels.role[me.role]} · {f(L.hall.joinedDays, { n: growth.joinedDays })}
                  </span>
                </div>
                <Level level={growth.level.level} />
              </div>
              <XpBar points={growth.points} level={growth.level} />
              <div className="stats">
                <Stat label={L.hall.weekPoints} icon="bolt" value={formatPoints(growth.weekPoints)} />
                <Stat label={L.hall.mainStage} icon="workflow" value={growth.mainStage ? stageEl(growth.mainStage.group, { templateKey: growth.mainStage.key, name: growth.mainStage.name }) : L.hall.none} zh />
                <Stat label={L.hall.onTime} icon="clock" value={growth.onTime.rate === null ? "—" : `${Math.round(growth.onTime.rate * 100)}%`} />
              </div>
              <Link to="/me" className="label">
                {L.hall.myGrowth}
              </Link>
            </section>
          ) : null}

          {canReview && pendingReviewCount(world) > 0 ? (
            <section className="card" data-size="compact" data-tone="muted" aria-label={L.hall.pending}>
              <div className="row" data-justify="between">
                <span>{rich(L.hall.pendingLine, { all: <span className="num t-body-14m">{pendingReviewCount(world)}</span>, mine: <span className="num t-body-14m">{myQueue + myChecks}</span> })}</span>
                <Link to="/review">{L.hall.goReview}</Link>
              </div>
            </section>
          ) : null}

          <section className="card" aria-labelledby="feed-title">
            <h2 id="feed-title" className="t-heading-18">
              <Icon of="pulse" className="h-icon" />
              {L.hall.feed}
            </h2>
            {feed.length === 0 ? (
              <Empty>{L.hall.feedEmpty}</Empty>
            ) : (
              <ul className="list feed">
                {feed.map((item) => (
                  <li key={item.entry.id}>
                    <Icon of={commandIcon(item.entry.command)} />
                    <div className="list-main">
                      <span className="break">{ph(item.phrase)}</span>
                    </div>
                    <span className="list-meta">{relative(item.at, now)}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </>
  );
}
