import type { ComponentType, SVGProps } from "react";
import { THEME_CHOICES, useTheme, type ThemeChoice } from "../theme.ts";
import { MonitorIcon, MoonIcon, SunIcon } from "./icons.tsx";

const OPTIONS: Record<
  ThemeChoice,
  { label: string; Icon: ComponentType<SVGProps<SVGSVGElement>> }
> = {
  system: { label: "System", Icon: MonitorIcon },
  light: { label: "Light", Icon: SunIcon },
  dark: { label: "Dark", Icon: MoonIcon },
};

/** System / light / dark as a segmented control; `showLabels` for the roomier mobile menu. */
export function ThemeToggle({ showLabels = false }: { showLabels?: boolean }) {
  const { choice, choose } = useTheme();
  return (
    <div
      role="radiogroup"
      aria-label="Theme"
      className="inline-flex rounded-lg border border-line bg-surface-muted p-0.5"
    >
      {THEME_CHOICES.map((option) => {
        const { label, Icon } = OPTIONS[option];
        const selected = choice === option;
        return (
          <button
            key={option}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={showLabels ? undefined : `${label} theme`}
            title={`${label} theme`}
            onClick={() => {
              choose(option);
            }}
            className={`inline-flex min-h-8 items-center gap-1.5 rounded-md px-2 text-sm transition-colors ${
              selected ? "bg-surface text-ink shadow-xs" : "text-ink-muted hover:text-ink"
            } ${showLabels ? "min-h-10 flex-1 justify-center px-3" : ""}`}
          >
            <Icon />
            {showLabels && <span>{label}</span>}
          </button>
        );
      })}
    </div>
  );
}
