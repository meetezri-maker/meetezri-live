/**
 * Smart quick-chat launcher: recent conversations, loading / error / empty decisions, resuming
 * saved history (API mode), missing threads, switching during a streamed reply, and account
 * isolation. Synthetic data only: the in-memory preview service or a fetch double — no network,
 * no Ezri, no database.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Outlet, Route, Routes, useLocation } from "react-router-dom";

vi.mock("@/app/contexts/SafetyContext", () => ({ useSafety: () => ({ currentState: "NORMAL" }) }));

const auth = vi.hoisted(() => ({
  user: null as null | { id: string },
  session: null as null | { userId: string; token: string },
}));
vi.mock("@/app/contexts/AuthContext", () => ({ useAuth: () => ({ user: auth.user }) }));
vi.mock("@/lib/supabase", () => ({
  supabase: {
    auth: {
      getSession: async () => ({
        data: { session: auth.session ? { access_token: auth.session.token, user: { id: auth.session.userId } } : null },
      }),
    },
  },
}));

import { emitAuthIdentityReset } from "@/lib/authIdentityEvents";
import { createApiConversationService } from "../apiConversationService";
import type { ConversationService } from "../conversationService";
import { ConversationServiceProvider, resetConversationServices } from "../ConversationsServiceContext";
import { CONVERSATIONS_ROUTE_PATTERN } from "../conversationsFlag";
import { DESKTOP_QUERY } from "../hooks/useMediaQuery";
import { createMockConversationService } from "../mockConversationService";
import { stubMatchMedia } from "../testUtils";
import type { ConversationMessage, ConversationSummary } from "../types";
import { QuickChat } from "./QuickChat";

vi.setConfig({ testTimeout: 20000 });

// ---------------------------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------------------------

const NOW = Date.UTC(2026, 11, 9, 12, 0, 0);
const minutesAgo = (m: number) => new Date(NOW - m * 60_000).toISOString();
/** Canonical companion ids → member-facing names (Maya Chen → Tessa, Sara Mitchell → Romy, Alex → Frankie). */
const KEYS = ["Maya Chen", "Sara Mitchell", "Alex"] as const;
/** Deliberately unsorted recency (minutes ago) for c1…c7. */
const AGES = [30, 5, 50, 10, 70, 20, 60];
const SECRET_PREVIEW = "private excerpt that the launcher must not show";

function seedOf(count: number) {
  const conversations: ConversationSummary[] = [];
  const messagesById: Record<string, ConversationMessage[]> = {};
  for (let i = 0; i < count; i += 1) {
    const id = `c${i + 1}`;
    conversations.push({
      id,
      companionKey: KEYS[i % KEYS.length],
      title: `Chat ${i + 1}`,
      preview: SECRET_PREVIEW,
      createdAt: minutesAgo(500),
      updatedAt: minutesAgo(AGES[i]),
      lastMessageAt: minutesAgo(AGES[i]),
    });
    messagesById[id] = [
      { id: `${id}-u`, conversationId: id, role: "user", content: `History for Chat ${i + 1}`, createdAt: minutesAgo(AGES[i] + 1), status: "complete" },
      { id: `${id}-a`, conversationId: id, role: "assistant", content: `Reply in Chat ${i + 1}`, createdAt: minutesAgo(AGES[i]), status: "complete" },
    ];
  }
  return { conversations, messagesById };
}

function mockService(count: number) {
  return createMockConversationService({
    ownerId: "member-1",
    seed: count ? seedOf(count) : undefined,
    createDelayMs: 0,
    replyDelayMs: 0,
    searchDelayMs: 0,
  });
}

function LocationProbe() {
  return <div data-testid="location">{useLocation().pathname}</div>;
}

function Shell() {
  return (
    <>
      <Outlet />
      <QuickChat />
    </>
  );
}

function makeUi(service?: ConversationService, path = "/app/journal") {
  const tree = (
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route element={<Shell />}>
          <Route path={CONVERSATIONS_ROUTE_PATTERN} element={<p>Conversations page</p>} />
          <Route path="/app/*" element={<p>Member page</p>} />
        </Route>
      </Routes>
      <LocationProbe />
    </MemoryRouter>
  );
  return service ? <ConversationServiceProvider service={service}>{tree}</ConversationServiceProvider> : tree;
}

function renderShell(service?: ConversationService) {
  const result = render(makeUi(service));
  // A fresh element each time, so components re-read auth (an identical element would bail out).
  return { ...result, rerenderShell: () => result.rerender(makeUi(service)) };
}

const launcher = () => screen.queryByRole("button", { name: "Open quick chat" });
const recentPanel = () => screen.queryByRole("dialog", { name: "Quick chat" });
const recentRows = () =>
  within(within(recentPanel()!).getByRole("list", { name: "Recent conversations" })).getAllByRole("button");
const rowTitles = () => recentRows().map((row) => row.getAttribute("aria-label")!.split(",")[0]);
const selector = () => screen.queryByRole("dialog", { name: "Start a Conversation" });
const location = () => screen.getByTestId("location").textContent;

beforeEach(() => {
  stubMatchMedia({ [DESKTOP_QUERY]: true });
  auth.user = null;
  auth.session = null;
});
afterEach(() => {
  resetConversationServices();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

// ---------------------------------------------------------------------------------------------
// Preview service
// ---------------------------------------------------------------------------------------------

describe("Quick chat launcher: icon and decisions", () => {
  it("is a chat-bubble launcher in the same place, with the same size and glow", () => {
    renderShell(mockService(0));
    const button = launcher()!;
    expect(button.querySelector("svg")).toHaveClass("lucide-message-square-more");
    expect(button.querySelector(".lucide-plus")).toBeNull();
    expect(button).toHaveClass("h-14", "w-14", "rounded-full", "shadow-[0_0_0_6px_rgba(167,139,250,0.16),0_0_32px_rgba(192,132,252,0.6)]");
    expect(screen.getByTestId("quick-chat-launcher")).toHaveClass("lg:bottom-6", "lg:right-6", "z-40");
  });

  it("zero conversations: opens the companion selector directly", async () => {
    const user = userEvent.setup();
    renderShell(mockService(0));
    await user.click(launcher()!);
    expect(await screen.findByRole("dialog", { name: "Start a Conversation" })).toBeInTheDocument();
    expect(recentPanel()).toBeNull();
  });

  it("one conversation: New Conversation, the conversation, and View All", async () => {
    const user = userEvent.setup();
    renderShell(mockService(1));
    await user.click(launcher()!);
    const panel = recentPanel()!;
    expect(within(panel).getByRole("button", { name: "New Conversation" })).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: "View All Conversations" })).toBeInTheDocument();
    expect(recentRows()).toHaveLength(1);
    expect(recentRows()[0]).toHaveAccessibleName(/^Chat 1, with Tessa, /);
    expect(selector()).toBeNull();
  });

  it("five conversations: lists all five, most recent first", async () => {
    const user = userEvent.setup();
    renderShell(mockService(5));
    await user.click(launcher()!);
    expect(rowTitles()).toEqual(["Chat 2", "Chat 4", "Chat 1", "Chat 3", "Chat 5"]);
  });

  it("more than five: only the five most recent, ordered by latest activity, without message excerpts", async () => {
    const user = userEvent.setup();
    renderShell(mockService(7));
    await user.click(launcher()!);
    expect(rowTitles()).toEqual(["Chat 2", "Chat 4", "Chat 6", "Chat 1", "Chat 3"]);
    // Title, companion and date are shown; the latest-message excerpt is not.
    const panel = recentPanel()!;
    expect(within(panel).getAllByText("Romy").length).toBeGreaterThan(0);
    expect(within(panel).queryByText(SECRET_PREVIEW)).toBeNull();
  });
});

describe("Quick chat launcher: actions (desktop)", () => {
  it("selecting resumes the same conversation with its history, companion and title — nothing created", async () => {
    const user = userEvent.setup();
    const service = mockService(3);
    renderShell(service);
    const createSpy = vi.spyOn(service, "createConversation");
    await user.click(launcher()!);
    await user.click(within(recentPanel()!).getByRole("button", { name: /^Chat 2, with Romy/ }));

    const panel = await screen.findByRole("dialog", { name: "Quick chat with Romy" });
    expect(within(panel).getByRole("region", { name: "Conversation with Romy: Chat 2" })).toBeInTheDocument();
    expect(within(panel).getByText("History for Chat 2")).toBeInTheDocument();
    expect(within(panel).queryByText("History for Chat 1")).toBeNull();
    expect(within(panel).queryByRole("group", { name: "Suggested conversation starters" })).toBeNull();
    expect(createSpy).not.toHaveBeenCalled();
    expect(service.getSnapshot().conversations).toHaveLength(3);

    // Messages go to the original conversation id.
    await user.type(within(panel).getByRole("textbox", { name: "Message Romy" }), "Continuing{Enter}");
    await waitFor(() => expect(service.getSnapshot().messagesById.c2.map((m) => m.content)).toContain("Continuing"));
  });

  it("New Conversation opens the existing companion selector and the welcome flow", async () => {
    const user = userEvent.setup();
    const service = mockService(2);
    renderShell(service);
    await user.click(launcher()!);
    await user.click(within(recentPanel()!).getByRole("button", { name: "New Conversation" }));
    const dialog = await screen.findByRole("dialog", { name: "Start a Conversation" });
    expect(recentPanel()).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: "Bianca" }));
    await user.click(within(dialog).getByRole("button", { name: /start chat with bianca/i }));
    const panel = await screen.findByRole("dialog", { name: "Quick chat with Bianca" });
    expect(within(panel).getByText(/Hi, I’m Bianca\./)).toBeInTheDocument();
    expect(within(panel).getByRole("group", { name: "Suggested conversation starters" })).toBeInTheDocument();
    expect(service.getSnapshot().conversations).toHaveLength(3);
  });

  it("View All Conversations goes to /app/conversations", async () => {
    const user = userEvent.setup();
    renderShell(mockService(2));
    await user.click(launcher()!);
    await user.click(within(recentPanel()!).getByRole("button", { name: "View All Conversations" }));
    expect(location()).toBe("/app/conversations");
    expect(screen.getByText("Conversations page")).toBeInTheDocument();
    expect(recentPanel()).toBeNull();
    expect(launcher()).toBeNull(); // hidden on Conversations pages, as before
  });

  it("Escape and Close dismiss the launcher and return focus; the resume chip and current thread are kept", async () => {
    const user = userEvent.setup();
    renderShell(mockService(3));
    await user.click(launcher()!);
    expect(within(recentPanel()!).getByRole("button", { name: "New Conversation" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(recentPanel()).toBeNull();
    expect(launcher()).toHaveFocus();

    // Open a thread, minimize: the chip resumes it; the launcher marks it as current.
    await user.click(launcher()!);
    await user.click(within(recentPanel()!).getByRole("button", { name: /^Chat 3, with Frankie/ }));
    const panel = await screen.findByRole("dialog", { name: "Quick chat with Frankie" });
    await user.click(within(panel).getByRole("button", { name: "Minimize chat" }));
    expect(screen.getByRole("button", { name: "Resume chat with Frankie" })).toBeInTheDocument();

    await user.click(launcher()!);
    expect(within(recentPanel()!).getByRole("button", { name: /^Chat 3, with Frankie, .*, current quick chat$/ })).toBeInTheDocument();
    await user.click(within(recentPanel()!).getByRole("button", { name: "Close quick chat" }));
    expect(recentPanel()).toBeNull();
    await user.click(screen.getByRole("button", { name: "Resume chat with Frankie" }));
    const resumed = screen.getByRole("dialog", { name: "Quick chat with Frankie" });
    expect(within(resumed).getByText("History for Chat 3")).toBeInTheDocument();
    // Existing controls still work.
    await user.click(within(resumed).getByRole("button", { name: "Open in Conversations" }));
    expect(location()).toBe("/app/conversations/c3");
  });

  it("is keyboard operable: New Conversation focused, Tab to a recent chat, Enter opens it", async () => {
    const user = userEvent.setup();
    renderShell(mockService(3));
    launcher()!.focus();
    await user.keyboard("{Enter}");
    expect(within(recentPanel()!).getByRole("button", { name: "New Conversation" })).toHaveFocus();
    await user.tab();
    expect(recentRows()[0]).toHaveFocus();
    await user.tab();
    expect(recentRows()[1]).toHaveFocus();
    await user.keyboard("{Enter}");
    const panel = await screen.findByRole("dialog", { name: "Quick chat with Tessa" });
    expect(within(panel).getByText("History for Chat 1")).toBeInTheDocument();
  });

  it("uses the compact (content-height) frame on desktop and the full height for a thread", async () => {
    const user = userEvent.setup();
    renderShell(mockService(2));
    await user.click(launcher()!);
    const frame = recentPanel()!;
    expect(frame).toHaveClass("fixed", "bottom-6", "right-6", "z-[45]", "max-h-[min(40rem,calc(100dvh-7.5rem))]");
    expect(frame.className).not.toMatch(/(^|\s)h-\[min\(40rem/);
    await user.click(recentRows()[0]);
    const thread = await screen.findByRole("dialog", { name: /^Quick chat with / });
    expect(thread).toHaveClass("h-[min(40rem,calc(100dvh-7.5rem))]");
  });
});

describe("Quick chat launcher on mobile (bottom sheet)", () => {
  beforeEach(() => stubMatchMedia({ [DESKTOP_QUERY]: false }));

  it("opens as a modal sheet above the bottom nav, sized to content; selecting and Escape work", async () => {
    const user = userEvent.setup();
    renderShell(mockService(3));
    await user.click(launcher()!);
    const sheet = recentPanel()!;
    expect(sheet).toHaveClass("fixed", "bottom-0", "z-[56]", "solace-app", "max-h-[min(88dvh,46rem)]");
    // Short landscape phones: the cap grows to the full height instead of a fixed 88dvh.
    expect(sheet.className).toContain("max-lg:[@media(max-height:480px)]:max-h-[100dvh]");
    await waitFor(() => expect(within(sheet).getByRole("button", { name: "New Conversation" })).toHaveFocus());

    await user.click(within(sheet).getByRole("button", { name: /^Chat 2, with Romy/ }));
    const thread = await screen.findByRole("dialog", { name: "Quick chat with Romy" });
    expect(thread).toHaveClass("h-[min(88dvh,46rem)]");
    expect(within(thread).getByText("History for Chat 2")).toBeInTheDocument();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Quick chat with Romy" })).toBeNull());
    expect(screen.getByRole("button", { name: "Resume chat with Romy" })).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------------------------
// API service (fetch double)
// ---------------------------------------------------------------------------------------------

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

const apiSummary = (id: string, title: string, companion: string, age: number) => ({
  id,
  companion_key: companion,
  title,
  preview: SECRET_PREVIEW,
  created_at: minutesAgo(500),
  updated_at: minutesAgo(age),
  last_message_at: minutesAgo(age),
});
const apiMessage = (id: string, conversationId: string, role: "user" | "assistant", content: string, age: number) => ({
  id,
  conversation_id: conversationId,
  role,
  content,
  status: "complete" as const,
  created_at: minutesAgo(age),
});

const A_ID = "aaaaaaaa-1111-4111-8111-000000000001";
const B_ID = "bbbbbbbb-2222-4222-8222-000000000002";
const API_LIST = [apiSummary(A_ID, "Sleep worries", "Sara Mitchell", 5), apiSummary(B_ID, "Work stress", "Maya Chen", 15)];
const API_MESSAGES: Record<string, ReturnType<typeof apiMessage>[]> = {
  [A_ID]: [apiMessage("a1", A_ID, "user", "I keep waking at 3am", 6), apiMessage("a2", A_ID, "assistant", "That sounds tiring.", 5)],
  [B_ID]: [apiMessage("b1", B_ID, "user", "Deadlines are piling up", 16), apiMessage("b2", B_ID, "assistant", "Let’s untangle them.", 15)],
};

interface ApiOptions {
  list?: () => Promise<Response>;
  messages?: (id: string) => Promise<Response>;
  stream?: (id: string, init: RequestInit) => Response;
  /** POST /conversations (start a conversation). */
  create?: (init: RequestInit) => Response;
}

function apiService(options: ApiOptions = {}) {
  const calls: Array<{ method: string; url: string }> = [];
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    const method = init.method ?? "GET";
    calls.push({ method, url });
    const messagesMatch = url.match(/\/conversations\/([^/?]+)\/messages(\?|$)/);
    if (method === "POST" && messagesMatch && options.stream) return options.stream(messagesMatch[1], init);
    if (method === "POST" && /\/conversations$/.test(url) && options.create) return options.create(init);
    if (method !== "GET") return json({ code: "UNEXPECTED" }, 500);
    if (url.includes("/conversations?limit=")) return options.list ? options.list() : json({ items: API_LIST, next_cursor: null });
    if (messagesMatch) {
      if (options.messages) return options.messages(messagesMatch[1]);
      const items = API_MESSAGES[messagesMatch[1]];
      return items ? json({ items, next_cursor: null }) : json({ code: "CONVERSATION_NOT_FOUND" }, 404);
    }
    const one = url.match(/\/conversations\/([^/?]+)$/);
    if (one) {
      const found = API_LIST.find((c) => c.id === one[1]);
      return found ? json(found) : json({ code: "CONVERSATION_NOT_FOUND" }, 404);
    }
    return json({ code: "UNEXPECTED" }, 500);
  });
  const service = createApiConversationService({
    ownerId: "member-1",
    apiBase: "/api",
    fetchImpl: fetchImpl as unknown as typeof fetch,
    getAccessToken: async () => "token-1",
  });
  return { service, calls, posts: () => calls.filter((c) => c.method === "POST") };
}

describe("Quick chat launcher with the API service", () => {
  it("shows loading (not 'no history') until the list arrives, then the recent chats", async () => {
    const user = userEvent.setup();
    const gate = deferred();
    const { service, posts } = apiService({ list: async () => (await gate.promise, json({ items: API_LIST, next_cursor: null })) });
    renderShell(service);
    await user.click(launcher()!);
    expect(within(recentPanel()!).getByTestId("quick-chat-recent-loading")).toBeInTheDocument();
    expect(within(recentPanel()!).getByText("Loading your conversations…")).toBeInTheDocument();
    expect(selector()).toBeNull();
    expect(within(recentPanel()!).queryByText("No conversations yet.")).toBeNull();

    await act(async () => gate.resolve());
    await waitFor(() => expect(rowTitles()).toEqual(["Sleep worries", "Work stress"]));
    expect(posts()).toEqual([]);
  });

  it("goes on to the companion selector only after the list has loaded empty", async () => {
    const user = userEvent.setup();
    const gate = deferred();
    const { service, posts } = apiService({ list: async () => (await gate.promise, json({ items: [], next_cursor: null })) });
    renderShell(service);
    await user.click(launcher()!);
    expect(selector()).toBeNull();
    await act(async () => gate.resolve());
    expect(await screen.findByRole("dialog", { name: "Start a Conversation" })).toBeInTheDocument();
    expect(recentPanel()).toBeNull();
    expect(posts()).toEqual([]); // nothing created automatically
  });

  it("a failed load shows Retry, creates nothing, and Retry loads the list", async () => {
    const user = userEvent.setup();
    let fail = true;
    const { service, posts } = apiService({
      list: async () => (fail ? json({ code: "INTERNAL" }, 500) : json({ items: API_LIST, next_cursor: null })),
    });
    renderShell(service);
    await user.click(launcher()!);
    const alert = await within(recentPanel()!).findByRole("alert");
    expect(alert).toHaveTextContent("We couldn’t load your conversations.");
    expect(selector()).toBeNull();
    expect(posts()).toEqual([]);

    fail = false;
    await user.click(within(alert).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(rowTitles()).toEqual(["Sleep worries", "Work stress"]));
    expect(posts()).toEqual([]);
  });

  it("resumes saved history: loading first, then the stored messages — never the welcome prompts", async () => {
    const user = userEvent.setup();
    const gate = deferred();
    const { service, posts, calls } = apiService({
      messages: async (id) => (await gate.promise, json({ items: API_MESSAGES[id], next_cursor: null })),
    });
    renderShell(service);
    await user.click(launcher()!);
    await waitFor(() => expect(recentRows()).toHaveLength(2));
    await user.click(within(recentPanel()!).getByRole("button", { name: /^Work stress, with Tessa/ }));

    let panel = await screen.findByRole("dialog", { name: "Quick chat with Tessa" });
    expect(within(panel).getByText("Loading your conversation…")).toBeInTheDocument();
    expect(within(panel).getByText("Work stress")).toBeInTheDocument();
    expect(within(panel).queryByRole("group", { name: "Suggested conversation starters" })).toBeNull();
    expect(within(panel).queryByRole("textbox")).toBeNull();

    await act(async () => gate.resolve());
    panel = await screen.findByRole("dialog", { name: "Quick chat with Tessa" });
    expect(await within(panel).findByText("Deadlines are piling up")).toBeInTheDocument();
    expect(within(panel).getByText("Let’s untangle them.")).toBeInTheDocument();
    expect(within(panel).getByRole("region", { name: "Conversation with Tessa: Work stress" })).toBeInTheDocument();
    expect(within(panel).queryByText("I keep waking at 3am")).toBeNull(); // no mixing between threads
    expect(within(panel).queryByRole("group", { name: "Suggested conversation starters" })).toBeNull();
    expect(calls.some((c) => c.url.endsWith(`/conversations/${B_ID}/messages?limit=100`))).toBe(true);
    expect(posts()).toEqual([]);
  });

  it("a conversation deleted elsewhere shows 'not available', leaves the list, and creates nothing", async () => {
    const user = userEvent.setup();
    const { service, posts } = apiService({
      messages: async (id) => (id === A_ID ? json({ code: "CONVERSATION_NOT_FOUND" }, 404) : json({ items: API_MESSAGES[id], next_cursor: null })),
    });
    renderShell(service);
    await user.click(launcher()!);
    await waitFor(() => expect(recentRows()).toHaveLength(2));
    await user.click(within(recentPanel()!).getByRole("button", { name: /^Sleep worries/ }));

    const panel = await screen.findByRole("dialog", { name: "Quick chat with Romy" });
    expect(await within(panel).findByText("This conversation isn’t available")).toBeInTheDocument();
    expect(within(panel).queryByRole("textbox")).toBeNull();

    await user.click(within(panel).getByRole("button", { name: "Back to recent chats" }));
    expect(rowTitles()).toEqual(["Work stress"]);
    // Minimized, the missing thread offers no resume chip.
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("button", { name: /Resume chat/ })).toBeNull();
    expect(posts()).toEqual([]);
  });

  it("a failed history load offers Retry", async () => {
    const user = userEvent.setup();
    let fail = true;
    const { service } = apiService({
      messages: async (id) => (fail ? json({ code: "INTERNAL" }, 500) : json({ items: API_MESSAGES[id], next_cursor: null })),
    });
    renderShell(service);
    await user.click(launcher()!);
    await waitFor(() => expect(recentRows()).toHaveLength(2));
    await user.click(within(recentPanel()!).getByRole("button", { name: /^Sleep worries/ }));
    const panel = await screen.findByRole("dialog", { name: "Quick chat with Romy" });
    expect(await within(panel).findByText("We couldn’t load this conversation.")).toBeInTheDocument();
    fail = false;
    await user.click(within(panel).getByRole("button", { name: "Retry" }));
    expect(await within(panel).findByText("I keep waking at 3am")).toBeInTheDocument();
  });

  it("switching conversations during a streamed reply never puts that reply in the other thread", async () => {
    const user = userEvent.setup();
    let finish!: () => void;
    const enc = new TextEncoder();
    const sse = (event: string, data: unknown) => enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    const { service } = apiService({
      stream: (id, init) => {
        const body = JSON.parse(String(init.body)) as { content: string };
        const user = apiMessage("u-new", id, "user", body.content, 0);
        const reply = apiMessage("r-new", id, "assistant", "Late reply for Sleep worries", 0);
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(sse("start", { user_message: user }));
              controller.enqueue(sse("delta", { text: "Late reply" }));
              finish = () => {
                controller.enqueue(sse("done", { user_message: user, assistant_message: reply }));
                controller.close();
              };
            },
          }),
          { status: 200, headers: { "Content-Type": "text/event-stream" } }
        );
      },
    });
    renderShell(service);
    await user.click(launcher()!);
    await waitFor(() => expect(recentRows()).toHaveLength(2));
    await user.click(within(recentPanel()!).getByRole("button", { name: /^Sleep worries/ }));
    let panel = await screen.findByRole("dialog", { name: "Quick chat with Romy" });
    await user.type(await within(panel).findByRole("textbox", { name: "Message Romy" }), "Still awake{Enter}");
    // The reply is streaming in (the API service swaps "typing" for a growing streaming message).
    const streamingIn = (id: string) => service.getSnapshot().messagesById[id]?.some((m) => m.status === "streaming");
    await waitFor(() => expect(streamingIn(A_ID)).toBe(true));

    // Mid-stream: switch to the other conversation.
    await user.click(within(panel).getByRole("button", { name: "Minimize chat" }));
    await user.click(launcher()!);
    await user.click(within(recentPanel()!).getByRole("button", { name: /^Work stress/ }));
    panel = await screen.findByRole("dialog", { name: "Quick chat with Tessa" });
    expect(await within(panel).findByText("Deadlines are piling up")).toBeInTheDocument();
    expect(within(panel).getByRole("textbox", { name: "Message Tessa" })).toBeEnabled();

    await act(async () => finish());
    await waitFor(() => expect(streamingIn(A_ID)).toBe(false));
    expect(streamingIn(B_ID)).toBeFalsy();
    const snap = service.getSnapshot();
    expect(snap.messagesById[A_ID].map((m) => m.content)).toEqual(
      expect.arrayContaining(["Still awake", "Late reply for Sleep worries"])
    );
    expect(snap.messagesById[B_ID].map((m) => m.content)).not.toContain("Late reply for Sleep worries");
    expect(snap.messagesById[B_ID].map((m) => m.content)).not.toContain("Still awake");
    expect(within(panel).queryByText(/Late reply/)).toBeNull();
    expect(within(panel).queryByText("Still awake")).toBeNull();

    // The original thread kept its reply (continuation semantics).
    await user.click(within(panel).getByRole("button", { name: "Minimize chat" }));
    await user.click(launcher()!);
    await user.click(within(recentPanel()!).getByRole("button", { name: /^Sleep worries/ }));
    panel = await screen.findByRole("dialog", { name: "Quick chat with Romy" });
    expect(await within(panel).findByText("Late reply for Sleep worries")).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------------------------
// Account isolation (real owner-scoped registry, API source, fetch answers per token)
// ---------------------------------------------------------------------------------------------

describe("Quick chat launcher: logout and account switching", () => {
  const A_USER = "aaaaaaaa-0000-4000-8000-00000000000a";
  const B_USER = "bbbbbbbb-0000-4000-8000-00000000000b";
  const A_TITLES = ["Account A chat one", "Account A chat two"];

  function installFetch(holdA?: Promise<void>) {
    const calls: Array<{ url: string; token?: string; aborted: () => boolean }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const url = String(input);
        const token = (init.headers as Record<string, string>)?.Authorization?.replace("Bearer ", "");
        const signal = init.signal;
        calls.push({ url, token, aborted: () => Boolean(signal?.aborted) });
        if (url.includes("/conversations?limit=")) {
          const items = token === "token-a" ? A_TITLES.map((t, i) => apiSummary(`a-${i}`, t, "Sara Mitchell", i + 1)) : [];
          if (token === "token-a" && holdA) {
            return new Promise<Response>((resolve, reject) => {
              signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
              void holdA.then(() => resolve(json({ items, next_cursor: null })));
            });
          }
          return json({ items, next_cursor: null });
        }
        return json({ code: "CONVERSATION_NOT_FOUND" }, 404);
      })
    );
    return calls;
  }
  const signIn = (id: string, token: string) => {
    auth.user = { id };
    auth.session = { userId: id, token };
  };
  const signOut = () => {
    auth.user = null;
    auth.session = null;
    emitAuthIdentityReset();
  };

  beforeEach(() => {
    vi.stubEnv("VITE_CONVERSATIONS_SOURCE", "api");
    resetConversationServices();
  });

  it("Account A -> logout -> Account B: the open launcher closes and B never sees A's conversations", async () => {
    const user = userEvent.setup();
    const calls = installFetch();
    signIn(A_USER, "token-a");
    const view = renderShell();
    await user.click(launcher()!);
    await waitFor(() => expect(rowTitles()).toEqual(A_TITLES));

    await act(async () => signOut());
    view.rerenderShell();
    expect(recentPanel()).toBeNull();
    expect(screen.queryByText(/Account A chat/)).toBeNull();

    await act(async () => signIn(B_USER, "token-b"));
    view.rerenderShell();
    expect(screen.queryByText(/Account A chat/)).toBeNull();
    await user.click(launcher()!);
    // B has no history: after B's own list loads, straight to the selector.
    expect(await screen.findByRole("dialog", { name: "Start a Conversation" })).toBeInTheDocument();
    expect(screen.queryByText(/Account A chat/)).toBeNull();
    expect(calls.some((c) => c.url.includes("/conversations?limit=") && c.token === "token-b")).toBe(true);
  });

  it("a late Account A list response cannot appear in Account B's launcher", async () => {
    const user = userEvent.setup();
    const hold = deferred();
    const calls = installFetch(hold.promise);
    signIn(A_USER, "token-a");
    const view = renderShell();
    await user.click(launcher()!);
    expect(within(recentPanel()!).getByTestId("quick-chat-recent-loading")).toBeInTheDocument();
    await waitFor(() => expect(calls.some((c) => c.token === "token-a")).toBe(true));

    await act(async () => signOut());
    view.rerenderShell();
    await act(async () => signIn(B_USER, "token-b"));
    view.rerenderShell();
    expect(recentPanel()).toBeNull(); // the launcher reset with the account

    await act(async () => hold.resolve()); // A's response arrives late
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText(/Account A chat/)).toBeNull();
    expect(calls.find((c) => c.token === "token-a")!.aborted()).toBe(true);

    await user.click(launcher()!);
    expect(await screen.findByRole("dialog", { name: "Start a Conversation" })).toBeInTheDocument();
    expect(screen.queryByText(/Account A chat/)).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
// "Back to chats" (thread header → recent-chats launcher)
// ---------------------------------------------------------------------------------------------

describe("Quick chat: Back to chats", () => {
  const backButton = (panel: HTMLElement) => within(panel).getByRole("button", { name: "Back to chats" });
  const header = (panel: HTMLElement) => panel.querySelector("header")!;

  async function openRow(user: ReturnType<typeof userEvent.setup>, name: RegExp, dialogName: string) {
    await user.click(within(recentPanel()!).getByRole("button", { name }));
    return screen.findByRole("dialog", { name: dialogName });
  }

  it("sits first in the header, before the avatar and name, with the existing controls kept", async () => {
    const user = userEvent.setup();
    renderShell(mockService(2));
    await user.click(launcher()!);
    const panel = await openRow(user, /^Chat 2, with Romy/, "Quick chat with Romy");
    const back = backButton(panel);
    const head = header(panel);
    expect(head.firstElementChild).toBe(back);
    expect(back.nextElementSibling?.querySelector("img, span")).not.toBeNull(); // the avatar follows
    expect(within(head).getByRole("heading", { name: "Romy" })).toBeInTheDocument();
    for (const name of ["Minimize chat", "Open in Conversations", "Close chat"]) {
      expect(within(head).getByRole("button", { name })).toBeInTheDocument();
    }
    expect(back).toHaveAttribute("title", "Back to chats");
    expect(back).toHaveClass("shrink-0", "rounded-full", "focus-visible:ring-2");
    expect(back.querySelector("svg")).toHaveClass("lucide-arrow-left");
    expect(back.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    // The name truncates instead of pushing the controls out of the header.
    expect(within(head).getByRole("heading", { name: "Romy" })).toHaveClass("truncate");
    expect(within(head).getByRole("heading", { name: "Romy" }).parentElement).toHaveClass("min-w-0", "flex-1");
  });

  it("from an existing conversation: back to the launcher, nothing created, history kept, reopen the same one", async () => {
    const user = userEvent.setup();
    const service = mockService(7);
    renderShell(service);
    const createSpy = vi.spyOn(service, "createConversation");
    await user.click(launcher()!);
    let panel = await openRow(user, /^Chat 3, with Frankie/, "Quick chat with Frankie");
    await user.type(within(panel).getByRole("textbox", { name: "Message Frankie" }), "Before going back{Enter}");
    await waitFor(() => expect(service.getSnapshot().typingIds).toEqual([]));

    await user.click(backButton(panel));
    const launcherPanel = recentPanel()!;
    expect(screen.queryByRole("dialog", { name: "Quick chat with Frankie" })).toBeNull();
    expect(within(launcherPanel).getByRole("button", { name: "New Conversation" })).toHaveFocus();
    expect(within(launcherPanel).getByRole("button", { name: "View All Conversations" })).toBeInTheDocument();
    expect(recentRows()).toHaveLength(5);
    // Messaging moved it to the top; it is marked as the current quick chat.
    expect(recentRows()[0]).toHaveAccessibleName(/^Chat 3, with Frankie, .*, current quick chat$/);
    expect(createSpy).not.toHaveBeenCalled();

    panel = await openRow(user, /^Chat 3, with Frankie/, "Quick chat with Frankie");
    expect(within(panel).getByText("History for Chat 3")).toBeInTheDocument();
    expect(within(panel).getByText("Before going back")).toBeInTheDocument();
    expect(within(panel).getByRole("region", { name: "Conversation with Frankie: Chat 3" })).toBeInTheDocument();
    expect(service.getSnapshot().conversations).toHaveLength(7);
  });

  it("from a newly created conversation: it is listed as current and is not created twice", async () => {
    const user = userEvent.setup();
    const service = mockService(0);
    renderShell(service);
    const createSpy = vi.spyOn(service, "createConversation");
    await user.click(launcher()!);
    const dialog = await screen.findByRole("dialog", { name: "Start a Conversation" });
    await user.click(within(dialog).getByRole("button", { name: "Bianca" }));
    await user.click(within(dialog).getByRole("button", { name: /start chat with bianca/i }));
    const panel = await screen.findByRole("dialog", { name: "Quick chat with Bianca" });

    await user.click(backButton(panel));
    expect(rowTitles()).toEqual(["New chat with Bianca"]);
    expect(recentRows()[0]).toHaveAccessibleName(/current quick chat$/);
    expect(createSpy).toHaveBeenCalledTimes(1);

    const reopened = await openRow(user, /^New chat with Bianca/, "Quick chat with Bianca");
    expect(within(reopened).getByText(/Hi, I’m Bianca\./)).toBeInTheDocument();
    expect(createSpy).toHaveBeenCalledTimes(1);
  });

  it("switches to another conversation without mixing histories; minimize, resume and expand still work", async () => {
    const user = userEvent.setup();
    renderShell(mockService(3));
    await user.click(launcher()!);
    let panel = await openRow(user, /^Chat 1, with Tessa/, "Quick chat with Tessa");
    await user.click(backButton(panel));
    panel = await openRow(user, /^Chat 2, with Romy/, "Quick chat with Romy");
    expect(within(panel).getByText("History for Chat 2")).toBeInTheDocument();
    expect(within(panel).queryByText("History for Chat 1")).toBeNull();

    await user.click(within(panel).getByRole("button", { name: "Minimize chat" }));
    await user.click(screen.getByRole("button", { name: "Resume chat with Romy" }));
    panel = screen.getByRole("dialog", { name: "Quick chat with Romy" });
    await user.click(within(panel).getByRole("button", { name: "Open in Conversations" }));
    expect(location()).toBe("/app/conversations/c2");
  });

  it("during an active reply: the reply continues in its own conversation and doesn't change the view", async () => {
    const user = userEvent.setup();
    const service = createMockConversationService({
      ownerId: "member-1",
      seed: seedOf(3),
      createDelayMs: 0,
      replyDelayMs: 400,
    });
    renderShell(service);
    await user.click(launcher()!);
    let panel = await openRow(user, /^Chat 1, with Tessa/, "Quick chat with Tessa");
    await user.type(within(panel).getByRole("textbox", { name: "Message Tessa" }), "Are you there?{Enter}");
    expect(service.getSnapshot().typingIds).toContain("c1");

    await user.click(backButton(panel)); // mid-reply
    expect(recentPanel()).not.toBeNull();
    expect(service.getSnapshot().typingIds).toContain("c1"); // not cancelled

    await waitFor(() => expect(service.getSnapshot().typingIds).toEqual([]), { timeout: 3000 });
    const c1 = service.getSnapshot().messagesById.c1;
    expect(c1.at(-1)).toMatchObject({ role: "assistant", conversationId: "c1", status: "complete" });
    expect(service.getSnapshot().messagesById.c2.map((m) => m.content)).toEqual(["History for Chat 2", "Reply in Chat 2"]);
    // The finished reply did not reopen or switch the window.
    expect(recentPanel()).not.toBeNull();
    expect(screen.queryByRole("dialog", { name: /^Quick chat with / })).toBeNull();

    panel = await openRow(user, /^Chat 1, with Tessa/, "Quick chat with Tessa");
    expect(within(panel).getByText(c1.at(-1)!.content)).toBeInTheDocument();
  });

  it("during an active API stream: going back leaves the stream running and it lands only in its thread", async () => {
    const user = userEvent.setup();
    let finish!: () => void;
    let streamSignal: AbortSignal | undefined;
    const enc = new TextEncoder();
    const sse = (event: string, data: unknown) => enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    const { service } = apiService({
      stream: (id, init) => {
        streamSignal = init.signal ?? undefined;
        const body = JSON.parse(String(init.body)) as { content: string };
        const sent = apiMessage("u-back", id, "user", body.content, 0);
        const reply = apiMessage("r-back", id, "assistant", "Reply after going back", 0);
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(sse("start", { user_message: sent }));
              controller.enqueue(sse("delta", { text: "Reply" }));
              finish = () => {
                controller.enqueue(sse("done", { user_message: sent, assistant_message: reply }));
                controller.close();
              };
            },
          }),
          { status: 200, headers: { "Content-Type": "text/event-stream" } }
        );
      },
    });
    renderShell(service);
    await user.click(launcher()!);
    await waitFor(() => expect(recentRows()).toHaveLength(2));
    const panel = await openRow(user, /^Work stress/, "Quick chat with Tessa");
    await user.type(await within(panel).findByRole("textbox", { name: "Message Tessa" }), "One more thing{Enter}");
    const streaming = () => service.getSnapshot().messagesById[B_ID]?.some((m) => m.status === "streaming");
    await waitFor(() => expect(streaming()).toBe(true));

    await user.click(backButton(panel));
    expect(recentPanel()).not.toBeNull();
    expect(streamSignal?.aborted).toBe(false);

    await act(async () => finish());
    await waitFor(() => expect(streaming()).toBe(false));
    expect(service.getSnapshot().messagesById[B_ID].map((m) => m.content)).toContain("Reply after going back");
    expect(service.getSnapshot().messagesById[A_ID] ?? []).toEqual([]); // never touched the other thread
    expect(recentPanel()).not.toBeNull();
  });

  it("with no conversations left (the only one was deleted elsewhere), Back goes to the companion selector", async () => {
    const user = userEvent.setup();
    const { service, posts } = apiService({
      list: async () => json({ items: [API_LIST[0]], next_cursor: null }),
      messages: async () => json({ code: "CONVERSATION_NOT_FOUND" }, 404),
    });
    renderShell(service);
    await user.click(launcher()!);
    await waitFor(() => expect(recentRows()).toHaveLength(1));
    const panel = await openRow(user, /^Sleep worries/, "Quick chat with Romy");
    expect(await within(panel).findByText("This conversation isn’t available")).toBeInTheDocument();

    await user.click(backButton(panel));
    expect(await screen.findByRole("dialog", { name: "Start a Conversation" })).toBeInTheDocument();
    expect(recentPanel()).toBeNull();
    expect(posts()).toEqual([]);
  });

  it("conversations deleted while away are not offered; deleting the current one keeps the launcher open", async () => {
    const user = userEvent.setup();
    const service = mockService(3);
    renderShell(service);
    await user.click(launcher()!);
    const panel = await openRow(user, /^Chat 1, with Tessa/, "Quick chat with Tessa");
    await user.click(backButton(panel));

    await act(() => service.deleteConversation("c2"));
    expect(rowTitles()).toEqual(["Chat 1", "Chat 3"]);
    await act(() => service.deleteConversation("c1")); // the current quick-chat thread
    expect(rowTitles()).toEqual(["Chat 3"]);
    expect(recentPanel()).not.toBeNull();
    expect(screen.queryByRole("button", { name: /Resume chat/ })).toBeNull();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("button", { name: /Resume chat/ })).toBeNull();
  });

  it("when history must be reloaded, Back shows loading then the list (after a failed first load)", async () => {
    const user = userEvent.setup();
    let attempt = 0;
    const gate = deferred();
    const created = apiSummary("cccccccc-3333-4333-8333-000000000003", "New chat with Bianca", "Bianca", 0);
    const { service } = apiService({
      list: async () => {
        attempt += 1;
        if (attempt === 1) return json({ code: "INTERNAL" }, 500);
        await gate.promise;
        return json({ items: [created, ...API_LIST], next_cursor: null });
      },
      create: () => json(created, 201),
    });
    renderShell(service);
    await user.click(launcher()!);
    await within(recentPanel()!).findByRole("alert");
    await user.click(within(recentPanel()!).getByRole("button", { name: "New Conversation" }));
    const dialog = await screen.findByRole("dialog", { name: "Start a Conversation" });
    await user.click(within(dialog).getByRole("button", { name: "Bianca" }));
    await user.click(within(dialog).getByRole("button", { name: /start chat with bianca/i }));
    const panel = await screen.findByRole("dialog", { name: "Quick chat with Bianca" });

    await user.click(backButton(panel));
    expect(within(recentPanel()!).getByTestId("quick-chat-recent-loading")).toBeInTheDocument();
    await act(async () => gate.resolve());
    await waitFor(() => expect(rowTitles()).toEqual(["New chat with Bianca", "Sleep worries", "Work stress"]));
    expect(recentRows()[0]).toHaveAccessibleName(/current quick chat$/);
  });

  it("is keyboard and screen-reader friendly; Escape still minimizes", async () => {
    const user = userEvent.setup();
    renderShell(mockService(3));
    await user.click(launcher()!);
    const panel = await openRow(user, /^Chat 2, with Romy/, "Quick chat with Romy");
    const back = within(panel).getByRole("button", { name: "Back to chats" });
    back.focus();
    await user.keyboard("{Enter}");
    expect(within(recentPanel()!).getByRole("button", { name: "New Conversation" })).toHaveFocus();
    await user.tab();
    await user.keyboard("{Enter}"); // first recent row (Chat 2) via keyboard
    const reopened = await screen.findByRole("dialog", { name: "Quick chat with Romy" });
    within(reopened).getByRole("button", { name: "Back to chats" }).focus();
    await user.keyboard(" "); // Space activates too
    expect(recentPanel()).not.toBeNull();
    await user.keyboard("{Escape}");
    expect(recentPanel()).toBeNull();
    expect(screen.getByRole("button", { name: "Resume chat with Romy" })).toBeInTheDocument();
  });

  describe("on mobile", () => {
    beforeEach(() => stubMatchMedia({ [DESKTOP_QUERY]: false }));

    it("the sheet header has Back first and returns to the launcher inside the same sheet", async () => {
      const user = userEvent.setup();
      renderShell(mockService(3));
      await user.click(launcher()!);
      const sheet = await openRow(user, /^Chat 1, with Tessa/, "Quick chat with Tessa");
      expect(sheet).toHaveClass("z-[56]", "h-[min(88dvh,46rem)]");
      expect(header(sheet).firstElementChild).toBe(backButton(sheet));
      await user.click(backButton(sheet));
      const launcherSheet = recentPanel()!;
      expect(launcherSheet).toHaveClass("z-[56]", "max-h-[min(88dvh,46rem)]");
      await waitFor(() => expect(within(launcherSheet).getByRole("button", { name: "New Conversation" })).toHaveFocus());
      expect(recentRows()).toHaveLength(3);
    });
  });
});

describe("Quick chat: Back to chats across accounts", () => {
  const A_USER = "aaaaaaaa-0000-4000-8000-00000000000a";
  const B_USER = "bbbbbbbb-0000-4000-8000-00000000000b";
  const A_CHAT = "aaaaaaaa-5555-4555-8555-000000000005";

  beforeEach(() => {
    vi.stubEnv("VITE_CONVERSATIONS_SOURCE", "api");
    resetConversationServices();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const url = String(input);
        const token = (init.headers as Record<string, string>)?.Authorization?.replace("Bearer ", "");
        if (url.includes("/conversations?limit=")) {
          const items = token === "token-a" ? [apiSummary(A_CHAT, "Account A private chat", "Sara Mitchell", 1)] : [];
          return json({ items, next_cursor: null });
        }
        if (token === "token-a" && url.includes(`/conversations/${A_CHAT}/messages`)) {
          return json({ items: [apiMessage("am1", A_CHAT, "user", "Account A private message", 2)], next_cursor: null });
        }
        return json({ code: "CONVERSATION_NOT_FOUND" }, 404);
      })
    );
  });

  it("after Back, switching account closes everything and B never sees A's chats or messages", async () => {
    const user = userEvent.setup();
    auth.user = { id: A_USER };
    auth.session = { userId: A_USER, token: "token-a" };
    const view = renderShell();
    await user.click(launcher()!);
    await waitFor(() => expect(rowTitles()).toEqual(["Account A private chat"]));
    const panel = await (async () => {
      await user.click(within(recentPanel()!).getByRole("button", { name: /^Account A private chat/ }));
      return screen.findByRole("dialog", { name: "Quick chat with Romy" });
    })();
    expect(await within(panel).findByText("Account A private message")).toBeInTheDocument();
    await user.click(within(panel).getByRole("button", { name: "Back to chats" }));
    expect(rowTitles()).toEqual(["Account A private chat"]);

    await act(async () => {
      auth.user = null;
      auth.session = null;
      emitAuthIdentityReset();
    });
    view.rerenderShell();
    expect(recentPanel()).toBeNull();
    await act(async () => {
      auth.user = { id: B_USER };
      auth.session = { userId: B_USER, token: "token-b" };
    });
    view.rerenderShell();
    expect(screen.queryByText(/Account A private/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Resume chat/ })).toBeNull();

    await user.click(launcher()!);
    expect(await screen.findByRole("dialog", { name: "Start a Conversation" })).toBeInTheDocument();
    expect(screen.queryByText(/Account A private/)).toBeNull();
  });
});
