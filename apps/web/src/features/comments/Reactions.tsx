import { useState } from "react";
import { useT } from "../../i18n/hooks";
import { Button, Icon, Popover } from "../../ui";

const EMOJIS = ["👍", "❤️", "🎉", "👀", "😂", "🚀"];
type Props = {
  reactions: { emoji: string; userId: string }[];
  self: string;
  writable: boolean;
  onToggle: (emoji: string, add: boolean) => void;
};
export function Reactions({ reactions, self, writable, onToggle }: Props) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const groups = new Map<string, Set<string>>();
  for (const { emoji, userId } of reactions) {
    const users = groups.get(emoji) ?? new Set<string>();
    groups.set(emoji, users.add(userId));
  }
  return (
    <div className="cm-reacts">
      {[...groups].map(([emoji, users]) => (
        <Button
          size="sm"
          key={emoji}
          variant={users.has(self) ? "soft" : "ghost"}
          active={users.has(self)}
          disabled={!writable}
          onClick={() => onToggle(emoji, !users.has(self))}
        >
          {emoji} {users.size}
        </Button>
      ))}
      {writable ? (
        <Popover
          open={open}
          onOpenChange={setOpen}
          aria-label={t("thread.react")}
          trigger={
            <Button size="sm" icon variant="ghost" aria-label={t("thread.react")}>
              <Icon name="smile" />
            </Button>
          }
        >
          <div className="cm-reacts">
            {EMOJIS.map((emoji) => (
              <Button
                key={emoji}
                variant="ghost"
                size="sm"
                onClick={() => {
                  setOpen(false);
                  onToggle(emoji, !groups.get(emoji)?.has(self));
                }}
              >
                {emoji}
              </Button>
            ))}
          </div>
        </Popover>
      ) : null}
    </div>
  );
}
