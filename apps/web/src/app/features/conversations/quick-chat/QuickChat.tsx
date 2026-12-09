import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { useSafety } from "@/app/contexts/SafetyContext";
import { ChatPanel } from "../components/ChatPanel";
import { CompanionSelectorDialog } from "../components/CompanionSelectorDialog";
import { PreparingChatState } from "../components/ConversationStage";
import { resolveConversationCompanion } from "../conversationCompanions";
import { ConversationServiceError } from "../conversationService";
import { CONVERSATIONS_ROUTE_PATH } from "../conversationsFlag";
import { useConversationService, useConversationsSnapshot } from "../ConversationsServiceContext";
import { DESKTOP_QUERY, useMediaQuery } from "../hooks/useMediaQuery";
import type { ConversationCompanionKey, ConversationSummary } from "../types";
import { useStartConversation } from "../useStartConversation";
import { QuickChatLauncher } from "./QuickChatLauncher";
import { QuickChatRecentPanel, QuickChatThreadState, type RecentListStatus, type ThreadLoadStatus } from "./QuickChatRecentPanel";
import { INITIAL_QUICK_CHAT_STATE, quickChatReducer } from "./quickChatState";
import { isQuickChatAllowed } from "./quickChatVisibility";
import { QuickChatActions, QuickChatBackButton, QuickChatWindow } from "./QuickChatWindow";

const EMPTY_MESSAGES: never[] = [];
const EMPTY_IDS: ReadonlySet<string> = new Set();

/** Saved history for the thread chosen from the launcher. Threads created here start "ready". */
interface ThreadLoad {
  id: string;
  status: ThreadLoadStatus | "ready";
}

/**
 * Floating quick chat — mounted by `AppLayout` only while `VITE_CONVERSATIONS_ENABLED` is on.
 *
 * Uses the signed-in member's conversation service (shared with the Conversations page), so a
 * quick-chat thread is the same thread everywhere: minimize/resume restores it, Expand opens it at
 * `/app/conversations/:id`, and Close only dismisses the window (the conversation stays listed).
 *
 * The chat-bubble launcher opens the recent-chats panel (New Conversation, the five most recent
 * conversations, View All). With no saved conversations it goes straight to the companion
 * selector — but only once the list has actually loaded; loading and failure are shown as such.
 */
export function QuickChat({ compactNav = false }: { compactNav?: boolean }) {
  const location = useLocation();
  const navigate = useNavigate();
  const { currentState } = useSafety();
  const service = useConversationService();
  const snapshot = useConversationsSnapshot();
  const isDesktop = useMediaQuery(DESKTOP_QUERY);
  const { start, preparing } = useStartConversation();
  const [state, dispatch] = useReducer(quickChatReducer, INITIAL_QUICK_CHAT_STATE);
  const launcherRef = useRef<HTMLButtonElement>(null);
  const [threadLoad, setThreadLoad] = useState<ThreadLoad | null>(null);
  /** Chosen from the launcher but gone on the server (e.g. deleted in another tab). */
  const [missingIds, setMissingIds] = useState<ReadonlySet<string>>(EMPTY_IDS);
  /** Bumped on every thread load and on account change: only the latest load may update the UI. */
  const loadSeq = useRef(0);

  const allowed = isQuickChatAllowed(location.pathname, currentState, true);
  const preview = service.kind === "mock";
  // The preview service has no load step (undefined = ready); the API service loads on first use.
  const listStatus = snapshot.listStatus ?? "ready";
  const recentStatus: RecentListStatus = listStatus === "ready" ? "ready" : listStatus === "error" ? "error" : "loading";
  const recent = useMemo(
    () => (missingIds.size ? snapshot.conversations.filter((c) => !missingIds.has(c.id)) : snapshot.conversations),
    [snapshot.conversations, missingIds]
  );
  const conversation = state.conversationId
    ? snapshot.conversations.find((c) => c.id === state.conversationId) ?? null
    : null;
  const companion = conversation ? resolveConversationCompanion(conversation.companionKey) : null;
  const threadStatus: ThreadLoad["status"] =
    threadLoad && threadLoad.id === state.conversationId ? threadLoad.status : "ready";

  // ACCOUNT ISOLATION: a different member (or sign-out) means a different service. Drop everything
  // the launcher knew — window, thread, pending loads — so nothing from the previous account shows.
  const serviceRef = useRef(service);
  useEffect(() => {
    if (serviceRef.current === service) return;
    serviceRef.current = service;
    loadSeq.current += 1;
    setThreadLoad(null);
    setMissingIds(EMPTY_IDS);
    dispatch({ type: "CLOSE" });
  }, [service]);

  // Route or safety state no longer allows quick chat (voice session, safety screen, escalation…):
  // tuck the window away but keep the thread, so it can be resumed once allowed again.
  useEffect(() => {
    if (!allowed) dispatch({ type: "SUSPEND" });
  }, [allowed, state.mode]);

  useEffect(() => {
    if (state.conversationId && !conversation && state.mode !== "preparing") dispatch({ type: "FORGET" });
  }, [state.conversationId, conversation, state.mode]);

  // Opened while the list was still loading: once it has loaded empty, this member has no history,
  // so continue straight to the companion selector (as a click would have with the list ready).
  useEffect(() => {
    if (state.mode === "picking" && listStatus === "ready" && recent.length === 0) dispatch({ type: "OPEN_SELECTOR" });
  }, [state.mode, listStatus, recent.length]);

  // Return focus to the launcher when the desktop panel hides (the mobile sheet does it on close).
  const previousMode = useRef(state.mode);
  useEffect(() => {
    const wasShowing = previousMode.current === "open" || previousMode.current === "picking";
    previousMode.current = state.mode;
    const showing = state.mode === "open" || state.mode === "picking" || state.mode === "preparing";
    if (wasShowing && !showing && state.mode !== "selecting" && isDesktop) launcherRef.current?.focus();
  }, [state.mode, isDesktop]);

  if (!allowed) return null;

  const loadThread = (id: string) => {
    const seq = (loadSeq.current += 1);
    const owner = service;
    setThreadLoad({ id, status: "loading" });
    owner
      .listMessages(id)
      .then(() => {
        if (seq !== loadSeq.current || owner.disposed) return;
        setThreadLoad({ id, status: "ready" });
      })
      .catch((error: unknown) => {
        // A newer load, or a disposed (previous-account) service: never touch the current UI.
        if (seq !== loadSeq.current || owner.disposed) return;
        const missing = error instanceof ConversationServiceError && error.code === "NOT_FOUND";
        if (missing) setMissingIds((ids) => new Set([...ids, id]));
        setThreadLoad({ id, status: missing ? "missing" : "error" });
      });
  };

  // The chat-bubble button and "Back to chats" both land here. The current thread stays the
  // quick-chat thread (nothing is created, cancelled or forgotten); a streaming reply carries on in
  // its own conversation.
  const openLauncher = () => {
    if (listStatus === "ready" && recent.length === 0) {
      dispatch({ type: "OPEN_SELECTOR" });
      return;
    }
    dispatch({ type: "OPEN_LAUNCHER" });
    // First use (API), or a retry after a failure. Shared with the Conversations page (deduplicated).
    if (listStatus !== "ready") service.listConversations().catch(() => undefined);
  };

  const retryList = () => {
    service.listConversations().catch(() => undefined);
  };

  const selectConversation = (selected: ConversationSummary) => {
    dispatch({ type: "SELECT_CONVERSATION", conversationId: selected.id });
    loadThread(selected.id);
  };

  const confirm = async (companionKey: ConversationCompanionKey) => {
    dispatch({ type: "START_PREPARING" });
    const created = await start(companionKey);
    if (created) {
      loadSeq.current += 1; // a slower launcher load can no longer replace this thread's state
      setThreadLoad({ id: created.id, status: "ready" });
      dispatch({ type: "CREATED", conversationId: created.id });
    } else {
      dispatch({ type: "CREATE_FAILED" });
      toast.error(
        service.kind === "mock"
          ? "The preview couldn’t start a conversation. Please try again."
          : "We couldn’t start a conversation. Please try again."
      );
    }
  };

  const minimize = () => dispatch({ type: "MINIMIZE" });
  const close = () => dispatch({ type: "CLOSE" });
  const expand = () => {
    if (!state.conversationId) return;
    dispatch({ type: "EXPANDED" });
    navigate(`${CONVERSATIONS_ROUTE_PATH}/${encodeURIComponent(state.conversationId)}`);
  };
  const viewAll = () => {
    dispatch({ type: "MINIMIZE" });
    navigate(CONVERSATIONS_ROUTE_PATH);
  };

  const picking = state.mode === "picking";
  const windowVisible = state.mode === "open" || state.mode === "preparing" || picking;
  const panelClass =
    "min-h-0 flex-1 shadow-[0_0_60px_-16px_rgba(168,85,247,0.6),0_30px_80px_-30px_rgba(0,0,0,0.8)] max-lg:rounded-b-none max-lg:border-b-0";
  const launcherPanelClass =
    "min-h-0 shadow-[0_0_60px_-16px_rgba(168,85,247,0.6),0_30px_80px_-30px_rgba(0,0,0,0.8)] max-lg:rounded-b-none max-lg:border-b-0";
  const threadActions = <QuickChatActions onMinimize={minimize} onExpand={expand} onClose={close} />;
  const backToChats = <QuickChatBackButton onBack={openLauncher} />;

  return (
    <>
      {!windowVisible ? (
        <QuickChatLauncher
          ref={launcherRef}
          compactNav={compactNav}
          expanded={state.mode === "selecting"}
          onOpen={openLauncher}
          resume={
            state.mode !== "selecting" && conversation && companion && threadStatus !== "missing"
              ? {
                  companion,
                  typing: snapshot.typingIds.includes(conversation.id),
                  onResume: () => dispatch({ type: "RESUME" }),
                  onClose: close,
                }
              : undefined
          }
        />
      ) : null}

      <CompanionSelectorDialog
        open={state.mode === "selecting"}
        onOpenChange={(open) => {
          if (!open) dispatch({ type: "CANCEL_SELECTOR" });
        }}
        onConfirm={confirm}
      />

      {windowVisible ? (
        <QuickChatWindow
          isDesktop={isDesktop}
          fit={picking}
          label={
            picking ? "Quick chat" : companion ? `Quick chat with ${companion.displayName}` : "Preparing your chat"
          }
          onMinimize={minimize}
          onRestoreFocus={() => launcherRef.current?.focus()}
        >
          {picking ? (
            <QuickChatRecentPanel
              status={recentStatus}
              conversations={recent}
              currentId={state.conversationId}
              preview={preview}
              onNew={() => dispatch({ type: "OPEN_SELECTOR" })}
              onSelect={selectConversation}
              onViewAll={viewAll}
              onRetry={retryList}
              onClose={minimize}
              className={launcherPanelClass}
            />
          ) : state.mode === "preparing" && preparing ? (
            <PreparingChatState companion={preparing} className={panelClass} />
          ) : conversation && companion ? (
            threadStatus === "ready" ? (
              <ChatPanel
                key={conversation.id}
                variant="compact"
                autoFocusComposer
                conversation={conversation}
                companion={companion}
                messages={snapshot.messagesById[conversation.id] ?? EMPTY_MESSAGES}
                typing={snapshot.typingIds.includes(conversation.id)}
                headerActions={threadActions}
                headerLeading={backToChats}
                className={panelClass}
              />
            ) : (
              <QuickChatThreadState
                companion={companion}
                title={conversation.title}
                status={threadStatus}
                headerActions={threadActions}
                headerLeading={backToChats}
                onRetry={() => loadThread(conversation.id)}
                onBackToRecent={openLauncher}
                onStartNew={() => dispatch({ type: "OPEN_SELECTOR" })}
                className={panelClass}
              />
            )
          ) : null}
        </QuickChatWindow>
      ) : null}
    </>
  );
}

export default QuickChat;
