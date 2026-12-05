import { AnimatePresence, motion } from "motion/react";
import { Check, RotateCcw, TriangleAlert } from "lucide-react";
import { useEffect, useSyncExternalStore } from "react";

export interface ToastItem {
  id: number;
  text?: string;
  tone?: "ok" | "warn" | "plain";
  undo?: () => void;
  ms?: number;
}

let current: ToastItem | null = null;
let seq = 0;
const subs = new Set<() => void>();
let timer = 0;

function set(t: ToastItem | null) {
  current = t;
  subs.forEach((f) => f());
}

export function toast(t: Omit<ToastItem, "id">) {
  clearTimeout(timer);
  const item = { ...t, id: ++seq };
  set(item);
  timer = window.setTimeout(() => {
    if (current?.id === item.id) set(null);
  }, t.ms ?? (t.undo ? 5500 : 2600));
}

export function closeToast() {
  clearTimeout(timer);
  set(null);
}

export function Toasts({ lift = false }: { lift?: boolean }) {
  const t = useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => current,
  );
  useEffect(() => () => clearTimeout(timer), []);
  return (
    <div className={`toast-wrap${lift ? " lift" : ""}`} aria-live="polite">
      <AnimatePresence>
        {t && (
          <motion.div
            key={t.id}
            className="toast glass"
            role="status"
            initial={{ opacity: 0, y: 24, scale: 0.92 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ pointerEvents: "none", opacity: 0, y: 12, scale: 0.96, transition: { duration: 0.18 } }}
            transition={{ type: "spring", stiffness: 520, damping: 34 }}
          >
            {t.tone === "ok" && <Check size={18} className="t-ok" aria-hidden />}
            {t.tone === "warn" && <TriangleAlert size={18} className="t-warn" aria-hidden />}
            {t.text && <span>{t.text}</span>}
            {t.undo && (
              <button
                type="button"
                className="toast-undo"
                aria-label="元に戻す"
                onClick={() => {
                  const f = t.undo;
                  closeToast();
                  f?.();
                }}
              >
                <RotateCcw size={18} aria-hidden />
              </button>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
