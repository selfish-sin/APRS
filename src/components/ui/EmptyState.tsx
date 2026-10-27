/** 空状态。 */
import { Button } from "./Button";

export type EmptySize = "标准" | "紧凑";

export type EmptyStateProps = {
  Size?: EmptySize;
  Message: string;
  Action?: string;
  onAction?: () => void;
};

export function EmptyState({ Size = "标准", Message, Action, onAction }: EmptyStateProps) {
  return (
    <div className="ui-empty" data-size={Size}>
      <p>{Message}</p>
      {Action ? <Button Label={Action} Style="Secondary" Size="Small" onClick={onAction} /> : null}
    </div>
  );
}
