/** H5「收到的意见」（SPEC §19.6）：退回的意见、图上的钉、问我的问题、要补的，按「等我处理」分组；每一条能直接处理（回复、标改好了、去交一版）。 */
import { InboxCard } from "@/components/app/inbox";
import { Hint } from "@/components/ui/Hint";
import { useI18n } from "@/i18n/I18n";
import { navigate } from "@/lib/router";

export function NotesPage() {
  const { L } = useI18n();
  return (
    <div className="stack">
      <div className="stack" data-gap="small">
        <div className="title-row">
          <h1 className="t-section-24">{L.h5.notesTitle}</h1>
          <Hint>{L.h5.notesLead}</Hint>
        </div>
      </div>
      <InboxCard onGoFix={(taskId) => navigate(`/submit/${taskId}`)} />
    </div>
  );
}
