import type { ConversationSummary } from "./types";

function startOfLocalDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** List timestamp label: "Today", "Yesterday", otherwise "Oct 27". */
export function formatConversationListDate(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const dayDiff = Math.round((startOfLocalDay(now) - startOfLocalDay(date)) / DAY_MS);
  if (dayDiff === 0) return "Today";
  if (dayDiff === 1) return "Yesterday";
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/** Bubble timestamp, e.g. "10:24 AM". */
export function formatMessageTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}

const TITLE_MAX_CHARS = 40;

/**
 * Basic title from the first user message: whitespace collapsed, cut at a word boundary within
 * 40 characters with an ellipsis. Returns "" for blank input so callers keep their default title.
 */
export function deriveConversationTitle(firstUserMessage: string): string {
  const text = firstUserMessage.replace(/\s+/g, " ").trim();
  if (!text) return "";
  if (text.length <= TITLE_MAX_CHARS) return text.charAt(0).toUpperCase() + text.slice(1);
  const cut = text.slice(0, TITLE_MAX_CHARS);
  const lastSpace = cut.lastIndexOf(" ");
  const base = (lastSpace > 15 ? cut.slice(0, lastSpace) : cut).replace(/[\s.,;:!?-]+$/, "");
  return `${base.charAt(0).toUpperCase()}${base.slice(1)}…`;
}

/** Longest member-chosen title. Same limit as the API (`RENAME_TITLE_MAX_CHARS`). */
export const CONVERSATION_TITLE_MAX_CHARS = 80;

/** Rename rule shared by the dialog and both services: whitespace collapsed, 1–80 characters. */
export function validateConversationTitle(
  raw: string
): { ok: true; title: string } | { ok: false; message: string } {
  const title = raw.replace(/\s+/g, " ").trim();
  if (!title) return { ok: false, message: "Enter a title." };
  if (title.length > CONVERSATION_TITLE_MAX_CHARS) {
    return { ok: false, message: `Titles can be up to ${CONVERSATION_TITLE_MAX_CHARS} characters.` };
  }
  return { ok: true, title };
}

/** List preview excerpt: single line, ~60 characters. */
export function toPreviewExcerpt(content: string): string {
  const text = content.replace(/\s+/g, " ").trim();
  return text.length > 60 ? `${text.slice(0, 57).trimEnd()}…` : text;
}

/** Most recent activity first. Does not mutate the input. */
export function sortConversationsByRecent(items: readonly ConversationSummary[]): ConversationSummary[] {
  return [...items].sort(
    (a, b) => new Date(b.lastMessageAt).getTime() - new Date(a.lastMessageAt).getTime()
  );
}

/** Longest search query (same limit as the API's `SEARCH_QUERY_MAX_CHARS`). */
export const CONVERSATION_SEARCH_MAX_CHARS = 100;

/** Search query as the API sees it: whitespace runs collapsed, ends trimmed, capped in length. */
export function normalizeSearchQuery(raw: string): string {
  return raw.replace(/\s+/g, " ").trim().slice(0, CONVERSATION_SEARCH_MAX_CHARS);
}

const SNIPPET_MAX_CHARS = 120;

/**
 * One-line excerpt of `content` around the first case-insensitive occurrence of `query`
 * (≤120 characters, "…" where cut). Mirrors the API's `buildSearchSnippet`; null when absent.
 */
export function buildSearchSnippet(content: string, query: string): string | null {
  const text = content.replace(/\s+/g, " ").trim();
  const at = text.toLowerCase().indexOf(query.toLowerCase());
  if (!query || at < 0) return null;
  if (text.length <= SNIPPET_MAX_CHARS) return text;
  const lead = Math.min(at, Math.max(24, Math.floor((SNIPPET_MAX_CHARS - query.length) / 3)));
  let start = at - lead;
  let end = Math.min(text.length, start + SNIPPET_MAX_CHARS - 2);
  if (end - start < SNIPPET_MAX_CHARS - 2) start = Math.max(0, end - (SNIPPET_MAX_CHARS - 2));
  if (start > 0) {
    const space = text.indexOf(" ", start);
    if (space > start && space < at && space - start < 16) start = space + 1;
  }
  if (end < text.length) {
    const space = text.lastIndexOf(" ", end);
    if (space > at + query.length && end - space < 16) end = space;
  }
  return `${start > 0 ? "…" : ""}${text.slice(start, end).trim()}${end < text.length ? "…" : ""}`;
}

/** Splits `text` into plain and matching parts (case-insensitive) for highlighting. */
export function splitOnMatches(text: string, query: string): Array<{ text: string; match: boolean }> {
  if (!query) return [{ text, match: false }];
  const lower = text.toLowerCase();
  const needle = query.toLowerCase();
  const parts: Array<{ text: string; match: boolean }> = [];
  let from = 0;
  let at = lower.indexOf(needle, from);
  while (at >= 0) {
    if (at > from) parts.push({ text: text.slice(from, at), match: false });
    parts.push({ text: text.slice(at, at + needle.length), match: true });
    from = at + needle.length;
    at = lower.indexOf(needle, from);
  }
  if (from < text.length) parts.push({ text: text.slice(from), match: false });
  return parts;
}

/** Title search (case-insensitive). An empty query returns everything. */
export function filterConversationsByTitle(
  items: readonly ConversationSummary[],
  query: string
): ConversationSummary[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...items];
  return items.filter((item) => item.title.toLowerCase().includes(q));
}
