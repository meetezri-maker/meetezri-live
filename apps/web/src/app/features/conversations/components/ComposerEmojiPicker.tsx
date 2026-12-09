import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import * as PopoverPrimitive from "@radix-ui/react-popover";
import { cn } from "@/lib/utils";

/** Curated set for chat replies; native glyphs, so no image or font downloads. */
export const COMPOSER_EMOJI: ReadonlyArray<{ emoji: string; name: string }> = [
  { emoji: "😀", name: "grinning face" },
  { emoji: "😊", name: "smiling face with smiling eyes" },
  { emoji: "🙂", name: "slightly smiling face" },
  { emoji: "😂", name: "face with tears of joy" },
  { emoji: "🥰", name: "smiling face with hearts" },
  { emoji: "😍", name: "heart eyes" },
  { emoji: "😌", name: "relieved face" },
  { emoji: "😇", name: "smiling face with halo" },
  { emoji: "🤗", name: "hugging face" },
  { emoji: "🤔", name: "thinking face" },
  { emoji: "😐", name: "neutral face" },
  { emoji: "😕", name: "confused face" },
  { emoji: "😔", name: "pensive face" },
  { emoji: "😢", name: "crying face" },
  { emoji: "😭", name: "loudly crying face" },
  { emoji: "🥺", name: "pleading face" },
  { emoji: "😰", name: "anxious face" },
  { emoji: "😩", name: "weary face" },
  { emoji: "😤", name: "face with steam" },
  { emoji: "😠", name: "angry face" },
  { emoji: "😴", name: "sleeping face" },
  { emoji: "🥱", name: "yawning face" },
  { emoji: "😮‍💨", name: "face exhaling" },
  { emoji: "🫶", name: "heart hands" },
  { emoji: "🙏", name: "folded hands" },
  { emoji: "👍", name: "thumbs up" },
  { emoji: "👋", name: "waving hand" },
  { emoji: "👏", name: "clapping hands" },
  { emoji: "💪", name: "flexed biceps" },
  { emoji: "🤞", name: "crossed fingers" },
  { emoji: "❤️", name: "red heart" },
  { emoji: "💜", name: "purple heart" },
  { emoji: "✨", name: "sparkles" },
  { emoji: "🌱", name: "seedling" },
  { emoji: "🌸", name: "cherry blossom" },
  { emoji: "☀️", name: "sun" },
  { emoji: "🌙", name: "crescent moon" },
  { emoji: "⭐", name: "star" },
  { emoji: "🔥", name: "fire" },
  { emoji: "🎉", name: "party popper" },
];

const COLUMNS = 8;

interface ComposerEmojiPickerProps {
  /** The trigger button; rendered via `asChild`. */
  children: ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (emoji: string) => void;
  /** Radix sees Escape first (document capture); lets the composer keep it from bubbling further. */
  onEscapeKeyDown?: (event: globalThis.KeyboardEvent) => void;
  /** Called when the picker closes so focus can go back to the message field. */
  onRequestFocusReturn: () => void;
}

/**
 * Lightweight emoji grid for the chat composer, on Radix Popover (already a dependency): Escape and
 * outside-click dismiss, collision handling keeps it in the viewport, and it layers correctly over
 * the mobile quick-chat sheet (a Radix Dialog). Opened with a pointer, focus stays in the message
 * field; opened from the keyboard, focus moves into the grid (arrow keys move between emoji).
 * The picker stays open so several emoji can be added in a row.
 */
export function ComposerEmojiPicker({
  children,
  open,
  onOpenChange,
  onSelect,
  onEscapeKeyDown,
  onRequestFocusReturn,
}: ComposerEmojiPickerProps) {
  const openedWithPointer = useRef(false);
  const gridRef = useRef<HTMLDivElement>(null);
  const [activeIndex, setActiveIndex] = useState(0);

  const focusIndex = (index: number) => {
    const next = Math.max(0, Math.min(COMPOSER_EMOJI.length - 1, index));
    setActiveIndex(next);
    gridRef.current?.querySelectorAll<HTMLButtonElement>("button")[next]?.focus();
  };

  const onGridKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const moves: Record<string, number> = {
      ArrowRight: 1,
      ArrowLeft: -1,
      ArrowDown: COLUMNS,
      ArrowUp: -COLUMNS,
    };
    if (event.key in moves) {
      event.preventDefault();
      focusIndex(activeIndex + moves[event.key]);
    } else if (event.key === "Home") {
      event.preventDefault();
      focusIndex(0);
    } else if (event.key === "End") {
      event.preventDefault();
      focusIndex(COMPOSER_EMOJI.length - 1);
    }
  };

  return (
    <PopoverPrimitive.Root
      open={open}
      onOpenChange={(next) => {
        if (next) setActiveIndex(0);
        onOpenChange(next);
      }}
    >
      <PopoverPrimitive.Trigger
        asChild
        onPointerDown={() => {
          openedWithPointer.current = true;
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") openedWithPointer.current = false;
        }}
      >
        {children}
      </PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          side="top"
          align="end"
          sideOffset={10}
          collisionPadding={8}
          data-testid="composer-emoji-picker"
          data-composer-emoji-picker=""
          onEscapeKeyDown={onEscapeKeyDown}
          onOpenAutoFocus={(event) => {
            // Pointer: keep the caret in the textarea. Keyboard: land on the first emoji.
            if (openedWithPointer.current) event.preventDefault();
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            onRequestFocusReturn();
          }}
          className={cn(
            // Above the mobile quick-chat sheet (z-[56]); below the nav drawer / app dialogs (z-[60]).
            "z-[58] w-[min(19.5rem,calc(100vw-1rem))] rounded-2xl border p-2 outline-none",
            "border-white/15 bg-[#1f1238]/95 text-white backdrop-blur-xl",
            "shadow-[0_18px_50px_-12px_rgba(0,0,0,0.7),0_0_32px_-12px_rgba(168,85,247,0.55)]",
            "[html[data-ezri-theme=light]_&]:border-violet-200 [html[data-ezri-theme=light]_&]:bg-white [html[data-ezri-theme=light]_&]:text-[#24163d]",
            "[html[data-ezri-theme=light]_&]:shadow-[0_18px_45px_rgba(88,28,135,0.16)]",
            "motion-safe:animate-in motion-safe:fade-in motion-safe:zoom-in-95"
          )}
        >
          <div
            ref={gridRef}
            role="group"
            aria-label="Emoji"
            onKeyDown={onGridKeyDown}
            className="grid max-h-[min(13rem,40dvh)] grid-cols-8 gap-0.5 overflow-y-auto overscroll-contain"
          >
            {COMPOSER_EMOJI.map(({ emoji, name }, index) => (
              <button
                key={emoji}
                type="button"
                tabIndex={index === activeIndex ? 0 : -1}
                aria-label={`Insert ${name}`}
                title={name}
                // Keep focus (and the caret) in the message field on pointer selection.
                onMouseDown={(event) => event.preventDefault()}
                onFocus={() => setActiveIndex(index)}
                onClick={() => onSelect(emoji)}
                className={cn(
                  "flex aspect-square items-center justify-center rounded-lg text-[1.375rem] leading-none",
                  "transition-colors hover:bg-white/10 focus-visible:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-fuchsia-300/70",
                  "[html[data-ezri-theme=light]_&]:hover:bg-violet-100 [html[data-ezri-theme=light]_&]:focus-visible:bg-violet-100"
                )}
              >
                <span aria-hidden>{emoji}</span>
              </button>
            ))}
          </div>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}

/** Inserts `text` over the selection [start, end) and returns the new value and caret position. */
export function insertAtSelection(value: string, start: number, end: number, text: string) {
  const from = Math.max(0, Math.min(start, value.length));
  const to = Math.max(from, Math.min(end, value.length));
  return { value: value.slice(0, from) + text + value.slice(to), caret: from + text.length };
}
