import { createContext, useContext } from "react";
import type { ApiClient } from "./client.ts";

/** Provided by the auth gate in the app and by `renderApp` in tests. */
export const ApiContext = createContext<ApiClient | null>(null);

export function useApi(): ApiClient {
  const client = useContext(ApiContext);
  if (client === null) throw new Error("useApi must be used inside <ApiContext>");
  return client;
}
