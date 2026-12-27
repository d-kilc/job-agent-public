import { createContext, useContext } from "react";

/** Who is signed in and how to sign out. The auth gate provides it; tests provide a stub. */
export interface Session {
  email: string | null;
  signOut: () => void;
}

export const SessionContext = createContext<Session | null>(null);

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (session === null) throw new Error("useSession must be used inside <SessionContext>");
  return session;
}
