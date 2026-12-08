import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@/app/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/app/components/ui/dialog";
import { cn } from "@/lib/utils";
import { CONVERSATION_TITLE_MAX_CHARS, validateConversationTitle } from "../conversationList";
import { ConversationServiceError } from "../conversationService";
import type { ConversationSummary } from "../types";
import { conversationsField, conversationsPrimaryPill } from "./conversationsUi";

/**
 * Rename / Delete for a saved conversation: the three-dot row menu in the history column and the
 * two dialogs it opens. Dialogs share the companion selector's look (modal on desktop, bottom sheet
 * below `sm`) and are portaled, so they re-apply the `.solace-app` theme scope.
 */

const sheetDialog = cn(
  "solace-app border-[color:var(--solace-border)] bg-[color:var(--solace-bg-elevated)] text-[color:var(--solace-text)]",
  "shadow-[0_0_60px_-16px_rgba(168,85,247,0.55),0_40px_100px_-48px_rgba(0,0,0,0.85)] sm:max-w-md sm:rounded-[1.5rem]",
  "max-sm:top-auto max-sm:bottom-0 max-sm:max-w-full max-sm:translate-y-0 max-sm:rounded-t-[1.5rem] max-sm:rounded-b-none",
  "max-sm:pb-[calc(env(safe-area-inset-bottom,0px)+1.5rem)]"
);

const secondaryPill = cn(
  "inline-flex items-center justify-center rounded-full border border-[color:var(--solace-border)] px-5 py-2.5 text-sm font-semibold",
  "text-[color:var(--solace-text)] transition-colors hover:bg-[color-mix(in_srgb,var(--solace-text)_6%,transparent)]",
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-fuchsia-300/70 disabled:pointer-events-none disabled:opacity-55"
);

const dangerPill = cn(
  "inline-flex items-center justify-center gap-2 rounded-full px-5 py-2.5 text-sm font-semibold text-white",
  "bg-rose-600 shadow-[0_0_24px_-6px_rgba(244,63,94,0.6)] transition-colors hover:bg-rose-500",
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-300 disabled:pointer-events-none disabled:opacity-55"
);

const errorLine = "text-sm text-rose-300 [html[data-ezri-theme=light]_&]:text-rose-600";

function failureText(error: unknown, fallback: string): string {
  if (error instanceof ConversationServiceError && error.code !== "ABORTED") return error.message;
  return fallback;
}

// ---------------------------------------------------------------------------------------------
// Row menu
// ---------------------------------------------------------------------------------------------

interface ConversationRowMenuProps {
  conversation: ConversationSummary;
  /** Row is the open thread: keep the trigger visible. */
  active: boolean;
  onRename: (conversation: ConversationSummary) => void;
  onDelete: (conversation: ConversationSummary) => void;
}

// No `--solace-text` in these classes: the light theme forces `color: var(--text-primary)` on any
// element whose class mentions it, which would override the Delete item's rose colour.
const menuItem = cn(
  "flex cursor-pointer select-none items-center gap-2.5 rounded-xl px-3 py-2.5 text-sm outline-none transition-colors",
  "data-[highlighted]:bg-violet-400/15 [html[data-ezri-theme=light]_&]:data-[highlighted]:bg-violet-100"
);

/**
 * The trigger sits beside the row link (never inside it), so opening the menu never opens the
 * conversation. Always visible on touch screens; on hover-capable screens it appears on row hover
 * or keyboard focus, and stays visible on the open thread and while the menu is open.
 */
export function ConversationRowMenu({ conversation, active, onRename, onDelete }: ConversationRowMenuProps) {
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger
        aria-label={`More options for ${conversation.title}`}
        title="More options"
        className={cn(
          "absolute right-1.5 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full",
          "text-[color:var(--solace-muted)] transition-[opacity,background-color,color]",
          "hover:bg-[color-mix(in_srgb,var(--solace-text)_10%,transparent)] hover:text-[color:var(--solace-text)]",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-fuchsia-300/70",
          "data-[state=open]:bg-[color-mix(in_srgb,var(--solace-text)_10%,transparent)] data-[state=open]:text-[color:var(--solace-text)]",
          !active &&
            "[@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:group-focus-within:opacity-100 [@media(hover:hover)]:data-[state=open]:opacity-100"
        )}
      >
        <MoreHorizontal className="h-4 w-4" aria-hidden />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={6}
          collisionPadding={12}
          className={cn(
            "solace-app z-[60] min-w-[11rem] rounded-2xl border border-[color:var(--solace-border)] p-1.5",
            "bg-[color:var(--solace-bg-elevated)] text-[color:var(--solace-text)]",
            "shadow-[0_0_40px_-14px_rgba(168,85,247,0.55),0_24px_60px_-28px_rgba(0,0,0,0.85)]",
            "[html[data-ezri-theme=light]_&]:shadow-[0_18px_45px_rgba(88,28,135,0.12)]"
          )}
        >
          <DropdownMenu.Item className={menuItem} onSelect={() => onRename(conversation)}>
            <Pencil className="h-4 w-4 text-[color:var(--solace-muted)]" aria-hidden />
            Rename
          </DropdownMenu.Item>
          <DropdownMenu.Item
            className={cn(menuItem, "text-rose-300 [html[data-ezri-theme=light]_&]:text-rose-600")}
            onSelect={() => onDelete(conversation)}
          >
            <Trash2 className="h-4 w-4" aria-hidden />
            Delete
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

// ---------------------------------------------------------------------------------------------
// Rename
// ---------------------------------------------------------------------------------------------

interface RenameConversationDialogProps {
  /** The conversation being renamed; null = closed. */
  conversation: ConversationSummary | null;
  onClose: () => void;
  /** Resolves once the server accepted the title; rejects to keep the dialog open with an error. */
  onSave: (conversationId: string, title: string) => Promise<unknown>;
}

export function RenameConversationDialog({ conversation, onClose, onSave }: RenameConversationDialogProps) {
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const inputId = useId();
  const hintId = useId();
  const errorId = useId();

  useEffect(() => {
    if (!conversation) return;
    setValue(conversation.title);
    setError(null);
    setSaving(false);
  }, [conversation]);

  const length = value.replace(/\s+/g, " ").trim().length;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!conversation || saving) return;
    const checked = validateConversationTitle(value);
    if (!checked.ok) {
      setError(checked.message);
      inputRef.current?.focus();
      return;
    }
    if (checked.title === conversation.title) {
      onClose();
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSave(conversation.id, checked.title);
      onClose();
    } catch (err) {
      setError(failureText(err, "We couldn’t rename this conversation. Please try again."));
      setSaving(false);
    }
  };

  return (
    <Dialog open={conversation !== null} onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent
        className={sheetDialog}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          inputRef.current?.focus();
          inputRef.current?.select();
        }}
      >
        <form onSubmit={submit} noValidate className="grid gap-4">
          <div>
            <DialogTitle className="text-lg font-semibold text-[color:var(--solace-text)]">Rename conversation</DialogTitle>
            <DialogDescription className="mt-1 text-sm text-[color:var(--solace-muted)]">
              Choose a name that helps you find this conversation later.
            </DialogDescription>
          </div>
          <div className="grid gap-1.5">
            <label htmlFor={inputId} className="text-xs font-medium text-[color:var(--solace-muted)]">
              Title
            </label>
            <div className={conversationsField}>
              <input
                id={inputId}
                ref={inputRef}
                value={value}
                onChange={(event) => {
                  setValue(event.target.value);
                  if (error) setError(null);
                }}
                disabled={saving}
                autoComplete="off"
                enterKeyHint="done"
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? `${errorId} ${hintId}` : hintId}
                className="min-w-0 flex-1 bg-transparent text-sm text-[color:var(--solace-text)] placeholder:text-[color:var(--solace-muted)] focus:outline-none"
              />
            </div>
            {/* div, not p: the light theme forces `.solace-app p { color: inherit }`. */}
            <div
              id={hintId}
              className={cn(
                "text-right text-[11px]",
                length > CONVERSATION_TITLE_MAX_CHARS ? "text-rose-300 [html[data-ezri-theme=light]_&]:text-rose-600" : "text-[color:var(--solace-muted)]"
              )}
            >
              {length}/{CONVERSATION_TITLE_MAX_CHARS}
            </div>
            {error ? (
              <div id={errorId} role="alert" className={errorLine}>
                {error}
              </div>
            ) : null}
          </div>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <button type="button" onClick={onClose} disabled={saving} className={secondaryPill}>
              Cancel
            </button>
            <button type="submit" disabled={saving} className={conversationsPrimaryPill}>
              {saving ? "Saving…" : "Save"}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------------------------
// Delete
// ---------------------------------------------------------------------------------------------

interface DeleteConversationDialogProps {
  conversation: ConversationSummary | null;
  onClose: () => void;
  /** Resolves once the server confirmed the delete; rejects to keep the dialog open with an error. */
  onConfirm: (conversationId: string) => Promise<unknown>;
}

export function DeleteConversationDialog({ conversation, onClose, onConfirm }: DeleteConversationDialogProps) {
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  // Keep the last title on screen while the dialog animates closed.
  const [shown, setShown] = useState<ConversationSummary | null>(conversation);

  useEffect(() => {
    if (!conversation) return;
    setShown(conversation);
    setError(null);
    setDeleting(false);
  }, [conversation]);

  const confirm = async () => {
    if (!conversation || deleting) return;
    setDeleting(true);
    setError(null);
    try {
      await onConfirm(conversation.id);
      onClose();
    } catch (err) {
      setError(failureText(err, "We couldn’t delete this conversation. Please try again."));
      setDeleting(false);
    }
  };

  return (
    <AlertDialog open={conversation !== null} onOpenChange={(open) => !open && !deleting && onClose()}>
      <AlertDialogContent className={sheetDialog}>
        <div>
          <AlertDialogTitle className="text-lg font-semibold text-[color:var(--solace-text)]">
            Delete conversation?
          </AlertDialogTitle>
          <AlertDialogDescription className="mt-2 text-sm leading-relaxed text-[color:var(--solace-muted)]">
            “<span className="break-words font-medium text-[color:var(--solace-text)]">{shown?.title}</span>” and all of
            its messages will be permanently deleted. This can’t be undone.
          </AlertDialogDescription>
        </div>
        {error ? (
          <div role="alert" className={errorLine}>
            {error}
          </div>
        ) : null}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <AlertDialogCancel disabled={deleting} className={cn(secondaryPill, "mt-0")}>
            Cancel
          </AlertDialogCancel>
          <button type="button" onClick={confirm} disabled={deleting} className={dangerPill}>
            <Trash2 className="h-4 w-4" aria-hidden />
            {deleting ? "Deleting…" : "Delete"}
          </button>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}
