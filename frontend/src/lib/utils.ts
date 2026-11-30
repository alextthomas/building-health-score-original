import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export const km = (v?: number | null, d = 1) => (v == null ? "—" : `${v.toFixed(d)} km`);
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
