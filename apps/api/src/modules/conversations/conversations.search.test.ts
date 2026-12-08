/**
 * Conversations search — route + service tests against an IN-MEMORY Prisma fake.
 *
 * No database, no network, no AI. The fake understands exactly the query shape
 * `searchConversations` issues (`AND`/`OR`, `lt`, `contains` + `mode: 'insensitive'`, a `some`
 * relation filter and a filtered nested `chat_messages` select). `contains` is evaluated with
 * Postgres ILIKE semantics — the value is wrapped in `%…%` and a backslash escapes the next
 * character — so wildcard escaping is exercised for real.
 */
import Fastify, { FastifyInstance } from 'fastify';
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from 'fastify-type-provider-zod';

type ConvRow = {
  id: string;
  user_id: string;
  companion_key: string;
  title: string;
  created_at: Date;
  updated_at: Date;
  last_message_at: Date;
};
type MsgRow = {
  id: string;
  conversation_id: string;
  user_id: string;
  role: string;
  content: string;
  status: string;
  created_at: Date;
};

const store: { conversations: ConvRow[]; messages: MsgRow[]; nextError: unknown } = {
  conversations: [],
  messages: [],
  nextError: null,
};

function cmp(a: unknown, b: unknown): number {
  const av = a instanceof Date ? a.getTime() : (a as any);
  const bv = b instanceof Date ? b.getTime() : (b as any);
  return av < bv ? -1 : av > bv ? 1 : 0;
}

/** Postgres `value ILIKE '%' || pattern || '%'` with the default backslash escape. */
function ilikeContains(value: string, pattern: string): boolean {
  let regex = '';
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === '\\' && i + 1 < pattern.length) {
      i += 1;
      regex += pattern[i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    } else if (ch === '%') regex += '.*';
    else if (ch === '_') regex += '.';
    else regex += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(regex, 'is').test(value);
}

function matchesMessage(row: MsgRow, where: Record<string, any> = {}): boolean {
  return matches(row, where);
}

function matches(row: Record<string, any>, where: Record<string, any> = {}): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === 'OR') return (cond as any[]).some((w) => matches(row, w));
    if (key === 'AND') return (cond as any[]).every((w) => matches(row, w));
    if (key === 'chat_messages') {
      const own = store.messages.filter((m) => m.conversation_id === row.id);
      return own.some((m) => matchesMessage(m, cond.some));
    }
    if (cond && typeof cond === 'object' && !(cond instanceof Date)) {
      if ('lt' in cond) return cmp(row[key], cond.lt) < 0;
      if ('contains' in cond) {
        if (cond.mode !== 'insensitive') throw new Error('search must be case-insensitive');
        return ilikeContains(String(row[key]), cond.contains);
      }
    }
    return cmp(row[key], cond) === 0;
  });
}

function sortBy<T extends Record<string, any>>(rows: T[], orderBy: Array<Record<string, 'asc' | 'desc'>>): T[] {
  return [...rows].sort((a, b) => {
    for (const clause of orderBy) {
      const [key, dir] = Object.entries(clause)[0];
      const c = cmp(a[key], b[key]);
      if (c !== 0) return dir === 'desc' ? -c : c;
    }
    return 0;
  });
}

function pick(row: Record<string, any>, select: Record<string, any>) {
  const out: Record<string, any> = {};
  for (const [key, sel] of Object.entries(select)) if (sel) out[key] = row[key];
  return out;
}

function project(row: ConvRow, select: Record<string, any>) {
  const out: Record<string, any> = {};
  for (const [key, sel] of Object.entries(select)) {
    if (key === 'chat_messages') {
      const own = store.messages.filter((m) => m.conversation_id === row.id && matchesMessage(m, sel.where));
      out.chat_messages = sortBy(own, sel.orderBy)
        .slice(0, sel.take)
        .map((m) => pick(m, sel.select));
    } else if (sel) {
      out[key] = (row as any)[key];
    }
  }
  return out;
}

let idSeq = 0;
const newId = () => `00000000-0000-4000-8000-${String(++idSeq).padStart(12, '0')}`;

jest.mock('../../lib/prisma', () => {
  const client: any = {
    chat_conversations: {
      findMany: jest.fn(async ({ where, orderBy, take, select }: any) => {
        const error = store.nextError;
        store.nextError = null;
        if (error) throw error;
        return sortBy(store.conversations.filter((r) => matches(r, where)), orderBy)
          .slice(0, take)
          .map((r) => project(r, select));
      }),
    },
  };
  return { __esModule: true, default: client };
});

import { conversationsRoutes } from './conversations.routes';
import { buildSearchSnippet, escapeLikePattern } from './conversations.service';
import prisma from '../../lib/prisma';

const USER_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const USER_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const TOKENS: Record<string, string> = { 'token-a': USER_A, 'token-b': USER_B };

const authenticate = jest.fn(async (request: any, reply: any) => {
  const sub = TOKENS[(request.headers.authorization ?? '').replace(/^Bearer /, '')];
  if (!sub) {
    return reply.code(401).send({ statusCode: 401, error: 'Unauthorized', code: 'UNAUTHORIZED', message: 'Unauthorized' });
  }
  request.user = { sub };
});

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.decorate('authenticate', authenticate);
  await app.register(conversationsRoutes, { prefix: '/api/conversations' });
  await app.ready();
  return app;
}

const asA = { authorization: 'Bearer token-a' };
const asB = { authorization: 'Bearer token-b' };

function seedConversation(userId: string, title: string, minute: number): ConvRow {
  const at = new Date(Date.UTC(2026, 10, 1, 10, minute));
  const row: ConvRow = {
    id: newId(),
    user_id: userId,
    companion_key: 'Sara Mitchell',
    title,
    created_at: at,
    updated_at: at,
    last_message_at: at,
  };
  store.conversations.push(row);
  return row;
}

function seedMessage(conv: ConvRow, role: 'user' | 'assistant', content: string, second: number): MsgRow {
  const row: MsgRow = {
    id: newId(),
    conversation_id: conv.id,
    user_id: conv.user_id,
    role,
    content,
    status: 'complete',
    created_at: new Date(Date.UTC(2026, 10, 1, 9, 0, second)),
  };
  store.messages.push(row);
  return row;
}

describe('POST /api/conversations/search', () => {
  let app: FastifyInstance;
  const originalFlag = process.env.CONVERSATIONS_API_ENABLED;
  const search = (body: unknown, headers: Record<string, string> = asA) =>
    app.inject({ method: 'POST', url: '/api/conversations/search', headers, payload: body as any });

  beforeAll(async () => {
    app = await buildApp();
  });

  afterAll(async () => {
    await app.close();
    if (originalFlag === undefined) delete process.env.CONVERSATIONS_API_ENABLED;
    else process.env.CONVERSATIONS_API_ENABLED = originalFlag;
  });

  beforeEach(() => {
    store.conversations = [];
    store.messages = [];
    store.nextError = null;
    process.env.CONVERSATIONS_API_ENABLED = 'true';
    jest.clearAllMocks();
  });

  describe('security', () => {
    it('answers 401 without a token and never queries', async () => {
      const res = await search({ q: 'sleep' }, {});
      expect(res.statusCode).toBe(401);
      expect((prisma as any).chat_conversations.findMany).not.toHaveBeenCalled();
    });

    it('is private, no-store', async () => {
      expect((await search({ q: 'sleep' })).headers['cache-control']).toBe('private, no-store');
      expect((await search({ q: 'sleep' }, {})).headers['cache-control']).toBe('private, no-store');
    });

    it('answers 404 before auth when the module is off', async () => {
      process.env.CONVERSATIONS_API_ENABLED = 'false';
      const res = await search({ q: 'sleep' });
      expect(res.statusCode).toBe(404);
      expect(authenticate).not.toHaveBeenCalled();
    });

    it('rejects a client-supplied user id (no spoofing)', async () => {
      const res = await search({ q: 'sleep', user_id: USER_B });
      expect(res.statusCode).toBe(400);
      expect((prisma as any).chat_conversations.findMany).not.toHaveBeenCalled();
    });

    it('never returns another member’s conversations or messages (cross-account isolation)', async () => {
      const mine = seedConversation(USER_A, 'My sleep notes', 1);
      const theirs = seedConversation(USER_B, 'Their sleep notes', 2);
      seedMessage(theirs, 'user', 'I cannot sleep at all', 1);
      // A message row claiming B's conversation but A's id would be rejected by the composite FK;
      // the query is still scoped by owner on both levels.
      seedMessage(mine, 'assistant', 'Sleep hygiene tips', 2);

      const asUserA = (await search({ q: 'sleep' })).json();
      expect(asUserA.items.map((i: any) => i.id)).toEqual([mine.id]);

      const asUserB = (await search({ q: 'sleep' }, asB)).json();
      expect(asUserB.items.map((i: any) => i.id)).toEqual([theirs.id]);
      expect(JSON.stringify(asUserB)).not.toContain('hygiene');
    });

    it('scopes the conversation, the EXISTS and the snippet query by the token user', async () => {
      await search({ q: 'x' });
      const args = (prisma as any).chat_conversations.findMany.mock.calls[0][0];
      expect(args.where.user_id).toBe(USER_A);
      const messageCondition = args.where.AND[0].OR[1].chat_messages.some;
      expect(messageCondition.user_id).toBe(USER_A);
      expect(args.select.chat_messages.where.user_id).toBe(USER_A);
    });

    it('returns only the documented fields — never full message content', async () => {
      const conv = seedConversation(USER_A, 'Work', 1);
      const long = `${'Earlier context. '.repeat(20)}deadline stress${' Later context.'.repeat(20)}`;
      seedMessage(conv, 'user', long, 1);
      const item = (await search({ q: 'deadline' })).json().items[0];
      expect(Object.keys(item).sort()).toEqual(
        ['companion_key', 'created_at', 'id', 'last_message_at', 'match', 'title', 'title_match', 'updated_at'].sort()
      );
      expect(Object.keys(item.match).sort()).toEqual(['created_at', 'message_id', 'role', 'snippet'].sort());
      expect(item.match.snippet.length).toBeLessThanOrEqual(120);
      expect(item.match.snippet).toContain('deadline stress');
      expect(item).not.toHaveProperty('user_id');
    });
  });

  describe('validation', () => {
    it.each([
      [{ q: '' }],
      [{ q: '    ' }],
      [{}],
      [{ q: 'x'.repeat(101) }],
      [{ q: 'ok', limit: 0 }],
      [{ q: 'ok', limit: 51 }],
      [{ q: 'ok', cursor: 'not-a-cursor' }],
    ])('rejects %j with 400', async (body) => {
      const res = await search(body);
      expect(res.statusCode).toBe(400);
    });

    it('accepts exactly 100 characters after trimming', async () => {
      const res = await search({ q: `  ${'x'.repeat(100)}  ` });
      expect(res.statusCode).toBe(200);
    });
  });

  describe('matching', () => {
    it('finds a conversation by title', async () => {
      const conv = seedConversation(USER_A, 'Trouble sleeping', 1);
      seedMessage(conv, 'user', 'nothing relevant', 1);
      const body = (await search({ q: 'trouble' })).json();
      expect(body.items).toHaveLength(1);
      expect(body.items[0]).toMatchObject({ id: conv.id, title: 'Trouble sleeping', title_match: true, match: null });
    });

    it('finds a conversation by a member message', async () => {
      const conv = seedConversation(USER_A, 'Untitled', 1);
      const msg = seedMessage(conv, 'user', 'My manager keeps moving deadlines', 1);
      const item = (await search({ q: 'manager' })).json().items[0];
      expect(item).toMatchObject({ id: conv.id, title_match: false });
      expect(item.match).toMatchObject({ message_id: msg.id, role: 'user', snippet: 'My manager keeps moving deadlines' });
    });

    it('finds a conversation by a companion reply', async () => {
      const conv = seedConversation(USER_A, 'Untitled', 1);
      seedMessage(conv, 'user', 'hello', 1);
      seedMessage(conv, 'assistant', 'Try a box-breathing exercise tonight.', 2);
      const item = (await search({ q: 'box-breathing' })).json().items[0];
      expect(item.match).toMatchObject({ role: 'assistant', snippet: 'Try a box-breathing exercise tonight.' });
    });

    it('is case-insensitive and trims / collapses whitespace in the query', async () => {
      const conv = seedConversation(USER_A, 'Evening Routine', 1);
      seedMessage(conv, 'user', 'Panic Attacks at night', 1);
      for (const q of ['EVENING', '  evening routine  ', 'evening\n\t  routine', 'panic ATTACKS']) {
        const body = (await search({ q })).json();
        expect(body.items.map((i: any) => i.id)).toEqual([conv.id]);
      }
    });

    it('lists a conversation once when many messages match, with the newest match as the snippet', async () => {
      const conv = seedConversation(USER_A, 'Anxiety', 1);
      seedMessage(conv, 'user', 'anxiety first', 1);
      seedMessage(conv, 'assistant', 'anxiety second', 2);
      const newest = seedMessage(conv, 'user', 'anxiety newest', 3);
      seedMessage(conv, 'assistant', 'unrelated reply', 4);
      const body = (await search({ q: 'anxiety' })).json();
      expect(body.items).toHaveLength(1);
      expect(body.items[0]).toMatchObject({ title_match: true });
      expect(body.items[0].match).toMatchObject({ message_id: newest.id, snippet: 'anxiety newest' });
    });

    it('answers an empty list (not an error) when nothing matches', async () => {
      seedConversation(USER_A, 'Sleep', 1);
      const res = await search({ q: 'zebra' });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ items: [], next_cursor: null });
    });

    it.each(['%', '_', '\\', '50%', 'a_b'])('treats %p literally, never as a wildcard', async (q) => {
      const literal = seedConversation(USER_A, `Note ${q} here`, 1);
      // Would match if the term were a pattern: "50 percent", "a b", any text at all.
      seedConversation(USER_A, 'abc 50 percent a b else', 2);
      const body = (await search({ q })).json();
      expect(body.items.map((i: any) => i.id)).toEqual([literal.id]);
    });
  });

  describe('ordering and pagination', () => {
    it('orders results like the sidebar: most recent activity first', async () => {
      const older = seedConversation(USER_A, 'goal one', 1);
      const newest = seedConversation(USER_A, 'goal three', 3);
      const middle = seedConversation(USER_A, 'other', 2);
      seedMessage(middle, 'assistant', 'your goal is fine', 1);
      const body = (await search({ q: 'goal' })).json();
      expect(body.items.map((i: any) => i.id)).toEqual([newest.id, middle.id, older.id]);
    });

    it('bounds each page by `limit` and pages without gaps or repeats (ties broken by id)', async () => {
      const ids: string[] = [];
      for (let i = 0; i < 7; i += 1) ids.push(seedConversation(USER_A, `plan ${i}`, i % 3).id);
      seedConversation(USER_A, 'not this one', 9);

      const seen: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const body: any = (await search({ q: 'plan', limit: 3, ...(cursor ? { cursor } : {}) })).json();
        expect(body.items.length).toBeLessThanOrEqual(3);
        seen.push(...body.items.map((i: any) => i.id));
        cursor = body.next_cursor;
        pages += 1;
      } while (cursor && pages < 10);

      expect(pages).toBe(3);
      expect(new Set(seen).size).toBe(7);
      expect(seen.sort()).toEqual([...ids].sort());
    });

    it('defaults to 20 results per page', async () => {
      for (let i = 0; i < 25; i += 1) seedConversation(USER_A, `plan ${i}`, i);
      const body = (await search({ q: 'plan' })).json();
      expect(body.items).toHaveLength(20);
      expect(body.next_cursor).toEqual(expect.any(String));
    });
  });

  it('maps a missing table (SQL not yet applied) to 503', async () => {
    store.nextError = Object.assign(new Error('missing'), { code: 'P2021' });
    const res = await search({ q: 'sleep' });
    expect(res.statusCode).toBe(503);
    expect(res.json().code).toBe('CONVERSATIONS_UNAVAILABLE');
  });
});

describe('search helpers', () => {
  it('escapes LIKE wildcards and the escape character', () => {
    expect(escapeLikePattern('50%_off\\now')).toBe('50\\%\\_off\\\\now');
    expect(escapeLikePattern('plain words')).toBe('plain words');
  });

  it('builds a bounded one-line snippet around the first match', () => {
    expect(buildSearchSnippet('Short\nmessage   here', 'message')).toBe('Short message here');
    expect(buildSearchSnippet('nothing', 'absent')).toBeNull();
    const text = `${'alpha '.repeat(40)}TARGET word${' omega'.repeat(40)}`;
    const snippet = buildSearchSnippet(text, 'target')!;
    expect(snippet.length).toBeLessThanOrEqual(120);
    expect(snippet).toContain('TARGET word');
    expect(snippet.startsWith('…')).toBe(true);
    expect(snippet.endsWith('…')).toBe(true);
    // A match at the very end still shows the term.
    const tail = buildSearchSnippet(`${'alpha '.repeat(40)}the end`, 'the end')!;
    expect(tail.endsWith('the end')).toBe(true);
    expect(tail.length).toBeLessThanOrEqual(120);
  });
});
