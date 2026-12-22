import { PROGRAMS } from "./model";

/* Offer data shared by the comparison table (Offers.tsx) and the lender follow-up dialog (Followup.tsx).
   Offers live in this browser's localStorage only. */

export const NUM_FIELDS = ["loan_amount", "rate", "apr", "term_years", "monthly_pi", "monthly_mi", "origination_charges", "points",
  "lender_credits", "services_cost", "cash_to_close"] as const;
export type NumField = (typeof NUM_FIELDS)[number];

/** One email in the conversation with a lender. Kept in the browser; the app never sees the buyer's mailbox. */
export type ThreadItem = { id: string; kind: "sent" | "reply"; at: string; subject?: string; body: string; summary?: string };

export type OfferForm = {
  id: string; name: string; nmls_id: string; program: string; rate_lock_expires: string; estimate_date: string;
  contact_email: string; loan_officer: string;
} & Record<NumField, string> & { unverified?: string[]; thread?: ThreadItem[] };

export const blank = (): OfferForm => ({
  id: Math.random().toString(36).slice(2), name: "", nmls_id: "", program: "", rate_lock_expires: "", estimate_date: "",
  contact_email: "", loan_officer: "",
  loan_amount: "", rate: "", apr: "", term_years: "30", monthly_pi: "", monthly_mi: "", origination_charges: "", points: "",
  lender_credits: "", services_cost: "", cash_to_close: "",
});

/** Same rule as the server (Offer.contact_email): nothing that could add a second recipient or a header. */
export const EMAIL_RE = /^[^@\s<>,;"'()\\]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,}$/;
export const isEmail = (s: string) => s.length <= 254 && EMAIL_RE.test(s);

/** Form -> API offer, or null if the required fields (lender, loan amount, rate) aren't filled in yet. */
export function toApiOffer(o: OfferForm) {
  const num = (v: string) => (v.trim() === "" || !Number.isFinite(Number(v)) ? undefined : Number(v));
  const loan = num(o.loan_amount), rate = num(o.rate);
  if (!o.name.trim() || !loan || loan <= 0 || !rate || rate <= 0 || rate > 25) return null;
  const out: Record<string, unknown> = { name: o.name.trim().slice(0, 120) };
  for (const k of NUM_FIELDS) {
    const v = num(o[k]);
    if (v == null) continue;
    if (k === "term_years") out[k] = Math.min(40, Math.max(5, Math.round(v)));
    else if (k === "cash_to_close") out[k] = v;
    else if (v >= 0) out[k] = v;
  }
  const id = o.nmls_id.replace(/\D/g, "").slice(0, 20);
  if (id) out.nmls_id = id;
  if (PROGRAMS.some((p) => p.key === o.program)) out.program = o.program;
  for (const k of ["rate_lock_expires", "estimate_date"] as const) if (/^\d{4}-\d{2}-\d{2}$/.test(o[k])) out[k] = o[k];
  return out;
}

/** toApiOffer plus the lender contact. Only the follow-up calls send contact details, so the comparison
 *  requests and the assistant never carry them. */
export function toFollowupOffer(o: OfferForm) {
  const base = toApiOffer(o);
  if (!base) return null;
  const officer = o.loan_officer.replace(/[\r\n<>]/g, " ").trim().slice(0, 120);
  if (officer) base.loan_officer = officer;
  const email = o.contact_email.trim();
  if (isEmail(email)) base.contact_email = email;
  return base;
}
