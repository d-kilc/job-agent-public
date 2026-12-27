import { useEffect, useState } from "react";
import { NavLink, Outlet } from "react-router";
import { ThemeToggle } from "./components/ThemeToggle.tsx";
import { CloseIcon, LogoMark, MenuIcon } from "./components/icons.tsx";
import { NAV_ITEMS } from "./nav.ts";
import { useSession } from "./session.ts";

const MOBILE_MENU_ID = "mobile-menu";

export function AppLayout() {
  const session = useSession();
  const [menuOpen, setMenuOpen] = useState(false);

  // Choosing a link closes the phone menu; so does Escape.
  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  return (
    <div className="min-h-dvh">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-surface focus:px-3 focus:py-2 focus:shadow"
      >
        Skip to content
      </a>
      <header className="sticky top-0 z-40 border-b border-line bg-surface/85 backdrop-blur supports-[backdrop-filter]:bg-surface/75">
        <div className="mx-auto flex h-14 max-w-6xl items-center gap-4 px-4 sm:px-6">
          <NavLink
            to="/"
            end
            className="flex shrink-0 items-center gap-2 font-semibold tracking-tight whitespace-nowrap"
          >
            <LogoMark />
            <span>Job Agent</span>
          </NavLink>

          <nav className="ml-2 hidden shrink-0 items-center gap-0.5 lg:flex" aria-label="Main">
            {NAV_ITEMS.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.to === "/"}
                className={({ isActive }) =>
                  `rounded-md px-2.5 py-1.5 text-sm font-medium whitespace-nowrap transition-colors ${
                    isActive
                      ? "bg-accent-soft text-accent-ink"
                      : "text-ink-muted hover:bg-surface-muted hover:text-ink"
                  }`
                }
              >
                {item.label}
              </NavLink>
            ))}
          </nav>

          <div className="ml-auto hidden min-w-0 items-center gap-2 lg:flex">
            <ThemeToggle />
            {session.email !== null && (
              <span
                className="hidden min-w-0 truncate text-sm text-ink-muted xl:block"
                title={session.email}
              >
                {session.email}
              </span>
            )}
            <button
              type="button"
              className="btn btn-ghost shrink-0 px-2.5 whitespace-nowrap"
              onClick={session.signOut}
            >
              Sign out
            </button>
          </div>

          <button
            type="button"
            className="btn btn-ghost ml-auto px-2 lg:hidden"
            aria-expanded={menuOpen}
            aria-controls={MOBILE_MENU_ID}
            aria-label={menuOpen ? "Close menu" : "Open menu"}
            onClick={() => {
              setMenuOpen((open) => !open);
            }}
          >
            {menuOpen ? <CloseIcon width={22} height={22} /> : <MenuIcon width={22} height={22} />}
          </button>
        </div>

        {menuOpen && (
          <div id={MOBILE_MENU_ID} className="border-t border-line bg-surface lg:hidden">
            <nav className="mx-auto flex max-w-6xl flex-col px-2 py-2 sm:px-4" aria-label="Main">
              {NAV_ITEMS.map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.to === "/"}
                  onClick={() => {
                    setMenuOpen(false);
                  }}
                  className={({ isActive }) =>
                    `rounded-lg px-3 py-3 text-base font-medium ${
                      isActive
                        ? "bg-accent-soft text-accent-ink"
                        : "text-ink hover:bg-surface-muted"
                    }`
                  }
                >
                  {item.label}
                </NavLink>
              ))}
            </nav>
            <div className="mx-auto max-w-6xl space-y-3 border-t border-line px-4 py-4 sm:px-6">
              <ThemeToggle showLabels />
              <div className="flex items-center justify-between gap-3">
                {session.email !== null && (
                  <span className="truncate text-sm text-ink-muted">{session.email}</span>
                )}
                <button type="button" className="btn ml-auto" onClick={session.signOut}>
                  Sign out
                </button>
              </div>
            </div>
          </div>
        )}
      </header>
      <main id="main" className="mx-auto max-w-6xl px-4 py-6 sm:px-6 sm:py-8">
        <Outlet />
      </main>
    </div>
  );
}
