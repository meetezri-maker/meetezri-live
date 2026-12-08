/**
 * IN-MEMORY MOCK of the Conversations service — preview only.
 *
 * - No network, no Supabase, no Ezri, no AI. Nothing leaves the browser tab.
 * - State lives in memory; a page refresh resets it (by design, nothing is persisted).
 * - Companion replies are a fixed, neutral, clearly-labelled simulated message.
 */
import { resolveConversationCompanion } from "./conversationCompanions";
import {
  buildSearchSnippet,
  deriveConversationTitle,
  normalizeSearchQuery,
  sortConversationsByRecent,
  toPreviewExcerpt,
  validateConversationTitle,
} from "./conversationList";
import {
  ConversationServiceError,
  type ConversationSearchHit,
  type ConversationService,
  type ConversationsSnapshot,
  type SendMessageInput,
} from "./conversationService";
import type { PreviewSeed } from "./mocks/previewConversations";
import type { ConversationMessage, ConversationSummary } from "./types";

/** Fixed simulated reply. Neutral on purpose — it must never read as real guidance. */
export const MOCK_REPLY_TEXT =
  "This is a simulated preview reply. Solace companion replies aren’t connected in this preview, so nothing you write here is read or saved.";

export function mockWelcomeMessage(displayName: string): string {
  return `Hi, I’m ${displayName}. I’m here to listen, reflect, and support you. What would you like to talk about today?`;
}

export interface MockConversationServiceOptions {
  seed?: PreviewSeed;
  /** Simulated latency before a new conversation opens (the "Preparing your chat" moment). */
  createDelayMs?: number;
  /** Simulated latency before the companion reply. */
  replyDelayMs?: number;
  /** Simulated search latency (lets the preview show the loading state). */
  searchDelayMs?: number;
  /** Test hook: force a send to fail. */
  shouldFail?: (content: string) => boolean;
  /** Test hook: force a rename or delete to fail. */
  shouldFailMutation?: (kind: "rename" | "delete", conversationId: string) => boolean;
  now?: () => number;
  /** Account isolation: the user this preview store belongs to (never shared across accounts). */
  ownerId?: string | null;
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new ConversationServiceError("ABORTED", "Cancelled"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(new ConversationServiceError("ABORTED", "Cancelled"));
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export function createMockConversationService(options: MockConversationServiceOptions = {}): ConversationService {
  const createDelayMs = options.createDelayMs ?? 450;
  const replyDelayMs = options.replyDelayMs ?? 900;
  const searchDelayMs = options.searchDelayMs ?? 150;
  const now = options.now ?? (() => Date.now());

  let conversations: ConversationSummary[] = sortConversationsByRecent(options.seed?.conversations ?? []);
  let messagesById: Record<string, ConversationMessage[]> = { ...(options.seed?.messagesById ?? {}) };
  let typingIds: string[] = [];
  let sequence = 0;
  const listeners = new Set<() => void>();
  const inFlight = new Set<string>();
  /** Deleted here: a simulated reply still in flight can never bring one back. */
  const deletedIds = new Set<string>();
  /** Member-chosen titles are never replaced by the automatic first-message title. */
  const renamedIds = new Set<string>();
  const turnControllers = new Map<string, AbortController>();
  /** Welcome lines are UI copy (the API never stores them), so search skips them. */
  const welcomeIds = new Set<string>();
  /** Aborted by dispose(): a search from the previous account never resolves into the next one's UI. */
  const lifetime = new AbortController();

  let snapshot: ConversationsSnapshot = { conversations, messagesById, typingIds };
  let disposed = false;
  const publish = () => {
    if (disposed) return;
    snapshot = { conversations, messagesById, typingIds };
    listeners.forEach((listener) => listener());
  };

  const nextId = (prefix: string) => `${prefix}-${now().toString(36)}-${(sequence += 1)}`;
  const iso = () => new Date(now()).toISOString();

  const findConversation = (id: string) => conversations.find((c) => c.id === id) ?? null;

  const appendMessage = (message: ConversationMessage) => {
    if (deletedIds.has(message.conversationId)) return;
    messagesById = {
      ...messagesById,
      [message.conversationId]: [...(messagesById[message.conversationId] ?? []), message],
    };
  };

  const replaceMessage = (message: ConversationMessage) => {
    if (deletedIds.has(message.conversationId)) return;
    messagesById = {
      ...messagesById,
      [message.conversationId]: (messagesById[message.conversationId] ?? []).map((m) =>
        m.id === message.id ? message : m
      ),
    };
  };

  const touchConversation = (id: string, patch: Partial<ConversationSummary>) => {
    conversations = sortConversationsByRecent(
      conversations.map((c) => (c.id === id ? { ...c, ...patch } : c))
    );
  };

  const setTyping = (id: string, typing: boolean) => {
    typingIds = typing ? [...typingIds.filter((t) => t !== id), id] : typingIds.filter((t) => t !== id);
  };

  /** Delivers `userMessage` and produces the simulated reply. */
  async function deliver(userMessage: ConversationMessage, signal?: AbortSignal): Promise<ConversationMessage> {
    const { conversationId } = userMessage;
    // Deleting the conversation aborts this turn; so does the caller's own signal.
    const turnAbort = new AbortController();
    if (signal?.aborted) turnAbort.abort();
    else signal?.addEventListener("abort", () => turnAbort.abort(), { once: true });
    turnControllers.set(conversationId, turnAbort);
    inFlight.add(conversationId);
    setTyping(conversationId, true);
    publish();
    try {
      await wait(replyDelayMs, turnAbort.signal);
      if (deletedIds.has(conversationId)) throw new ConversationServiceError("ABORTED", "Cancelled");
      if (options.shouldFail?.(userMessage.content)) {
        throw new ConversationServiceError("SEND_FAILED", "The preview could not deliver this message.");
      }
      replaceMessage({ ...userMessage, status: "complete" });
      const reply: ConversationMessage = {
        id: nextId("msg"),
        conversationId,
        role: "assistant",
        content: MOCK_REPLY_TEXT,
        createdAt: iso(),
        status: "complete",
      };
      appendMessage(reply);
      touchConversation(conversationId, {
        preview: toPreviewExcerpt(reply.content),
        updatedAt: reply.createdAt,
        lastMessageAt: reply.createdAt,
      });
      return reply;
    } catch (error) {
      replaceMessage({ ...userMessage, status: "failed" });
      throw error instanceof ConversationServiceError
        ? error
        : new ConversationServiceError("SEND_FAILED", "The preview could not deliver this message.");
    } finally {
      if (turnControllers.get(conversationId) === turnAbort) turnControllers.delete(conversationId);
      inFlight.delete(conversationId);
      setTyping(conversationId, false);
      publish();
    }
  }

  return {
    kind: "mock",
    ownerId: options.ownerId ?? null,
    get disposed() {
      return disposed;
    },
    dispose() {
      disposed = true;
      lifetime.abort();
      listeners.clear();
      conversations = [];
      messagesById = {};
      typingIds = [];
    },
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async listConversations() {
      return conversations;
    },
    async getConversation(id) {
      return findConversation(id);
    },
    async listMessages(conversationId) {
      return messagesById[conversationId] ?? [];
    },
    async createConversation({ companionKey }) {
      await wait(createDelayMs);
      const companion = resolveConversationCompanion(companionKey);
      const createdAt = iso();
      const conversation: ConversationSummary = {
        id: nextId("local"),
        companionKey,
        title: `New chat with ${companion.displayName}`,
        preview: "",
        createdAt,
        updatedAt: createdAt,
        lastMessageAt: createdAt,
      };
      const welcome: ConversationMessage = {
        id: nextId("msg"),
        conversationId: conversation.id,
        role: "assistant",
        content: mockWelcomeMessage(companion.displayName),
        createdAt,
        status: "complete",
      };
      conversation.preview = toPreviewExcerpt(welcome.content);
      conversations = sortConversationsByRecent([conversation, ...conversations]);
      messagesById = { ...messagesById, [conversation.id]: [welcome] };
      welcomeIds.add(welcome.id);
      publish();
      return conversation;
    },
    async sendMessage({ conversationId, content, signal }: SendMessageInput) {
      const text = content.trim();
      if (!text) throw new ConversationServiceError("EMPTY_MESSAGE", "Write a message first.");
      const conversation = findConversation(conversationId);
      if (!conversation) throw new ConversationServiceError("NOT_FOUND", "This conversation isn’t available.");
      if (inFlight.has(conversationId)) {
        throw new ConversationServiceError("BUSY", "Please wait for the current reply.");
      }
      const hadUserMessage = (messagesById[conversationId] ?? []).some((m) => m.role === "user");
      const userMessage: ConversationMessage = {
        id: nextId("msg"),
        conversationId,
        role: "user",
        content: text,
        createdAt: iso(),
        status: "pending",
      };
      appendMessage(userMessage);
      const derived = hadUserMessage || renamedIds.has(conversationId) ? "" : deriveConversationTitle(text);
      touchConversation(conversationId, {
        ...(derived ? { title: derived } : {}),
        preview: toPreviewExcerpt(text),
        updatedAt: userMessage.createdAt,
        lastMessageAt: userMessage.createdAt,
      });
      return deliver(userMessage, signal);
    },
    async retryMessage(messageId) {
      const message = Object.values(messagesById)
        .flat()
        .find((m) => m.id === messageId);
      if (!message || message.role !== "user" || message.status !== "failed") {
        throw new ConversationServiceError("NOT_FOUND", "There is nothing to retry.");
      }
      if (inFlight.has(message.conversationId)) {
        throw new ConversationServiceError("BUSY", "Please wait for the current reply.");
      }
      const pending = { ...message, status: "pending" as const };
      replaceMessage(pending);
      return deliver(pending);
    },
    async renameConversation(conversationId, rawTitle) {
      const checked = validateConversationTitle(rawTitle);
      if (!checked.ok) throw new ConversationServiceError("INVALID_TITLE", checked.message);
      if (!findConversation(conversationId)) {
        throw new ConversationServiceError("NOT_FOUND", "This conversation isn’t available.");
      }
      if (options.shouldFailMutation?.("rename", conversationId)) {
        throw new ConversationServiceError("SEND_FAILED", "The preview couldn’t rename this conversation.");
      }
      renamedIds.add(conversationId);
      conversations = conversations.map((c) =>
        c.id === conversationId ? { ...c, title: checked.title, updatedAt: iso() } : c
      );
      publish();
      return findConversation(conversationId)!;
    },
    async deleteConversation(conversationId) {
      if (options.shouldFailMutation?.("delete", conversationId)) {
        throw new ConversationServiceError("SEND_FAILED", "The preview couldn’t delete this conversation.");
      }
      deletedIds.add(conversationId);
      turnControllers.get(conversationId)?.abort();
      turnControllers.delete(conversationId);
      conversations = conversations.filter((c) => c.id !== conversationId);
      const { [conversationId]: _removed, ...rest } = messagesById;
      messagesById = rest;
      typingIds = typingIds.filter((id) => id !== conversationId);
      renamedIds.delete(conversationId);
      publish();
    },
    async searchConversations(rawQuery, searchOptions = {}) {
      const query = normalizeSearchQuery(rawQuery);
      const signal = searchOptions.signal;
      const abortIfStopped = () => {
        if (disposed || lifetime.signal.aborted || signal?.aborted) {
          throw new ConversationServiceError("ABORTED", "Cancelled");
        }
      };
      abortIfStopped();
      if (!query) return { query, items: [], nextCursor: null };
      if (searchDelayMs > 0) {
        const both = new AbortController();
        const stop = () => both.abort();
        lifetime.signal.addEventListener("abort", stop, { once: true });
        signal?.addEventListener("abort", stop, { once: true });
        try {
          await wait(searchDelayMs, both.signal);
        } finally {
          lifetime.signal.removeEventListener("abort", stop);
          signal?.removeEventListener("abort", stop);
        }
      }
      abortIfStopped();
      const needle = query.toLowerCase();
      const items: ConversationSearchHit[] = [];
      // Same rules as the API: one hit per conversation, newest matching message as the snippet,
      // most recently active first. Only completed or in-progress text the member can see is used.
      for (const conversation of sortConversationsByRecent(conversations)) {
        if (deletedIds.has(conversation.id)) continue;
        const titleMatch = conversation.title.toLowerCase().includes(needle);
        const messages = messagesById[conversation.id] ?? [];
        let match: ConversationSearchHit["match"] = null;
        for (let i = messages.length - 1; i >= 0; i -= 1) {
          const message = messages[i];
          if (welcomeIds.has(message.id)) continue;
          const snippet = buildSearchSnippet(message.content, query);
          if (snippet) {
            match = { messageId: message.id, role: message.role, snippet, createdAt: message.createdAt };
            break;
          }
        }
        if (titleMatch || match) items.push({ conversation, titleMatch, match });
      }
      return { query, items, nextCursor: null };
    },
  };
}
