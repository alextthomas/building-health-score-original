import { useState } from "react";
import { dist, KM_PER_MI } from "@/lib/utils";
import { CAT, TIER, tierOf, type Cat, type Thresholds } from "./model";

/* "How far are your everyday errands?" - one row per category on a shared sqrt distance axis.
   Each row shades ITS OWN tier bands (walkable / short drive / longer), so the dot's tier is readable at a glance.
   Dataviz rules: dot marks >= 8px, recessive axis, legend present, direct labels, hover tooltip, table-equivalent text. */
export type ErrandRow = { cat: Cat; km: number | null; name: string | null; count: number; radius: number };

const MAX = 12; // km (axis end, ~7.5 mi)
const TICKS_MI = [0, 0.25, 0.5, 1, 3, 6]; // labelled in miles, positioned in km

export function ErrandStrip({ rows, thresholds, onPick }: { rows: ErrandRow[]; thresholds: Thresholds; onPick?: (cat: Cat) => void }) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 720, L = 150, R = 20, rowH = 44, top = 30;
  const pw = W - L - R;
  const x = (km: number) => L + Math.sqrt(Math.min(km, MAX) / MAX) * pw;
  const H = top + rows.length * rowH + 8;

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-4 text-sm text-ink-2" aria-label="Legend">
        {(["walk", "drive", "far"] as const).map((t) => (
          <span key={t} className="inline-flex items-center gap-2"><span className="h-3 w-6 rounded" style={{ background: TIER[t].hex, opacity: 0.35 }} />{TIER[t].label}</span>
        ))}
        <span className="inline-flex items-center gap-2"><span className="size-3 rounded-full border-2 border-white bg-ink-2 shadow" />Nearest place</span>
      </div>
      <div className="relative overflow-x-auto">
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full min-w-[560px]" role="img" aria-label="Distance to the nearest place in each errand category">
          {TICKS_MI.map((t) => (
            <g key={t}>
              <line x1={x(t * KM_PER_MI)} x2={x(t * KM_PER_MI)} y1={top - 6} y2={H - 8} stroke="#e1e0d9" strokeWidth={1} />
              <text x={x(t * KM_PER_MI)} y={top - 12} textAnchor="middle" fontSize={11} fill="#6b645c" style={{ fontVariantNumeric: "tabular-nums" }}>{t} mi</text>
            </g>
          ))}
          {rows.map((r, i) => {
            const y = top + i * rowH + rowH / 2;
            const th = thresholds[r.cat] || { walk_km: 1, drive_km: 5 };
            const tier = tierOf(r.cat, r.km, thresholds);
            const c = CAT[r.cat];
            const Icon = c.icon;
            const bands: [number, number, keyof typeof TIER][] = [[0, th.walk_km, "walk"], [th.walk_km, th.drive_km, "drive"], [th.drive_km, MAX, "far"]];
            return (
              <g key={r.cat} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} onClick={() => onPick?.(r.cat)} style={{ cursor: onPick ? "pointer" : "default" }}>
                <rect x={0} y={y - rowH / 2 + 2} width={W} height={rowH - 4} rx={10} fill={hover === i ? "#f8f4ec" : "transparent"} />
                <foreignObject x={8} y={y - 12} width={24} height={24}><Icon size={20} color={c.color} aria-hidden /></foreignObject>
                <text x={38} y={y + 5} fontSize={14} fontWeight={600} fill="#1c1917">{c.label}</text>
                {bands.map(([a, b, t], j) => (
                  <rect key={t} x={x(a) + (j ? 1 : 0)} y={y - 7} width={Math.max(0, x(b) - x(a) - (j ? 1 : 0))} height={14}
                    rx={j === 0 ? 7 : 2} fill={TIER[t].hex} opacity={0.3} />
                ))}
                {r.km != null ? (
                  <>
                    <circle cx={x(r.km)} cy={y} r={hover === i ? 9 : 7.5} fill={c.color} stroke="#fff" strokeWidth={2.5} />
                    <text x={Math.min(x(r.km) + 14, W - 4)} y={y - 11} fontSize={12} fill="#44403c" textAnchor={x(r.km) > W - 170 ? "end" : "start"}>
                      {dist(r.km)} · {tier ? TIER[tier].label.toLowerCase() : ""}
                    </text>
                  </>
                ) : (
                  <text x={x(MAX) - 4} y={y + 4} fontSize={12} fill="#6b645c" textAnchor="end">none found within {dist(r.radius)}</text>
                )}
              </g>
            );
          })}
        </svg>
        {hover != null && rows[hover] && (
          <div className="pointer-events-none absolute right-2 top-0 rounded-xl bg-ink px-3 py-2 text-sm text-white shadow-lift">
            <b>{CAT[rows[hover].cat].label}</b>: {rows[hover].name || "none found"}
            {rows[hover].km != null && <> · {dist(rows[hover].km)}</>} · {rows[hover].count} within {dist(rows[hover].radius)}
          </div>
        )}
      </div>
      <p className="mt-2 text-xs text-ink-3">Straight-line distance. Each row's bands use that errand's own walk and drive thresholds, the same ones your score uses.</p>
    </div>
  );
}
