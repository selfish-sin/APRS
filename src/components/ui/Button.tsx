/** 按钮。 */
import type { ButtonHTMLAttributes } from "react";
import { Icon as Glyph, type IconName } from "./icons";

export type ButtonStyle = "Primary" | "Secondary" | "Ghost" | "Accent";
export type ButtonSize = "Medium" | "Small";
export type ButtonState = "Default" | "Hover" | "Disabled";

export type ButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "style"> & {
  Label: string;
  /** 字前面的小图标：帮着认动作，字还在。 */
  Icon?: IconName;
  Style?: ButtonStyle;
  Size?: ButtonSize;
  /** 标本用。Default 时悬停和按下跟指针走。 */
  State?: ButtonState;
};

export function Button({
  Label,
  Icon,
  Style = "Primary",
  Size = "Medium",
  State = "Default",
  disabled,
  type = "button",
  ...props
}: ButtonProps) {
  const off = disabled || State === "Disabled";
  return (
    <button
      type={type}
      className="ui-button"
      data-style={Style}
      data-size={Size}
      data-state={State}
      disabled={off}
      {...props}
    >
      {Icon ? <Glyph of={Icon} /> : null}
      {Label}
    </button>
  );
}
