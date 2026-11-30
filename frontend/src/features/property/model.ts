import { Apple, BookOpen, Bus, Dumbbell, GraduationCap, HeartPulse, Pill, Trees, UtensilsCrossed, type LucideIcon,
  CloudLightning, Shield, Store, VolumeX } from "lucide-react";

/* Categorical identity colors - validated reference palette, assigned in FIXED slot order (never cycled).
   Transit is a neutral (non-categorical) layer. Identity is never color-alone: every marker carries an icon + legend. */
export type Cat = "grocery" | "pharmacy" | "healthcare" | "dining" | "fitness" | "park" | "schools" | "library" | "transit";
export const CATS: { key: Cat; label: string; color: string; icon: LucideIcon }[] = [
  { key: "grocery", label: "Grocery", color: "#2a78d6", icon: Apple },
  { key: "pharmacy", label: "Pharmacy", color: "#eb6834", icon: Pill },
  { key: "healthcare", label: "Healthcare", color: "#1baf7a", icon: HeartPulse },
  { key: "dining", label: "Dining", color: "#eda100", icon: UtensilsCrossed },
  { key: "fitness", label: "Gym & sports", color: "#e87ba4", icon: Dumbbell },
  { key: "park", label: "Parks", color: "#008300", icon: Trees },
  { key: "schools", label: "Schools", color: "#6250d6", icon: GraduationCap },
  { key: "library", label: "Library", color: "#e34948", icon: BookOpen },
  { key: "transit", label: "Transit", color: "#6b645c", icon: Bus },
];
export const CAT = Object.fromEntries(CATS.map((c) => [c.key, c])) as Record<Cat, (typeof CATS)[number]>;

/* Distance tiers - ordinal single-hue ramp (validated: monotone L, single hue). */
export type Tier = "walk" | "drive" | "far";
export const TIER = {
  walk: { label: "Walkable", color: "var(--color-tier-walk)", hex: "#1c5cab" },
  drive: { label: "Short drive", color: "var(--color-tier-drive)", hex: "#5598e7" },
  far: { label: "Longer drive", color: "var(--color-tier-far)", hex: "#86b6ef" },
} as const;

export type Thresholds = Record<string, { walk_km: number; drive_km: number; label?: string }>;
export const FALLBACK_TIERS: Thresholds = {
  grocery: { walk_km: 1, drive_km: 5 }, pharmacy: { walk_km: 1, drive_km: 5 }, healthcare: { walk_km: 1.5, drive_km: 8 },
  park: { walk_km: 0.8, drive_km: 3 }, dining: { walk_km: 1, drive_km: 3 }, library: { walk_km: 1.5, drive_km: 8 },
  fitness: { walk_km: 1, drive_km: 5 }, schools: { walk_km: 1.5, drive_km: 8 }, transit: { walk_km: 0.4, drive_km: 1 },
};
export function tierOf(cat: string, km: number | null | undefined, t: Thresholds = FALLBACK_TIERS): Tier | null {
  if (km == null) return null;
  const th = t[cat] || FALLBACK_TIERS[cat] || { walk_km: 1, drive_km: 5 };
  return km <= th.walk_km ? "walk" : km <= th.drive_km ? "drive" : "far";
}

/* Sections & buyer personas (weights 0-4 per section). */
export type SectionKey = "hazards" | "safety" | "schools" | "convenience" | "quiet";
export const SECTIONS: { key: SectionKey; label: string; short: string; icon: LucideIcon }[] = [
  { key: "hazards", label: "Natural hazards & flood", short: "Hazards", icon: CloudLightning },
  { key: "safety", label: "Reported crime", short: "Crime", icon: Shield },
  { key: "schools", label: "School access", short: "Schools", icon: GraduationCap },
  { key: "convenience", label: "Everyday convenience", short: "Errands", icon: Store },
  { key: "quiet", label: "Noise & environment", short: "Quiet", icon: VolumeX },
];
export type Weights = Record<SectionKey, number>;
export const PERSONAS: { key: string; label: string; blurb: string; w: Weights }[] = [
  { key: "balanced", label: "Balanced", blurb: "A bit of everything", w: { hazards: 3, safety: 3, schools: 2, convenience: 2, quiet: 2 } },
  { key: "family", label: "Family", blurb: "Schools and safety first", w: { hazards: 3, safety: 4, schools: 4, convenience: 2, quiet: 2 } },
  { key: "commuter", label: "Commuter", blurb: "Errands and transit close by", w: { hazards: 2, safety: 2, schools: 1, convenience: 4, quiet: 1 } },
  { key: "retiree", label: "Retiree", blurb: "Healthcare nearby, peace and quiet", w: { hazards: 3, safety: 3, schools: 0, convenience: 4, quiet: 4 } },
  { key: "investor", label: "Investor", blurb: "Insurance cost and resale risk", w: { hazards: 4, safety: 3, schools: 2, convenience: 2, quiet: 1 } },
];
export const PRIORITY = ["Don't care", "Low", "Medium", "High", "Must have"];

export function fitScore(sections: Record<string, { score: number | null }>, w: Weights): number | null {
  let n = 0, d = 0;
  for (const s of SECTIONS) {
    const v = sections[s.key]?.score;
    if (v != null) { n += w[s.key] * v; d += w[s.key]; }
  }
  return d ? Math.round(n / d) : null;
}
export function verdict(score: number | null) {
  if (score == null) return "Not enough data yet";
  if (score >= 80) return "Great fit for you";
  if (score >= 65) return "Good fit, with a few things to check";
  if (score >= 50) return "Mixed fit; review the risks";
  return "Proceed with caution";
}

/* NRI rating -> ordinal level (0-4) and status band. */
export const RATING_LEVEL: Record<string, number> = { "Very Low": 0, "Relatively Low": 1, "Relatively Moderate": 2, "Relatively High": 3, "Very High": 4 };
export const RATING_BAND = ["good", "good", "warn", "serious", "critical"] as const;
