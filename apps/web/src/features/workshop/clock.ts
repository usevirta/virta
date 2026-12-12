import { useEffect, useState } from "react";
import { z } from "zod";
import type { ApiClient } from "../../app/api-client";

export function clock(ms: number) {
  const seconds = Math.ceil(ms / 1000);
  return [Math.floor(seconds / 60), seconds % 60].map((n) => String(n).padStart(2, "0")).join(":");
}

export async function measureOffset(api: ApiClient) {
  const sent = Date.now();
  const { now } = await api.json("GET", "/health/time", z.object({ now: z.number() }));
  const received = Date.now();
  if (received < sent || received - sent > 2000) return null;
  return now - (sent + received) / 2;
}

export function useServerOffset(api: ApiClient) {
  const [offset, setOffset] = useState(0);
  useEffect(() => {
    let active = true;
    async function refresh() {
      try {
        const sample = await measureOffset(api);
        if (active && sample !== null) setOffset(sample);
      } catch {
        // Keep the last estimate while offline.
      }
    }
    void refresh();
    const interval = setInterval(() => void refresh(), 60000);
    return () => {
      active = false;
      clearInterval(interval);
    };
  }, [api]);
  return offset;
}
