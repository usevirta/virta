import {
  createContext,
  useCallback,
  useContext,
  useEffect,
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

/**
 * Renders the toast stack at the bottom center. Toasts are announced politely (`role="status"`).
 * They are not modal: they stay out of the Escape stack, so Esc always reaches the top-most
 * dialog, menu or popover. A toast goes away on its timeout or with its close button.
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const t = useT("ui");
  const [items, setItems] = useState<ToastItem[]>([]);
  const nextId = useRef(0);

  const show = useCallback((options: ToastOptions) => {
    nextId.current += 1;
    const id = nextId.current;
    setItems((current) => [...current, { ...options, id, open: true }]);
  }, []);

  const close = useCallback((id: number) => {
    setItems((current) =>
      current.map((item) => (item.id === id ? { ...item, open: false } : item)),
    );
  }, []);
  const remove = useCallback((id: number) => {
    setItems((current) => current.filter((item) => item.id !== id));
  }, []);

  const value = useMemo(() => show, [show]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <section className="v-toasts" aria-label={t("notifications")}>
        {items.map((item) => (
          <ToastView key={item.id} item={item} onClose={close} onRemove={remove} />
        ))}
      </section>
    </ToastContext.Provider>
  );
}

type ToastViewProps = {
  item: ToastItem;
  onClose: (id: number) => void;
  onRemove: (id: number) => void;
};

function ToastView({ item, onClose, onRemove }: ToastViewProps) {
  const t = useT("ui");
  const { id, open, duration = DEFAULT_DURATION_MS } = item;
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (!open || paused) return;
    const timer = setTimeout(() => {
      onClose(id);
    }, duration);
    return () => {
      clearTimeout(timer);
    };
  }, [open, paused, duration, id, onClose]);

  return (
    <div
      className="v-toast"
      role="status"
      data-state={open ? "open" : "closed"}
      onMouseEnter={() => {
        setPaused(true);
      }}
      onMouseLeave={() => {
        setPaused(false);
      }}
      onFocus={() => {
        setPaused(true);
      }}
      onBlur={() => {
        setPaused(false);
      }}
      onAnimationEnd={() => {
        if (!open) onRemove(id);
      }}
    >
      {item.icon ? <Icon name={item.icon} /> : null}
      <span>{item.message}</span>
      {item.action ? (
        <button
          type="button"
          className="v-toast__action"
          onClick={() => {
            item.action?.onClick();
            onClose(id);
          }}
        >
          {item.action.label}
        </button>
      ) : null}
      <button
        type="button"
        className="v-toast__close"
        aria-label={t("close")}
        onClick={() => {
          onClose(id);
        }}
      >
        <Icon name="close" />
      </button>
    </div>
  );
}
