/** 动态、时间线里每一条前面的图标：看是哪一种命令。只帮着扫一眼，意思都写在后面的字里。 */
import type { IconName } from "@/components/ui/icons";

const EXACT: Record<string, IconName> = {
  "task.claim": "contract",
  "task.submit": "upload",
  "task.review": "eye",
  "task.release": "return",
  "task.reclaim": "return",
  "task.expire": "clock",
  "task.extend": "calendar",
  "task.log_work": "clock",
  "task.check_work": "clock",
  "task.assign": "person",
  "task.publish": "send",
  "task.reopen": "swap",
  "task.confirm": "check",
  "task.veto": "return",
  "task.withdraw": "return",
  "task.receive": "download",
  "stage.set_price": "tag",
};

const PREFIX: [string, IconName][] = [
  ["task.", "contract"],
  ["thread.", "chat"],
  ["ruling.", "check"],
  ["pin.", "pin"],
  ["file.", "artwork"],
  ["page.", "page"],
  ["block.", "page"],
  ["member.", "person"],
  ["account.", "key"],
  ["enroll.", "flag"],
  ["payable.", "tag"],
  ["stage.", "workflow"],
  ["cut.", "film"],
  ["hub.", "send"],
  ["role.", "people"],
  ["staff.", "people"],
  ["rules.", "sliders"],
  ["template.", "sliders"],
  ["audit.", "checklist"],
  ["check.", "checklist"],
  ["special.", "alert"],
  ["link.", "link"],
  ["project.start", "flag"],
  ["project.", "pen"],
];

export function commandIcon(command: string): IconName {
  return EXACT[command] ?? PREFIX.find(([p]) => command.startsWith(p))?.[1] ?? "pulse";
}
