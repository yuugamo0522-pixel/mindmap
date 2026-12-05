import { useId, type SVGProps } from "react";

type P = SVGProps<SVGSVGElement> & { size?: number };

function base({ size = 22, ...rest }: P) {
  return {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.9,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
    ...rest,
  };
}

/** 右に子を足す: 箱 → 線 → 新しい箱(+) */
export function AddChildIcon(p: P) {
  return (
    <svg {...base(p)}>
      <rect x="2.5" y="8.5" width="7" height="7" rx="2.2" />
      <path d="M9.5 12h3.2c1 0 1.8-.8 1.8-1.8V8.8" />
      <circle cx="18" cy="7" r="3.6" />
      <path d="M18 5.4v3.2M16.4 7h3.2" />
    </svg>
  );
}

/** 下に並びを足す: 箱の下に新しい箱(+) */
export function AddSiblingIcon(p: P) {
  return (
    <svg {...base(p)}>
      <rect x="4" y="2.8" width="11" height="6.4" rx="2.2" />
      <path d="M2 9.6v6.2c0 .9.7 1.6 1.6 1.6H6" />
      <rect x="6.6" y="14" width="8.4" height="6.4" rx="2.2" strokeDasharray="2.6 2.2" />
      <path d="M19.5 14.4v5M17 16.9h5" />
    </svg>
  );
}

/** 左右に広げる */
export function LayoutBothIcon(p: P) {
  return (
    <svg {...base(p)}>
      <rect x="9" y="9.5" width="6" height="5" rx="1.6" />
      <path d="M15 12c2 0 2-5 4-5M15 12c2 0 2 5 4 5M9 12c-2 0-2-5-4-5M9 12c-2 0-2 5-4 5" />
    </svg>
  );
}

/** 右だけに広げる */
export function LayoutRightIcon(p: P) {
  return (
    <svg {...base(p)}>
      <rect x="2.5" y="9.5" width="6" height="5" rx="1.6" />
      <path d="M8.5 12c3 0 3-6.5 6-6.5h5M8.5 12h11M8.5 12c3 0 3 6.5 6 6.5h5" />
    </svg>
  );
}

/** Google の G(ブランドの色) */
export function GoogleG({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden>
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}

/** このアプリの印: まん中の玉から3本の枝 */
export function Mark({ size = 40 }: { size?: number }) {
  // 同じ画面に何個あっても色が消えないよう、グラデーションの名前を1つずつ変える
  const id = useId().replace(/:/g, "");
  const g = `mk-g${id}`;
  const h = `mk-h${id}`;
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden className="mark">
      <defs>
        <linearGradient id={g} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#4F7DFF" />
          <stop offset=".55" stopColor="#8B5CF6" />
          <stop offset="1" stopColor="#F0509A" />
        </linearGradient>
        <radialGradient id={h} cx=".35" cy=".3" r=".7">
          <stop offset="0" stopColor="#fff" stopOpacity=".95" />
          <stop offset=".5" stopColor="#fff" stopOpacity=".25" />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </radialGradient>
      </defs>
      <g stroke={`url(#${g})`} strokeWidth="3.4" strokeLinecap="round" fill="none">
        <path d="M30 32 C38 32 39 16 49 16" />
        <path d="M30 32 C40 32 41 47 51 47" />
        <path d="M30 32 C22 32 20 40 12 40" />
      </g>
      <circle cx="50" cy="16" r="5" fill={`url(#${g})`} />
      <circle cx="52" cy="47" r="4.2" fill={`url(#${g})`} />
      <circle cx="11" cy="40" r="4.6" fill={`url(#${g})`} />
      <circle cx="29" cy="32" r="12" fill={`url(#${g})`} />
      <circle cx="29" cy="32" r="12" fill={`url(#${h})`} />
    </svg>
  );
}
