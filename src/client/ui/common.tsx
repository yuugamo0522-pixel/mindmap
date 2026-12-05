import { motion, type HTMLMotionProps } from "motion/react";
import { forwardRef, type ReactNode } from "react";

/** 白い下地の奥でゆっくり動く、淡い色の光(ガラスに映り込む物) */
export function Aurora() {
  return (
    <div className="aurora" aria-hidden>
      <i className="a1" />
      <i className="a2" />
      <i className="a3" />
      <i className="a4" />
      <i className="veil" />
    </div>
  );
}

/** ガラスのふちの屈折(Chromium だけ。ほかのブラウザはぼかしだけになる) */
export function GlassDefs() {
  return (
    <svg width="0" height="0" style={{ position: "absolute" }} aria-hidden>
      <filter id="lg-refract" x="0%" y="0%" width="100%" height="100%" colorInterpolationFilters="sRGB">
        <feTurbulence type="fractalNoise" baseFrequency="0.011 0.016" numOctaves="2" seed="11" result="noise" />
        <feGaussianBlur in="noise" stdDeviation="2.2" result="soft" />
        <feDisplacementMap in="SourceGraphic" in2="soft" scale="34" xChannelSelector="R" yChannelSelector="G" />
      </filter>
    </svg>
  );
}

type BtnProps = HTMLMotionProps<"button"> & { label: string; children: ReactNode; active?: boolean };

/** 丸いガラスのボタン(文字は出さず、読み上げの名前だけ) */
export const IconButton = forwardRef<HTMLButtonElement, BtnProps>(function IconButton(
  { label, children, className = "", active, ...rest },
  ref,
) {
  return (
    <motion.button
      ref={ref}
      type="button"
      aria-label={label}
      title={label}
      className={`ibtn${active ? " on" : ""} ${className}`}
      whileTap={{ scale: 0.86 }}
      transition={{ type: "spring", stiffness: 600, damping: 26 }}
      onMouseDown={(e) => e.preventDefault()}
      {...rest}
    >
      {children}
    </motion.button>
  );
});

/** iPhone で、押したあと非同期に開く入力欄にもキーボードを出すため、押した瞬間に一度ここへフォーカスしておく */
export function keepKeyboard() {
  const el = document.getElementById("kb-keeper") as HTMLInputElement | null;
  el?.focus({ preventScroll: true });
}

export function KeyboardKeeper() {
  return <input id="kb-keeper" className="kb-keeper" aria-hidden tabIndex={-1} autoComplete="off" />;
}
