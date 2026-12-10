import { motion } from "motion/react";
// Same package as the pages that render these CTAs (Landing, Pricing, HowItWorks).
import { Link } from "react-router-dom";

/**
 * UI-135: put the hover/tap motion on the router `Link` itself.
 * `<Link><motion.span whileTap>` gave every CTA two Tab stops, because motion gives the
 * element carrying `whileTap` `tabindex="0"`. On the inner span that made a second stop;
 * on the anchor itself it changes nothing (an anchor is already one stop).
 */
export const MotionLink = motion.create(Link);

/**
 * UI-135: keyboard focus outline for linked CTAs inside `.solace-landing`. An outline is
 * independent of the `landing-cta-glow` box-shadow animation. `--solace-ds-text` is
 * #f7f3ff in dark and #101828 in light, which suits the page and card surfaces in each.
 */
export const PUBLIC_CTA_FOCUS =
  "scroll-my-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--solace-ds-text)]";

/**
 * UI-135: the same outline in a fixed light colour, for CTAs on surfaces that stay dark in
 * both appearances: the public header and the hero / dark-band sections of Landing, Pricing
 * and How It Works. The theme token would turn dark in light there (see UI-134 / 17A).
 */
export const PUBLIC_CTA_FOCUS_ON_DARK =
  "scroll-my-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#f7f3ff]";
