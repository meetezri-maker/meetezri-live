import { Eye, EyeOff } from "lucide-react";

import { cn } from "./utils";

/**
 * UI-144: keyboard-reachable show/hide control for a password field.
 *
 * The shared `<Input type="password">` toggle is `tabIndex={-1}` and 16x16, so keyboard users
 * cannot reach it. Pages opt out with `showPasswordToggle={false}`, wrap the field in `relative`,
 * reserve `pr-10` and render this instead (the same pattern as Invite, UI-142).
 *
 * - `type="button"`: never submits the form.
 * - Accessible name follows the state; `aria-controls` names the field.
 * - 40px wide and the field's full height, filling the reserved right padding.
 * - Inset outline on `:focus-visible` only; the caller passes colours for its surface.
 */
export function PasswordVisibilityToggle({
  visible,
  onToggle,
  controls,
  disabled,
  className,
}: {
  visible: boolean;
  onToggle: () => void;
  controls: string;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      disabled={disabled}
      aria-controls={controls}
      aria-label={visible ? "Hide password" : "Show password"}
      className={cn(
        "absolute inset-y-0 right-0 flex w-10 cursor-pointer items-center justify-center rounded-r-md transition-colors",
        "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid",
        "disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
    >
      {visible ? <EyeOff className="h-4 w-4" aria-hidden /> : <Eye className="h-4 w-4" aria-hidden />}
    </button>
  );
}
