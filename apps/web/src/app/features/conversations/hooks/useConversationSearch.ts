import { useCallback, useEffect, useRef, useState } from "react";
import { normalizeSearchQuery } from "../conversationList";
import {
  ConversationServiceError,
  type ConversationSearchHit,
  type ConversationService,
} from "../conversationService";

/** Pause after the last keystroke before searching. */
export const CONVERSATION_SEARCH_DEBOUNCE_MS = 250;

export interface ConversationSearchState {
  /** True while the (normalised) query is non-empty: the sidebar shows results, not the list. */
  active: boolean;
  /** The normalised query the current `items` answer ("" before the first answer). */
  query: string;
  /** "loading" covers both the debounce pause and the request. */
  status: "idle" | "loading" | "ready" | "error";
  items: ConversationSearchHit[];
  hasMore: boolean;
  loadingMore: boolean;
  error: string | null;
}

const IDLE: Omit<ConversationSearchState, "active"> = {
  query: "",
  status: "idle",
  items: [],
  hasMore: false,
  loadingMore: false,
  error: null,
};

const isAbort = (error: unknown) => error instanceof ConversationServiceError && error.code === "ABORTED";

/**
 * Debounced conversation search against `service` (server-side for the API, in-memory for the
 * preview).
 *
 * - Only the newest query can publish: every new keystroke, a cleared field, unmounting, or a new
 *   `service` (sign-out / account switch → a different owner's service) aborts the pending request,
 *   and a response that still arrives late is ignored by sequence number.
 * - A new owner starts with no results: nothing from the previous account is ever shown.
 * - Read-only: it never touches the conversation snapshot, so streaming replies are unaffected.
 */
export function useConversationSearch(
  service: ConversationService,
  rawQuery: string,
  { debounceMs = CONVERSATION_SEARCH_DEBOUNCE_MS }: { debounceMs?: number } = {}
) {
  const normalized = normalizeSearchQuery(rawQuery);
  const [state, setState] = useState(IDLE);
  const seq = useRef(0);
  const controller = useRef<AbortController | null>(null);
  const cursor = useRef<string | null>(null);
  const ownerService = useRef(service);

  useEffect(() => {
    // Another owner's service: drop every result before anything else can render.
    if (ownerService.current !== service) {
      ownerService.current = service;
      cursor.current = null;
      setState(IDLE);
    }
    const id = ++seq.current;
    controller.current?.abort();
    controller.current = null;
    if (!normalized) {
      cursor.current = null;
      setState(IDLE);
      return;
    }
    setState((prev) => ({ ...prev, status: "loading", loadingMore: false, error: null }));
    const abort = new AbortController();
    const timer = setTimeout(() => {
      controller.current = abort;
      service
        .searchConversations(normalized, { signal: abort.signal })
        .then((result) => {
          if (id !== seq.current || abort.signal.aborted) return;
          cursor.current = result.nextCursor;
          setState({
            query: result.query,
            status: "ready",
            items: result.items,
            hasMore: Boolean(result.nextCursor),
            loadingMore: false,
            error: null,
          });
        })
        .catch((error: unknown) => {
          if (id !== seq.current || abort.signal.aborted || isAbort(error)) return;
          cursor.current = null;
          setState({
            ...IDLE,
            query: normalized,
            status: "error",
            error: error instanceof Error && error.message ? error.message : "Couldn’t search right now.",
          });
        });
    }, debounceMs);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [service, normalized, debounceMs]);

  const loadMore = useCallback(() => {
    const next = cursor.current;
    if (!next || state.status !== "ready" || state.loadingMore) return;
    const id = seq.current;
    const abort = controller.current ?? new AbortController();
    controller.current = abort;
    setState((prev) => ({ ...prev, loadingMore: true }));
    service
      .searchConversations(state.query, { signal: abort.signal, cursor: next })
      .then((result) => {
        if (id !== seq.current || abort.signal.aborted) return;
        cursor.current = result.nextCursor;
        setState((prev) => {
          const seen = new Set(prev.items.map((hit) => hit.conversation.id));
          return {
            ...prev,
            items: [...prev.items, ...result.items.filter((hit) => !seen.has(hit.conversation.id))],
            hasMore: Boolean(result.nextCursor),
            loadingMore: false,
          };
        });
      })
      .catch((error: unknown) => {
        if (id !== seq.current || abort.signal.aborted || isAbort(error)) return;
        setState((prev) => ({ ...prev, loadingMore: false, error: "Couldn’t load more results." }));
      });
  }, [service, state.status, state.loadingMore, state.query]);

  /** A rename saved elsewhere on the page: show the new title in the results. */
  const patchTitle = useCallback((conversationId: string, title: string) => {
    setState((prev) => ({
      ...prev,
      items: prev.items.map((hit) =>
        hit.conversation.id === conversationId ? { ...hit, conversation: { ...hit.conversation, title } } : hit
      ),
    }));
  }, []);

  /** A confirmed delete: the conversation leaves the results. */
  const remove = useCallback((conversationId: string) => {
    setState((prev) => ({ ...prev, items: prev.items.filter((hit) => hit.conversation.id !== conversationId) }));
  }, []);

  return {
    ...state,
    active: normalized !== "",
    loadMore,
    patchTitle,
    remove,
  };
}

export type ConversationSearch = ReturnType<typeof useConversationSearch>;
