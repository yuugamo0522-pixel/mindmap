import type { ReactElement } from "react";
import type { MapPreview } from "../../shared/doc";
import { PALETTE } from "../engine/engine";

/** 一覧のカードに描く、文字のない小さなマップ */
export function MiniMap({ p }: { p: MapPreview }) {
  const W = 160;
  const H = 100;
  const cx = W / 2;
  const cy = H / 2;
  const sides = { r: [] as number[], l: [] as number[] };
  p.b.forEach((_, k) => sides[p.s[k] === "l" ? "l" : "r"].push(k));
  const lines: ReactElement[] = [];
  const dots: ReactElement[] = [];
  (["r", "l"] as const).forEach((side) => {
    const list = sides[side];
    const dir = side === "r" ? 1 : -1;
    const n = list.length;
    list.forEach((k, j) => {
      const y = n === 1 ? cy : 16 + ((H - 32) * j) / (n - 1);
      const x = cx + dir * 42;
      const col = PALETTE[p.c[k] % PALETTE.length];
      lines.push(
        <path key={`e${k}`} d={`M${cx} ${cy} C${cx + dir * 22} ${cy} ${x - dir * 20} ${y} ${x} ${y}`} stroke={col} strokeWidth="2.4" fill="none" strokeLinecap="round" />,
      );
      dots.push(<rect key={`d${k}`} x={x - (side === "r" ? 0 : 16)} y={y - 4} width="16" height="8" rx="4" fill={col} opacity=".9" />);
      const kids = Math.min(p.b[k], 4);
      for (let q = 0; q < kids; q++) {
        const ky = y + (q - (kids - 1) / 2) * 7;
        const kx = x + dir * 30;
        lines.push(
          <path
            key={`k${k}-${q}`}
            d={`M${x + dir * 16} ${y} C${x + dir * 22} ${y} ${kx - dir * 6} ${ky} ${kx} ${ky}`}
            stroke={col}
            strokeWidth="1.2"
            fill="none"
            opacity=".7"
          />,
        );
        dots.push(<rect key={`kd${k}-${q}`} x={side === "r" ? kx : kx - 10} y={ky - 1.6} width="10" height="3.2" rx="1.6" fill={col} opacity=".45" />);
      }
    });
  });
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="mini" aria-hidden>
      {lines}
      {dots}
      <rect x={cx - 15} y={cy - 7} width="30" height="14" rx="7" fill="#fff" stroke="rgba(15,23,42,.18)" />
    </svg>
  );
}
