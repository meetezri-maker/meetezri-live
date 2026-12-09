import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { SendHorizontal, Smile } from "lucide-react";
import { cn } from "@/lib/utils";
import { COARSE_POINTER_QUERY, useMediaQuery } from "../hooks/useMediaQuery";
import { ComposerEmojiPicker, insertAtSelection } from "./ComposerEmojiPicker";
import { composerShell, sendButton } from "./conversationsUi";

export interface ChatComposerHandle {
  focus: () => void;
}

interface ChatComposerProps {
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  /** A reply is in flight: typing stays allowed, sending does not. */
  busy: boolean;
  companionName: string;
  className?: string;
}

const MAX_HEIGHT_PX = 140;

/**
 * Message composer. Enter sends on desktop (fine pointer); Shift+Enter adds a line. On touch
 * devices Enter keeps its natural newline behaviour and the send button sends.
 * The emoji button opens a picker that inserts at the caret. Attachments are not supported, so there
 * is no attachment control.
 */
export const ChatComposer = forwardRef<ChatComposerHandle, ChatComposerProps>(function ChatComposer(
  { value, onChange, onSend, busy, companionName, className },
  ref
) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const coarsePointer = useMediaQuery(COARSE_POINTER_QUERY);
  const canSend = value.trim().length > 0 && !busy;
  const [emojiOpen, setEmojiOpen] = useState(false);
  /** Caret to restore once an emoji insertion has re-rendered the controlled textarea. */
  const pendingCaret = useRef<number | null>(null);
  /** The Escape keydown that closed the picker, so it doesn't also minimize the quick chat. */
  const pickerEscape = useRef<globalThis.KeyboardEvent | null>(null);

  useImperativeHandle(ref, () => ({
    focus: () => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    },
  }));

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT_PX)}px`;
  }, [value]);

  useLayoutEffect(() => {
    const el = textareaRef.current;
    const caret = pendingCaret.current;
    if (!el || caret === null) return;
    pendingCaret.current = null;
    el.setSelectionRange(caret, caret);
  }, [value]);

  const insertEmoji = (emoji: string) => {
    const el = textareaRef.current;
    const start = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? value.length;
    const next = insertAtSelection(value, start, end, emoji);
    pendingCaret.current = next.caret;
    onChange(next.value);
    // Pointer picks never take focus from the field. If nothing has focus (desktop), put it in the
    // field so typing continues at the emoji. Keyboard users stay in the grid to pick more; on touch
    // the field is not forced, so the on-screen keyboard doesn't jump up under the picker.
    const active = document.activeElement;
    const inPicker = active instanceof Element && active.closest("[data-composer-emoji-picker]");
    if (el && !inPicker && (!coarsePointer || active === el)) el.focus({ preventScroll: true });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || coarsePointer) return;
    event.preventDefault();
    if (canSend) onSend();
  };

  return (
    <form
      className={cn("flex items-end gap-2", className)}
      // React bubbles through the picker's portal too, so this covers the field, button and grid.
      onKeyDown={(event) => {
        if (event.key === "Escape" && pickerEscape.current === event.nativeEvent) event.stopPropagation();
      }}
      onSubmit={(event) => {
        event.preventDefault();
        if (canSend) onSend();
      }}
    >
      <div className={composerShell}>
        <label htmlFor="conversation-composer" className="sr-only">
          Message {companionName}
        </label>
        <textarea
          id="conversation-composer"
          ref={textareaRef}
          rows={1}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={onKeyDown}
          placeholder="Type a message…"
          enterKeyHint={coarsePointer ? "enter" : "send"}
          aria-describedby="conversation-composer-hint"
          className="max-h-[140px] min-h-[1.5rem] min-w-0 flex-1 resize-none bg-transparent py-1.5 text-[0.9375rem] leading-6 text-[#24163d] placeholder:text-[#7a6a96] focus:outline-none"
        />
        <span id="conversation-composer-hint" className="sr-only">
          {coarsePointer ? "Use the send button to send." : "Press Enter to send, Shift and Enter for a new line."}
        </span>
        <ComposerEmojiPicker
          open={emojiOpen}
          onOpenChange={setEmojiOpen}
          onSelect={insertEmoji}
          onEscapeKeyDown={(event) => {
            pickerEscape.current = event;
          }}
          onRequestFocusReturn={() => {
            const el = textareaRef.current;
            if (el && !coarsePointer) el.focus({ preventScroll: true });
          }}
        >
          <button
            type="button"
            aria-label={emojiOpen ? "Close emoji picker" : "Add emoji"}
            title="Emoji"
            // Keep focus (and the caret) in the message field when clicked.
            onMouseDown={(event) => event.preventDefault()}
            className={cn(
              "mb-1 shrink-0 rounded-full p-1 text-[#7a6a96] transition-colors",
              "hover:bg-violet-200/60 hover:text-[#4c1d95] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-fuchsia-400/70",
              emojiOpen && "bg-violet-200/70 text-[#4c1d95]"
            )}
          >
            <Smile className="h-5 w-5" aria-hidden />
          </button>
        </ComposerEmojiPicker>
      </div>
      <button type="submit" disabled={!canSend} aria-label="Send message" className={sendButton}>
        <SendHorizontal className="h-[18px] w-[18px]" aria-hidden />
      </button>
    </form>
  );
});
