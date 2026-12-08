import { companionDisplayName } from '@meetezri/shared';
import prisma from '../../lib/prisma';
import {
  PREVIEW_MAX_CHARS,
  SEARCH_SNIPPET_MAX_CHARS,
  type ConversationListResponse,
  type ConversationSearchItem,
  type ConversationSearchResponse,
  type SearchConversationsInput,
  type ConversationMessage,
  type ConversationSummary,
  type CreateConversationInput,
  type ListConversationsQuery,
  type ListMessagesQuery,
  type MessageListResponse,
} from './conversations.schema';

/**
 * Conversations Module (text chat) — persistence.
 *
 * OWNERSHIP: every read is scoped by `user_id` taken from the verified JWT. A conversation that
 * exists but belongs to someone else is indistinguishable from one that does not exist (404), so
 * ids cannot be probed. `chat_messages` additionally carries `user_id`, enforced equal to the
 * conversation owner by a composite foreign key.
 *
 * Rename and delete take the member's turn lock (see `lockMemberTurns`).
 *
 * ISOLATION: this module touches only `chat_conversations` / `chat_messages`. It never reads or
 * writes `app_sessions`, `session_messages`, credits, or subscriptions.
 */

export type ConversationErrorCode =
  | 'CONVERSATION_NOT_FOUND'
  | 'INVALID_CURSOR'
  | 'PROFILE_NOT_FOUND'
  // Phase 2 — sending (conversations.turn.service.ts)
  | 'REPLY_IN_PROGRESS'
  | 'DUPLICATE_MESSAGE'
  | 'TOO_MANY_IN_FLIGHT'
  | 'RATE_LIMITED'
  // Phase 5 — text-chat entitlements (conversations/textChatEntitlements.ts)
  | 'TRIAL_EXPIRED'
  | 'SUBSCRIPTION_NOT_ELIGIBLE'
  | 'PLAN_NOT_ELIGIBLE'
  | 'DAILY_LIMIT_REACHED';

export class ConversationError extends Error {
  constructor(
    readonly code: ConversationErrorCode,
    readonly statusCode: number,
    message: string,
    /** Extra, member-safe fields returned with the error (e.g. `limit`, `resets_at`). */
    readonly details?: Record<string, string | number>
  ) {
    super(message);
    this.name = 'ConversationError';
  }
}

const notFound = () =>
  new ConversationError('CONVERSATION_NOT_FOUND', 404, 'This conversation isn’t available.');

// ---------------------------------------------------------------------------------------------
// Cursors: base64url(JSON { t: ISO timestamp, id: uuid }) — opaque to clients.
// ---------------------------------------------------------------------------------------------

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function encodeCursor(at: Date, id: string): string {
  return Buffer.from(JSON.stringify({ t: at.toISOString(), id }), 'utf8').toString('base64url');
}

export function decodeCursor(raw: string): { at: Date; id: string } {
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as {
      t?: unknown;
      id?: unknown;
    };
    const at = typeof parsed.t === 'string' ? new Date(parsed.t) : null;
    if (!at || Number.isNaN(at.getTime()) || typeof parsed.id !== 'string' || !UUID_RE.test(parsed.id)) {
      throw new Error('bad cursor');
    }
    return { at, id: parsed.id };
  } catch {
    throw new ConversationError('INVALID_CURSOR', 400, 'Invalid pagination cursor.');
  }
}

// ---------------------------------------------------------------------------------------------
// Mapping
// ---------------------------------------------------------------------------------------------

export function toPreviewExcerpt(content: string | null | undefined): string {
  const text = (content ?? '').replace(/\s+/g, ' ').trim();
  return text.length > PREVIEW_MAX_CHARS ? `${text.slice(0, PREVIEW_MAX_CHARS - 1).trimEnd()}…` : text;
}

type ConversationRow = {
  id: string;
  companion_key: string;
  title: string;
  created_at: Date;
  updated_at: Date;
  last_message_at: Date;
  chat_messages?: Array<{ content: string }>;
};

function toSummary(row: ConversationRow): ConversationSummary {
  return {
    id: row.id,
    companion_key: row.companion_key,
    title: row.title,
    preview: toPreviewExcerpt(row.chat_messages?.[0]?.content),
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
    last_message_at: row.last_message_at.toISOString(),
  };
}

type MessageRow = {
  id: string;
  conversation_id: string;
  role: string;
  content: string;
  status: string;
  created_at: Date;
};

function toMessage(row: MessageRow): ConversationMessage {
  return {
    id: row.id,
    conversation_id: row.conversation_id,
    role: row.role as ConversationMessage['role'],
    content: row.content,
    status: row.status as ConversationMessage['status'],
    created_at: row.created_at.toISOString(),
  };
}

const summarySelect = {
  id: true,
  companion_key: true,
  title: true,
  created_at: true,
  updated_at: true,
  last_message_at: true,
  chat_messages: {
    select: { content: true },
    orderBy: [{ created_at: 'desc' as const }, { id: 'desc' as const }],
    take: 1,
  },
};

const messageSelect = {
  id: true,
  conversation_id: true,
  role: true,
  content: true,
  status: true,
  created_at: true,
};

// ---------------------------------------------------------------------------------------------
// Operations
// ---------------------------------------------------------------------------------------------

export function defaultConversationTitle(companionKey: string): string {
  const name = companionDisplayName(companionKey) || companionKey;
  return `New chat with ${name}`;
}

export async function createConversation(
  userId: string,
  input: CreateConversationInput
): Promise<ConversationSummary> {
  try {
    const row = await prisma.chat_conversations.create({
      data: {
        user_id: userId,
        companion_key: input.companion_key,
        title: input.title ?? defaultConversationTitle(input.companion_key),
      },
      select: summarySelect,
    });
    return toSummary(row);
  } catch (error: any) {
    // FK to profiles: the member has no profile row yet (onboarding incomplete).
    if (error?.code === 'P2003') {
      throw new ConversationError(
        'PROFILE_NOT_FOUND',
        400,
        'User profile not found. Please complete onboarding first.'
      );
    }
    throw error;
  }
}

export async function listConversations(
  userId: string,
  query: ListConversationsQuery
): Promise<ConversationListResponse> {
  const cursor = query.cursor ? decodeCursor(query.cursor) : null;

  const rows = await prisma.chat_conversations.findMany({
    where: {
      user_id: userId,
      ...(cursor
        ? {
            OR: [
              { last_message_at: { lt: cursor.at } },
              { last_message_at: cursor.at, id: { lt: cursor.id } },
            ],
          }
        : {}),
    },
    orderBy: [{ last_message_at: 'desc' }, { id: 'desc' }],
    take: query.limit + 1,
    select: summarySelect,
  });

  const hasMore = rows.length > query.limit;
  const page = hasMore ? rows.slice(0, query.limit) : rows;
  const last = page[page.length - 1];

  return {
    items: page.map(toSummary),
    next_cursor: hasMore && last ? encodeCursor(last.last_message_at, last.id) : null,
  };
}

// ---------------------------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------------------------

/**
 * Escapes LIKE wildcards so a member's `%`, `_` or `\` match literally. Prisma 5's `contains`
 * passes the value into `LIKE '%' || $n || '%'` without escaping (Postgres' default LIKE escape is
 * the backslash). The value is always a bound parameter — never interpolated into SQL.
 */
export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/**
 * A one-line excerpt of `content` around the first case-insensitive occurrence of `query`, at most
 * SEARCH_SNIPPET_MAX_CHARS long, with "…" where it was cut. Returns null when `query` is absent.
 */
export function buildSearchSnippet(content: string, query: string): string | null {
  const text = content.replace(/\s+/g, ' ').trim();
  const at = text.toLowerCase().indexOf(query.toLowerCase());
  if (at < 0) return null;
  const max = SEARCH_SNIPPET_MAX_CHARS;
  if (text.length <= max) return text;
  // Keep some lead-in before the match, then fill the rest after it.
  const lead = Math.min(at, Math.max(24, Math.floor((max - query.length) / 3)));
  let start = at - lead;
  let end = Math.min(text.length, start + max - 2);
  if (end - start < max - 2) start = Math.max(0, end - (max - 2));
  // Snap to word boundaries where that loses little.
  if (start > 0) {
    const space = text.indexOf(' ', start);
    if (space > start && space < at && space - start < 16) start = space + 1;
  }
  if (end < text.length) {
    const space = text.lastIndexOf(' ', end);
    if (space > at + query.length && end - space < 16) end = space;
  }
  return `${start > 0 ? '…' : ''}${text.slice(start, end).trim()}${end < text.length ? '…' : ''}`;
}

/**
 * Searches the caller's conversations by title and by the text of their messages (member and
 * companion). Case-insensitive; one entry per conversation; the sidebar's order (most recent
 * activity first, ties by id) with the same opaque cursor as the list.
 *
 * OWNERSHIP: both the conversation and the message conditions are scoped by `user_id` from the
 * verified JWT. Only titles, ids, timestamps and a short excerpt of the newest matching message
 * are returned — never whole messages.
 *
 * COST: Postgres walks the member's conversations in `(user_id, last_message_at DESC, id DESC)`
 * index order and checks each one's messages through `(conversation_id, created_at, id)`, stopping
 * once a page is full. No full-text index is required at current volumes (see the proposed
 * pg_trgm SQL in the change notes for when it would be).
 */
export async function searchConversations(
  userId: string,
  input: SearchConversationsInput
): Promise<ConversationSearchResponse> {
  const query = input.q;
  const cursor = input.cursor ? decodeCursor(input.cursor) : null;
  const pattern = escapeLikePattern(query);
  const containsQuery = { contains: pattern, mode: 'insensitive' as const };

  const rows = await prisma.chat_conversations.findMany({
    where: {
      user_id: userId,
      AND: [
        {
          OR: [
            { title: containsQuery },
            { chat_messages: { some: { user_id: userId, content: containsQuery } } },
          ],
        },
        ...(cursor
          ? [
              {
                OR: [
                  { last_message_at: { lt: cursor.at } },
                  { last_message_at: cursor.at, id: { lt: cursor.id } },
                ],
              },
            ]
          : []),
      ],
    },
    orderBy: [{ last_message_at: 'desc' }, { id: 'desc' }],
    take: input.limit + 1,
    select: {
      id: true,
      companion_key: true,
      title: true,
      created_at: true,
      updated_at: true,
      last_message_at: true,
      // Newest matching message only: the conversation appears once however many messages match.
      chat_messages: {
        where: { user_id: userId, content: containsQuery },
        orderBy: [{ created_at: 'desc' as const }, { id: 'desc' as const }],
        take: 1,
        select: { id: true, role: true, content: true, created_at: true },
      },
    },
  });

  const hasMore = rows.length > input.limit;
  const page = hasMore ? rows.slice(0, input.limit) : rows;
  const last = page[page.length - 1];
  const needle = query.toLowerCase();

  const items: ConversationSearchItem[] = [];
  for (const row of page) {
    const titleMatch = row.title.toLowerCase().includes(needle);
    const message = row.chat_messages[0];
    const snippet = message ? buildSearchSnippet(message.content, query) : null;
    // Defensive: if the database matched something the literal comparison does not (e.g. a
    // collation edge case), leave it out rather than show an unexplained result.
    if (!titleMatch && !snippet) continue;
    items.push({
      id: row.id,
      companion_key: row.companion_key,
      title: row.title,
      created_at: row.created_at.toISOString(),
      updated_at: row.updated_at.toISOString(),
      last_message_at: row.last_message_at.toISOString(),
      title_match: titleMatch,
      match:
        message && snippet
          ? {
              message_id: message.id,
              role: message.role as 'user' | 'assistant',
              snippet,
              created_at: message.created_at.toISOString(),
            }
          : null,
    });
  }

  return {
    items,
    // From the last ROW, not the last item, so a filtered row never causes a gap or a repeat.
    next_cursor: hasMore && last ? encodeCursor(last.last_message_at, last.id) : null,
  };
}

export async function getConversation(userId: string, conversationId: string): Promise<ConversationSummary> {
  const row = await prisma.chat_conversations.findFirst({
    where: { id: conversationId, user_id: userId },
    select: summarySelect,
  });
  if (!row) throw notFound();
  return toSummary(row);
}

/**
 * Same per-member advisory lock `reserveTurn` takes, so a rename or delete can never interleave
 * with a send's reservation (which reads the title and writes the user message).
 */
async function lockMemberTurns(tx: { $executeRaw: typeof prisma.$executeRaw }, userId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`chat_turn:${userId}`}::text))`;
}

/**
 * MANUAL TITLES. A rename bumps `updated_at` strictly past `last_message_at`; create and
 * completeTurn keep the two equal, and reserveTurn keeps the gap when it is already there.
 * `reserveTurn` treats `updated_at > last_message_at` as "the member chose this title" and never
 * replaces it with an automatic one — even if the member typed the default title back in.
 * Automatic titling only happens on the first user message, which reserveTurn handles while the
 * marker is still intact; once that message completes no later write can retitle the thread.
 * Any NEW write to chat_conversations must keep this invariant (or move to a title_is_custom
 * column). No schema change needed today.
 */
export function wasManuallyRenamed(row: { updated_at?: Date | null; last_message_at?: Date | null }): boolean {
  if (!row.updated_at || !row.last_message_at) return false;
  return row.updated_at.getTime() > row.last_message_at.getTime();
}

/** Renames the caller's conversation. Companion, messages and id are untouched. */
export async function renameConversation(
  userId: string,
  conversationId: string,
  title: string
): Promise<ConversationSummary> {
  return prisma.$transaction(async (tx) => {
    await lockMemberTurns(tx, userId);
    const owned = await tx.chat_conversations.findFirst({
      where: { id: conversationId, user_id: userId },
      select: { id: true, last_message_at: true },
    });
    if (!owned) throw notFound();
    // Strictly after last_message_at (see wasManuallyRenamed), even if clocks disagree by a little.
    const updatedAt = new Date(Math.max(Date.now(), owned.last_message_at.getTime() + 1));
    const row = await tx.chat_conversations.update({
      where: { id: owned.id },
      data: { title, updated_at: updatedAt },
      select: summarySelect,
    });
    return toSummary(row);
  });
}

/**
 * Permanently deletes the caller's conversation and its messages. Messages are removed explicitly
 * (owner-scoped) and also by the composite FK's ON DELETE CASCADE. Nothing else is touched: other
 * conversations, companion settings, profiles, voice sessions and billing are out of scope. The
 * planned chat_token_usage ledger references conversations with ON DELETE SET NULL, so billable
 * usage history will survive a delete once that ledger exists.
 */
export async function deleteConversation(userId: string, conversationId: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await lockMemberTurns(tx, userId);
    const owned = await tx.chat_conversations.findFirst({
      where: { id: conversationId, user_id: userId },
      select: { id: true },
    });
    if (!owned) throw notFound();
    await tx.chat_messages.deleteMany({ where: { conversation_id: owned.id, user_id: userId } });
    await tx.chat_conversations.deleteMany({ where: { id: owned.id, user_id: userId } });
  });
}

export async function listMessages(
  userId: string,
  conversationId: string,
  query: ListMessagesQuery
): Promise<MessageListResponse> {
  // Ownership first: an unowned or unknown conversation is a 404, never an empty list.
  const owned = await prisma.chat_conversations.findFirst({
    where: { id: conversationId, user_id: userId },
    select: { id: true },
  });
  if (!owned) throw notFound();

  const before = query.before ? decodeCursor(query.before) : null;

  // Newest page first, then reversed so the response is oldest-first (render order).
  const rows = await prisma.chat_messages.findMany({
    where: {
      conversation_id: conversationId,
      user_id: userId,
      ...(before
        ? {
            OR: [
              { created_at: { lt: before.at } },
              { created_at: before.at, id: { lt: before.id } },
            ],
          }
        : {}),
    },
    orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
    take: query.limit + 1,
    select: messageSelect,
  });

  const hasMore = rows.length > query.limit;
  const page = (hasMore ? rows.slice(0, query.limit) : rows).reverse();
  const oldest = page[0];

  return {
    items: page.map(toMessage),
    next_before: hasMore && oldest ? encodeCursor(oldest.created_at, oldest.id) : null,
  };
}
