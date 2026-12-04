import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/app/components/ui/dialog";
import {
  FoundingMemberFormSuspense,
  preloadFoundingMemberForm,
} from "./DeferredFoundingMemberForm";
import { FOUNDING_CIRCLE, FOUNDING_FORM, SECTION_IDS } from "./prelaunch.content";
import { trackPrelaunchEvent } from "./prelaunch.analytics";

/**
 * UI-127: keeps this dialog on its approved dark styling when a visitor has
 * saved the light appearance. The global light rules repaint `.solace-landing`
 * (its background, tokens and every `.text-white` descendant) and the shared
 * modal shell adds a light panel, but the form's labels, inputs and error text
 * are dark-surface colours, so they turned light-on-light. Every value here is
 * what the dialog already renders in the default dark appearance, so dark mode
 * is unchanged; `!` lets these page-local utilities outrank the global light
 * overrides (layered `!important` beats unlayered `!important`).
 */
const SIGNUP_DIALOG_KEEP_DARK = [
  "!border-white/10 !bg-[#080b1a]/95 !bg-none !shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]",
  "[--solace-ds-text:#f7f3ff]! [--solace-ds-text-muted:#a7a1b8]! ![color:var(--solace-ds-text)]",
  "[&_.text-white]:!text-white",
].join(" ");

/**
 * UI-131: the control that disclosed the opener's container (for example the
 * mobile menu's toggle, `aria-controls="prelaunch-mobile-menu"`). It is the
 * fallback focus target when the opener itself unmounts as the dialog opens.
 */
function findDisclosureControl(opener: HTMLElement): HTMLElement | null {
  for (let node = opener.parentElement; node; node = node.parentElement) {
    if (!node.id) continue;
    const control = document.querySelector<HTMLElement>(
      `[aria-controls~="${CSS.escape(node.id)}"]`,
    );
    if (control && !node.contains(control)) return control;
  }
  return null;
}

interface FoundingMemberSignupContextValue {
  /** Opens the shared signup flow. `origin` is analytics context only. */
  openSignup: (origin: string) => void;
}

const FoundingMemberSignupContext = createContext<FoundingMemberSignupContextValue | null>(null);

/**
 * Single source of the Founding Member conversion flow.
 *
 * Every primary CTA on the page calls `openSignup`, which presents the same
 * `FoundingMemberForm` used inline in Section 8 — there is deliberately no
 * second conversion path. Radix Dialog supplies focus trapping and Escape
 * handling; `openerRef` restores focus to the triggering button on close.
 */
export function FoundingMemberSignupProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [origin, setOrigin] = useState("unknown");
  /** UI-128: the control that opened the dialog, so focus can return to it on close. */
  const openerRef = useRef<HTMLElement | null>(null);
  /** UI-131: where focus goes if the opener has unmounted by the time the dialog closes. */
  const fallbackRef = useRef<HTMLElement | null>(null);

  const openSignup = useCallback((nextOrigin: string) => {
    setOrigin(nextOrigin);
    trackPrelaunchEvent("founding_member_cta_clicked", { origin: nextOrigin });
    preloadFoundingMemberForm();

    // Section 8 owns the inline form; sending the visitor there keeps the full
    // benefits context visible instead of hiding it behind a modal.
    if (nextOrigin === "founding_circle_section") {
      document
        .getElementById(SECTION_IDS.foundingCircle)
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }

    // Radix only restores focus to a <DialogTrigger>; every CTA opens this dialog
    // programmatically, so remember the focused opener (as FounderVideoModal does).
    const active = document.activeElement;
    openerRef.current = active instanceof HTMLElement && active !== document.body ? active : null;
    // Resolved now, while the opener is still in the DOM (the mobile menu closes in this same event).
    fallbackRef.current = openerRef.current ? findDisclosureControl(openerRef.current) : null;
    setOpen(true);
  }, []);

  const value = useMemo<FoundingMemberSignupContextValue>(() => ({ openSignup }), [openSignup]);

  return (
    <FoundingMemberSignupContext.Provider value={value}>
      {children}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          className={`solace-landing max-h-[calc(100dvh-2rem)] max-w-lg overflow-y-auto overscroll-contain border-white/10 bg-[#080b1a]/95 backdrop-blur-2xl ${SIGNUP_DIALOG_KEEP_DARK}`}
          // Remounts the form each time so a previous success state never persists.
          key={open ? "open" : "closed"}
          onCloseAutoFocus={(event) => {
            const opener = openerRef.current;
            const fallback = fallbackRef.current;
            openerRef.current = null;
            fallbackRef.current = null;
            // The opener if it is still mounted; otherwise the control that disclosed it
            // (the mobile menu toggle) when that is mounted and rendered; otherwise Radix's default.
            const target = opener?.isConnected
              ? opener
              : fallback?.isConnected && fallback.getClientRects().length > 0
                ? fallback
                : null;
            if (!target) return;
            event.preventDefault();
            target.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle className="landing-serif text-xl text-white sm:text-2xl">
              {FOUNDING_FORM.heading}
            </DialogTitle>
            <DialogDescription className="text-sm leading-relaxed !text-[var(--solace-ds-text-muted)]">
              {FOUNDING_CIRCLE.supportingCopy[0]}
            </DialogDescription>
          </DialogHeader>

          <FoundingMemberFormSuspense origin={origin} compact className="mt-2" />
        </DialogContent>
      </Dialog>
    </FoundingMemberSignupContext.Provider>
  );
}

export function useFoundingMemberSignup(): FoundingMemberSignupContextValue {
  const context = useContext(FoundingMemberSignupContext);
  if (!context) {
    throw new Error(
      "useFoundingMemberSignup must be used inside a FoundingMemberSignupProvider",
    );
  }
  return context;
}
