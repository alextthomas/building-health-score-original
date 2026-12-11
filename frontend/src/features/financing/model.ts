/* Home financing: form state <-> engine input, and the wording that explains results.
   Ported from the mortgage-agent calculator page (web/calculator.template.html). */
import { money } from "@/lib/utils";

export type Program = "conventional" | "fha" | "va" | "usda" | "jumbo";
export const PROGRAMS: { key: Program; label: string }[] = [
  { key: "conventional", label: "Conventional" }, { key: "fha", label: "FHA" }, { key: "va", label: "VA" },
  { key: "usda", label: "USDA" }, { key: "jumbo", label: "Jumbo" },
];

/** Everything the form edits. Numbers are strings so a field can be empty while typing. */
export type Form = {
  program: Program; rate: string; term_years: "30" | "15"; credit_score: string; down_payment: string; first_time_buyer: boolean;
  inc1: string; inc2: string; variable_income_annual: string; self_employed_income_annual: string; other_taxable_monthly: string; nontaxable_monthly: string;
  auto_monthly: string; credit_card_min_monthly: string; student_loan_monthly: string; student_loan_balance: string; child_support_monthly: string; other_monthly: string;
  property_tax_rate: string; insurance_rate: string; hoa_monthly: string; county_loan_limit: string;
  va_region: "northeast" | "midwest" | "south" | "west"; family_size: string; effective_tax_rate: string; sqft: string; va_first_use: boolean; va_exempt: boolean;
  target_price: string; approved: string;
};

export const sample = (rate30: number): Form => ({
  program: "conventional", rate: String(rate30), term_years: "30", credit_score: "720", down_payment: "30000", first_time_buyer: true,
  inc1: "72000", inc2: "", variable_income_annual: "", self_employed_income_annual: "", other_taxable_monthly: "", nontaxable_monthly: "",
  auto_monthly: "350", credit_card_min_monthly: "75", student_loan_monthly: "", student_loan_balance: "", child_support_monthly: "", other_monthly: "",
  property_tax_rate: "1.1", insurance_rate: "0.6", hoa_monthly: "", county_loan_limit: "",
  va_region: "south", family_size: "2", effective_tax_rate: "22", sqft: "1800", va_first_use: true, va_exempt: false,
  target_price: "", approved: "",
});

const n = (v: string) => (v.trim() === "" || !Number.isFinite(Number(v)) ? 0 : Number(v));
const opt = (v: string) => (v.trim() === "" || !Number.isFinite(Number(v)) ? undefined : Number(v));
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Form -> /api/mortgage/preapproval body (percent fields become decimals; out-of-range values are clamped). */
export function engineInput(f: Form) {
  const money = (v: string) => clamp(n(v), 0, 20_000_000);
  const rate = opt(f.rate);
  const credit = opt(f.credit_score);
  const target = opt(f.target_price);
  const limit = opt(f.county_loan_limit);
  return {
    program: f.program, term_years: f.term_years === "15" ? 15 : 30,
    ...(rate && rate > 0 ? { rate: clamp(rate, 0.01, 25) } : {}),
    ...(credit ? { credit_score: clamp(credit, 300, 850) } : {}),
    first_time_buyer: f.first_time_buyer, down_payment: money(f.down_payment),
    base_income_annual: money(f.inc1) + money(f.inc2), variable_income_annual: money(f.variable_income_annual),
    self_employed_income_annual: clamp(n(f.self_employed_income_annual), -20_000_000, 20_000_000),
    other_taxable_monthly: money(f.other_taxable_monthly), nontaxable_monthly: money(f.nontaxable_monthly),
    debts: {
      auto_monthly: money(f.auto_monthly), credit_card_min_monthly: money(f.credit_card_min_monthly),
      student_loan_monthly: money(f.student_loan_monthly), student_loan_balance: money(f.student_loan_balance),
      child_support_monthly: money(f.child_support_monthly), other_monthly: money(f.other_monthly),
    },
    property_tax_rate: clamp(n(f.property_tax_rate) / 100, 0, 0.1), insurance_rate: clamp(n(f.insurance_rate) / 100, 0, 0.1),
    hoa_monthly: money(f.hoa_monthly),
    ...(limit && limit > 0 ? { county_loan_limit: clamp(limit, 0, 20_000_000) } : {}),
    va_region: f.va_region, family_size: clamp(Math.round(n(f.family_size)) || 1, 1, 20),
    effective_tax_rate: clamp(n(f.effective_tax_rate) / 100, 0, 0.6), sqft: clamp(n(f.sqft), 0, 50_000),
    va_first_use: f.va_first_use, va_exempt: f.va_exempt,
    ...(target && target > 0 ? { target_price: clamp(target, 0, 20_000_000) } : {}),
  };
}
export type EngineInput = ReturnType<typeof engineInput>;

export const pctf = (v?: number | null, d = 1) => (v == null ? "—" : `${(v * 100).toFixed(d)}%`);
/** 0.45 -> "45%", 0.469 -> "46.9%" */
export const limitPct = (v?: number | null) => (v == null ? "—" : pctf(v, Math.round(v * 1000) % 10 ? 1 : 0));

export const SCEN = [
  { key: "conservative", label: "Conservative" }, { key: "typical", label: "Typical" }, { key: "stretch", label: "Maximum" },
] as const;

export function bindingText(s: any, programLabel: string): string {
  switch (s.binding) {
    case "back_dti": return `Your total monthly debts, including the new house payment, reach the ${limitPct(s.back_limit)} debt-to-income limit. Paying off a car or card raises this number.`;
    case "front_dti": return `The house payment alone reaches ${pctf(s.front_limit)} of your income, the program's housing limit.`;
    case "down_payment": return `Your down payment is the limit: ${programLabel} needs at least ${pctf(s.min_down_pct)} down, so ${money(s.down_payment)} covers a home up to this price.`;
    case "loan_limit": return `You've reached the ${money(s.loan_limit_used)} loan limit. More down payment, a high-cost county limit, or a jumbo loan would go higher.`;
    case "va_residual": return `VA residual income is the limit: after the payment, debts, taxes and upkeep, you need ${money(s.residual_required)} a month left over.`;
    case "existing_debts": return "Your current monthly debts already use up the debt-to-income allowance, so no new payment fits.";
    case "credit_score": return "Your credit score is below this program's minimum. Try FHA, or work on your score first.";
    default: return "Your income is the limit at this rate.";
  }
}

export const PAYMENT_PARTS = [
  { key: "principal_interest", label: "Principal & interest", color: "#0f766e" },
  { key: "property_tax", label: "Property tax", color: "#14918a" },
  { key: "insurance", label: "Home insurance", color: "#7cc4bb" },
  { key: "mortgage_insurance", label: "Mortgage insurance", color: "#fab219" },
  { key: "hoa", label: "HOA", color: "#a8a29e" },
] as const;

export const STATES = ["AL", "AK", "AZ", "AR", "CA", "CO", "CT", "DE", "DC", "FL", "GA", "HI", "ID", "IL", "IN", "IA", "KS", "KY", "LA", "ME",
  "MD", "MA", "MI", "MN", "MS", "MO", "MT", "NE", "NV", "NH", "NJ", "NM", "NY", "NC", "ND", "OH", "OK", "OR", "PA", "PR", "RI", "SC", "SD",
  "TN", "TX", "UT", "VT", "VA", "WA", "WV", "WI", "WY"];
