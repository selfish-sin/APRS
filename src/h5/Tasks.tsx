/** H5「我的任务」（SPEC §19.6）：手上的任务单（QuestCard，一屏一张黑卡）· 交上去等审的 · 可接的按环节列出来。 */
import { useMemo, useState } from "react";
import { Hint } from "@/components/ui/Hint";
import { Icon } from "@/components/ui/icons";
import { Button } from "@/components/ui/Button";
import { Empty, Tag } from "@/components/app/bits";
import { MiniQuest, QuestCard } from "@/components/app/quest";
import { GROUP, type Group } from "@/domain/model";
import { enrollOptions, enrollmentsOf, questFor, taskViewById } from "@/domain/queries";
import { useI18n } from "@/i18n/I18n";
import { navigate } from "@/lib/router";
import { useGuild } from "@/lib/store";

export function TasksPage() {
  const { world, me, dispatch, notify } = useGuild();
  const { L, f, say, stageName } = useI18n();
  const quests = useMemo(() => questFor(world, me.id), [world, me.id]);
  const inHand = quests.filter((q) => q.view.task.status === "claimed" || q.view.task.status === "returned");
  const waiting = quests.filter((q) => q.view.task.status === "submitted");
  const [picked, setPicked] = useState<string | null>(null);
  const current = inHand.find((q) => q.view.task.id === picked) ?? inHand[0] ?? null;
  const enrolled = enrollmentsOf(world, me.id).length > 0;
  const open = useMemo(
    () =>
      GROUP.flatMap((group: Group) =>
        enrollOptions(world, me.id, group)
          .filter((o) => o.open > 0 && !o.lockedForMe)
          .map((o) => ({ group, o }))
      ).sort((a, b) => Number(!!b.o.mine) - Number(!!a.o.mine)),
    [world, me.id]
  );

  const claim = (input: { stageKey?: string; group?: Group } = {}) => {
    const r = dispatch("task.claim", input);
    if (r.ok && r.created.taskId) {
      setPicked(r.created.taskId);
      const v = taskViewById(r.state, r.created.taskId);
      notify(say((d) => d.h5.gotTask, { label: v ? v.labelP : say((d) => d.hall.newTask) }));
    }
  };

  return (
    <div className="stack">
      <h1 className="t-section-24">{L.h5.tasksTitle}</h1>
      {current ? (
        <QuestCard quest={current} showCutLink={false} onSubmit={() => navigate(`/submit/${current.view.task.id}`)} />
      ) : (
        <section className="card" aria-label={L.h5.noTask} data-testid="h5-no-task">
          <h2 className="t-heading-18">
            <Icon of="inbox" className="h-icon" />
            {L.h5.noTask}
          </h2>
          <Empty action={enrolled ? <Button Label={L.h5.claimOne} Icon="contract" Style="Accent" onClick={() => claim()} data-testid="h5-claim" /> : null}>{enrolled ? L.h5.noTaskLead : L.h5.notEnrolled}</Empty>
        </section>
      )}
      {inHand.length > 1 ? (
        <section className="stack" data-gap="small" aria-label={L.h5.inHand}>
          <h2 className="t-heading-18">
            <Icon of="contract" className="h-icon" />
            {L.h5.inHand} <span className="count">{inHand.length}</span>
          </h2>
          {inHand.map((q) => (
            <MiniQuest key={q.view.task.id} quest={q} selected={q.view.task.id === current?.view.task.id} onSelect={() => setPicked(q.view.task.id)} />
          ))}
        </section>
      ) : null}
      {waiting.length ? (
        <section className="stack" data-gap="small" aria-label={L.h5.waiting} data-testid="h5-waiting">
          <h2 className="t-heading-18">
            <Icon of="clock" className="h-icon" />
            {L.h5.waiting} <span className="count">{waiting.length}</span>
          </h2>
          {waiting.map((q) => (
            <MiniQuest key={q.view.task.id} quest={q} selected={false} onSelect={() => undefined} />
          ))}
        </section>
      ) : null}
      <section className="card" aria-label={L.h5.openTitle} data-testid="h5-open">
        <div className="title-row">
          <h2 className="t-heading-18">
            <Icon of="layers" className="h-icon" />
            {L.h5.openTitle}
          </h2>
          <Hint>{L.h5.openLead}</Hint>
        </div>
        {open.length ? (
          <ul className="list">
            {open.map(({ group, o }) => (
              <li key={`${group}:${o.template.key}`}>
                <div className="list-main">
                  <span className="t-body-14m">{stageName(group, { templateKey: o.template.key, name: o.template.name })}</span>
                  <span className="label">
                    {f(L.h5.openN, { n: o.open })}
                    {o.mine ? (
                      <>
                        {" · "}
                        <Tag tone="sky">{L.h5.mineTag}</Tag>
                      </>
                    ) : null}
                  </span>
                </div>
                <Button Label={L.h5.claimOne} Icon="contract" Size="Small" Style={o.mine ? "Secondary" : "Ghost"} onClick={() => claim({ stageKey: o.template.key, group })} data-testid="h5-claim-stage" />
              </li>
            ))}
          </ul>
        ) : (
          <Empty>{L.h5.openNone}</Empty>
        )}
      </section>
    </div>
  );
}
