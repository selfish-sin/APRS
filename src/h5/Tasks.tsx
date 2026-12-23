/** H5「我的任务」（SPEC §19.6）：手上的任务单（QuestCard，一屏一张黑卡）· 交上去等审的 · 悬赏板（和电脑端同一块）。 */
import { useMemo, useState } from "react";
import { Icon } from "@/components/ui/icons";
import { Button } from "@/components/ui/Button";
import { Empty } from "@/components/app/bits";
import { BountyBoard, DeliveredCard } from "@/components/app/handoff";
import { MiniQuest, QuestCard } from "@/components/app/quest";
import { enrollmentsOf, questFor, taskViewById } from "@/domain/queries";
import { useI18n } from "@/i18n/I18n";
import { navigate } from "@/lib/router";
import { useGuild } from "@/lib/store";

export function TasksPage() {
  const { world, me, dispatch, notify } = useGuild();
  const { L, f, say } = useI18n();
  const quests = useMemo(() => questFor(world, me.id), [world, me.id]);
  const inHand = quests.filter((q) => q.view.task.status === "claimed" || q.view.task.status === "returned");
  const waiting = quests.filter((q) => q.view.task.status === "submitted");
  const [picked, setPicked] = useState<string | null>(null);
  const current = inHand.find((q) => q.view.task.id === picked) ?? inHand[0] ?? null;
  const enrolled = enrollmentsOf(world, me.id).length > 0;

  const claim = () => {
    const r = dispatch("task.claim", {});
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
      <DeliveredCard />
      <BountyBoard onTaken={setPicked} />
    </div>
  );
}
