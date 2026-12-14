import { useEffect } from "react";

/** Match the viewer while it is mounted. Only shared prototypes opt into standalone launch. */
export function useWebAppMeta({ title, capable }: { title: string; capable: boolean }) {
  useEffect(() => {
    const previousTitle = document.title;
    document.title = title;
    const restore: (() => void)[] = [];

    function setMeta(name: string, content: string) {
      const tags = document.head.querySelectorAll<HTMLMetaElement>(`meta[name="${name}"]`);
      if (!tags.length) {
        const tag = document.createElement("meta");
        tag.name = name;
        tag.content = content;
        document.head.append(tag);
        restore.push(() => tag.remove());
        return;
      }
      // Keep both color-scheme variants and their media queries in place.
      for (const tag of tags) {
        const previous = tag.getAttribute("content");
        tag.content = content;
        restore.push(() => {
          if (previous === null) tag.removeAttribute("content");
          else tag.content = previous;
        });
      }
    }

    setMeta(
      "theme-color",
      getComputedStyle(document.documentElement).getPropertyValue("--viewer-bg").trim(),
    );
    if (capable) {
      setMeta("apple-mobile-web-app-capable", "yes");
      setMeta("mobile-web-app-capable", "yes");
      setMeta("apple-mobile-web-app-title", title);
      setMeta("apple-mobile-web-app-status-bar-style", "black");
    }
    return () => {
      document.title = previousTitle;
      for (const undo of restore) undo();
    };
  }, [title, capable]);
}
