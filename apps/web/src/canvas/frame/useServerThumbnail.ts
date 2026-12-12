import { useEffect, useState } from "react";
import { z } from "zod";
import { isApiError } from "../../app/api-client";
import { useApi } from "../../app/api-context";
import { slotKey, type ThumbnailSlot } from "./thumbnail-cache";

const response = z.union([
  z.object({ url: z.null(), revision: z.null() }),
  z.object({ url: z.url({ protocol: /^https?$/ }), revision: z.string() }),
]);

export function useServerThumbnail(slot: ThumbnailSlot | null, frameId: string) {
  const api = useApi();
  const identity = slot && slotKey(slot) + "/" + frameId;
  const projectId = slot?.projectId;
  const [image, setImage] = useState<{ identity: string; url: string } | null>(null);
  useEffect(() => {
    if (!identity || !projectId) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    let delay = 2000;
    let lastRevision: string | null = null;
    let renewAt = 0;
    const load = async () => {
      try {
        const { url, revision } = await api.json(
          "GET",
          `/projects/${projectId}/frames/${frameId}/thumbnail`,
          response,
        );
        if (!active) return;
        if (url) {
          if (lastRevision !== revision || Date.now() >= renewAt) {
            setImage({ identity, url });
            lastRevision = revision;
            renewAt = Date.now() + 240_000;
          }
          delay = 120_000;
        } else {
          lastRevision = null;
          setImage(null);
          delay = Math.min(delay * 2, 60_000);
        }
      } catch (error) {
        if (!active) return;
        if (isApiError(error) && [401, 403, 404].includes(error.status)) {
          setImage(null);
          return;
        }
        delay = Math.min(delay * 2, 60_000);
      }
      timer = setTimeout(() => {
        void load();
      }, delay);
    };
    void load();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [api, identity, projectId, frameId]);
  return image && image.identity === identity ? image.url : null;
}
