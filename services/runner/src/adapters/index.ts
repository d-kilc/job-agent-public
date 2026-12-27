import { greenhouseAdapter } from "./greenhouse.ts";
import type { ApplyAdapter } from "./types.ts";

export const ADAPTERS: readonly ApplyAdapter[] = [greenhouseAdapter];

/** The adapter for an apply URL, or null when no adapter drives that ATS yet (Lever and Ashby: M9). */
export function adapterFor(url: string): ApplyAdapter | null {
  return ADAPTERS.find((adapter) => adapter.canHandle(url)) ?? null;
}
