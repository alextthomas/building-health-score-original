import { useEffect, useState } from "react";
import { animate, motion, useMotionValue, useTransform, AnimatePresence } from "framer-motion";
import { Check, AlertTriangle, Loader2, X } from "lucide-react";
import { BAND_COLOR, scoreBand, cn } from "@/lib/utils";
import type { StepRow } from "@/lib/useEventStream";

/** Animated number (counts up/down smoothly when the value changes). */
export function AnimatedNumber({ value, className, style }: { value: number; className?: string; style?: React.CSSProperties }) {
  const mv = useMotionValue(value);
  const rounded = useTransform(mv, (v) => Math.round(v));
  const [text, setText] = useState(String(Math.round(value)));
  useEffect(() => {
    const c = animate(mv, value, { duration: 0.6, ease: "easeOut" });
    return () => c.stop();
  }, [value]);
  useEffect(() => rounded.on("change", (v) => setText(String(v))), [rounded]);
  return <span className={className} style={style}>{text}</span>;
}

/** Score ring: arc length + color animate with the score. */
export function ScoreRing({ score, size = 132, label = "of 100", stroke = 12 }: { score: number | null; size?: number; label?: string; stroke?: number }) {
  const s = score ?? 0;
  const r = size / 2 - stroke, c = size / 2, circ = 2 * Math.PI * r, arc = circ * 0.75;
  const color = BAND_COLOR[scoreBand(score)];
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }} role="img" aria-label={`Score ${s} of 100`}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <g transform={`rotate(135 ${c} ${c})`}>
          <circle cx={c} cy={c} r={r} fill="none" stroke="var(--color-sand-200)" strokeWidth={stroke} strokeLinecap="round" strokeDasharray={`${arc} ${circ}`} />
          <motion.circle cx={c} cy={c} r={r} fill="none" stroke={color} strokeWidth={stroke} strokeLinecap="round"
            initial={{ strokeDasharray: `0 ${circ}` }} animate={{ strokeDasharray: `${(arc * s) / 100} ${circ}`, stroke: color }}
            transition={{ duration: 0.8, ease: "easeOut" }} />
        </g>
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <AnimatedNumber value={s} className="font-bold leading-none tracking-tight text-ink" style={{ fontSize: size / 3.3 }} />
        <span className="mt-1 text-xs text-ink-3">{label}</span>
      </div>
    </div>
  );
}

/** Live pipeline stepper for SSE progress. */
export function Stepper({ rows, labels, total }: { rows: StepRow[]; labels?: Record<string, string>; total: number }) {
  const doneCount = rows.filter((r) => r.status !== "running").length;
  const progress = Math.min(100, Math.max(4, (doneCount / total) * 100));
  return (
    <div>
      <div className="mb-4 h-2 overflow-hidden rounded-full bg-sand-200">
        <motion.div className="h-full rounded-full bg-gradient-to-r from-brand-600 to-brand-500" animate={{ width: `${progress}%` }} transition={{ duration: 0.5 }} />
      </div>
      <ul className="space-y-1">
        <AnimatePresence initial={false}>
          {rows.map((r) => (
            <motion.li key={r.key} layout initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }}
              className="flex items-start gap-3 rounded-xl px-2 py-2.5">
              <StepDot status={r.status} />
              <div className="min-w-0">
                <div className="text-sm font-semibold capitalize text-ink">{labels?.[r.step] || r.step}</div>
                <div className={cn("text-sm", r.status === "warn" ? "text-warn-ink" : "text-ink-3")}>{r.message}</div>
              </div>
            </motion.li>
          ))}
        </AnimatePresence>
      </ul>
    </div>
  );
}
function StepDot({ status }: { status: string }) {
  if (status === "running") return <Loader2 className="mt-0.5 size-5 shrink-0 animate-spin text-brand-600" aria-label="in progress" />;
  if (status === "warn") return <span className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full bg-warn text-ink"><AlertTriangle className="size-3" aria-label="warning" /></span>;
  if (status === "error") return <span className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full bg-critical text-white"><X className="size-3" aria-label="error" /></span>;
  return <span className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full bg-brand-600 text-white"><Check className="size-3" aria-label="done" /></span>;
}

/** Fade/slide page wrapper. */
export function Page({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <motion.main initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35, ease: "easeOut" }}
      className={cn("mx-auto w-full max-w-6xl px-4 pb-20 pt-6 sm:px-6", className)}>
      {children}
    </motion.main>
  );
}

export const stagger = { hidden: {}, show: { transition: { staggerChildren: 0.06 } } };
export const rise = { hidden: { opacity: 0, y: 12 }, show: { opacity: 1, y: 0, transition: { duration: 0.35 } } };
