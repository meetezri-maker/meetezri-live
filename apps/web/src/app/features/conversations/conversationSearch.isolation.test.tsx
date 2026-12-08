/**
 * Conversation search across sign-out and account switching (API mode, page stays mounted).
 *
 * The Conversations page is NOT remounted between accounts here, so the search field keeps its
 * text: this is the hardest case for the search hook (same component, new owner's service).
 * Synthetic ids and content; fetch and Supabase are mocked.
 */
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({
  user: null as null | { id: string },
  session: null as null | { userId: string; token: string },
}));

vi.mock("@/app/contexts/AuthContext", () => ({
  useAuth: () => ({ user: auth.user }),
}));

vi.mock("@/lib/supabase", () => ({
  supabase: {
    auth: {
      getSession: async () => ({
        data: {
          session: auth.session ? { access_token: auth.session.token, user: { id: auth.session.userId } } : null,
        },
      }),
    },
  },
}));

import { emitAuthIdentityReset } from "@/lib/authIdentityEvents";
import { ConversationsPage } from "./ConversationsPage";
import { resetConversationServices } from "./ConversationsServiceContext";
import { CONVERSATIONS_ROUTE_PATTERN } from "./conversationsFlag";
import { stubMatchMedia } from "./testUtils";

vi.setConfig({ testTimeout: 20000 });
const SLOW = { timeout: 8000 };

const A = "aaaaaaaa-0000-4000-8000-00000000000a";
const B = "bbbbbbbb-0000-4000-8000-00000000000b";
const T0 = "2026-11-24T10:00:00.000Z";
const A_CONV = "11111111-0000-4000-8000-000000000001";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const aHit = {
  id: A_CONV,
  companion_key: "Sara Mitchell",
  title: "Account A private chat",
  created_at: T0,
  updated_at: T0,
  last_message_at: T0,
  title_match: false,
  match: { message_id: "22222222-0000-4000-8000-000000000001", role: "user", snippet: "A's secret about sleep", created_at: T0 },
};

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

/** Answers per bearer token; can hold A's search responses; records abort state. */
function installFetch(opts: { holdSearchForA?: boolean } = {}) {
  const held = deferred<void>();
  const searches: Array<{ token?: string; q: string; aborted: () => boolean }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input);
      const token = (init.headers as Record<string, string>)?.Authorization?.replace("Bearer ", "");
      const signal = init.signal;
      if (url.includes("/conversations?limit=")) return json({ items: [], next_cursor: null });
      if (url.endsWith("/conversations/search") && init.method === "POST") {
        const q = JSON.parse(String(init.body)).q as string;
        searches.push({ token, q, aborted: () => Boolean(signal?.aborted) });
        const body = token === "token-a" ? { items: [aHit], next_cursor: null } : { items: [], next_cursor: null };
        if (opts.holdSearchForA && token === "token-a") {
          return new Promise<Response>((resolve, reject) => {
            signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
            held.promise.then(() => resolve(json(body)));
          });
        }
        return json(body);
      }
      return json({ code: "CONVERSATION_NOT_FOUND" }, 404);
    })
  );
  return { searches, release: () => held.resolve() };
}

function signIn(userId: string, token: string) {
  auth.user = { id: userId };
  auth.session = { userId, token };
}
function signOut() {
  auth.user = null;
  auth.session = null;
  emitAuthIdentityReset();
}

const tree = () => (
  <MemoryRouter initialEntries={["/app/conversations"]}>
    <Routes>
      <Route path={CONVERSATIONS_ROUTE_PATTERN} element={<ConversationsPage />} />
    </Routes>
  </MemoryRouter>
);

beforeEach(() => {
  vi.stubEnv("VITE_CONVERSATIONS_SOURCE", "api");
  stubMatchMedia({ "(min-width: 1024px)": true, "(min-width: 1280px)": true });
  resetConversationServices();
  auth.user = null;
  auth.session = null;
});

afterEach(() => {
  resetConversationServices();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("search across logout and account switching (page stays mounted)", () => {
  it("logout cancels a pending search; its late answer never appears, not even for the next account", async () => {
    const { searches, release } = installFetch({ holdSearchForA: true });
    signIn(A, "token-a");
    const user = userEvent.setup();
    const view = render(tree());
    await user.type(screen.getByRole("searchbox", { name: "Search conversations" }), "sleep");
    await waitFor(() => expect(searches.some((s) => s.token === "token-a")).toBe(true), SLOW);
    const pendingA = searches.find((s) => s.token === "token-a")!;
    expect(pendingA.aborted()).toBe(false);

    await act(async () => signOut());
    view.rerender(tree());
    expect(pendingA.aborted()).toBe(true); // cancelled by the sign-out

    await act(async () => signIn(B, "token-b"));
    view.rerender(tree());
    // B's own search runs with B's token for the text still in the field.
    await waitFor(() => expect(searches.some((s) => s.token === "token-b" && s.q === "sleep")).toBe(true), SLOW);
    expect(await screen.findByText("No conversations match “sleep”.", {}, SLOW)).toBeInTheDocument();

    await act(async () => release()); // A's response finally arrives
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByText(/Account A private chat|secret about sleep/)).not.toBeInTheDocument();
  });

  it("A's visible results are cleared the moment the account changes", async () => {
    const { searches } = installFetch();
    signIn(A, "token-a");
    const user = userEvent.setup();
    const view = render(tree());
    await user.type(screen.getByRole("searchbox", { name: "Search conversations" }), "sleep");
    const results = await screen.findByRole("list", { name: "Search results" }, SLOW);
    expect(within(results).getByText("Account A private chat")).toBeInTheDocument();

    // Straight to B (account switch without an explicit sign-out step, e.g. another tab).
    await act(async () => {
      signIn(B, "token-b");
      emitAuthIdentityReset();
    });
    view.rerender(tree());
    // Synchronously after the switch, before B's answer: nothing of A's.
    expect(screen.queryByText(/Account A private chat|secret about sleep/)).not.toBeInTheDocument();
    await waitFor(() => expect(searches.some((s) => s.token === "token-b")).toBe(true), SLOW);
    expect(await screen.findByText("No conversations match “sleep”.", {}, SLOW)).toBeInTheDocument();
    expect(searches.filter((s) => s.token === "token-a")).toHaveLength(1);
  });
});
