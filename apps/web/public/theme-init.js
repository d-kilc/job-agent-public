// Applies the saved theme (or the system's) before first paint, so a dark-mode reload never
// flashes white. A plain same-origin script: the CSP allows script-src 'self' and no inline code.
// Keep the key and values in step with src/theme.ts.
/* global window, document */
(function () {
  try {
    var saved = localStorage.getItem("ja-theme");
    var dark =
      saved === "dark" ||
      (saved !== "light" && window.matchMedia("(prefers-color-scheme: dark)").matches);
    document.documentElement.classList.toggle("dark", dark);
  } catch {
    // Storage blocked: the light theme stands.
  }
})();
