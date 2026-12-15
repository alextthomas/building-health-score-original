import { useEffect, useMemo, useRef, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { AlertTriangle, Check, Copy, ExternalLink, FileText, Loader2, Plus, Scale, Trash2, Upload } from "lucide-react";
import { api, postJSON } from "@/lib/api";
import { Badge, Button, Card, CardHeader } from "@/components/ui";
import { cn, money } from "@/lib/utils";
import { PROGRAMS } from "./model";

/* Compare Loan Estimates side by side. Offers stay in this browser (localStorage); the math runs in
   app/mortgage/offers.py so the assistant and this table always agree. */

const STORE = "bh-offers-v1";
const NUM_FIELDS = ["loan_amount", "rate", "apr", "term_years", "monthly_pi", "monthly_mi", "origination_charges", "points",
  "lender_credits", "services_cost", "cash_to_close"] as const;
type NumField = (typeof NUM_FIELDS)[number];
export type OfferForm = { id: string; name: string; nmls_id: string; program: string; rate_lock_expires: string; estimate_date: string }
  & Record<NumField, string> & { unverified?: string[] };

const blank = (): OfferForm => ({
  id: Math.random().toString(36).slice(2), name: "", nmls_id: "", program: "", rate_lock_expires: "", estimate_date: "",
  loan_amount: "", rate: "", apr: "", term_years: "30", monthly_pi: "", monthly_mi: "", origination_charges: "", points: "",
  lender_credits: "", services_cost: "", cash_to_close: "",
});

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

export function useOffers() {
  const [horizon, setHorizon] = useState(() => localStorage.getItem(STORE + "-years") || "7");
  useEffect(() => { localStorage.setItem(STORE + "-years", horizon); }, [horizon]);
  const [offers, setOffers] = useState<OfferForm[]>(() => {
    try { const s = JSON.parse(localStorage.getItem(STORE) || "null"); if (Array.isArray(s) && s.length) return s.slice(0, 8).map((o) => ({ ...blank(), ...o })); } catch { /* ignore */ }
    return [blank(), blank()];
  });
  useEffect(() => { localStorage.setItem(STORE, JSON.stringify(offers)); }, [offers]);
  return { offers, setOffers, horizon, setHorizon };
}

const pct = (v?: number | null, d = 3) => (v == null ? "—" : `${Number(v.toFixed(d))}%`);
const inputCls = "h-10 w-full rounded-lg border border-sand-300 bg-white px-2.5 text-[15px] outline-none tabular-nums focus:border-brand-500 focus:ring-4 focus:ring-brand-100";

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [JSON.stringify(value), ms]);
  return v;
}

export const horizonYears = (h: string) => Math.min(30, Math.max(1, Number(h) || 7));

export function Offers({ offers, setOffers, horizon, setHorizon, defaultLoan, gemini }:
  { offers: OfferForm[]; setOffers: React.Dispatch<React.SetStateAction<OfferForm[]>>; horizon: string; setHorizon: (v: string) => void;
    defaultLoan?: number; gemini: boolean }) {
  const ready = useMemo(() => offers.map(toApiOffer).filter(Boolean), [offers]);
  const body = useDebounced({ offers: ready, horizon_years: horizonYears(horizon) }, 300);
  const q = useQuery({
    queryKey: ["offers-compare", body], enabled: body.offers.length > 0, placeholderData: keepPreviousData, staleTime: Infinity,
    queryFn: () => postJSON("/api/mortgage/offers/compare", body),
  });
  const update = (id: string, patch: Partial<OfferForm>) => setOffers((os) => os.map((o) => (o.id === id ? { ...o, ...patch } : o)));
  const r = body.offers.length ? q.data : null;

  return (
    <Card>
      <CardHeader icon={<Scale className="size-5" />} title="Compare your Loan Estimates"
        subtitle="Type in the numbers from each lender's Loan Estimate, or upload the PDF. Saved in this browser only." />
      <div className="grid gap-4 px-6 md:grid-cols-2 xl:grid-cols-3">
        {offers.map((o, i) => (
          <OfferCard key={o.id} o={o} index={i} defaultLoan={defaultLoan} gemini={gemini} onChange={(p) => update(o.id, p)}
            onRemove={offers.length > 1 ? () => setOffers((os) => os.filter((x) => x.id !== o.id)) : undefined} />
        ))}
        {offers.length < 8 && (
          <button type="button" onClick={() => setOffers((os) => [...os, blank()])}
            className="grid min-h-40 place-items-center rounded-2xl border-2 border-dashed border-sand-300 text-ink-3 transition hover:border-brand-500 hover:text-brand-700">
            <span className="flex items-center gap-2 font-semibold"><Plus className="size-5" />Add another offer</span>
          </button>
        )}
      </div>

      <div className="px-6 pb-6 pt-5">
        <label className="flex flex-wrap items-center gap-2 text-[15px] text-ink-2">
          I expect to keep this loan about
          <input type="number" min={1} max={30} value={horizon} onChange={(e) => setHorizon(e.target.value)} aria-label="Years you expect to keep the loan"
            className={cn(inputCls, "w-20")} /> years (before selling or refinancing).
        </label>
        {ready.length === 0 && <p className="mt-4 text-sm text-ink-3">Fill in at least the lender, loan amount and interest rate to see the comparison.</p>}
        {q.error && <p className="mt-4 text-sm text-critical" role="alert">{(q.error as any).message}</p>}
        {r && <Comparison r={r} />}
      </div>
    </Card>
  );
}

/* ---------------------------------------------------------------- one offer */

function OfferCard({ o, index, onChange, onRemove, defaultLoan, gemini }:
  { o: OfferForm; index: number; onChange: (p: Partial<OfferForm>) => void; onRemove?: () => void; defaultLoan?: number; gemini: boolean }) {
  const file = useRef<HTMLInputElement>(null);
  const [reading, setReading] = useState(false);
  const [msg, setMsg] = useState<{ text: string; bad?: boolean } | null>(null);
  const unverified = new Set(o.unverified || []);

  const upload = async (f: File) => {
    if (f.size > 10 * 1024 * 1024) { setMsg({ text: "That PDF is over 10 MB.", bad: true }); return; }
    setReading(true); setMsg(null);
    try {
      const fd = new FormData(); fd.append("file", f);
      const r = await api("/api/mortgage/offers/extract", { method: "POST", body: fd });
      const patch: Partial<OfferForm> = { unverified: r.not_verified || [] };
      for (const [k, v] of Object.entries(r.fields || {})) (patch as any)[k] = String(v);
      onChange(patch);
      const n = Object.keys(r.fields || {}).length;
      setMsg({ text: `Filled ${n} field${n === 1 ? "" : "s"} from the PDF. Check each one against your Loan Estimate.` });
    } catch (e: any) {
      setMsg({ text: e.message || "Couldn't read that PDF.", bad: true });
    } finally { setReading(false); if (file.current) file.current.value = ""; }
  };

  const num = (k: NumField, label: string, opts: { prefix?: string; suffix?: string; hint?: string; placeholder?: string } = {}) => {
    const hintId = `${o.id}-${k}-hint`;
    return (
      <div>
        <label className="block text-[13px] font-semibold text-ink-2">{label}
          <span className="relative mt-0.5 block">
            {opts.prefix && <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-3" aria-hidden>{opts.prefix}</span>}
            <input type="number" inputMode="decimal" step="any" value={o[k]} placeholder={opts.placeholder} aria-describedby={hintId}
              onChange={(e) => onChange({ [k]: e.target.value, unverified: (o.unverified || []).filter((x) => x !== k) } as Partial<OfferForm>)}
              className={cn(inputCls, opts.prefix && "pl-6", opts.suffix && "pr-7")} />
            {opts.suffix && <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-ink-3" aria-hidden>{opts.suffix}</span>}
          </span>
        </label>
        <span id={hintId} className="mt-0.5 block text-[11px] text-ink-3">
          {opts.hint}{unverified.has(k) && <span className="block text-warn-ink">Not found on the PDF; enter it yourself.</span>}
        </span>
      </div>
    );
  };

  return (
    <div className="rounded-2xl border border-sand-200 bg-sand-50/60 p-4">
      <div className="flex items-center gap-2">
        <input value={o.name} onChange={(e) => onChange({ name: e.target.value })} maxLength={120} placeholder={`Lender ${index + 1}`}
          aria-label={`Lender ${index + 1} name`} className={cn(inputCls, "font-semibold")} />
        {onRemove && <Button variant="ghost" size="sm" onClick={onRemove} aria-label={`Remove ${o.name || `lender ${index + 1}`}`}><Trash2 className="size-4" /></Button>}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <input ref={file} type="file" accept="application/pdf,.pdf" className="hidden" onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
        <Button variant="secondary" size="sm" disabled={reading} onClick={() => file.current?.click()}>
          {reading ? <Loader2 className="size-4 animate-spin" /> : <Upload className="size-4" />}{reading ? "Reading the PDF…" : "Fill from Loan Estimate PDF"}
        </Button>
        {defaultLoan && !o.loan_amount && (
          <Button variant="ghost" size="sm" onClick={() => onChange({ loan_amount: String(Math.round(defaultLoan)) })}>Use my calculator loan ({money(defaultLoan)})</Button>
        )}
      </div>
      {msg && <p className={cn("mt-1.5 text-xs", msg.bad ? "text-critical" : "text-ink-3")} role={msg.bad ? "alert" : "status"}>{msg.text}</p>}
      <p className="mt-1 text-[11px] text-ink-3">The PDF is read by {gemini ? "Google Gemini" : "this server's local AI model"} and not stored.</p>

      <div className="mt-3 grid grid-cols-2 gap-2.5">
        {num("loan_amount", "Loan amount", { prefix: "$", hint: "Page 1" })}
        {num("rate", "Interest rate", { suffix: "%", hint: "Page 1" })}
        {num("apr", "APR", { suffix: "%", hint: "Page 3, Comparisons" })}
        {num("term_years", "Term (years)", { hint: "Page 1" })}
        {num("monthly_pi", "Principal & interest / mo", { prefix: "$", hint: "Page 1 (optional)" })}
        {num("monthly_mi", "Mortgage insurance / mo", { prefix: "$", hint: "Page 1, 0 if none" })}
        {num("origination_charges", "Origination charges", { prefix: "$", hint: "Page 2, section A total" })}
        {num("points", "Points", { prefix: "$", hint: "Part of section A" })}
        {num("services_cost", "Services (B + C)", { prefix: "$", hint: "Page 2, sections B and C" })}
        {num("lender_credits", "Lender credits", { prefix: "$", hint: "Page 2, section J" })}
        {num("cash_to_close", "Cash to close", { prefix: "$", hint: "Page 1" })}
        <label className="block text-[13px] font-semibold text-ink-2">Loan type
          <select value={o.program} onChange={(e) => onChange({ program: e.target.value })} className={cn(inputCls, "mt-0.5")}>
            <option value="">—</option>{PROGRAMS.filter((p) => p.key !== "jumbo").map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
          </select>
        </label>
        <label className="block text-[13px] font-semibold text-ink-2">Rate lock expires
          <input type="date" value={o.rate_lock_expires} onChange={(e) => onChange({ rate_lock_expires: e.target.value })} className={cn(inputCls, "mt-0.5")} />
        </label>
        <label className="block text-[13px] font-semibold text-ink-2">Date issued
          <input type="date" value={o.estimate_date} onChange={(e) => onChange({ estimate_date: e.target.value })} className={cn(inputCls, "mt-0.5")} />
        </label>
      </div>
      <LicenseCheck nmls={o.nmls_id} onChange={(v) => onChange({ nmls_id: v })} name={o.name} />
    </div>
  );
}

/** NMLS has no public lookup API (automated access needs a B2B Access agreement), so we copy the ID and open the official site. */
function LicenseCheck({ nmls, onChange, name }: { nmls: string; onChange: (v: string) => void; name: string }) {
  const [copied, setCopied] = useState(false);
  const term = nmls || name;
  return (
    <div className="mt-3 rounded-xl bg-white p-3">
      <label className="block text-[13px] font-semibold text-ink-2">Loan officer NMLS ID
        <input inputMode="numeric" value={nmls} maxLength={20} placeholder="On page 3"
          onChange={(e) => onChange(e.target.value.replace(/\D/g, ""))} className={cn(inputCls, "mt-0.5")} />
      </label>
      <a href="https://www.nmlsconsumeraccess.org/" target="_blank" rel="noopener noreferrer"
        onClick={() => { if (term) navigator.clipboard?.writeText(term).then(() => { setCopied(true); setTimeout(() => setCopied(false), 4000); }).catch(() => {}); }}
        className="mt-2 inline-flex items-center gap-1.5 text-sm font-semibold text-brand-700 underline">
        {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
        {copied ? `Copied ${nmls ? "the ID" : "the name"}. Paste it into the NMLS search.` : "Check license on NMLS"}<ExternalLink className="size-3.5" />
      </a>
      <p className="mt-1 text-[11px] text-ink-3">Check before you send pay stubs or tax returns. NMLS doesn't allow automated lookups, so the search opens on its site.</p>
    </div>
  );
}

/* ---------------------------------------------------------------- comparison table */

function Comparison({ r }: { r: any }) {
  const O: any[] = r.offers;
  const best = r.best || {};
  const H = r.horizon_years;
  const rows: { label: string; key?: string; cell: (o: any) => string }[] = [
    { label: "Interest rate", key: "lowest_rate", cell: (o) => pct(o.rate) },
    { label: "APR", key: "lowest_apr", cell: (o) => pct(o.apr) },
    { label: "Loan amount", cell: (o) => money(o.loan_amount) },
    { label: "Monthly payment (P&I + MI)", key: "lowest_monthly", cell: (o) => money(o.monthly_pi + o.monthly_mi) },
    { label: "Upfront loan costs", key: "lowest_upfront", cell: (o) => money(o.upfront_cost) },
    { label: "Cost over 5 years", key: "lowest_cost_5yr", cell: (o) => money(o.cost_5yr.total_cost) },
    { label: `Cost over ${H} years`, key: "lowest_cost_horizon", cell: (o) => money(o.cost_horizon.total_cost) },
    { label: "Points pay off after", cell: (o) => (!o.breakeven ? "—" : o.breakeven.never ? "Never (no monthly savings)" : `${o.breakeven.months} months`) },
    { label: "Cash to close", cell: (o) => (o.cash_to_close == null ? "—" : money(o.cash_to_close)) },
    { label: "Rate lock", cell: (o) => (o.lock_days_left == null ? "—" : o.lock_days_left < 0 ? "Expired" : `${o.lock_days_left} days left`) },
  ];
  const winner = O.length > 1 ? O[best.lowest_cost_horizon] : null;
  return (
    <div className="mt-5">
      {winner && (
        <p className="rounded-xl bg-brand-50 px-4 py-3 text-[15px] text-ink-2">
          <b className="text-brand-700">{winner.name}</b> costs the least if you keep the loan {H} years: {money(winner.cost_horizon.total_cost)},{" "}
          {money(Math.max(...O.map((o) => o.cost_horizon.total_cost)) - winner.cost_horizon.total_cost)} less than the most expensive offer.
        </p>
      )}
      {r.warnings.length > 0 && (
        <ul className="mt-3 space-y-1.5">{r.warnings.map((w: string) => (
          <li key={w} className="flex gap-2 text-sm text-warn-ink"><AlertTriangle className="mt-0.5 size-4 shrink-0" />{w}</li>))}</ul>
      )}
      <div className="mt-3 overflow-x-auto">
        <table className="w-full min-w-[560px] text-[15px]">
          <thead><tr><th className="w-56" />{O.map((o, i) => <th key={i} className="py-2 text-right font-semibold">{o.name}</th>)}</tr></thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.label} className="border-t border-sand-100">
                <td className="py-2 text-ink-3">{row.label}</td>
                {O.map((o, i) => {
                  const win = row.key && O.length > 1 && best[row.key] === i;
                  return <td key={i} className={cn("text-right tabular-nums", win && "font-semibold text-brand-700")}>
                    {row.cell(o)}{win && <Badge className="ml-1.5 bg-brand-50 align-middle text-[10px] text-brand-700">Lowest</Badge>}</td>;
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {O.some((o) => o.flags.length) && (
        <div className="mt-4 space-y-2">
          {O.filter((o) => o.flags.length).map((o) => (
            <div key={o.name} className="text-sm"><b className="text-ink-2"><FileText className="mr-1 inline size-4" />{o.name}:</b>{" "}
              <span className="text-warn-ink">{o.flags.join(" ")}</span></div>
          ))}
        </div>
      )}
      <p className="mt-3 text-xs text-ink-3">{r.method} Taxes, homeowners insurance and prepaid items are the same whichever lender you pick, so they're left out.</p>
    </div>
  );
}
