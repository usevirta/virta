import { Toast as Primitive } from "radix-ui";
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useT } from "../../i18n/hooks";
import { Icon, type IconName } from "../icons";
import "./Toast.css";

export type ToastOptions = {
  /** Message, already translated. */
  message: string;
  icon?: IconName;
  /** Optional action, for example Undo. */
  action?: { label: string; onClick: () => void };
  /** Milliseconds before it disappears. */
  duration?: number;
};

type ToastItem = ToastOptions & { id: number; open: boolean };

const ToastContext = createContext<((options: ToastOptions) => void) | null>(null);

const DEFAULT_DURATION_MS = 4000;

/** Shows a toast from anywhere under the provider. */
export function useToast(): (options: ToastOptions) => void {
  const show = useContext(ToastContext);
  if (!show) throw new Error("useToast must be used inside a ToastProvider");
  return show;
}

/** Renders the toast stack at the bottom center. Toasts are announced politely (`role="status"`). */
export function ToastProvider({ children }: { children: ReactNode }) {
  const t = useT("ui");
  const [items, setItems] = useState<ToastItem[]>([]);
  const nextId = useRef(0);

  const show = useCallback((options: ToastOptions) => {
    nextId.current += 1;
    const id = nextId.current;
    setItems((current) => [...current, { ...options, id, open: true }]);
  }, []);

  const close = (id: number) => {
    setItems((current) =>
      current.map((item) => (item.id === id ? { ...item, open: false } : item)),
    );
  };
  const remove = (id: number) => {
    setItems((current) => current.filter((item) => item.id !== id));
  };

  const value = useMemo(() => show, [show]);

  return (
    <ToastContext.Provider value={value}>
      <Primitive.Provider
        duration={DEFAULT_DURATION_MS}
        swipeDirection="down"
        label={t("notifications")}
      >
        {children}
        {items.map((item) => (
          <Primitive.Root
            key={item.id}
            className="v-toast"
            type="background"
            open={item.open}
            duration={item.duration}
            onOpenChange={(open) => {
              if (!open) close(item.id);
            }}
            onAnimationEnd={() => {
              if (!item.open) remove(item.id);
            }}
          >
            {item.icon ? <Icon name={item.icon} /> : null}
            <Primitive.Description>{item.message}</Primitive.Description>
            {item.action ? (
              <Primitive.Action asChild altText={item.action.label}>
                <button type="button" className="v-toast__action" onClick={item.action.onClick}>
                  {item.action.label}
                </button>
              </Primitive.Action>
            ) : null}
          </Primitive.Root>
        ))}
        <Primitive.Viewport className="v-toasts" />
      </Primitive.Provider>
    </ToastContext.Provider>
  );
}
