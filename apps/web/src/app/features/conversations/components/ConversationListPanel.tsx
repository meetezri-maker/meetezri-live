import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { Loader2, MessageSquareMore, Plus, Search } from "lucide-react";
import { cn } from "@/lib/utils";
import { CONVERSATIONS_ROUTE_PATH } from "../conversationsFlag";
import { formatConversationListDate, splitOnMatches } from "../conversationList";
import type { ConversationSearchHit } from "../conversationService";
import { resolveConversationCompanion } from "../conversationCompanions";
import type { ConversationSummary } from "../types";
import { CompanionAvatar } from "./CompanionAvatar";
import { ConversationRowMenu } from "./ConversationActions";
import { CONVERSATION_LIST_PANEL_ID } from "./ConversationStage";
import {
  conversationsField,
  conversationsPanel,
  conversationsPreviewBadge,
  conversationsPrimaryPill,
  conversationsRowActive,
} from "./conversationsUi";

/** What the sidebar needs from `useConversationSearch`. */
export interface ConversationListSearch {
  active: boolean;
  query: string;
  status: "idle" | "loading" | "ready" | "error";
  items: ConversationSearchHit[];
  hasMore: boolean;
  loadingMore: boolean;
  error: string | null;
  loadMore: () => void;
}

interface ConversationListPanelProps {
  conversations: ConversationSummary[];
  /** Total saved conversations — distinguishes "no conversations" from "no matches". */
  totalCount: number;
  /** Search across titles and messages. While active, results replace the list. */
  search?: ConversationListSearch;
  /** Data comes from the simulated preview service. */
  preview: boolean;
  query: string;
  onQueryChange: (value: string) => void;
  selectedId: string | null;
  onStartNew: () => void;
  /** Row menu actions (three-dot). Omitted = no menu. */
  onRename?: (conversation: ConversationSummary) => void;
  onDelete?: (conversation: ConversationSummary) => void;
  className?: string;
}

/** Conversation history column: header, Start New Conversation, title search, list. */
export function ConversationListPanel({
  conversations,
  totalCount,
  preview,
  search,
  query,
  onQueryChange,
  selectedId,
  onStartNew,
  onRename,
  onDelete,
  className,
}: ConversationListPanelProps) {
  const rowProps = { selectedId, onRename, onDelete };
  const searching = Boolean(search?.active);
  return (
    <section
      id={CONVERSATION_LIST_PANEL_ID}
      aria-labelledby="conversations-heading"
      className={cn(conversationsPanel, "flex min-h-0 flex-col p-4 sm:p-5", className)}
    >
      <header className="flex items-start gap-3">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border border-violet-300/25 bg-violet-500/15 text-violet-200 shadow-[0_0_20px_-6px_rgba(168,85,247,0.6)] [html[data-ezri-theme=light]_&]:bg-violet-100 [html[data-ezri-theme=light]_&]:text-violet-600">
          <MessageSquareMore className="h-5 w-5" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1
              id="conversations-heading"
              className="text-xl font-semibold tracking-tight text-[color:var(--solace-text)]"
            >
              Conversations
            </h1>
            {preview ? (
              <span
                className={conversationsPreviewBadge}
                title="Simulated preview. Conversations aren’t loaded from or saved to your account."
              >
                Preview
              </span>
            ) : null}
          </div>
          <p className="mt-0.5 text-sm text-[color:var(--solace-muted)]">Your text chats with Solace.</p>
        </div>
      </header>

      <button type="button" onClick={onStartNew} className={cn(conversationsPrimaryPill, "mt-4 w-full")}>
        <Plus className="h-4 w-4" aria-hidden />
        Start a New Conversation
      </button>

      <label className={cn(conversationsField, "mt-3")}>
        <Search className="h-4 w-4 shrink-0 text-[color:var(--solace-muted)]" aria-hidden />
        <span className="sr-only">Search conversations</span>
        <input
          type="search"
          value={query}
          maxLength={200}
          onChange={(event) => onQueryChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape" && query) {
              event.preventDefault();
              onQueryChange("");
            }
          }}
          aria-controls={CONVERSATION_RESULTS_ID}
          autoComplete="off"
          spellCheck={false}
          placeholder="Search conversations…"
          className="min-w-0 flex-1 bg-transparent text-sm text-[color:var(--solace-text)] placeholder:text-[color:var(--solace-muted)] focus:outline-none"
        />
      </label>

      <div
        id={CONVERSATION_RESULTS_ID}
        className="mt-3 min-h-0 flex-1 overflow-y-auto overscroll-contain lg:-mr-2 lg:pr-2"
        aria-busy={searching && search?.status === "loading" ? true : undefined}
      >
        {searching && search ? (
          <SearchResults search={search} rawQuery={query} {...rowProps} />
        ) : totalCount === 0 ? (
          <div className="flex flex-col items-center px-4 py-10 text-center">
            <p className="text-sm font-medium text-[color:var(--solace-text)]">No conversations yet</p>
            <p className="mt-1 text-xs text-[color:var(--solace-muted)]">
              Start a new conversation with a Solace companion.
            </p>
          </div>
        ) : conversations.length === 0 ? (
          <p className="px-2 py-8 text-center text-sm text-[color:var(--solace-muted)]" role="status">
            No conversations match “{query.trim()}”.
          </p>
        ) : (
          <ul className="flex flex-col gap-1.5" aria-label="Conversation history">
            {conversations.map((conversation) => (
              <ConversationRow
                key={conversation.id}
                conversation={conversation}
                secondary={conversation.preview}
                {...rowProps}
              />
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

const CONVERSATION_RESULTS_ID = "conversation-list-results";

interface RowActionProps {
  selectedId: string | null;
  onRename?: (conversation: ConversationSummary) => void;
  onDelete?: (conversation: ConversationSummary) => void;
}

function ConversationRow({
  conversation,
  title,
  secondary,
  selectedId,
  onRename,
  onDelete,
}: RowActionProps & { conversation: ConversationSummary; title?: ReactNode; secondary: ReactNode }) {
  const companion = resolveConversationCompanion(conversation.companionKey);
  const active = conversation.id === selectedId;
  const withMenu = Boolean(onRename && onDelete);
  return (
    <li className="group relative">
      <Link
        to={`${CONVERSATIONS_ROUTE_PATH}/${encodeURIComponent(conversation.id)}`}
        aria-current={active ? "page" : undefined}
        className={cn(
          "flex w-full items-center gap-3 rounded-2xl border border-transparent px-2.5 py-2.5 text-left transition-colors",
          withMenu && "pr-11",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-fuchsia-300/70",
          active
            ? conversationsRowActive
            : "hover:bg-[color-mix(in_srgb,var(--solace-text)_5%,transparent)]"
        )}
      >
        <CompanionAvatar companion={companion} />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline justify-between gap-2">
            <span className="truncate text-sm font-semibold text-[color:var(--solace-text)]">
              {title ?? conversation.title}
            </span>
            <span className="shrink-0 text-[11px] text-[color:var(--solace-muted)]">
              {formatConversationListDate(conversation.lastMessageAt)}
            </span>
          </span>
          <span className="mt-0.5 block truncate text-xs text-[color:var(--solace-muted)]">
            <span className="sr-only">With {companion.displayName}. </span>
            {secondary}
          </span>
        </span>
      </Link>
      {onRename && onDelete ? (
        <ConversationRowMenu conversation={conversation} active={active} onRename={onRename} onDelete={onDelete} />
      ) : null}
    </li>
  );
}

/** Matching text, emphasised without changing the row's colours in either theme. */
function Highlighted({ text, query }: { text: string; query: string }) {
  return (
    <>
      {splitOnMatches(text, query).map((part, index) =>
        part.match ? (
          <mark
            key={index}
            className="rounded-[0.2rem] bg-violet-400/25 px-0.5 font-semibold text-[color:var(--solace-text)] [html[data-ezri-theme=light]_&]:bg-violet-200"
          >
            {part.text}
          </mark>
        ) : (
          <span key={index}>{part.text}</span>
        )
      )}
    </>
  );
}

/** Rows are one truncated line: start the excerpt shortly before the match so it stays visible. */
function focusSnippet(snippet: string, query: string): string {
  const at = snippet.toLowerCase().indexOf(query.toLowerCase());
  if (at <= 18) return snippet;
  const space = snippet.indexOf(" ", at - 16);
  const from = space >= 0 && space < at ? space + 1 : at - 12;
  return `…${snippet.slice(from)}`;
}

function SearchResults({
  search,
  rawQuery,
  ...rowProps
}: RowActionProps & { search: ConversationListSearch; rawQuery: string }) {
  const shownQuery = rawQuery.replace(/\s+/g, " ").trim();
  const { status, items } = search;
  const countLabel = `${items.length}${search.hasMore ? "+" : ""} ${items.length === 1 ? "conversation" : "conversations"} found`;

  if (status === "error" && items.length === 0) {
    return (
      <p className="px-2 py-8 text-center text-sm text-rose-200 [html[data-ezri-theme=light]_&]:text-rose-700" role="alert">
        {search.error ?? "Couldn’t search right now."} Please try again.
      </p>
    );
  }
  if (items.length === 0) {
    return status === "ready" ? (
      <p className="px-2 py-8 text-center text-sm text-[color:var(--solace-muted)]" role="status">
        No conversations match “{shownQuery}”.
      </p>
    ) : (
      <p
        className="flex items-center justify-center gap-2 px-2 py-8 text-center text-sm text-[color:var(--solace-muted)]"
        role="status"
      >
        <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />
        Searching…
      </p>
    );
  }
  return (
    <>
      <p className="sr-only" role="status">
        {status === "loading" ? "Searching…" : countLabel}
      </p>
      <ul
        className={cn("flex flex-col gap-1.5 transition-opacity", status === "loading" && "opacity-60")}
        aria-label="Search results"
      >
        {items.map((hit) => {
          const companion = resolveConversationCompanion(hit.conversation.companionKey);
          const secondary = hit.match ? (
            <>
              <span className="sr-only">
                {hit.match.role === "user" ? "Matching message from you: " : `Matching reply from ${companion.displayName}: `}
              </span>
              <span aria-hidden>{hit.match.role === "user" ? "You: " : `${companion.displayName}: `}</span>
              <Highlighted text={focusSnippet(hit.match.snippet, search.query)} query={search.query} />
            </>
          ) : (
            hit.conversation.preview || "Title match"
          );
          return (
            <ConversationRow
              key={hit.conversation.id}
              conversation={hit.conversation}
              title={<Highlighted text={hit.conversation.title} query={search.query} />}
              secondary={secondary}
              {...rowProps}
            />
          );
        })}
      </ul>
      {search.error && status === "ready" ? (
        <p className="px-2 pt-2 text-center text-xs text-rose-200 [html[data-ezri-theme=light]_&]:text-rose-700" role="alert">
          {search.error}
        </p>
      ) : null}
      {search.hasMore ? (
        <button
          type="button"
          onClick={search.loadMore}
          disabled={search.loadingMore || status !== "ready"}
          className="mx-auto mt-2 flex min-h-11 items-center gap-2 rounded-full px-4 text-sm font-medium text-violet-200 hover:bg-[color-mix(in_srgb,var(--solace-text)_5%,transparent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-fuchsia-300/70 disabled:opacity-60 [html[data-ezri-theme=light]_&]:text-violet-700"
        >
          {search.loadingMore ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> : null}
          {search.loadingMore ? "Loading…" : "Show more results"}
        </button>
      ) : null}
    </>
  );
}
