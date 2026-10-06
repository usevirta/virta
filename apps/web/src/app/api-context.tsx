import { createContext, useContext, type ReactNode } from "react";
import { apiClient, type ApiClient } from "./api-client";

const ApiContext = createContext<ApiClient>(apiClient);

/** Overrides the API client for a subtree; tests use it to inject a client with a fake fetch. */
export function ApiProvider({ client, children }: { client: ApiClient; children: ReactNode }) {
  return <ApiContext.Provider value={client}>{children}</ApiContext.Provider>;
}

export function useApi(): ApiClient {
  return useContext(ApiContext);
}
