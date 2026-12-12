import { createContext } from "react";

/** Changes views inside the same scoped session without exposing its credential in a URL. */
export const ShareNavigation = createContext<((path: string) => void) | null>(null);
