import { Link, useLocation } from "react-router";
import { Button } from "./ui/button";
import { Menu, X } from "lucide-react";
import { BrandLogo } from "./BrandLogo";
import { motion } from "motion/react";
import { useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { PUBLIC_CTA_FOCUS_ON_DARK } from "../landing/publicCtaLink";
import {
  isPublicRoutePath,
  PUBLIC_FIXED_HEADER_LOGO_SIZES,
  SITE_NAV_ACTIONS,
  SITE_NAV_LINKS,
} from "@meetezri/public-content";

// UI-135: fixed violet outline for the default (white) nav, whose links sat in nested
// Link > motion.div > Button wrappers (two or three Tab stops each).
const DEFAULT_NAV_FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-[#6d28d9]";

// UI-146: text links and the menu button in the always-dark cinematic header (same light outline as its CTA).
const CINEMATIC_TEXT_FOCUS = PUBLIC_CTA_FOCUS_ON_DARK;

// UI-135: motion on the Link itself (one Tab stop). Built from this file's own "react-router" Link.
const MotionLink = motion.create(Link);

function CinematicNavLink({
  to,
  children,
  isActive,
  onClick,
}: {
  to: string;
  children: ReactNode;
  isActive: boolean;
  onClick?: () => void;
}) {
  return (
    <Link
      to={to}
      onClick={onClick}
      className={cn(
        // UI-146: the cinematic header stays dark in both appearances; Chrome's tinted ring measured 1.39-1.42:1.
        "relative rounded-sm pb-1 transition-colors",
        CINEMATIC_TEXT_FOCUS,
        isActive ? "text-white" : "hover:text-white/95",
      )}
    >
      {children}
      {isActive ? (
        <span
          className="absolute -bottom-0.5 left-0 right-0 h-px bg-gradient-to-r from-[#E91E63] via-fuchsia-400 to-[#9C27B0] shadow-[0_0_14px_rgba(233,30,99,0.65)]"
          aria-hidden
        />
      ) : null}
    </Link>
  );
}

export interface PublicNavProps {
  variant?: "default" | "cinematic";
}

export function PublicNav({ variant = "default" }: PublicNavProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const { pathname } = useLocation();
  const isCinematic = variant === "cinematic";
  const responsiveOnDarkSizes =
    isPublicRoutePath(pathname) ? PUBLIC_FIXED_HEADER_LOGO_SIZES : undefined;

  if (isCinematic) {
    return (
      <header
        className={cn(
          "relative z-50 border-b border-white/[0.08] bg-[#070815]/75 backdrop-blur-2xl",
          "shadow-[inset_0_-1px_0_rgba(233,30,99,0.14)] supports-[backdrop-filter]:bg-[#070815]/55",
        )}
      >
        <div className="relative mx-auto flex h-16 max-w-7xl items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
          <Link to="/" className="relative z-10 flex shrink-0 items-center">
            <BrandLogo
              heightClass="h-10"
              variant="onDark"
              width={651}
              height={262}
              responsiveOnDarkSizes={responsiveOnDarkSizes}
            />
          </Link>

          <nav
            className="absolute left-1/2 hidden -translate-x-1/2 items-center gap-5 text-sm font-normal tracking-wide text-violet-100/78 lg:flex xl:gap-7"
            aria-label="Primary"
          >
            {SITE_NAV_LINKS.map((item) => (
              <CinematicNavLink key={item.href} to={item.href} isActive={pathname === item.href}>
                {item.label}
              </CinematicNavLink>
            ))}
          </nav>

          <div className="relative z-10 hidden items-center gap-5 lg:flex">
            <Link
              to="/login"
              className={cn("rounded-sm text-sm text-violet-100/78 transition-colors hover:text-white", CINEMATIC_TEXT_FOCUS)}
            >
              {SITE_NAV_ACTIONS.logIn.label}
            </Link>
            <Link
              to="/#pricing"
              className={`landing-cta-glow rounded-full bg-gradient-to-r from-[#E91E63] to-[#9C27B0] px-6 py-2.5 text-[13px] font-medium text-white transition-transform hover:scale-[1.02] active:scale-[0.98] ${PUBLIC_CTA_FOCUS_ON_DARK}`}
            >
              {SITE_NAV_ACTIONS.getStarted.label}
            </Link>
          </div>

          <button
            type="button"
            className={cn(
              "relative z-10 flex h-9 w-9 items-center justify-center rounded-lg border border-white/10 bg-white/[0.04] text-white/90 lg:hidden",
              CINEMATIC_TEXT_FOCUS,
            )}
            onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
            aria-expanded={mobileMenuOpen}
            aria-label={mobileMenuOpen ? "Close menu" : "Open menu"}
          >
            {mobileMenuOpen ? <X size={18} /> : <Menu size={18} />}
          </button>
        </div>

        {mobileMenuOpen ? (
          <div className="border-t border-white/[0.06] bg-[#070812]/90 px-4 py-4 backdrop-blur-xl lg:hidden">
            <nav className="flex flex-col gap-3 text-sm text-violet-100/85">
              {SITE_NAV_LINKS.map((item) => (
                <Link
                  key={item.href}
                  to={item.href}
                  onClick={() => setMobileMenuOpen(false)}
                  className={cn("rounded-sm", CINEMATIC_TEXT_FOCUS)}
                >
                  {item.label}
                </Link>
              ))}
              <Link to="/login" onClick={() => setMobileMenuOpen(false)} className={cn("rounded-sm", CINEMATIC_TEXT_FOCUS)}>
                Log In
              </Link>
              <Link
                to="/#pricing"
                onClick={() => setMobileMenuOpen(false)}
                className={`mt-1 inline-flex w-full items-center justify-center rounded-full bg-gradient-to-r from-[#E91E63] to-[#9C27B0] px-6 py-2.5 text-center text-sm font-medium text-white ${PUBLIC_CTA_FOCUS_ON_DARK}`}
              >
                Get Started
              </Link>
            </nav>
          </div>
        ) : null}
      </header>
    );
  }

  return (
    <motion.nav
      initial={{ y: -100 }}
      animate={{ y: 0 }}
      transition={{ type: "spring", stiffness: 100 }}
      className="sticky top-0 z-50 border-b border-border bg-white/80 backdrop-blur-md"
    >
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="flex h-16 items-center justify-between">
          <MotionLink
            to="/"
            whileHover={{ scale: 1.05 }}
            whileTap={{ scale: 0.95 }}
            className={cn("flex items-center justify-center gap-2 rounded-md", DEFAULT_NAV_FOCUS)}
          >
            <BrandLogo heightClass="h-10" variant="onLight" width={651} height={262} />
          </MotionLink>

          <div className="hidden items-center gap-5 lg:flex xl:gap-7">
            {SITE_NAV_LINKS.map((item) => (
              <Link
                key={item.href}
                to={item.href}
                className="text-muted-foreground transition-colors hover:text-foreground"
              >
                {item.label}
              </Link>
            ))}
          </div>

          <motion.div className="flex items-center gap-3">
            <div className="hidden items-center gap-3 sm:flex">
              <Button asChild variant="ghost" className={DEFAULT_NAV_FOCUS}>
                <Link to="/login">Log In</Link>
              </Button>
              <Button asChild className={DEFAULT_NAV_FOCUS}>
                <MotionLink to="/#pricing" whileHover={{ scale: 1.05 }} whileTap={{ scale: 0.95 }}>
                  Get Started
                </MotionLink>
              </Button>
            </div>

            <button
              type="button"
              onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
              className="p-2 lg:hidden"
              aria-expanded={mobileMenuOpen}
              aria-label={mobileMenuOpen ? "Close menu" : "Open menu"}
            >
              <Menu className="h-6 w-6" />
            </button>
          </motion.div>
        </div>

        {mobileMenuOpen ? (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            className="space-y-3 py-4 lg:hidden"
          >
            {SITE_NAV_LINKS.map((item) => (
              <Link
                key={item.href}
                to={item.href}
                className="block py-2 text-muted-foreground transition-colors hover:text-foreground"
                onClick={() => setMobileMenuOpen(false)}
              >
                {item.label}
              </Link>
            ))}
            {/* UI-135: `space-y-2` was inert on the old inline <a> wrappers (the buttons touched);
                dropped so the menu keeps its original geometry now the anchors are the buttons. */}
            <div className="pt-2">
              <Button asChild variant="ghost" className={cn("w-full", DEFAULT_NAV_FOCUS)}>
                <Link to="/login" onClick={() => setMobileMenuOpen(false)}>
                  Log In
                </Link>
              </Button>
              <Button asChild className={cn("w-full", DEFAULT_NAV_FOCUS)}>
                <Link to="/#pricing" onClick={() => setMobileMenuOpen(false)}>
                  Get Started
                </Link>
              </Button>
            </div>
          </motion.div>
        ) : null}
      </div>
    </motion.nav>
  );
}
