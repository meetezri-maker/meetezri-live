/**
 * API conversation service — rename and delete. Mocked fetch only (no network, no AI, no Supabase).
 */
import { describe, expect, it, vi } from "vitest";
import { createApiConversationService } from "./apiConversationService";

const CONV = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const T0 = "2026-11-20T10:00:00.000Z";

const summary = (overrides: Record<string, unknown> = {}) => ({
  id: CONV,
  companion_key: "Sara Mitchell",
  title: "New chat with Romy",
  preview: "",
  created_at: T0,
  updated_at: T0,
  last_message_at: T0,
  ...overrides,
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const noContent = () => new Response(null, { status: 204 });

const ev = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

/** SSE body that sends `frames`, then stays open until the request is aborted (like real fetch). */
function openStream(frames: string[], signal: AbortSignal | null | undefined) {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const frame of frames) controller.enqueue(encoder.encode(frame));
        const fail = () => controller.error(new DOMException("aborted", "AbortError"));
        if (signal?.aborted) fail();
        else signal?.addEventListener("abort", fail, { once: true });
      },
    }),
    { status: 200, headers: { "Content-Type": "text/event-stream; charset=utf-8" } }
  );
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

type Handler = (url: string, init: RequestInit) => Response | Promise<Response>;

function setup(handlers: Record<string, Handler | Handler[]>) {
  const calls: Array<{ key: string; init: RequestInit }> = [];
  const queues = new Map<string, Handler[]>(
    Object.entries(handlers).map(([k, v]) => [k, Array.isArray(v) ? [...v] : [v]])
  );
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    const path = url.replace("https://api.example/api", "").split("?")[0];
    const key = `${init.method ?? "GET"} ${path}`;
    calls.push({ key, init });
    const queue = queues.get(key);
    if (!queue?.length) throw new Error(`unexpected request ${key}`);
    const handler = queue.length > 1 ? queue.shift()! : queue[0];
    return handler(url, init);
  });
  const service = createApiConversationService({
    apiBase: "https://api.example/api/",
    fetchImpl: fetchImpl as unknown as typeof fetch,
    getAccessToken: async () => "token-123",
  });
  return { service, calls };
}

const titleOf = (service: ReturnType<typeof setup>["service"], id = CONV) =>
  service.getSnapshot().conversations.find((c) => c.id === id)?.title;

describe("renameConversation (API)", () => {
  async function withConversation(handlers: Record<string, Handler | Handler[]>) {
    const ctx = setup({ "POST /conversations": () => json(summary(), 201), ...handlers });
    await ctx.service.createConversation({ companionKey: "Sara Mitchell" });
    return ctx;
  }

  it("PATCHes the normalised title with the bearer token, then updates only the title", async () => {
    const { service, calls } = await withConversation({
      [`PATCH /conversations/${CONV}`]: (_url, init) =>
        json(summary({ title: JSON.parse(String(init.body)).title, updated_at: "2026-11-20T10:05:00.000Z" })),
    });
    const before = service.getSnapshot().conversations[0];

    const saved = await service.renameConversation(CONV, "  Sleep \n and   stress ");

    const patch = calls.find((c) => c.key === `PATCH /conversations/${CONV}`)!;
    expect(JSON.parse(String(patch.init.body))).toEqual({ title: "Sleep and stress" });
    expect((patch.init.headers as Record<string, string>).Authorization).toBe("Bearer token-123");
    expect(saved.title).toBe("Sleep and stress");
    expect(service.getSnapshot().conversations[0]).toEqual({ ...before, title: "Sleep and stress" });
  });

  it.each([
    ["empty", ""],
    ["whitespace", "   "],
    ["81 characters", "x".repeat(81)],
  ])("rejects a %s title without a request", async (_label, title) => {
    const { service, calls } = await withConversation({});
    await expect(service.renameConversation(CONV, title)).rejects.toMatchObject({ code: "INVALID_TITLE" });
    expect(calls.map((c) => c.key)).toEqual(["POST /conversations"]);
    expect(titleOf(service)).toBe("New chat with Romy");
  });

  it.each([
    [400, "INVALID_TITLE"],
    [404, "NOT_FOUND"],
    [500, "SEND_FAILED"],
  ])("keeps the previous title when the server answers %i", async (status, code) => {
    const { service } = await withConversation({
      [`PATCH /conversations/${CONV}`]: () => json({ code: "X" }, status),
    });
    await expect(service.renameConversation(CONV, "Nope")).rejects.toMatchObject({ code });
    expect(titleOf(service)).toBe("New chat with Romy");
  });

  it("keeps the previous title when the network fails", async () => {
    const { service } = await withConversation({
      [`PATCH /conversations/${CONV}`]: () => Promise.reject(new TypeError("offline")),
    });
    await expect(service.renameConversation(CONV, "Nope")).rejects.toBeTruthy();
    expect(titleOf(service)).toBe("New chat with Romy");
  });

  it("a list response that started before the rename cannot revert it", async () => {
    const list = deferred<Response>();
    const { service } = await withConversation({
      "GET /conversations": () => list.promise,
      [`PATCH /conversations/${CONV}`]: () => json(summary({ title: "Mine" })),
    });
    const loading = service.listConversations();
    await service.renameConversation(CONV, "Mine");
    list.resolve(json({ items: [summary({ title: "New chat with Romy" })], next_cursor: null }));
    await loading;
    expect(titleOf(service)).toBe("Mine");
  });

  it("survives a refresh: a new service reads the saved title from the server", async () => {
    const { service } = setup({ "GET /conversations": () => json({ items: [summary({ title: "Mine" })], next_cursor: null }) });
    await service.listConversations();
    expect(titleOf(service)).toBe("Mine");
  });
});

describe("deleteConversation (API)", () => {
  async function withTwo(handlers: Record<string, Handler | Handler[]>) {
    const ctx = setup({
      "GET /conversations": () =>
        json({ items: [summary(), summary({ id: OTHER, title: "Keep me", last_message_at: "2026-11-19T10:00:00.000Z" })], next_cursor: null }),
      ...handlers,
    });
    await ctx.service.listConversations();
    return ctx;
  }

  it("DELETEs, then drops only that conversation and its messages", async () => {
    const { service, calls } = await withTwo({
      [`GET /conversations/${CONV}/messages`]: () => json({ items: [], next_before: null }),
      [`GET /conversations/${OTHER}/messages`]: () => json({ items: [], next_before: null }),
      [`DELETE /conversations/${CONV}`]: () => noContent(),
    });
    await service.listMessages(CONV);
    await service.listMessages(OTHER);

    await service.deleteConversation(CONV);

    expect(calls.some((c) => c.key === `DELETE /conversations/${CONV}`)).toBe(true);
    const snap = service.getSnapshot();
    expect(snap.conversations.map((c) => c.id)).toEqual([OTHER]);
    expect(snap.messagesById[CONV]).toBeUndefined();
    expect(snap.messagesById[OTHER]).toBeDefined();
    await expect(service.getConversation(CONV)).resolves.toBeNull();
  });

  it("treats 404 (already gone) as deleted", async () => {
    const { service } = await withTwo({ [`DELETE /conversations/${CONV}`]: () => json({ code: "CONVERSATION_NOT_FOUND" }, 404) });
    await service.deleteConversation(CONV);
    expect(titleOf(service)).toBeUndefined();
  });

  it.each([500, 503])("keeps the conversation when the server answers %i", async (status) => {
    const { service } = await withTwo({ [`DELETE /conversations/${CONV}`]: () => json({ code: "X" }, status) });
    await expect(service.deleteConversation(CONV)).rejects.toMatchObject({ code: "SEND_FAILED" });
    expect(titleOf(service)).toBe("New chat with Romy");
  });

  it("cancels an active reply stream, which can never restore the conversation or its messages", async () => {
    let streamSignal: AbortSignal | null | undefined;
    const { service } = await withTwo({
      [`GET /conversations/${CONV}/messages`]: () => json({ items: [], next_before: null }),
      [`POST /conversations/${CONV}/messages`]: (_url, init) => {
        streamSignal = init.signal;
        return openStream(
          [
            ev("start", {
              user_message: { id: "u1", conversation_id: CONV, role: "user", content: "hi", status: "pending", created_at: T0 },
            }),
            ev("delta", { text: "Partial" }),
          ],
          init.signal
        );
      },
      [`DELETE /conversations/${CONV}`]: () => noContent(),
      [`GET /conversations/${CONV}`]: () => json(summary()), // a late title refresh
    });
    await service.listMessages(CONV);
    const sending = service.sendMessage({ conversationId: CONV, content: "hi" });
    await vi.waitFor(() =>
      expect(service.getSnapshot().messagesById[CONV]?.some((m) => m.status === "streaming")).toBe(true)
    );

    await service.deleteConversation(CONV);

    await expect(sending).rejects.toMatchObject({ code: "ABORTED" });
    expect(streamSignal?.aborted).toBe(true);
    const snap = service.getSnapshot();
    expect(snap.conversations.some((c) => c.id === CONV)).toBe(false);
    expect(snap.messagesById[CONV]).toBeUndefined();
    expect(snap.typingIds).not.toContain(CONV);
    await expect(service.sendMessage({ conversationId: CONV, content: "again" })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("a message load that started before the delete cannot restore it", async () => {
    const messages = deferred<Response>();
    const { service } = await withTwo({
      [`GET /conversations/${CONV}/messages`]: () => messages.promise,
      [`DELETE /conversations/${CONV}`]: () => noContent(),
    });
    const loading = service.listMessages(CONV);
    await vi.waitFor(() => expect(messages).toBeDefined());
    await service.deleteConversation(CONV);
    messages.resolve(
      json({ items: [{ id: "m1", conversation_id: CONV, role: "user", content: "x", status: "complete", created_at: T0 }], next_before: null })
    );
    await expect(loading).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(service.getSnapshot().messagesById[CONV]).toBeUndefined();
  });

  it("a list response that started before the delete cannot restore it", async () => {
    const list = deferred<Response>();
    const ctx = setup({
      "POST /conversations": () => json(summary(), 201),
      "GET /conversations": () => list.promise,
      [`DELETE /conversations/${CONV}`]: () => noContent(),
    });
    await ctx.service.createConversation({ companionKey: "Sara Mitchell" });
    const loading = ctx.service.listConversations();
    await ctx.service.deleteConversation(CONV);
    list.resolve(json({ items: [summary()], next_cursor: null }));
    await loading;
    expect(titleOf(ctx.service)).toBeUndefined();
  });

  it("rename of a deleted conversation is refused locally", async () => {
    const { service, calls } = await withTwo({ [`DELETE /conversations/${CONV}`]: () => noContent() });
    await service.deleteConversation(CONV);
    await expect(service.renameConversation(CONV, "x")).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(calls.some((c) => c.key.startsWith("PATCH"))).toBe(false);
  });
});
