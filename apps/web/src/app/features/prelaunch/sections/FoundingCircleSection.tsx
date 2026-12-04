import { Check, Sparkles } from "lucide-react";
import { LandingGlowCard } from "@/app/landing/LandingGlowCard";
import { FOUNDING_CIRCLE, FOUNDING_FORM, SECTION_IDS } from "../prelaunch.content";
import { PRELAUNCH_FOUNDING_CIRCLE_BG } from "../prelaunch.imagery";
import { Reveal, SectionBackdrop, SectionHeader } from "../PrelaunchPrimitives";
import { DeferredFoundingMemberForm } from "../DeferredFoundingMemberForm";

/**
 * Section 8 — Become a Founding Member.
 *
 * The primary conversion point, and the one place the signup form is inline.
 * This is an invitation, not a pricing page: no countdown, no scarcity, and no
 * community counter — a real number is not available, and one is never invented.
 */
const FORM_HEADING_ID = "prelaunch-founding-form-heading";

/**
 * UI-132: light-appearance colours for the inline form only. Under a saved light
 * appearance the global rules turn this card white (`.landing-glass`) and force
 * `.text-white` dark, but the shared form keeps its dark-surface colours (white
 * labels, black wells, rose-300 errors), so they became unreadable. Every rule is
 * scoped to `html[data-theme=light]` and to this wrapper, so the dark appearance
 * and the dark-locked signup dialog (which renders the same form) are unchanged.
 * `!` puts these in the utilities layer, which outranks the unlayered light rules.
 */
const INLINE_FORM_LIGHT = [
  "[html[data-theme=light]_&_label]:!text-[#101828]",
  "[html[data-theme=light]_&_label_span]:!text-[#475467]",
  "[html[data-theme=light]_&_input]:!border-[#667085] [html[data-theme=light]_&_input]:!bg-white/80",
  "[html[data-theme=light]_&_input::placeholder]:!text-[#667085]",
  "[html[data-theme=light]_&_input:not([aria-invalid=true]):focus-visible]:!border-[#7c3aed]",
  "[html[data-theme=light]_&_input:focus-visible]:!ring-[#7c3aed]",
  "[html[data-theme=light]_&_input[aria-invalid=true]]:!border-[#d92d20]",
  "[html[data-theme=light]_&_p[role=alert]]:!text-[#b42318]",
  "[html[data-theme=light]_&_div[role=alert]]:!text-[#912018]",
  // The submit label stays white on the brand gradient, as in the dark appearance.
  "[html[data-theme=light]_&_button[type=submit]]:!text-white",
  // At 70% opacity the white card shows through the gradient and "Submitting…" drops
  // below 4.5:1; the spinner, label and cursor still mark the in-flight state.
  "[html[data-theme=light]_&_button[type=submit]:disabled]:!opacity-100",
  "[html[data-theme=light]_&_form>p]:!text-[#475467]",
  "[html[data-theme=light]_&_a]:!text-[#6d28d9] [html[data-theme=light]_&_a:hover]:!text-[#5b21b6]",
  // Loading fallback and success confirmation.
  "[html[data-theme=light]_&_[role=status]]:!text-[#344054] [html[data-theme=light]_&_[role=status]_p]:!text-[#344054]",
].join(" ");

export function FoundingCircleSection() {
  return (
    <section
      id={SECTION_IDS.foundingCircle}
      aria-labelledby="prelaunch-founding-circle-heading"
      className="relative overflow-hidden py-20 md:py-28"
    >
      {/* Warmest plate on the page — the sunrise after the calm night. */}
      <SectionBackdrop
        background={PRELAUNCH_FOUNDING_CIRCLE_BG}
        overlayClassName="bg-[linear-gradient(180deg,rgba(10,7,18,0.86)_0%,rgba(8,7,20,0.9)_50%,rgba(5,8,22,0.94)_100%)]"
      />
      <div
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_75%_45%_at_50%_0%,rgba(251,191,36,0.14)_0%,transparent_58%)]"
        aria-hidden
      />

      <div className="landing-section relative z-10">
        <SectionHeader
          badge={FOUNDING_CIRCLE.badge}
          heading={FOUNDING_CIRCLE.heading}
          supportingCopy={FOUNDING_CIRCLE.supportingCopy}
          headingId="prelaunch-founding-circle-heading"
        />

        <Reveal delay={0.1} className="mt-14">
          <LandingGlowCard glow="popular" className="mx-auto max-w-3xl p-7 sm:p-10">
            <h3 className="flex items-center justify-center gap-2.5 text-lg font-semibold text-white sm:text-xl">
              <Sparkles className="landing-star-glow h-5 w-5 text-amber-300" aria-hidden />
              {FOUNDING_CIRCLE.cardTitle}
            </h3>

            <ul className="mt-8 grid list-none grid-cols-1 gap-5 sm:grid-cols-2">
              {FOUNDING_CIRCLE.benefits.map((benefit, index) => (
                <Reveal as="li" key={benefit.title} delay={index * 0.07}>
                  <div className="flex items-start gap-3">
                    <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-500/15">
                      <Check className="h-3.5 w-3.5 text-emerald-300" aria-hidden />
                    </span>
                    <div className="min-w-0 flex-1">
                      <h4 className="text-[15px] font-semibold text-white">{benefit.title}</h4>
                      <p className="mt-1 text-sm leading-relaxed text-[var(--solace-ds-text-muted)]">
                        {benefit.description}
                      </p>
                    </div>
                  </div>
                </Reveal>
              ))}
            </ul>
          </LandingGlowCard>
        </Reveal>

        <Reveal delay={0.14} className="mt-14 md:mt-16">
          <div className="mx-auto max-w-2xl text-center">
            <h3 className="text-sm font-semibold uppercase tracking-[0.16em] text-white/55">
              {FOUNDING_CIRCLE.invitationHeading}
            </h3>
            <div className="mt-4 space-y-2 text-[15px] leading-[1.8] text-white/80 sm:text-base">
              {FOUNDING_CIRCLE.invitation.map((line) => (
                <p key={line}>{line}</p>
              ))}
            </div>
          </div>
        </Reveal>

        {/*
          The one inline form on the page. It is deliberately not a modal here:
          `openSignup("founding_circle_section")` scrolls to this section rather
          than opening the dialog, so the benefits stay visible while the
          visitor completes it. Behaviour, contract, and analytics are unchanged.
        */}
        <Reveal delay={0.18} className="mt-14 md:mt-16">
          <LandingGlowCard glow="purple" className="mx-auto max-w-lg p-7 sm:p-9">
            <h3
              id={FORM_HEADING_ID}
              className="landing-serif text-center text-xl font-semibold text-white sm:text-2xl"
            >
              {FOUNDING_FORM.heading}
            </h3>

            {/* Names the form region so assistive technology announces it. */}
            <div aria-labelledby={FORM_HEADING_ID} className={`mt-6 ${INLINE_FORM_LIGHT}`}>
              <DeferredFoundingMemberForm origin="founding_circle_section" />
            </div>
          </LandingGlowCard>

          <div className="mx-auto mt-5 max-w-lg space-y-1 text-center text-sm text-[var(--solace-ds-text-muted)]">
            {FOUNDING_CIRCLE.ctaSupportingText.map((line) => (
              <p key={line}>{line}</p>
            ))}
          </div>
        </Reveal>
      </div>
    </section>
  );
}
