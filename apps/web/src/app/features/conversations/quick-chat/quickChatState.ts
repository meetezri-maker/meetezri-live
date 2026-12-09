/**
 * Floating quick-chat state machine. In memory only (no storage): it lives in the member shell
 * (`AppLayout`), which stays mounted across `/app/*` navigation, so the thread survives page changes
 * and resets on refresh — the same lifetime as the in-memory conversation service.
 *
 *                  ┌──────── picking (recent chats) ──select──────────────────────┐
 *                  │ new          │cancel                                          ▼
 *   idle ──open──▶ selecting ──confirm──▶ preparing ──created──────────────────▶ open
 *    ▲                 │cancel                │failed              │minimize / suspend / expand
 *    │                 ▼                      ▼                    ▼
 *    └────close──── (idle | minimized) ◀──────────────────── minimized ──resume──▶ open
 *
 * The launcher opens `picking` when the member has saved conversations (or while the list is still
 * loading / failed), and goes straight to `selecting` when the list has loaded empty.
 */
export type QuickChatMode = "idle" | "picking" | "selecting" | "preparing" | "open" | "minimized";

export interface QuickChatState {
  mode: QuickChatMode;
  /** The quick-chat thread (resumable while minimized). */
  conversationId: string | null;
}

export type QuickChatAction =
  /** Recent-chats launcher. */
  | { type: "OPEN_LAUNCHER" }
  | { type: "OPEN_SELECTOR" }
  | { type: "CANCEL_SELECTOR" }
  | { type: "START_PREPARING" }
  | { type: "CREATED"; conversationId: string }
  | { type: "CREATE_FAILED" }
  /** An existing conversation chosen from the launcher becomes the quick-chat thread. */
  | { type: "SELECT_CONVERSATION"; conversationId: string }
  | { type: "MINIMIZE" }
  | { type: "RESUME" }
  | { type: "EXPANDED" }
  | { type: "CLOSE" }
  /** Quick chat is not allowed here (route or safety state): tuck everything away, keep the thread. */
  | { type: "SUSPEND" }
  /** The thread no longer exists (e.g. deleted, service reset). */
  | { type: "FORGET" };

export const INITIAL_QUICK_CHAT_STATE: QuickChatState = { mode: "idle", conversationId: null };

const restingMode = (state: QuickChatState): QuickChatMode => (state.conversationId ? "minimized" : "idle");

export function quickChatReducer(state: QuickChatState, action: QuickChatAction): QuickChatState {
  switch (action.type) {
    case "OPEN_LAUNCHER":
      return { ...state, mode: "picking" };
    case "OPEN_SELECTOR":
      return { ...state, mode: "selecting" };
    case "CANCEL_SELECTOR":
      return state.mode === "selecting" ? { ...state, mode: restingMode(state) } : state;
    case "START_PREPARING":
      return { ...state, mode: "preparing" };
    case "CREATED":
      // A new conversation replaces the previous quick-chat thread; the old one stays in Conversations.
      return { mode: "open", conversationId: action.conversationId };
    case "SELECT_CONVERSATION":
      // Same replacement rule as CREATED: the previous thread stays in Conversations.
      return { mode: "open", conversationId: action.conversationId };
    case "CREATE_FAILED":
      return { ...state, mode: restingMode(state) };
    case "MINIMIZE":
    case "EXPANDED":
      return { ...state, mode: restingMode(state) };
    case "RESUME":
      return state.conversationId ? { ...state, mode: "open" } : state;
    case "CLOSE":
      return INITIAL_QUICK_CHAT_STATE;
    case "SUSPEND":
      return state.mode === "open" || state.mode === "selecting" || state.mode === "picking"
        ? { ...state, mode: restingMode(state) }
        : state;
    case "FORGET":
      // The launcher and the companion selector don't depend on the old thread: keep them open.
      return state.mode === "picking" || state.mode === "selecting"
        ? { mode: state.mode, conversationId: null }
        : INITIAL_QUICK_CHAT_STATE;
    default:
      return state;
  }
}
