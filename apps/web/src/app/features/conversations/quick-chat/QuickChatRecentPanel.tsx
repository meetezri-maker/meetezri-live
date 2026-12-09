import { useEffect, useRef, type ReactNode } from "react";
import { ArrowRight, MessageSquareMore, Plus, RotateCw, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { CompanionAvatar } from "../components/CompanionAvatar";
import { StageShell } from "../components/ConversationStage";
import { conversationsPreviewBadge, conversationsPrimaryPill, conversationsRowActive } from "../components/conversationsUi";
import { resolveConversationCompanion } from "../conversationCompanions";
import { formatConversationListDate } from "../conversationList";
import type { ConversationCompanion, ConversationSummary } from "../types";

/** How many recent conversations the launcher lists. */
export const QUICK_CHAT_RECENT_LIMIT = 5;

export type RecentListStatus = "loading" | "error" | "ready";

const headerClass =
  "relative z-10 flex items-center gap-2.5 border-b border-white/10 px-3 py-2 sm:px-4 [html[data-ezri-theme=light]_&]:border-violet-100";
const headingClass = "truncate text-base font-semibold text-white [html[data-ezri-theme=light]_&]:text-[color:var(--solace-text)]";
const subheadingClass = "truncate text-xs text-violet-100/80 [html[data-ezri-theme=light]_&]:text-[color:var(--solace-muted)]";
const iconButton =
  "rounded-full p-1.5 text-white/80 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-fuchsia-300/70 [html[data-ezri-theme=light]_&]:text-[color:var(--solace-muted)] [html[data-ezri-theme=light]_&]:hover:bg-violet-50";
const secondaryPill =
  "inline-flex items-center justify-center gap-2 rounded-full border border-white/30 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-fuchsia-300/70 [html[data-ezri-theme=light]_&]:border-violet-200 [html[data-ezri-theme=light]_&]:text-violet-800 [html[data-ezri-theme=light]_&]:hover:bg-violet-50";
const mutedText = "text-sm text-violet-100/85 [html[data-ezri-theme=light]_&]:text-[color:var(--solace-muted)]";

interface QuickChatRecentPanelProps {
  status: RecentListStatus;
  /** Most recently active first; the panel shows the first `QUICK_CHAT_RECENT_LIMIT`. */
  conversations: readonly ConversationSummary[];
  /** The current quick-chat thread, marked in the list. */
  currentId: string | null;
  preview: boolean;
  onNew: () => void;
  onSelect: (conversation: ConversationSummary) => void;
  onViewAll: () => void;
  onRetry: () => void;
  onClose: () => void;
  className?: string;
}

/**
 * Recent-chats launcher shown inside `QuickChatWindow`: New Conversation, the five most recent
 * conversations (title, companion, date — no message excerpts on this floating overlay), and a link
 * to the full Conversations page. Loading and failure are explicit, never shown as "no history".
 */
export function QuickChatRecentPanel({
  status,
  conversations,
  currentId,
  preview,
  onNew,
  onSelect,
  onViewAll,
  onRetry,
  onClose,
  className,
}: QuickChatRecentPanelProps) {
  const recent = conversations.slice(0, QUICK_CHAT_RECENT_LIMIT);
  const newButtonRef = useRef<HTMLButtonElement>(null);

  // Opening the launcher puts focus on its primary action (keyboard and screen-reader users).
  useEffect(() => {
    newButtonRef.current?.focus({ preventScroll: true });
  }, []);

  return (
    <StageShell label="Quick chat" className={className}>
      <header className={headerClass}>
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-violet-500/80 to-fuchsia-500/60 text-white ring-2 ring-fuchsia-200/50">
          <MessageSquareMore className="h-[18px] w-[18px]" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className={headingClass}>Quick chat</h2>
          <p className={subheadingClass}>Pick up where you left off</p>
        </div>
        {preview ? (
          <span className={conversationsPreviewBadge} title="Simulated preview. Replies are not from Solace’s AI and nothing is saved.">
            Preview
          </span>
        ) : null}
        <button type="button" onClick={onClose} aria-label="Close quick chat" title="Close" className={cn(iconButton, "-mr-1")}>
          <X className="h-4 w-4" aria-hidden />
        </button>
      </header>

      <div className="relative z-10 flex min-h-0 flex-col gap-3 px-3 pb-[calc(max(env(safe-area-inset-bottom,0px),0.75rem))] pt-3 sm:px-4">
        <button ref={newButtonRef} type="button" onClick={onNew} className={cn(conversationsPrimaryPill, "w-full")}>
          <Plus className="h-4 w-4" aria-hidden />
          New Conversation
        </button>

        <h3
          id="quick-chat-recent-heading"
          className="px-1 text-[11px] font-semibold uppercase tracking-[0.12em] text-violet-100/75 [html[data-ezri-theme=light]_&]:text-[color:var(--solace-muted)]"
        >
          Recent conversations
        </h3>

        <div className="min-h-0 overflow-y-auto overscroll-contain">
          {status === "loading" ? (
            <div role="status" aria-live="polite" className="flex flex-col gap-1.5" data-testid="quick-chat-recent-loading">
              <span className="sr-only">Loading your conversations…</span>
              {[0, 1, 2].map((row) => (
                <span key={row} className="flex items-center gap-3 rounded-2xl px-2.5 py-2" aria-hidden>
                  <span className="h-10 w-10 shrink-0 rounded-full bg-white/15 motion-safe:animate-pulse [html[data-ezri-theme=light]_&]:bg-violet-100" />
                  <span className="flex flex-1 flex-col gap-1.5">
                    <span className="h-3 w-3/4 rounded-full bg-white/15 motion-safe:animate-pulse [html[data-ezri-theme=light]_&]:bg-violet-100" />
                    <span className="h-2.5 w-1/2 rounded-full bg-white/10 motion-safe:animate-pulse [html[data-ezri-theme=light]_&]:bg-violet-50" />
                  </span>
                </span>
              ))}
            </div>
          ) : status === "error" ? (
            <div role="alert" className="flex flex-col items-center gap-3 px-2 py-4 text-center">
              <p className={mutedText}>We couldn’t load your conversations.</p>
              <button type="button" onClick={onRetry} className={secondaryPill}>
                <RotateCw className="h-4 w-4" aria-hidden />
                Retry
              </button>
            </div>
          ) : recent.length === 0 ? (
            <p role="status" className={cn(mutedText, "px-2 py-4 text-center")}>
              No conversations yet.
            </p>
          ) : (
            <ul aria-labelledby="quick-chat-recent-heading" className="flex flex-col gap-1">
              {recent.map((conversation) => (
                <RecentRow
                  key={conversation.id}
                  conversation={conversation}
                  companion={resolveConversationCompanion(conversation.companionKey)}
                  current={conversation.id === currentId}
                  onSelect={onSelect}
                />
              ))}
            </ul>
          )}
        </div>

        <button
          type="button"
          onClick={onViewAll}
          className="inline-flex items-center justify-center gap-1.5 self-center rounded-full px-3 py-1.5 text-sm font-semibold text-violet-100 transition-colors hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-fuchsia-300/70 [html[data-ezri-theme=light]_&]:text-violet-800 [html[data-ezri-theme=light]_&]:hover:bg-violet-50"
        >
          View All Conversations
          <ArrowRight className="h-4 w-4" aria-hidden />
        </button>
      </div>
    </StageShell>
  );
}

function RecentRow({
  conversation,
  companion,
  current,
  onSelect,
}: {
  conversation: ConversationSummary;
  companion: ConversationCompanion;
  current: boolean;
  onSelect: (conversation: ConversationSummary) => void;
}) {
  const date = formatConversationListDate(conversation.lastMessageAt);
  return (
    <li>
      <button
        type="button"
        onClick={() => onSelect(conversation)}
        aria-label={`${conversation.title}, with ${companion.displayName}${date ? `, ${date}` : ""}${current ? ", current quick chat" : ""}`}
        className={cn(
          "flex w-full items-center gap-3 rounded-2xl border border-transparent px-2.5 py-2 text-left transition-colors",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-fuchsia-300/70",
          current ? conversationsRowActive : "hover:bg-[color-mix(in_srgb,var(--solace-text)_6%,transparent)]"
        )}
      >
        <CompanionAvatar companion={companion} sizeClassName="h-10 w-10" />
        <span className="min-w-0 flex-1" aria-hidden>
          <span className="flex items-baseline justify-between gap-2">
            <span className="truncate text-sm font-semibold text-[color:var(--solace-text)]">{conversation.title}</span>
            <span className="shrink-0 text-[11px] text-[color:var(--solace-muted)]">{date}</span>
          </span>
          <span className="mt-0.5 block truncate text-xs text-[color:var(--solace-muted)]">
            {companion.displayName}
            {current ? " · Current chat" : ""}
          </span>
        </span>
      </button>
    </li>
  );
}

export type ThreadLoadStatus = "loading" | "error" | "missing";

/**
 * A conversation chosen from the launcher while its saved history loads, or when it can't be shown.
 * Never shows the welcome prompts in place of history.
 */
export function QuickChatThreadState({
  companion,
  title,
  status,
  headerActions,
  headerLeading,
  onRetry,
  onBackToRecent,
  onStartNew,
  className,
}: {
  companion: ConversationCompanion | null;
  title: string | null;
  status: ThreadLoadStatus;
  headerActions: ReactNode;
  /** Rendered before the avatar ("Back to chats"). */
  headerLeading?: ReactNode;
  onRetry: () => void;
  onBackToRecent: () => void;
  onStartNew: () => void;
  className?: string;
}) {
  const label =
    status === "loading" ? "Loading conversation" : status === "error" ? "Conversation failed to load" : "Conversation not found";
  return (
    <StageShell label={label} className={className}>
      <header className={headerClass}>
        {headerLeading}
        {companion ? <CompanionAvatar companion={companion} sizeClassName="h-9 w-9" className="ring-2 ring-fuchsia-200/50" /> : null}
        <div className="min-w-0 flex-1">
          <h2 className={headingClass}>{companion?.displayName ?? "Quick chat"}</h2>
          {title ? <p className={subheadingClass}>{title}</p> : null}
        </div>
        {headerActions}
      </header>
      <div className="relative z-10 flex flex-1 flex-col items-center justify-center gap-3 px-6 py-10 text-center">
        {status === "loading" ? (
          <div role="status" aria-live="polite" className="flex flex-col items-center gap-3">
            <span className="flex gap-1.5" aria-hidden>
              {[0, 150, 300].map((delay) => (
                <span
                  key={delay}
                  className="h-2 w-2 rounded-full bg-violet-200 motion-safe:animate-pulse [html[data-ezri-theme=light]_&]:bg-violet-400"
                  style={{ animationDelay: `${delay}ms` }}
                />
              ))}
            </span>
            <p className={mutedText}>Loading your conversation…</p>
          </div>
        ) : status === "error" ? (
          <div role="alert" className="flex flex-col items-center gap-3">
            <p className={mutedText}>We couldn’t load this conversation.</p>
            <div className="flex flex-wrap justify-center gap-2">
              <button type="button" onClick={onRetry} className={secondaryPill}>
                <RotateCw className="h-4 w-4" aria-hidden />
                Retry
              </button>
              <button type="button" onClick={onBackToRecent} className={secondaryPill}>
                Back to recent chats
              </button>
            </div>
          </div>
        ) : (
          <div role="alert" className="flex flex-col items-center gap-3">
            <p className="text-base font-semibold text-white [html[data-ezri-theme=light]_&]:text-[color:var(--solace-text)]">
              This conversation isn’t available
            </p>
            <p className={mutedText}>It may have been deleted.</p>
            <div className="flex flex-wrap justify-center gap-2">
              <button type="button" onClick={onStartNew} className={cn(conversationsPrimaryPill, "px-5")}>
                <Plus className="h-4 w-4" aria-hidden />
                New Conversation
              </button>
              <button type="button" onClick={onBackToRecent} className={secondaryPill}>
                Back to recent chats
              </button>
            </div>
          </div>
        )}
      </div>
    </StageShell>
  );
}
