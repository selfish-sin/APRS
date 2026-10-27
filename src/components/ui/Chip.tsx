/** 小标签：Neutral（默认）· Selected（选中，黑底）· 五个色调 Sky · Mint · Peach · Lilac · Stone（浅底 + 深字）。 */
import type { ButtonHTMLAttributes } from "react";

export type ChipTone = "Neutral" | "Selected" | "Sky" | "Mint" | "Peach" | "Lilac" | "Stone";

export type ChipProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "style"> & {
  Label: string;
  Dot?: boolean;
  Tone?: ChipTone;
};

export function Chip({ Label, Dot = false, Tone = "Neutral", type = "button", ...props }: ChipProps) {
  const pressed = Tone === "Selected" || props["aria-pressed"] === true || props["aria-pressed"] === "true";
  return (
    <button type={type} className="ui-chip" data-tone={Tone} aria-pressed={pressed} {...props}>
      {Dot ? <span className="ui-chip-dot" aria-hidden /> : null}
      {Label}
    </button>
  );
}
