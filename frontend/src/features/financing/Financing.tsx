import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { motion } from "framer-motion";
import { ArrowLeft, Calculator, CheckCircle2, FileCheck, Home as HomeIcon, Info, Loader2, RotateCcw, Wallet } from "lucide-react";
import { api, postJSON } from "@/lib/api";
import { Page } from "@/components/common";
import { Button, Card, CardHeader, ToggleGroup, ToggleItem } from "@/components/ui";
import { cn, money, splitAddress } from "@/lib/utils";
import { Assistant } from "./Assistant";
import type { Change } from "./Followup";
import { mailThreadId } from "./mailThread";
import { blank, type OfferForm } from "./offerModel";
import { Outbox, type Proposal } from "./Outbox";
import { Lenders } from "./Lenders";
import { Offers, horizonYears, toApiOffer, useOffers } from "./Offers";
import { LenderTips } from "./Tips";
import { PAYMENT_PARTS, PROGRAMS, SCEN, bindingText, engineInput, limitPct, pctf, sample, type Form, type Program } from "./model";

const STORE = "bh-preapproval-v1";

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [JSON.stringify(value), ms]);
  return v;
}

export function Financing() {
  const [params] = useSearchParams();
  const rules = useQuery({ queryKey: ["mortgage-rules"], queryFn: () => api("/api/mortgage/rules"), staleTime: Infinity });
  if (rules.isLoading) return <Page><div className="grid h-64 place-items-center text-ink-3"><Loader2 className="size-6 animate-spin" /></div></Page>;
  if (rules.error || !rules.data) return <Page><Card className="p-8"><h2 className="text-xl font-semibold">The calculator couldn't load.</h2><p className="mt-2 text-ink-3">{(rules.error as any)?.message}</p></Card></Page>;
  return <Calculator_ rules={rules.data} params={params} />;
}

function Calculator_({ rules, params }: { rules: any; params: URLSearchParams }) {
  const fromProperty = params.get("from");
  const [saved, setSaved] = useState(() => !!localStorage.getItem(STORE)); // false = still the sample numbers
  const [form, setForm] = useState<Form>(() => {
    let f = sample(rules.market.rate_30yr);
    try { const s = JSON.parse(localStorage.getItem(STORE) || "null"); if (s && typeof s === "object") f = { ...f, ...s }; } catch { /* ignore */ }
    const price = Number(params.get("price"));
    if (price > 0) f = { ...f, target_price: String(Math.round(price)) };
    return f;
  });
  const set = <K extends keyof Form>(k: K, v: Form[K]) => { setForm((f) => ({ ...f, [k]: v })); setSaved(true); };
  // remembered in this browser's localStorage so the numbers survive a reload
  useEffect(() => { if (saved) localStorage.setItem(STORE, JSON.stringify(form)); }, [form, saved]);

  const input = useMemo(() => engineInput(form), [form]);
  const { offers, setOffers, horizon, setHorizon } = useOffers();
  const apiOffers = useMemo(() => offers.map(toApiOffer).filter((o): o is Record<string, unknown> => !!o), [offers]);
  const thread = useMemo(mailThreadId, []);
  /** Put the terms from a lender's emailed reply into the comparison: update that lender's offer, or add one. */
  const applyEmailTerms = (p: Proposal, changes: Change[]) => {
    const patch: Partial<OfferForm> = {};
    for (const c of changes) (patch as Record<string, unknown>)[c.field] = String(c.new);
    const snap = p.context?.offer || {};
    const start: Partial<OfferForm> = {
      name: p.lender, contact_email: p.to,
      ...(snap.loan_amount ? { loan_amount: String(Math.round(snap.loan_amount)) } : {}),
      ...(snap.term_years ? { term_years: String(snap.term_years) } : {}),
      ...(snap.program ? { program: String(snap.program) } : {}),
    };
    setOffers((os) => {
      const i = os.findIndex((o) => o.name.trim().toLowerCase() === p.lender.trim().toLowerCase());
      if (i >= 0) return os.map((o, j) => (j === i ? { ...o, ...patch } : o));
      const fresh: OfferForm = { ...blank(), ...start, ...patch };
      const empty = os.findIndex((o) => !o.name.trim() && !o.loan_amount.trim() && !o.rate.trim());
      if (empty >= 0) return os.map((o, j) => (j === empty ? { ...fresh, id: o.id } : o));
      return os.length < 8 ? [...os, fresh] : os;
    });
  };
  const debounced = useDebounced(input, 200);
  const q = useQuery({
    queryKey: ["preapproval", debounced], queryFn: () => postJSON("/api/mortgage/preapproval", debounced),
    placeholderData: keepPreviousData, staleTime: Infinity,
  });
  const approved = Number(form.approved);
  const dApproved = useDebounced(approved, 250);
  const implied = useQuery({
    queryKey: ["implied-dti", debounced, dApproved], enabled: dApproved > 0, placeholderData: keepPreviousData,
    queryFn: () => postJSON("/api/mortgage/implied-dti", { borrower: debounced, approved_price: dApproved }),
  });
  const r = q.data;
  const progLabel = r?.program_label || PROGRAMS.find((p) => p.key === form.program)?.label;
  const addr = params.get("address");

  return (
    <Page>
      {fromProperty && (
        <Button variant="ghost" size="sm" asChild className="no-print mb-3"><Link to={`/property/${fromProperty}`}><ArrowLeft className="size-4" />Back to the property report</Link></Button>
      )}
      <section className="max-w-3xl">
        <span className="inline-flex items-center gap-2 rounded-full bg-white px-3 py-1.5 text-sm font-semibold text-brand-700 shadow-soft"><Calculator className="size-4" />Home financing</span>
        <h1 className="mt-4 text-3xl font-bold tracking-tight sm:text-4xl">How much home will a lender approve for you?</h1>
        <p className="mt-3 text-lg text-ink-2">This runs the same math an underwriter does: qualifying income, debt-to-income limits, mortgage insurance, program fees and the {rules.limits.year} loan limits. It shows three outcomes because lenders differ in how far they stretch.</p>
      </section>
      {fromProperty && Number(params.get("price")) > 0 && (
        <Card className="mt-5 flex items-start gap-3 border-brand-100 bg-brand-50 p-4 text-[15px] text-ink-2">
          <Info className="mt-0.5 size-5 shrink-0 text-brand-700" />
          <p>Checking <b>{addr ? splitAddress(addr).street : "this property"}</b>. The home price below starts at this area's median home value ({money(Number(params.get("price")))}, US Census). Change it to the asking price.</p>
        </Card>
      )}

      <div className="mt-6 grid gap-5 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)]">
        <FormCard form={form} set={set} rules={rules} isSample={!saved}
          reset={() => { localStorage.removeItem(STORE); setSaved(false); setForm({ ...sample(rules.market.rate_30yr), target_price: form.target_price }); }} />

        <aside className="space-y-5 lg:sticky lg:top-20 lg:self-start" aria-live="polite">
          {q.error && <Card className="p-5 text-critical">{(q.error as any).message}</Card>}
          {r && <Results r={r} progLabel={progLabel!} stale={q.isFetching} />}
          {r && (
            <Card>
              <CardHeader icon={<HomeIcon className="size-5" />} title="Check a specific home" />
              <div className="px-6 pb-5">
                <Money label="Home price" value={form.target_price} onChange={(v) => set("target_price", v)} placeholder="e.g. 350000" />
                {r.target && <TargetResult t={r.target} />}
              </div>
            </Card>
          )}
          {r && (
            <Card>
              <CardHeader icon={<FileCheck className="size-5" />} title="Already have a pre-approval letter?"
                subtitle="Enter the amount on it to see the debt-to-income ratio your lender used." />
              <div className="px-6 pb-5">
                <Money label="Approved purchase price" value={form.approved} onChange={(v) => set("approved", v)} />
                {approved > 0 && implied.data && <ImpliedResult im={implied.data} s={r.scenarios} />}
              </div>
            </Card>
          )}
          {r && (
            <Card className="p-6">
              <h3 className="text-[17px] font-semibold">Things to know</h3>
              <ul className="mt-3 space-y-2">
                {[...r.warnings, "A pre-approval also depends on 2 years of steady income, your credit history and cash reserves."].map((w: string) => (
                  <li key={w} className="flex gap-2 text-sm text-ink-3"><span className="mt-1.5 size-2 shrink-0 rounded-full bg-warn" />{w}</li>
                ))}
              </ul>
            </Card>
          )}
        </aside>
      </div>

      <div className="mt-8 space-y-5">
        <LenderTips />
        <Lenders program={form.program} initialState={params.get("state") || undefined} initialCounty={params.get("county") || undefined} />
        <Offers offers={offers} setOffers={setOffers} horizon={horizon} setHorizon={setHorizon} gemini={!!rules.assistant} defaultLoan={r?.scenarios?.typical?.total_loan || undefined} />
        <Assistant inputs={input} offers={apiOffers} horizonYears={horizonYears(horizon)} available={!!rules.assistant} thread={thread} />
        <Outbox thread={thread} onApply={applyEmailTerms} />
        <HowItWorks rules={rules} />
      </div>
    </Page>
  );
}

/* ---------------------------------------------------------------- form */

const inputCls = "h-11 w-full rounded-xl border border-sand-300 bg-white outline-none focus:border-brand-500 focus:ring-4 focus:ring-brand-100 tabular-nums";

function Field({ label, value, onChange, prefix, suffix, step, placeholder }:
  { label: string; value: string; onChange: (v: string) => void; prefix?: string; suffix?: string; step?: string; placeholder?: string }) {
  return (
    <label className="block text-sm font-semibold text-ink-2">{label}
      <span className="relative mt-1 block">
        {prefix && <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-3">{prefix}</span>}
        <input type="number" inputMode="decimal" step={step || "any"} value={value} placeholder={placeholder}
          onChange={(e) => onChange(e.target.value)} className={cn(inputCls, prefix ? "pl-7" : "pl-3", suffix ? "pr-8" : "pr-3")} />
        {suffix && <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-ink-3">{suffix}</span>}
      </span>
    </label>
  );
}
const Money = (p: { label: string; value: string; onChange: (v: string) => void; placeholder?: string }) => <Field {...p} prefix="$" step="1000" />;
const Pct = (p: { label: string; value: string; onChange: (v: string) => void; step?: string }) => <Field {...p} suffix="%" step={p.step || "0.01"} />;

function Fieldset({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <fieldset className="border-t border-sand-200 px-6 py-5 first:border-0">
      <legend className="sr-only">{title}</legend>
      <h3 className="mb-3 text-[15px] font-bold text-ink">{title}</h3>
      <div className="grid gap-3 sm:grid-cols-2">{children}</div>
      {hint && <p className="mt-3 text-sm text-ink-3">{hint}</p>}
    </fieldset>
  );
}

function FormCard({ form, set, rules, isSample, reset }:
  { form: Form; set: <K extends keyof Form>(k: K, v: Form[K]) => void; rules: any; isSample: boolean; reset: () => void }) {
  const check = (k: "first_time_buyer" | "va_first_use" | "va_exempt", label: string) => (
    <label className="flex items-center gap-2 text-sm text-ink-2 sm:col-span-2">
      <input type="checkbox" className="size-4 accent-brand-600" checked={form[k]} onChange={(e) => set(k, e.target.checked)} />{label}
    </label>
  );
  return (
    <Card className="self-start">
      <div className="flex items-center justify-between gap-3 px-6 pt-5">
        <div className="flex items-center gap-2 text-[17px] font-semibold"><Wallet className="size-5 text-brand-700" />Your details</div>
        {isSample
          ? <span className="rounded-full bg-amber-50 px-2.5 py-1 text-xs font-semibold text-warn-ink">Sample numbers. Replace them with yours.</span>
          : <Button variant="ghost" size="sm" onClick={reset}><RotateCcw className="size-4" />Reset</Button>}
      </div>
      <Fieldset title="Loan" hint={`Use the rate a lender quoted you. The national average this week is ${rules.market.rate_30yr}% for 30 years and ${rules.market.rate_15yr}% for 15 (${rules.market.rate_source}).`}>
        <div className="sm:col-span-2">
          <ToggleGroup type="single" value={form.program} aria-label="Loan program"
            onValueChange={(v: string) => v && set("program", v as Program)}>
            {PROGRAMS.map((p) => <ToggleItem key={p.key} value={p.key}>{p.label}</ToggleItem>)}
          </ToggleGroup>
        </div>
        <Pct label="Interest rate" value={form.rate} onChange={(v) => set("rate", v)} step="0.001" />
        <label className="block text-sm font-semibold text-ink-2">Loan term
          <select className={cn(inputCls, "mt-1 px-3")} value={form.term_years}
            onChange={(e) => { const t = e.target.value as "30" | "15"; set("term_years", t); set("rate", String(t === "15" ? rules.market.rate_15yr : rules.market.rate_30yr)); }}>
            <option value="30">30-year fixed</option><option value="15">15-year fixed</option>
          </select>
        </label>
        <Field label="Credit score" value={form.credit_score} onChange={(v) => set("credit_score", v)} step="1" />
        <Money label="Down payment" value={form.down_payment} onChange={(v) => set("down_payment", v)} />
        {check("first_time_buyer", "First-time home buyer (allows 3% down on conventional)")}
      </Fieldset>
      <Fieldset title="Income (before taxes)" hint="Bonus and self-employed figures are 2-year yearly averages. Non-taxable income (Social Security, disability, VA benefits) is grossed up automatically.">
        <Money label="Your annual salary" value={form.inc1} onChange={(v) => set("inc1", v)} />
        <Money label="Co-borrower salary" value={form.inc2} onChange={(v) => set("inc2", v)} />
        <Money label="Bonus, overtime, commission / yr" value={form.variable_income_annual} onChange={(v) => set("variable_income_annual", v)} />
        <Money label="Self-employed net income / yr" value={form.self_employed_income_annual} onChange={(v) => set("self_employed_income_annual", v)} />
        <Money label="Other taxable income / mo" value={form.other_taxable_monthly} onChange={(v) => set("other_taxable_monthly", v)} />
        <Money label="Non-taxable income / mo" value={form.nontaxable_monthly} onChange={(v) => set("nontaxable_monthly", v)} />
      </Fieldset>
      <Fieldset title="Monthly debts on your credit report" hint="Leave out rent, utilities and phone bills; lenders don't count them. If your student loan shows a $0 payment, enter the balance and the program's rule is applied.">
        <Money label="Car payments" value={form.auto_monthly} onChange={(v) => set("auto_monthly", v)} />
        <Money label="Credit card minimums" value={form.credit_card_min_monthly} onChange={(v) => set("credit_card_min_monthly", v)} />
        <Money label="Student loan payment" value={form.student_loan_monthly} onChange={(v) => set("student_loan_monthly", v)} />
        <Money label="Student loan balance" value={form.student_loan_balance} onChange={(v) => set("student_loan_balance", v)} />
        <Money label="Child support / alimony" value={form.child_support_monthly} onChange={(v) => set("child_support_monthly", v)} />
        <Money label="Other loans" value={form.other_monthly} onChange={(v) => set("other_monthly", v)} />
      </Fieldset>
      <Fieldset title="Home costs" hint={`Rates are a % of the home price per year. Leave the county loan limit blank for the ${rules.limits.year} baseline (${money(rules.limits.conforming_baseline)}); high-cost counties go up to ${money(rules.limits.conforming_high_cost_ceiling)}.`}>
        <Pct label="Property tax rate" value={form.property_tax_rate} onChange={(v) => set("property_tax_rate", v)} />
        <Pct label="Home insurance rate" value={form.insurance_rate} onChange={(v) => set("insurance_rate", v)} />
        <Money label="HOA dues / mo" value={form.hoa_monthly} onChange={(v) => set("hoa_monthly", v)} />
        <Money label="County loan limit" value={form.county_loan_limit} onChange={(v) => set("county_loan_limit", v)} placeholder="Default" />
      </Fieldset>
      {form.program === "va" && (
        <Fieldset title="VA details">
          <label className="block text-sm font-semibold text-ink-2">Region
            <select className={cn(inputCls, "mt-1 px-3")} value={form.va_region} onChange={(e) => set("va_region", e.target.value as Form["va_region"])}>
              <option value="northeast">Northeast</option><option value="midwest">Midwest</option><option value="south">South</option><option value="west">West</option>
            </select>
          </label>
          <Field label="Household size" value={form.family_size} onChange={(v) => set("family_size", v)} step="1" />
          <Pct label="Taxes on income" value={form.effective_tax_rate} onChange={(v) => set("effective_tax_rate", v)} step="0.5" />
          <Field label="Home size (sq ft)" value={form.sqft} onChange={(v) => set("sqft", v)} step="100" />
          {check("va_first_use", "First time using a VA loan")}
          {check("va_exempt", "Exempt from the funding fee (service-connected disability)")}
        </Fieldset>
      )}
    </Card>
  );
}

/* ---------------------------------------------------------------- results */

function Results({ r, progLabel, stale }: { r: any; progLabel: string; stale: boolean }) {
  const S = r.scenarios, t = S.typical;
  const lo = S.conservative.max_price * 0.75, hi = Math.max(S.stretch.max_price * 1.05, lo + 1);
  const pos = (v: number) => Math.min(97, Math.max(3, ((v - lo) / (hi - lo)) * 100));
  const parts = PAYMENT_PARTS.filter((p) => t.payment[p.key] > 0.5);
  const tot = Math.max(t.payment.total, 1);
  return (
    <>
      <Card className={cn("p-6 transition-opacity", stale && "opacity-70")}>
        <p className="text-[15px] text-ink-3">Typical {progLabel} approval</p>
        <motion.div key={t.max_price} initial={{ opacity: 0.4 }} animate={{ opacity: 1 }}
          className="mt-1 text-5xl font-bold tracking-tight text-brand-700 tabular-nums sm:text-6xl">{money(t.max_price)}</motion.div>
        <p className="mt-2 text-[15px] text-ink-3">
          {t.max_price > 0
            ? `Loan ${money(t.total_loan)} · ${money(t.payment.total)}/mo · ${pctf(t.back_dti)} debt-to-income · about ${money(t.cash_to_close_estimate)} cash to close`
            : "No approval at these numbers."}
        </p>
        <div className="relative mt-6 h-11" aria-hidden>
          <div className="absolute inset-x-0 top-4 h-3 rounded-full bg-gradient-to-r from-brand-100 via-brand-500 to-warn" />
          {SCEN.map((s) => (
            <div key={s.key} className="absolute top-1 -translate-x-1/2 transition-[left] duration-300" style={{ left: `${pos(S[s.key].max_price)}%` }}>
              <i className={cn("block h-9 rounded", s.key === "typical" ? "w-[7px] bg-brand-700 ring-4 ring-white" : "w-1 bg-ink")} />
            </div>
          ))}
        </div>
        <div className="mt-2 grid grid-cols-3 gap-2 text-[13px] text-ink-3">
          {SCEN.map((s, i) => (
            <div key={s.key} className={cn(i === 1 && "text-center", i === 2 && "text-right")}>
              <b className={cn("block text-[17px] tabular-nums", s.key === "typical" ? "text-brand-700" : "text-ink")}>{money(S[s.key].max_price)}</b>
              {s.label} · {limitPct(S[s.key].back_limit)} DTI
            </div>
          ))}
        </div>
        <p className="mt-4 rounded-xl bg-sand-100 px-4 py-3 text-[15px] text-ink-2">{bindingText(t, progLabel)}</p>
      </Card>

      {t.max_price > 0 && (
        <Card className="p-6">
          <h3 className="text-[17px] font-semibold">Monthly payment at the typical approval</h3>
          <div className="my-3 flex h-5 overflow-hidden rounded-lg">
            {parts.map((p) => <div key={p.key} className="transition-[flex] duration-300" style={{ flex: t.payment[p.key] / tot, background: p.color }} />)}
          </div>
          <div className="grid grid-cols-[auto_1fr_auto] items-center gap-x-3 gap-y-1.5 text-[15px]">
            {parts.map((p) => (
              <div key={p.key} className="contents">
                <i className="size-3 rounded-sm" style={{ background: p.color }} />
                <span>{p.label}{p.key === "mortgage_insurance" && t.mi_rate ? ` (${pctf(t.mi_rate, 2)}/yr)` : ""}</span>
                <span className="tabular-nums">{money(t.payment[p.key])}</span>
              </div>
            ))}
            <span /><span className="border-t border-sand-200 pt-2 font-semibold">Total</span>
            <span className="border-t border-sand-200 pt-2 font-semibold tabular-nums">{money(t.payment.total)}</span>
          </div>
          {t.upfront_fee > 0 && <p className="mt-2 text-sm text-ink-3">An upfront fee of {money(t.upfront_fee)} is added to the loan.</p>}
          <Meter label="Housing payment / income" val={t.front_dti} cap={t.front_limit} />
          <Meter label="All debts / income" val={t.back_dti} cap={t.back_limit} />
          {t.residual_required != null && <p className="mt-2 text-sm text-ink-3">VA residual income: {money(t.residual_income)} left each month (needs {money(t.residual_required)}).</p>}
        </Card>
      )}

      <Card className="p-6">
        <h3 className="text-[17px] font-semibold">All three outcomes</h3>
        <div className="mt-2 overflow-x-auto">
          <table className="w-full text-[15px]">
            <thead><tr className="text-right"><th /><th className="py-2 font-semibold">Conservative</th><th className="font-semibold">Typical</th><th className="font-semibold">Maximum</th></tr></thead>
            <tbody>
              {([
                ["Home price", (s: any) => money(s.max_price)], ["Loan amount", (s: any) => money(s.total_loan)],
                ["Monthly payment", (s: any) => money(s.payment.total)], ["Debt-to-income", (s: any) => pctf(s.back_dti)],
                ["DTI limit", (s: any) => (s.front_limit ? `${pctf(s.front_limit)} / ` : "") + pctf(s.back_limit)],
                ["Cash to close", (s: any) => money(s.cash_to_close_estimate)],
              ] as [string, (s: any) => string][]).map(([l, f]) => (
                <tr key={l} className="border-t border-sand-100">
                  <td className="py-2 text-ink-3">{l}</td>
                  {SCEN.map((s) => <td key={s.key} className="text-right tabular-nums">{f(S[s.key])}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  );
}

function Meter({ label, val, cap }: { label: string; val: number | null; cap: number | null }) {
  if (val == null) return null;
  const scale = Math.max(0.6, (cap || 0) + 0.05);
  return (
    <div className="mt-4">
      <div className="flex justify-between text-[15px]"><span>{label}</span><span className="tabular-nums">{pctf(val)}{cap ? ` of ${limitPct(cap)} max` : ""}</span></div>
      <div className="relative mt-1.5 h-2.5 rounded-full bg-sand-100">
        <div className="absolute inset-y-0 left-0 rounded-full bg-brand-600 transition-[width] duration-300" style={{ width: `${Math.min(100, (val / scale) * 100)}%` }} />
        {cap != null && <div className="absolute -top-1 h-4.5 w-0.5 bg-ink" style={{ left: `${(cap / scale) * 100}%` }} />}
      </div>
    </div>
  );
}

function TargetResult({ t }: { t: any }) {
  const ok = SCEN.filter((s) => t.scenarios[s.key].qualifies);
  const names = ok.map((s) => s.label.toLowerCase());
  return (
    <div className="mt-3 text-[15px]">
      <p>Payment <b className="tabular-nums">{money(t.payment.total)}/mo</b>, debt-to-income <b className="tabular-nums">{pctf(t.back_dti)}</b>.</p>
      <p className={cn("mt-1 flex items-center gap-1.5 font-semibold", ok.length ? "text-brand-700" : "text-critical")}>
        {ok.length > 0 && <CheckCircle2 className="size-4" />}
        {ok.length === 3 ? "Qualifies under all three outcomes."
          : ok.length ? `Qualifies under the ${names.join(" and ")} outcome${ok.length > 1 ? "s" : ""} only.` : "Does not qualify at these numbers."}
      </p>
    </div>
  );
}

function ImpliedResult({ im, s }: { im: any; s: any }) {
  if (im.back_dti == null) return <p className="mt-3 text-sm text-ink-3">Enter your income to compare.</p>;
  const b = im.back_dti;
  const where = b <= s.conservative.back_limit + 0.005 ? "conservatively, at or under manual-underwriting limits"
    : b <= s.typical.back_limit + 0.005 ? "in the typical range"
    : b <= s.stretch.back_limit + 0.005 ? "near the program maximum"
    : "above the program maximum, so check the inputs against your letter (rate, taxes, debts)";
  return <p className="mt-3 text-[15px]">Your lender used about <b className="tabular-nums">{pctf(b)}</b> debt-to-income ({money(im.payment.total)}/mo payment). That's {where}.</p>;
}

function HowItWorks({ rules }: { rules: any }) {
  const L = rules.limits;
  return (
    <Card className="p-6">
      <h3 className="text-[17px] font-semibold">How the estimate is built</h3>
      <div className="mt-3 grid gap-5 text-sm text-ink-3 md:grid-cols-3">
        <div><b className="text-ink-2">The rules.</b> Debt-to-income caps: Fannie Mae 36% manual, 45% typical, 50% DU maximum; FHA 31/43 manual up to 46.9/56.9 with an automated approval; USDA 29/41; VA 41% with residual income. {L.year} loan limits: {money(L.conforming_baseline)} conforming, {money(L.fha_floor)} FHA floor, up to {money(L.conforming_high_cost_ceiling)} in high-cost counties.</div>
        <div><b className="text-ink-2">The costs.</b> FHA: 1.75% upfront, 0.50 to 0.75% a year. VA funding fee 1.25 to 3.3%. USDA 1% upfront, 0.35% a year. Conventional PMI is estimated by credit score and down payment; insurer quotes vary. Default rate: {rules.market.rate_source}.</div>
        <div><b className="text-ink-2">Why it can still differ.</b> Your lender pulls your actual credit report and verifies income from W-2s, pay stubs and tax returns. Automated systems (DU, LPA) also weigh reserves and credit history. This is an estimate, not a loan offer or financial advice. Rules as of {rules.as_of}.</div>
      </div>
    </Card>
  );
}
