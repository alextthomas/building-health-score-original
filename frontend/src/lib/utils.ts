import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/* Distances arrive from the API in km (scores and thresholds are computed in km); show them in US units. */
export const KM_PER_MI = 1.609344;
/** km -> "0.4 mi", or feet (nearest 50) under 0.1 mi. Must match app/property/units.py. */
export const dist = (km?: number | null, d = 1) => {
  if (km == null) return "—";
  const mi = km / KM_PER_MI;
  if (mi < 0.1) return `${Math.max(50, Math.round((mi * 5280) / 50) * 50)} ft`;
  return `${mi.toFixed(d)} mi`;
};
export const money = (v?: number | null) => (v == null ? "—" : `$${Math.round(v).toLocaleString()}`);
export const pct = (v?: number | null, d = 0) => (v == null ? "—" : `${(v * 100).toFixed(d)}%`);

export function titleCase(s: string) {
  return s.toLowerCase().replace(/(^|[\s\-/(])([a-z])/g, (_m, p, c) => p + c.toUpperCase());
}

/** "1700 CONVENTION CENTER DR, MIAMI BEACH, FL, 33139" -> { street, city } */
export function splitAddress(addr: string) {
  const parts = addr.split(",").map((p) => p.trim());
  const street = titleCase(parts[0] || addr);
  const city = parts.length >= 3 ? `${titleCase(parts[1])}, ${parts[2]} ${parts[3] || ""}`.trim() : titleCase(parts.slice(1).join(", "));
  return { street, city };
}

export type Band = "good" | "warn" | "serious" | "critical";
/** Score (higher = better) -> status band (reserved status colors, always paired with icon+label). */
export function scoreBand(score?: number | null): Band {
  if (score == null) return "warn";
  if (score >= 75) return "good";
  if (score >= 55) return "warn";
  if (score >= 35) return "serious";
  return "critical";
}
export const BAND_COLOR: Record<Band, string> = {
  good: "var(--color-good)", warn: "var(--color-warn)", serious: "var(--color-serious)", critical: "var(--color-critical)",
};
export const BAND_INK: Record<Band, string> = {
  good: "var(--color-good-ink)", warn: "var(--color-warn-ink)", serious: "#9a3f1c", critical: "#a12a2a",
};
