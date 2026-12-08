import { z } from 'zod';
import { DEFAULT_AI_COMPANIONS } from '@meetezri/shared';

/**
 * Conversations Module (text chat) — request/response contracts.
 *
 * Kept entirely separate from `sessions.schema.ts`: text chat never touches voice sessions,
 * `session_messages`, or minutes billing.
 */

/** Canonical companion ids (e.g. "Sara Mitchell"), never display names (e.g. "Romy"). */
export const CONVERSATION_COMPANION_KEYS: readonly string[] = DEFAULT_AI_COMPANIONS.map((c) => c.id);

export const TITLE_MAX_CHARS = 200;
export const PREVIEW_MAX_CHARS = 120;
export const LIST_DEFAULT_LIMIT = 20;
export const LIST_MAX_LIMIT = 50;
export const MESSAGES_DEFAULT_LIMIT = 50;
export const MESSAGES_MAX_LIMIT = 100;
export const SEARCH_QUERY_MAX_CHARS = 100;
export const SEARCH_DEFAULT_LIMIT = 20;
export const SEARCH_MAX_LIMIT = 50;
export const SEARCH_SNIPPET_MAX_CHARS = 120;

export const createConversationSchema = z
  .object({
    companion_key: z
      .string()
      .trim()
      .refine((key) => CONVERSATION_COMPANION_KEYS.includes(key), {
        message: 'Unknown companion.',
      }),
    title: z.string().trim().min(1).max(TITLE_MAX_CHARS).optional(),
  })
  .strict();

/**
 * Member-chosen title (rename). Shorter than the column limit (TITLE_MAX_CHARS) so it fits a
 * sidebar row; the web client enforces the same limit (`conversationList.ts` → `validateConversationTitle`). Whitespace —
 * including newlines — collapses to single spaces, so a title is always one line.
 */
export const RENAME_TITLE_MAX_CHARS = 80;

export const renameConversationSchema = z
  .object({
    title: z
      .string()
      .max(RENAME_TITLE_MAX_CHARS * 4)
      .transform((value) => value.replace(/\s+/g, ' ').trim())
      .pipe(
        z
          .string()
          .min(1, { message: 'Enter a title.' })
          .max(RENAME_TITLE_MAX_CHARS, { message: `Titles can be up to ${RENAME_TITLE_MAX_CHARS} characters.` })
      ),
  })
  .strict();

export const conversationParamsSchema = z.object({
  id: z.string().uuid(),
});

/** Opaque pagination cursor (base64url). Shape is validated when decoded. */
const cursorSchema = z.string().min(1).max(200);

export const listConversationsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(LIST_MAX_LIMIT).default(LIST_DEFAULT_LIMIT),
  cursor: cursorSchema.optional(),
});

export const listMessagesQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(MESSAGES_MAX_LIMIT).default(MESSAGES_DEFAULT_LIMIT),
  /** Load messages OLDER than this cursor (scrolling back through a thread). */
  before: cursorSchema.optional(),
});

/**
 * Search. Sent as a POST body, not a query string: the API's request logger records URLs, and
 * search terms are member content. Whitespace runs collapse to one space; the ends are trimmed.
 */
export const searchConversationsSchema = z
  .object({
    q: z
      .string()
      .max(SEARCH_QUERY_MAX_CHARS * 4)
      .transform((value) => value.replace(/\s+/g, ' ').trim())
      .pipe(
        z
          .string()
          .min(1, { message: 'Enter something to search for.' })
          .max(SEARCH_QUERY_MAX_CHARS, { message: `Searches can be up to ${SEARCH_QUERY_MAX_CHARS} characters.` })
      ),
    limit: z.number().int().min(1).max(SEARCH_MAX_LIMIT).default(SEARCH_DEFAULT_LIMIT),
    cursor: cursorSchema.optional(),
  })
  .strict();

export const conversationSummarySchema = z.object({
  id: z.string().uuid(),
  companion_key: z.string(),
  title: z.string(),
  /** Excerpt of the latest message, or "" when the thread has no messages yet. */
  preview: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
  last_message_at: z.string(),
});

export const conversationMessageSchema = z.object({
  id: z.string().uuid(),
  conversation_id: z.string().uuid(),
  role: z.enum(['user', 'assistant']),
  content: z.string(),
  status: z.enum(['pending', 'complete', 'interrupted', 'failed']),
  created_at: z.string(),
});

export const conversationListResponseSchema = z.object({
  items: z.array(conversationSummarySchema),
  next_cursor: z.string().nullable(),
});

export const messageListResponseSchema = z.object({
  /** Oldest first within the page. */
  items: z.array(conversationMessageSchema),
  /** Pass as `before` to load the previous (older) page; null when there is none. */
  next_before: z.string().nullable(),
});

export const conversationSearchItemSchema = z.object({
  id: z.string().uuid(),
  companion_key: z.string(),
  title: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
  last_message_at: z.string(),
  title_match: z.boolean(),
  /** Excerpt around the newest matching message, or null when only the title matched. */
  match: z
    .object({
      message_id: z.string().uuid(),
      role: z.enum(['user', 'assistant']),
      snippet: z.string(),
      created_at: z.string(),
    })
    .nullable(),
});

export const conversationSearchResponseSchema = z.object({
  /** One entry per conversation, most recently active first (the sidebar's order). */
  items: z.array(conversationSearchItemSchema),
  next_cursor: z.string().nullable(),
});

export const errorResponseSchema = z.object({
  statusCode: z.number(),
  error: z.string(),
  code: z.string(),
  message: z.string(),
  /** DAILY_LIMIT_REACHED only: the member's allowance and when it resets (UTC ISO). */
  limit: z.number().optional(),
  resets_at: z.string().optional(),
});

export type CreateConversationInput = z.infer<typeof createConversationSchema>;
export type RenameConversationInput = z.infer<typeof renameConversationSchema>;
export type ListConversationsQuery = z.infer<typeof listConversationsQuerySchema>;
export type ListMessagesQuery = z.infer<typeof listMessagesQuerySchema>;
export type SearchConversationsInput = z.infer<typeof searchConversationsSchema>;
export type ConversationSearchItem = z.infer<typeof conversationSearchItemSchema>;
export type ConversationSearchResponse = z.infer<typeof conversationSearchResponseSchema>;
export type ConversationSummary =z.infer<typeof conversationSummarySchema>;
export type ConversationMessage = z.infer<typeof conversationMessageSchema>;
export type ConversationListResponse = z.infer<typeof conversationListResponseSchema>;
export type MessageListResponse = z.infer<typeof messageListResponseSchema>;
