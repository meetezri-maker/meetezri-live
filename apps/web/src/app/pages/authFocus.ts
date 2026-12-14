/**
 * UI-143 (Batch 20D): keyboard focus outline for controls on the auth pages (Login, Signup, Verify Email, Invite).
 *
 * These controls had no focus style of their own, so they fell back to Chrome's `auto` ring in the
 * `outline-ring/50` token (theme.css base layer). Under saved Dark that token is a 22%-alpha violet, which
 * measured 1.0-1.5:1 against the dark card. The auth scene stays dark in both appearances (auth-scene.css),
 * so one fixed light colour fits both. The outline is drawn only for keyboard focus (`:focus-visible`), so
 * pointer hover and press styles are unchanged.
 */
export const AUTH_FOCUS =
  "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-[#f7f3ff]";
