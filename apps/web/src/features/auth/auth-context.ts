import { createContext, useContext } from "react";
import type { User } from "./auth-schemas";
import type { ApiError } from "../../app/api-client";

export type AuthState =
  | { status: "loading" }
  | { status: "authenticated"; user: User }
  | { status: "unauthenticated" }
  | { status: "error"; error: ApiError };

export type AuthContextValue = {
  state: AuthState;
  /** Loads the session again, for example after a failed attempt to reach the server. */
  reload: () => void;
  /** Ends the session on the server and clears the signed-in user. Rejects when the call fails. */
  signOut: () => Promise<void>;
};

export const AuthContext = createContext<AuthContextValue | null>(null);

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth must be used inside an AuthProvider");
  return value;
}

/** The signed-in user; only valid below a protected route. */
export function useUser(): User {
  const { state } = useAuth();
  if (state.status !== "authenticated") throw new Error("useUser needs a signed-in user");
  return state.user;
}
