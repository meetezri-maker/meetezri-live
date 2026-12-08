/**
 * Conversation search — page flows (preview service), the debounced hook (controlled fake
 * service), and both service implementations. Synthetic data only: no network, no AI, no Supabase.
 */
import { act, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApiConversationService } from "./apiConversationService";
import { buildSearchSnippet, normalizeSearchQuery, splitOnMatches } from "./conversationList";
import {
  ConversationServiceError,
  type ConversationSearchResult,
  type ConversationService,
  type SearchConversationsOptions,
} from "./conversationService";
import { useConversationSearch } from "./hooks/useConversationSearch";
import { DESKTOP_QUERY, WIDE_DESKTOP_QUERY } from "./hooks/useMediaQuery";
import { MOCK_REPLY_TEXT } from "./mockConversationService";
import { renderConversations, stubMatchMedia, testService } from "./testUtils";
import type { ConversationSummary } from "./types";

const SLOW = { timeout: 8000 };
vi.setConfig({ testTimeout: 20000 });

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const searchbox = () => screen.getByRole("searchbox", { name: "Search conversations" });
const results = () => screen.findByRole("list", { name: "Search results" }, SLOW);
const resultTitles = (list: HTMLElement) =>
  within(list)
    .getAllByRole("listitem")
    .map((li) => li.querySelector("a .truncate.text-sm.font-semibold")?.textContent ?? "");
const historyTitles = () =>
  within(screen.getByRole("list", { name: "Conversation history" }))
    .getAllByRole("listitem")
    .map((li) => li.querySelector("a .truncate.text-sm.font-semibold")?.textContent ?? "");

// ---------------------------------------------------------------------------------------------
// Page (preview service — same rules as the API)
// ---------------------------------------------------------------------------------------------

describe("Conversations search (page)", () => {
  it("finds a conversation by its title, highlighting the match", async () => {
    const user = userEvent.setup();
    renderConversations();
    await user.type(searchbox(), "balance");
    const list = await results();
    expect(resultTitles(list)).toEqual(["Finding Balance"]);
    expect(within(list).getAllByText("Balance", { selector: "mark" }).length).toBeGreaterThan(0);
  });

  it("finds a conversation by a member message and shows the snippet", async () => {
    const user = userEvent.setup();
    renderConversations();
    await user.type(searchbox(), "evening routine");
    const list = await results();
    expect(resultTitles(list)).toEqual(["Building Better Habits"]);
    expect(within(list).getByText(/Matching message from you/)).toBeInTheDocument();
    expect(within(list).getByText("evening routine", { selector: "mark" })).toBeInTheDocument();
  });

  it("finds conversations by a companion reply — each once, however many messages match", async () => {
    const user = userEvent.setup();
    renderConversations();
    await user.type(searchbox(), "sample companion");
    const list = await results();
    // Every seeded thread has one matching reply; five threads, five rows, in sidebar order.
    expect(resultTitles(list)).toEqual([
      "A Lighter Mind",
      "Managing Overwhelm",
      "Building Better Habits",
      "A Fresh Perspective",
      "Finding Balance",
    ]);
    expect(within(list).getAllByText(/Matching reply from/)).toHaveLength(5);
  });

  it("is case-insensitive and ignores surrounding / repeated whitespace", async () => {
    const user = userEvent.setup();
    renderConversations();
    await user.type(searchbox(), "   OVERWHELMED   ");
    expect(resultTitles(await results())).toEqual(["A Lighter Mind"]);
    await user.clear(searchbox());
    await user.type(searchbox(), "break   my    WEEK");
    await waitFor(() => expect(screen.queryByText("A Lighter Mind")).toBeNull(), SLOW);
    expect(resultTitles(await results())).toEqual(["Managing Overwhelm"]);
  });

  it("shows a no-results state, and a whitespace-only query keeps the normal list", async () => {
    const user = userEvent.setup();
    renderConversations();
    await user.type(searchbox(), "zebra crossing");
    expect(await screen.findByText("No conversations match “zebra crossing”.", {}, SLOW)).toBeInTheDocument();
    await user.clear(searchbox());
    await user.type(searchbox(), "     ");
    expect(screen.getByRole("list", { name: "Conversation history" })).toBeInTheDocument();
  });

  it("clearing the field (or Escape) restores the list in its original order", async () => {
    const user = userEvent.setup();
    renderConversations();
    const before = historyTitles();
    await user.type(searchbox(), "a");
    await results();
    await user.clear(searchbox());
    expect(historyTitles()).toEqual(before);

    await user.type(searchbox(), "balance");
    await results();
    await user.keyboard("{Escape}");
    expect(searchbox()).toHaveValue("");
    expect(historyTitles()).toEqual(before);
  });

  it("selecting a result opens that conversation", async () => {
    stubMatchMedia({ [DESKTOP_QUERY]: true, [WIDE_DESKTOP_QUERY]: true });
    const user = userEvent.setup();
    renderConversations();
    await user.type(searchbox(), "same conversation in my head");
    const list = await results();
    await user.click(within(list).getByRole("link"));
    expect(screen.getByTestId("location").textContent).toBe("/app/conversations/preview-4");
    expect(await screen.findByRole("region", { name: /Conversation with .*: A Fresh Perspective/ })).toBeInTheDocument();
    // Results stay while the thread is open (wide desktop shows both).
    expect(within(await results()).getByRole("link")).toHaveAttribute("aria-current", "page");
  });

  it("rename from a search result updates the result's title", async () => {
    const user = userEvent.setup();
    renderConversations();
    await user.type(searchbox(), "balance");
    await results();
    await user.click(screen.getByRole("button", { name: "More options for Finding Balance" }));
    await user.click(within(await screen.findByRole("menu")).getByRole("menuitem", { name: "Rename" }));
    const dialog = await screen.findByRole("dialog", { name: "Rename conversation" });
    await user.clear(within(dialog).getByRole("textbox", { name: "Title" }));
    await user.type(within(dialog).getByRole("textbox", { name: "Title" }), "Work–rest balance");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Rename conversation" })).toBeNull());
    expect(resultTitles(await results())).toEqual(["Work–rest balance"]);
    expect(screen.getByRole("button", { name: "More options for Work–rest balance" })).toBeInTheDocument();
  });

  it("delete from a search result removes it from the results and the list", async () => {
    const user = userEvent.setup();
    renderConversations();
    await user.type(searchbox(), "sample companion");
    await results();
    await user.click(screen.getByRole("button", { name: "More options for Finding Balance" }));
    await user.click(within(await screen.findByRole("menu")).getByRole("menuitem", { name: "Delete" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Delete conversation?" });
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(resultTitles(screen.getByRole("list", { name: "Search results" }))).not.toContain("Finding Balance"));
    expect(resultTitles(screen.getByRole("list", { name: "Search results" }))).toHaveLength(4);
    await user.clear(searchbox());
    expect(historyTitles()).not.toContain("Finding Balance");
  });

  it("searching while a reply is streaming does not disturb the reply", async () => {
    stubMatchMedia({ [DESKTOP_QUERY]: true, [WIDE_DESKTOP_QUERY]: true });
    const user = userEvent.setup();
    const service = testService({ replyDelayMs: 5000 });
    renderConversations("/app/conversations/preview-1", service);
    await user.type(screen.getByRole("textbox", { name: "Message Tessa" }), "A new thought about sleep");
    await user.click(screen.getByRole("button", { name: "Send message" }));
    expect(await screen.findByText("Tessa is typing…", {}, SLOW)).toBeInTheDocument();

    await user.type(searchbox(), "thought about sleep");
    const list = await results();
    expect(resultTitles(list)).toEqual(["A Lighter Mind"]);
    expect(screen.getByText("Tessa is typing…")).toBeInTheDocument();

    expect(await screen.findByText(MOCK_REPLY_TEXT, {}, SLOW)).toBeInTheDocument();
    expect(screen.queryByText("Tessa is typing…")).toBeNull();
    // The member's message was delivered, not failed.
    expect(screen.queryByRole("button", { name: /retry/i })).toBeNull();
  });

  it("is usable at mobile width: results are links with the row menu, in the scrolling list", async () => {
    stubMatchMedia({});
    const user = userEvent.setup();
    renderConversations();
    await user.type(searchbox(), "a");
    const list = await results();
    const scroller = list.closest("[aria-busy], div.overflow-y-auto");
    expect(scroller?.className).toContain("overflow-y-auto");
    for (const item of within(list).getAllByRole("listitem")) {
      expect(within(item).getByRole("link")).toBeInTheDocument();
      expect(within(item).getByRole("button", { name: /^More options for / })).toBeInTheDocument();
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Hook: debounce, stale / out-of-order responses, cancellation, account switch, pagination
// ---------------------------------------------------------------------------------------------

interface PendingSearch {
  query: string;
  options: SearchConversationsOptions;
  resolve: (result: ConversationSearchResult) => void;
  reject: (error: unknown) => void;
}

function controlledService() {
  const calls: PendingSearch[] = [];
  const searchConversations = vi.fn(
    (query: string, options: SearchConversationsOptions = {}) =>
      new Promise<ConversationSearchResult>((resolve, reject) => {
        calls.push({ query, options, resolve, reject });
        options.signal?.addEventListener("abort", () =>
          reject(new ConversationServiceError("ABORTED", "Cancelled"))
        );
      })
  );
  const service = { kind: "api", searchConversations } as unknown as ConversationService;
  return { service, calls, searchConversations };
}

const conv = (id: string, title = `Title ${id}`): ConversationSummary => ({
  id,
  companionKey: "Sara Mitchell",
  title,
  preview: "",
  createdAt: "2026-11-20T10:00:00.000Z",
  updatedAt: "2026-11-20T10:00:00.000Z",
  lastMessageAt: "2026-11-20T10:00:00.000Z",
});
const hit = (id: string, title?: string) => ({ conversation: conv(id, title), titleMatch: true, match: null });

describe("useConversationSearch", () => {
  it("debounces typing into one request for the final query", async () => {
    vi.useFakeTimers();
    const { service, searchConversations } = controlledService();
    const { rerender, result } = renderHook(({ q }) => useConversationSearch(service, q, { debounceMs: 250 }), {
      initialProps: { q: "" },
    });
    for (const q of ["s", "sl", "sle", "slee", "sleep"]) {
      rerender({ q });
      act(() => vi.advanceTimersByTime(100));
    }
    expect(searchConversations).not.toHaveBeenCalled();
    expect(result.current.status).toBe("loading");
    act(() => vi.advanceTimersByTime(250));
    expect(searchConversations).toHaveBeenCalledTimes(1);
    expect(searchConversations.mock.calls[0][0]).toBe("sleep");
  });

  it("never lets an older (slower) response replace a newer query's results", async () => {
    const { service, calls } = controlledService();
    const { rerender, result } = renderHook(({ q }) => useConversationSearch(service, q, { debounceMs: 0 }), {
      initialProps: { q: "sle" },
    });
    await waitFor(() => expect(calls).toHaveLength(1));
    rerender({ q: "sleep" });
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[0].options.signal?.aborted).toBe(true); // superseded request cancelled

    await act(async () => calls[1].resolve({ query: "sleep", items: [hit("new")], nextCursor: null }));
    // The old response arrives late anyway (e.g. a server that ignores aborts).
    await act(async () => calls[0].resolve({ query: "sle", items: [hit("old")], nextCursor: null }));
    expect(result.current.items.map((h) => h.conversation.id)).toEqual(["new"]);
    expect(result.current.query).toBe("sleep");
  });

  it("clearing the field cancels a pending search and restores the idle state", async () => {
    const { service, calls } = controlledService();
    const { rerender, result } = renderHook(({ q }) => useConversationSearch(service, q, { debounceMs: 0 }), {
      initialProps: { q: "sleep" },
    });
    await waitFor(() => expect(calls).toHaveLength(1));
    rerender({ q: "  " });
    expect(calls[0].options.signal?.aborted).toBe(true);
    await act(async () => calls[0].resolve({ query: "sleep", items: [hit("late")], nextCursor: null }));
    expect(result.current).toMatchObject({ active: false, status: "idle", items: [] });
  });

  it("an account switch (new owner's service) aborts the search and drops the old results", async () => {
    const a = controlledService();
    const b = controlledService();
    const { rerender, result } = renderHook(({ s, q }) => useConversationSearch(s, q, { debounceMs: 0 }), {
      initialProps: { s: a.service, q: "sleep" },
    });
    await waitFor(() => expect(a.calls).toHaveLength(1));
    await act(async () => a.calls[0].resolve({ query: "sleep", items: [hit("a-1")], nextCursor: null }));
    expect(result.current.items).toHaveLength(1);

    rerender({ s: a.service, q: "sleep more" });
    await waitFor(() => expect(a.calls).toHaveLength(2));
    rerender({ s: b.service, q: "sleep more" });
    expect(a.calls[1].options.signal?.aborted).toBe(true);
    expect(result.current.items).toEqual([]); // nothing of A's is shown to B
    await act(async () => a.calls[1].resolve({ query: "sleep more", items: [hit("a-2")], nextCursor: null }));
    await waitFor(() => expect(b.calls).toHaveLength(1));
    await act(async () => b.calls[0].resolve({ query: "sleep more", items: [hit("b-1")], nextCursor: null }));
    expect(result.current.items.map((h) => h.conversation.id)).toEqual(["b-1"]);
  });

  it("sign-out disposal (ABORTED rejection) is silent — no error state", async () => {
    const { service, calls } = controlledService();
    const { result } = renderHook(() => useConversationSearch(service, "sleep", { debounceMs: 0 }));
    await waitFor(() => expect(calls).toHaveLength(1));
    await act(async () => calls[0].reject(new ConversationServiceError("ABORTED", "Cancelled")));
    expect(result.current.status).toBe("loading");
    expect(result.current.error).toBeNull();
  });

  it("reports a failed search", async () => {
    const { service, calls } = controlledService();
    const { result } = renderHook(() => useConversationSearch(service, "sleep", { debounceMs: 0 }));
    await waitFor(() => expect(calls).toHaveLength(1));
    await act(async () => calls[0].reject(new ConversationServiceError("SEND_FAILED", "Couldn’t search right now.")));
    expect(result.current).toMatchObject({ status: "error", error: "Couldn’t search right now." });
  });

  it("loads further pages with the cursor and never duplicates a conversation", async () => {
    const { service, calls } = controlledService();
    const { result } = renderHook(() => useConversationSearch(service, "plan", { debounceMs: 0 }));
    await waitFor(() => expect(calls).toHaveLength(1));
    await act(async () => calls[0].resolve({ query: "plan", items: [hit("1"), hit("2")], nextCursor: "c1" }));
    expect(result.current.hasMore).toBe(true);
    act(() => result.current.loadMore());
    expect(calls[1].options.cursor).toBe("c1");
    expect(calls[1].query).toBe("plan");
    await act(async () => calls[1].resolve({ query: "plan", items: [hit("2"), hit("3")], nextCursor: null }));
    expect(result.current.items.map((h) => h.conversation.id)).toEqual(["1", "2", "3"]);
    expect(result.current.hasMore).toBe(false);
  });

  it("patchTitle and remove keep results in step with rename and delete", async () => {
    const { service, calls } = controlledService();
    const { result } = renderHook(() => useConversationSearch(service, "plan", { debounceMs: 0 }));
    await waitFor(() => expect(calls).toHaveLength(1));
    await act(async () => calls[0].resolve({ query: "plan", items: [hit("1", "Plan A"), hit("2")], nextCursor: null }));
    act(() => result.current.patchTitle("1", "Plan B"));
    expect(result.current.items[0].conversation.title).toBe("Plan B");
    act(() => result.current.remove("2"));
    expect(result.current.items.map((h) => h.conversation.id)).toEqual(["1"]);
  });
});

// ---------------------------------------------------------------------------------------------
// Services
// ---------------------------------------------------------------------------------------------

const API_CONV = "11111111-1111-4111-8111-111111111111";
const T0 = "2026-11-20T10:00:00.000Z";
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const apiItem = (overrides: Record<string, unknown> = {}) => ({
  id: API_CONV,
  companion_key: "Sara Mitchell",
  title: "Trouble sleeping",
  created_at: T0,
  updated_at: T0,
  last_message_at: T0,
  title_match: false,
  match: { message_id: "22222222-2222-4222-8222-222222222222", role: "assistant", snippet: "Try winding down.", created_at: T0 },
  ...overrides,
});

describe("searchConversations (API service)", () => {
  function setup(handler: (url: string, init: RequestInit) => Response | Promise<Response>, session = { token: "t", userId: "owner" }) {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => handler(String(input), init));
    const service = createApiConversationService({
      apiBase: "/api",
      ownerId: "owner",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      getSession: async () => session,
    });
    return { service, fetchImpl };
  }

  it("POSTs the normalised query in the body (never in the URL) and maps the response", async () => {
    const { service, fetchImpl } = setup(() => json({ items: [apiItem()], next_cursor: "next" }));
    const result = await service.searchConversations("  Winding   DOWN ");
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("/api/conversations/search");
    expect(String(url)).not.toContain("winding");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({ q: "Winding DOWN", limit: 20 });
    expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer t");
    expect(init?.cache).toBe("no-store");
    expect(result).toEqual({
      query: "Winding DOWN",
      nextCursor: "next",
      items: [
        {
          conversation: expect.objectContaining({ id: API_CONV, title: "Trouble sleeping", companionKey: "Sara Mitchell" }),
          titleMatch: false,
          match: { messageId: "22222222-2222-4222-8222-222222222222", role: "assistant", snippet: "Try winding down.", createdAt: T0 },
        },
      ],
    });
  });

  it("sends the cursor for further pages and never calls the API for an empty query", async () => {
    const { service, fetchImpl } = setup(() => json({ items: [], next_cursor: null }));
    expect(await service.searchConversations("   ")).toEqual({ query: "", items: [], nextCursor: null });
    expect(fetchImpl).not.toHaveBeenCalled();
    await service.searchConversations("plan", { cursor: "c1" });
    expect(JSON.parse(String(fetchImpl.mock.calls[0][1]?.body))).toEqual({ q: "plan", limit: 20, cursor: "c1" });
  });

  it("does not change the conversation list (read-only)", async () => {
    const { service } = setup(() => json({ items: [apiItem()], next_cursor: null }));
    const before = service.getSnapshot();
    await service.searchConversations("sleep");
    expect(service.getSnapshot()).toBe(before);
  });

  it("is refused when the session now belongs to another account", async () => {
    const { service, fetchImpl } = setup(() => json({ items: [], next_cursor: null }), { token: "t2", userId: "someone-else" });
    await expect(service.searchConversations("sleep")).rejects.toMatchObject({ code: "ABORTED" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("dispose (sign-out / account switch) aborts an in-flight search and drops its answer", async () => {
    let seenSignal: AbortSignal | null | undefined;
    let release!: () => void;
    const { service } = setup(async (_url, init) => {
      seenSignal = init.signal;
      await new Promise<void>((r) => (release = r));
      return json({ items: [apiItem()], next_cursor: null });
    });
    const pending = service.searchConversations("sleep");
    await vi.waitFor(() => expect(seenSignal).toBeDefined());
    service.dispose?.();
    expect(seenSignal?.aborted).toBe(true);
    release();
    await expect(pending).rejects.toMatchObject({ code: "ABORTED" });
    await expect(service.searchConversations("sleep")).rejects.toMatchObject({ code: "ABORTED" });
  });

  it("the caller's signal cancels the request", async () => {
    const controller = new AbortController();
    const { service } = setup(async () => {
      controller.abort();
      return json({ items: [apiItem()], next_cursor: null });
    });
    await expect(service.searchConversations("sleep", { signal: controller.signal })).rejects.toMatchObject({ code: "ABORTED" });
  });

  it("omits conversations deleted in this session and shows titles renamed here", async () => {
    const OTHER = "33333333-3333-4333-8333-333333333333";
    const { service } = setup((url, init) => {
      if (init.method === "DELETE") return new Response(null, { status: 204 });
      if (init.method === "PATCH") return json({ ...apiItem({ id: OTHER }), title: "Renamed", preview: "" });
      return json({ items: [apiItem(), apiItem({ id: OTHER, title: "Old title", title_match: true, match: null })], next_cursor: null });
    });
    await service.deleteConversation(API_CONV);
    // Rename works on a result that is not in the loaded list (the API enforces ownership).
    await service.renameConversation(OTHER, "Renamed");
    const result = await service.searchConversations("title");
    expect(result.items.map((h) => [h.conversation.id, h.conversation.title])).toEqual([[OTHER, "Renamed"]]);
  });

  it("maps server errors to a member-safe message", async () => {
    const { service } = setup(() => json({ code: "CONVERSATIONS_UNAVAILABLE" }, 503));
    await expect(service.searchConversations("sleep")).rejects.toMatchObject({
      code: "SEND_FAILED",
      message: "Conversations aren’t available right now. Please try again later.",
    });
  });
});

describe("searchConversations (preview service)", () => {
  it("matches titles and both roles, once per conversation, newest match as the snippet", async () => {
    const service = testService();
    const result = await service.searchConversations("SAMPLE companion");
    expect(result.items).toHaveLength(5);
    expect(result.items[0]).toMatchObject({
      conversation: { id: "preview-1" },
      titleMatch: false,
      match: { role: "assistant", snippet: "Sample companion message for layout review." },
    });
    const byTitle = await service.searchConversations("finding");
    expect(byTitle.items).toEqual([expect.objectContaining({ titleMatch: true, match: null })]);
  });

  it("ignores the UI-only welcome line, like the API (which never stores it)", async () => {
    const service = testService({ seeded: false });
    await service.createConversation({ companionKey: "Sara Mitchell" });
    expect((await service.searchConversations("here to listen")).items).toEqual([]);
  });

  it("isolates owners: each account's service only searches its own data; dispose cancels", async () => {
    const a = testService({ ownerId: "A" });
    const b = testService({ ownerId: "B", seeded: false });
    expect((await a.searchConversations("overwhelmed")).items).toHaveLength(1);
    expect((await b.searchConversations("overwhelmed")).items).toEqual([]);
    const slow = testService({ ownerId: "A", searchDelayMs: 50 });
    const pending = slow.searchConversations("overwhelmed");
    slow.dispose?.();
    await expect(pending).rejects.toMatchObject({ code: "ABORTED" });
  });
});

describe("search helpers", () => {
  it("normalises queries like the API", () => {
    expect(normalizeSearchQuery("  a \n\t b  ")).toBe("a b");
    expect(normalizeSearchQuery("x".repeat(150))).toHaveLength(100);
  });

  it("builds bounded snippets and highlight parts", () => {
    const long = `${"alpha ".repeat(40)}TARGET word${" omega".repeat(40)}`;
    const snippet = buildSearchSnippet(long, "target")!;
    expect(snippet.length).toBeLessThanOrEqual(120);
    expect(snippet).toContain("TARGET word");
    expect(buildSearchSnippet("nothing here", "zebra")).toBeNull();
    expect(splitOnMatches("Sleep and SLEEP", "sleep")).toEqual([
      { text: "Sleep", match: true },
      { text: " and ", match: false },
      { text: "SLEEP", match: true },
    ]);
  });
});
