/** The main navigation, in order; the user guide must describe each page. */
export const NAV_ITEMS = [
  { to: "/", label: "Dashboard" },
  { to: "/review", label: "Review queue" },
  { to: "/questions", label: "Questions" },
  { to: "/applications", label: "Applications" },
  { to: "/inbox", label: "Inbox" },
  { to: "/jobs", label: "Jobs" },
  { to: "/settings", label: "Settings" },
] as const;
