"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import WalletButton from "./WalletButton";

const NAV_LINKS = [
  { href: "/challenge/demo-6am-club?tour=1", label: "Try the demo" },
  { href: "/challenges", label: "Challenges" },
  { href: "/create", label: "Create" },
  { href: "/profile", label: "Reputation" },
  { href: "/#proof", label: "On-chain proof" },
];

/**
 * Site header. Desktop: logo left, nav and wallet grouped on the right
 * with balanced spacing. Mobile (860px and under): logo left, wallet and
 * hamburger right, nav moves into a clean dropdown panel.
 */
export default function SiteHeader() {
  const [open, setOpen] = useState(false);
  const pathname = usePathname();
  const buttonRef = useRef<HTMLButtonElement>(null);

  // Close the menu whenever the route changes.
  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  // Escape closes and returns focus to the hamburger button.
  useEffect(() => {
    if (!open) return;
    function onKey(ev: KeyboardEvent) {
      if (ev.key === "Escape") {
        setOpen(false);
        buttonRef.current?.focus();
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  const isActive = (href: string) =>
    href === "/create"
      ? pathname === "/create"
      : href === "/challenges"
        ? pathname === "/challenges"
        : href === "/profile"
          ? pathname === "/profile"
          : false;

  return (
    <header className="site-header">
      <div className="site-header-inner">
        <Link href="/" className="logo" aria-label="Forfeit home">
          FORFEIT<span className="logo-dot">.</span>
        </Link>

        <div className="header-actions">
          <nav className="site-nav" aria-label="Main">
            {NAV_LINKS.map((link) => (
              <Link
                key={link.href}
                href={link.href}
                aria-current={isActive(link.href) ? "page" : undefined}
                className={isActive(link.href) ? "nav-active" : undefined}
              >
                {link.label}
              </Link>
            ))}
          </nav>
          <WalletButton />
          <button
            ref={buttonRef}
            type="button"
            className="menu-button"
            aria-expanded={open}
            aria-controls="mobile-nav"
            aria-label={open ? "Close menu" : "Open menu"}
            onClick={() => setOpen((v) => !v)}
          >
            <span className={open ? "menu-icon menu-icon-open" : "menu-icon"} aria-hidden="true">
              <span />
              <span />
              <span />
            </span>
          </button>
        </div>
      </div>

      <div
        id="mobile-nav"
        className={open ? "mobile-nav mobile-nav-open" : "mobile-nav"}
        hidden={!open}
      >
        <nav aria-label="Mobile">
          {NAV_LINKS.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              aria-current={isActive(link.href) ? "page" : undefined}
              className={isActive(link.href) ? "nav-active" : undefined}
              onClick={() => setOpen(false)}
            >
              {link.label}
            </Link>
          ))}
        </nav>
      </div>
    </header>
  );
}
