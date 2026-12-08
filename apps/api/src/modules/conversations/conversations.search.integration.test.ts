/**
 * Conversation search against REAL PostgreSQL (the isolated integration database).
 *
 * Proves what the in-memory fake cannot: the exact SQL Prisma generates for `searchConversations`
 * — ILIKE escaping of `%`, `_` and `\`, case folding, the EXISTS sub-query, the filtered nested
 * snippet select, cursor pagination and owner scoping — plus rename / delete on results, search
 * while a reply streams (mock Ezri, no network), what the request logger records, and timings.
 *
 * Synthetic members and content only (`@integration.test` accounts, removed after each test).
 */
import { Writable } from 'stream';
import type { AddressInfo } from 'net';
import Fastify, { FastifyInstance } from 'fastify';
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from 'fastify-type-provider-zod';

// --- mock Ezri: never reaches the network; each reply is released by the test -----------------
type PendingReply = { emit: (text: string) => void; finish: (text: string) => void };
const ezri = { pending: [] as PendingReply[] };
jest.mock('./ezriChatClient', () => {
  const actual = jest.requireActual('./ezriChatClient');
  return {
    ...actual,
    readEzriChatConfig: () => ({ baseUrl: 'http://ezri.mock.invalid', provider: 'mock', transport: 'stream', timeoutMs: 30_000 }),
    requestEzriReply: (_req: unknown, options: { onEvent?: (e: { type: string; text: string }) => void }) =>
      new Promise<string>((resolve) => {
        ezri.pending.push({
          emit: (text) => options.onEvent?.({ type: 'delta', text }),
          finish: (text) => resolve(text),
        });
      }),
  };
});
jest.mock('./textChatEntitlements', () => {
  const actual = jest.requireActual('./textChatEntitlements');
  return { ...actual, effectiveTextChatMode: () => 'off', resolveTextChatGate: async () => null };
});

import prisma from '../../lib/prisma';
import { cleanupIntegrationData, createMember } from '../../test-integration/factories';
import { conversationsRoutes } from './conversations.routes';

jest.setTimeout(180_000);

// Any outbound HTTP other than this test's own local server fails the run (no live Ezri).
const realFetch = global.fetch;
beforeAll(() => {
  jest.spyOn(global, 'fetch').mockImplementation(async (input: any, init?: any) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.hostname !== '127.0.0.1') throw new Error(`blocked outbound request to ${url.hostname}`);
    return realFetch(input, init);
  });
});
afterAll(() => jest.restoreAllMocks());

// --- app with the production-like request logger, captured ------------------------------------
const logLines: string[] = [];
const tokens = new Map<string, string>();
const authenticate = async (request: any, reply: any) => {
  const sub = tokens.get((request.headers.authorization ?? '').replace(/^Bearer /, ''));
  if (!sub) return reply.code(401).send({ statusCode: 401, error: 'Unauthorized', code: 'UNAUTHORIZED', message: 'Unauthorized' });
  request.user = { sub };
};

let app: FastifyInstance;
let baseUrl = '';
beforeAll(async () => {
  const stream = new Writable({
    write(chunk, _enc, cb) {
      logLines.push(String(chunk));
      cb();
    },
  });
  // `trace` captures more than production's `logger: true` (info), so absence here is stronger.
  app = Fastify({ logger: { level: 'trace', stream } }).withTypeProvider<ZodTypeProvider>();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.decorate('authenticate', authenticate);
  await app.register(conversationsRoutes, { prefix: '/api/conversations' });
  await app.listen({ port: 0, host: '127.0.0.1' });
  baseUrl = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  process.env.CONVERSATIONS_API_ENABLED = 'true';
});
afterAll(async () => {
  await app.close();
  await cleanupIntegrationData();
});
beforeEach(async () => {
  await cleanupIntegrationData();
  tokens.clear();
  logLines.length = 0;
  ezri.pending = [];
});

// --- helpers -----------------------------------------------------------------------------------
async function member(label: string) {
  const { userId } = await createMember(label, 'trial');
  const token = `token-${label}`;
  tokens.set(token, userId);
  return { userId, auth: { authorization: `Bearer ${token}` } };
}

let clock = Date.UTC(2026, 10, 1, 8, 0, 0);
/** A conversation with messages; `last_message_at` advances so ordering is deterministic. */
async function conversation(userId: string, title: string, messages: Array<['user' | 'assistant', string]> = []) {
  clock += 60_000;
  const at = new Date(clock);
  const conv = await prisma.chat_conversations.create({
    data: { user_id: userId, companion_key: 'Sara Mitchell', title, created_at: at, updated_at: at, last_message_at: at },
    select: { id: true },
  });
  if (messages.length) {
    await prisma.chat_messages.createMany({
      data: messages.map(([role, content], i) => ({
        conversation_id: conv.id,
        user_id: userId,
        role,
        content,
        status: 'complete',
        created_at: new Date(clock - (messages.length - i) * 1000),
      })),
    });
  }
  return conv.id;
}

const search = (auth: Record<string, string>, body: Record<string, unknown>) =>
  app.inject({ method: 'POST', url: '/api/conversations/search', headers: auth, payload: body });
const ids = (res: { json: () => any }) => res.json().items.map((i: any) => i.id);

// =================================================================================================

describe('search on real PostgreSQL — matching', () => {
  it('matches titles, member messages and companion replies; one row per conversation', async () => {
    const a = await member('match');
    const byTitle = await conversation(a.userId, 'Trouble Sleeping', [['user', 'hello']]);
    const byUser = await conversation(a.userId, 'Untitled', [['user', 'My manager keeps moving deadlines']]);
    const byAssistant = await conversation(a.userId, 'Other', [
      ['user', 'hi'],
      ['assistant', 'Try a box-breathing exercise tonight.'],
    ]);
    const many = await conversation(a.userId, 'Anxiety log', [
      ['user', 'anxiety one'],
      ['assistant', 'anxiety two'],
      ['user', 'anxiety newest'],
      ['assistant', 'unrelated'],
    ]);

    const t = (await search(a.auth, { q: 'sleeping' })).json();
    expect(t.items).toEqual([expect.objectContaining({ id: byTitle, title_match: true, match: null })]);

    const u = (await search(a.auth, { q: 'manager' })).json();
    expect(u.items).toEqual([
      expect.objectContaining({ id: byUser, title_match: false, match: expect.objectContaining({ role: 'user', snippet: 'My manager keeps moving deadlines' }) }),
    ]);

    const r = (await search(a.auth, { q: 'box-breathing' })).json();
    expect(r.items[0]).toMatchObject({ id: byAssistant, match: { role: 'assistant' } });

    const m = (await search(a.auth, { q: 'anxiety' })).json();
    expect(m.items).toHaveLength(1);
    expect(m.items[0]).toMatchObject({ id: many, title_match: true, match: { snippet: 'anxiety newest' } });
  });

  it('is case-insensitive and normalises whitespace', async () => {
    const a = await member('case');
    const id = await conversation(a.userId, 'Evening Routine', [['user', 'Panic Attacks at night']]);
    for (const q of ['EVENING', 'evening routine', '  evening   ROUTINE ', 'panic\n\tattacks']) {
      expect(ids(await search(a.auth, { q }))).toEqual([id]);
    }
  });

  it('treats %, _ and backslash literally in Postgres (no wildcard matches)', async () => {
    const a = await member('wild');
    const pct = await conversation(a.userId, 'Sale', [['user', 'It was 50% off']]);
    const und = await conversation(a.userId, 'Code', [['assistant', 'Use snake_case names']]);
    const bsl = await conversation(a.userId, 'Path', [['user', 'C:\\Users\\me']]);
    // Decoys that only match if the term were a LIKE pattern.
    await conversation(a.userId, 'Decoy', [['user', '500 percent, snakeXcase, C:Users and anything']]);

    expect(ids(await search(a.auth, { q: '%' }))).toEqual([pct]);
    expect(ids(await search(a.auth, { q: '50%' }))).toEqual([pct]);
    expect(ids(await search(a.auth, { q: '_' }))).toEqual([und]);
    expect(ids(await search(a.auth, { q: 'snake_case' }))).toEqual([und]);
    expect(ids(await search(a.auth, { q: '\\' }))).toEqual([bsl]);
    expect(ids(await search(a.auth, { q: 'C:\\Users' }))).toEqual([bsl]);
    expect((await search(a.auth, { q: '%_%' })).json().items).toEqual([]);
  });

  it('pages in sidebar order without gaps or repeats, bounded by limit', async () => {
    const a = await member('page');
    const created: string[] = [];
    for (let i = 0; i < 23; i += 1) created.push(await conversation(a.userId, `Plan ${i}`, [['user', `step ${i}`]]));
    await conversation(a.userId, 'Unrelated', [['user', 'nothing']]);

    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const body: any = (await search(a.auth, { q: 'plan', limit: 10, ...(cursor ? { cursor } : {}) })).json();
      expect(body.items.length).toBeLessThanOrEqual(10);
      seen.push(...body.items.map((i: any) => i.id));
      cursor = body.next_cursor;
      pages += 1;
    } while (cursor);
    expect(pages).toBe(3);
    expect(seen).toEqual([...created].reverse()); // most recent first, every one exactly once
  });

  it('returns an empty page for no matches and rejects empty or oversized queries', async () => {
    const a = await member('empty');
    await conversation(a.userId, 'Sleep', [['user', 'hello']]);
    expect((await search(a.auth, { q: 'zebra' })).json()).toEqual({ items: [], next_cursor: null });
    expect((await search(a.auth, { q: '   ' })).statusCode).toBe(400);
    expect((await search(a.auth, { q: 'x'.repeat(101) })).statusCode).toBe(400);
    expect((await search(a.auth, { q: 'x', limit: 51 })).statusCode).toBe(400);
  });
});

describe('search on real PostgreSQL — account isolation', () => {
  it('B cannot find, read, rename or delete A’s conversations', async () => {
    const a = await member('iso-a');
    const b = await member('iso-b');
    const secret = await conversation(a.userId, 'Private diary', [
      ['user', 'zanzibar-secret confided to my companion'],
      ['assistant', 'I hear the zanzibar-secret'],
    ]);
    await conversation(b.userId, 'B own chat', [['user', 'nothing shared']]);

    // A finds it; B gets nothing, by title or content.
    expect(ids(await search(a.auth, { q: 'zanzibar-secret' }))).toEqual([secret]);
    for (const q of ['zanzibar-secret', 'private diary', 'confided', 'z']) {
      const res = await search(b.auth, { q });
      expect(res.statusCode).toBe(200);
      expect(JSON.stringify(res.json())).not.toMatch(/zanzibar|diary|confided/i);
    }
    // A client-supplied user id is rejected, not honoured.
    expect((await search(b.auth, { q: 'zanzibar', user_id: a.userId })).statusCode).toBe(400);
    // Direct reads and mutations by B are indistinguishable from a missing id.
    expect((await app.inject({ method: 'GET', url: `/api/conversations/${secret}`, headers: b.auth })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/api/conversations/${secret}/messages`, headers: b.auth })).statusCode).toBe(404);
    expect((await app.inject({ method: 'PATCH', url: `/api/conversations/${secret}`, headers: b.auth, payload: { title: 'hijack' } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'DELETE', url: `/api/conversations/${secret}`, headers: b.auth })).statusCode).toBe(404);
    // Unauthenticated search is refused.
    expect((await search({}, { q: 'zanzibar' })).statusCode).toBe(401);
    // A's data is untouched.
    expect(await prisma.chat_messages.count({ where: { conversation_id: secret } })).toBe(2);
    expect((await prisma.chat_conversations.findUnique({ where: { id: secret } }))?.title).toBe('Private diary');
  });
});

describe('search on real PostgreSQL — rename and delete on results', () => {
  it('a renamed result is found by its new title (and its messages); a deleted one disappears', async () => {
    const a = await member('mut');
    const keep = await conversation(a.userId, 'Garden plans', [['user', 'tomatoes and basil']]);
    const drop = await conversation(a.userId, 'Garden budget', [['assistant', 'tomatoes cost more this year']]);

    expect(ids(await search(a.auth, { q: 'tomatoes' }))).toEqual([drop, keep]);

    const renamed = await app.inject({ method: 'PATCH', url: `/api/conversations/${keep}`, headers: a.auth, payload: { title: 'Allotment ideas' } });
    expect(renamed.statusCode).toBe(200);
    expect((await search(a.auth, { q: 'allotment' })).json().items).toEqual([
      expect.objectContaining({ id: keep, title: 'Allotment ideas', title_match: true }),
    ]);
    expect(ids(await search(a.auth, { q: 'garden' }))).toEqual([drop]);

    expect((await app.inject({ method: 'DELETE', url: `/api/conversations/${drop}`, headers: a.auth })).statusCode).toBe(204);
    expect(ids(await search(a.auth, { q: 'tomatoes' }))).toEqual([keep]);
    expect(await prisma.chat_messages.count({ where: { conversation_id: drop } })).toBe(0);
  });
});

describe('search while a reply streams (mock Ezri)', () => {
  async function readUntil(reader: ReadableStreamDefaultReader<Uint8Array>, marker: string, acc = { text: '' }) {
    const decoder = new TextDecoder();
    while (!acc.text.includes(marker)) {
      const { value, done } = await reader.read();
      if (done) break;
      acc.text += decoder.decode(value, { stream: true });
    }
    return acc;
  }

  it('search answers mid-stream, does not disturb the reply, and finds it once stored', async () => {
    const a = await member('stream');
    const conv = await conversation(a.userId, 'Evening chat', [['user', 'earlier message']]);

    const res = await fetch(`${baseUrl}/api/conversations/${conv}/messages`, {
      method: 'POST',
      headers: { ...a.auth, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify({ content: 'I want to talk about quokka dreams', client_message_id: '00000000-0000-4000-9000-000000000001' }),
    });
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    const acc = await readUntil(reader, 'event: start');
    await new Promise((r) => setTimeout(r, 50));
    expect(ezri.pending).toHaveLength(1);
    ezri.pending[0].emit('Quokka dreams sound ');

    // Mid-stream: the member's message is already stored (pending) and searchable.
    const started = Date.now();
    const mid = await search(a.auth, { q: 'quokka' });
    const midMs = Date.now() - started;
    expect(mid.statusCode).toBe(200);
    expect(mid.json().items).toEqual([expect.objectContaining({ id: conv, match: expect.objectContaining({ role: 'user' }) })]);
    expect(midMs).toBeLessThan(2000); // not blocked behind the turn lock

    ezri.pending[0].finish('Quokka dreams sound lovely — tell me more.');
    await readUntil(reader, 'event: done', acc);
    expect(acc.text).toContain('event: delta');
    expect(acc.text).toContain('Quokka dreams sound lovely');

    const after = (await search(a.auth, { q: 'sound lovely' })).json();
    expect(after.items).toEqual([expect.objectContaining({ id: conv, match: expect.objectContaining({ role: 'assistant' }) })]);
    const stored = await prisma.chat_messages.findMany({ where: { conversation_id: conv }, orderBy: { created_at: 'asc' } });
    expect(stored.map((m) => [m.role, m.status])).toEqual([
      ['user', 'complete'],
      ['user', 'complete'],
      ['assistant', 'complete'],
    ]);
  });
});

describe('logging', () => {
  it('never writes search terms or returned snippets to the request log', async () => {
    const a = await member('logs');
    await conversation(a.userId, 'Confidential topic', [['user', 'my xylophone-phobia is getting worse']]);
    logLines.length = 0;

    const ok = await search(a.auth, { q: 'xylophone-phobia' });
    expect(ok.json().items[0].match.snippet).toContain('xylophone-phobia');
    await search(a.auth, { q: 'Confidential' });
    await search(a.auth, { q: 'x'.repeat(150) + 'quasar-term' }); // 400 validation error path
    await search({}, { q: 'xylophone-phobia' }); // 401 path

    const log = logLines.join('\n');
    expect(log).toContain('/api/conversations/search'); // the logger really ran
    expect(log).not.toMatch(/xylophone|phobia|getting worse|Confidential|quasar/i);
  });
});

// =================================================================================================

describe('performance (synthetic histories)', () => {
  const WORDS = 'calm breath morning walk journal sleep routine stress work family friend tea music garden river light patience focus gentle'.split(' ');
  const sentence = (i: number, j: number) => {
    const out: string[] = [];
    for (let k = 0; k < 40; k += 1) out.push(WORDS[(i * 7 + j * 13 + k * 3) % WORDS.length]);
    return out.join(' ');
  };

  async function seedHistory(userId: string, conversations: number, perConversation: number) {
    const convRows = Array.from({ length: conversations }, (_, i) => {
      const at = new Date(Date.UTC(2026, 0, 1) + i * 3_600_000);
      return { user_id: userId, companion_key: 'Sara Mitchell', title: `Chat ${i}`, created_at: at, updated_at: at, last_message_at: at };
    });
    await prisma.chat_conversations.createMany({ data: convRows });
    const convs = await prisma.chat_conversations.findMany({ where: { user_id: userId }, select: { id: true, last_message_at: true }, orderBy: { last_message_at: 'asc' } });
    let batch: any[] = [];
    for (let i = 0; i < convs.length; i += 1) {
      for (let j = 0; j < perConversation; j += 1) {
        // One needle in the OLDEST conversation's first message: worst case for a matching search.
        const content = i === 0 && j === 0 ? `${sentence(i, j)} needle-oldest` : sentence(i, j);
        batch.push({
          conversation_id: convs[i].id,
          user_id: userId,
          role: j % 2 === 0 ? 'user' : 'assistant',
          content,
          status: 'complete',
          created_at: new Date(convs[i].last_message_at.getTime() - (perConversation - j) * 1000),
        });
        if (batch.length >= 5000) {
          await prisma.chat_messages.createMany({ data: batch });
          batch = [];
        }
      }
    }
    if (batch.length) await prisma.chat_messages.createMany({ data: batch });
    await prisma.$executeRawUnsafe('ANALYZE public.chat_messages');
    await prisma.$executeRawUnsafe('ANALYZE public.chat_conversations');
  }

  async function time(auth: Record<string, string>, q: string, runs = 15) {
    await search(auth, { q }); // warm
    const samples: number[] = [];
    let items = 0;
    for (let i = 0; i < runs; i += 1) {
      const t0 = process.hrtime.bigint();
      const res = await search(auth, { q });
      samples.push(Number(process.hrtime.bigint() - t0) / 1e6);
      items = res.json().items.length;
    }
    samples.sort((x, y) => x - y);
    return { p50: samples[Math.floor(runs / 2)].toFixed(1), p95: samples[Math.floor(runs * 0.95)].toFixed(1), items };
  }

  it('measures small, moderate and large histories', async () => {
    const sizes = [
      { label: 'small', conversations: 10, perConversation: 10 },
      { label: 'moderate', conversations: 200, perConversation: 50 },
      { label: 'large', conversations: 1000, perConversation: 50 },
    ];
    const report: Record<string, unknown>[] = [];
    for (const size of sizes) {
      const m = await member(`perf-${size.label}`);
      // A neighbour with the same volume proves the owner filter keeps other data out of the scan.
      const other = await member(`perf-${size.label}-other`);
      await seedHistory(m.userId, size.conversations, size.perConversation);
      await seedHistory(other.userId, size.conversations, size.perConversation);
      const messages = size.conversations * size.perConversation;
      for (const [kind, q] of [
        ['common word (page fills fast)', 'garden'],
        ['title only', 'chat 1'],
        ['single match in oldest message', 'needle-oldest'],
        ['no match (full scan of member)', 'zzz-nothing'],
      ] as const) {
        report.push({ history: `${size.label} (${size.conversations} conv / ${messages} msg)`, query: kind, ...(await time(m.auth, q)) });
      }
      await cleanupIntegrationData();
    }
    // eslint-disable-next-line no-console
    console.table(report);
    // Generous ceiling on the slowest (no-match, large) case so a regression is caught.
    const worst = report.filter((r: any) => String(r.history).startsWith('large')).map((r: any) => Number(r.p50));
    expect(Math.max(...worst)).toBeLessThan(2000);
  });
});
