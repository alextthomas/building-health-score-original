import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { motion } from "framer-motion";
import { ArrowRight, Loader2, MapPin, Search as SearchIcon, ShieldCheck, Sparkles } from "lucide-react";
import { api, postJSON } from "@/lib/api";
import { Page, ScoreRing, rise, stagger } from "@/components/common";
import { Button, Skeleton } from "@/components/ui";
import { splitAddress } from "@/lib/utils";
import { verdict } from "./model";

const DEMOS = [
  { label: "Miami Beach, FL", hint: "Coastal flood zone", address: "1700 Convention Center Dr, Miami Beach, FL 33139" },
  { label: "Paradise, CA", hint: "Wildfire country", address: "5555 Skyway, Paradise, CA 95969" },
  { label: "Denver, CO", hint: "Hail alley", address: "1437 Bannock St, Denver, CO 80202" },
  { label: "Galveston, TX", hint: "Hurricane coast", address: "823 Rosenberg Ave, Galveston, TX 77550" },
];

export function PropertySearch() {
  const nav = useNavigate();
  const [params] = useSearchParams();
  const [address, setAddress] = useState(params.get("address")?.slice(0, 200) ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const recent = useQuery({ queryKey: ["property-recent"], queryFn: () => api<any[]>("/api/property") });

  const go = async (addr: string) => {
    setBusy(true); setErr("");
    try {
      const r = await postJSON<{ id: string; cached: boolean }>("/api/property/lookup", { address: addr });
      nav(r.cached ? `/property/${r.id}` : `/property/research/${r.id}`);
    } catch (e: any) { setErr(e.message); setBusy(false); }
  };

  const auto = useRef(false);
  useEffect(() => {   // host page passed ?address=...: start the research right away (once)
    const a = params.get("address")?.trim();
    if (a && !auto.current) { auto.current = true; go(a.slice(0, 200)); }
  }, []);  // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Page>
      <motion.section variants={stagger} initial="hidden" animate="show"
        className="relative overflow-hidden rounded-[2rem] bg-gradient-to-br from-brand-700 via-brand-600 to-brand-500 px-6 py-12 text-white shadow-lift sm:px-12 sm:py-16">
        <div className="pointer-events-none absolute -right-20 -top-24 size-80 rounded-full bg-white/10 blur-2xl" />
        <div className="pointer-events-none absolute -bottom-32 left-1/3 size-96 rounded-full bg-amber-200/20 blur-3xl" />
        <motion.span variants={rise} className="inline-flex items-center gap-2 rounded-full bg-white/15 px-3 py-1.5 text-sm font-semibold backdrop-blur">
          <Sparkles className="size-4" aria-hidden /> Property Intelligence
        </motion.span>
        <motion.h1 variants={rise} className="mt-4 max-w-2xl text-3xl font-bold leading-tight tracking-tight sm:text-5xl">
          What should you know before buying this home?
        </motion.h1>
        <motion.p variants={rise} className="mt-3 max-w-xl text-lg text-white/85">
          Enter any US address. We check flood maps, natural hazards, crime, schools, errands and noise, and explain it in plain English.
        </motion.p>
        <motion.form variants={rise} onSubmit={(e) => { e.preventDefault(); if (address.trim()) go(address); }}
          className="mt-8 flex max-w-2xl flex-col gap-3 rounded-2xl bg-white p-2 shadow-lift sm:flex-row">
          <label htmlFor="addr" className="sr-only">Street address</label>
          <div className="relative flex-1">
            <MapPin className="absolute left-4 top-1/2 size-5 -translate-y-1/2 text-brand-600" aria-hidden />
            <input id="addr" autoFocus value={address} onChange={(e) => setAddress(e.target.value)} maxLength={200}
              placeholder="123 Main St, City, ST 12345" autoComplete="street-address"
              className="h-14 w-full rounded-xl bg-transparent pl-12 pr-4 text-lg text-ink outline-none placeholder:text-ink-3" />
          </div>
          <Button size="lg" type="submit" disabled={busy || !address.trim()}>
            {busy ? <Loader2 className="size-5 animate-spin" /> : <SearchIcon className="size-5" />}{busy ? "Finding address…" : "Research"}
          </Button>
        </motion.form>
        {err && <p className="mt-3 rounded-xl bg-white/15 px-4 py-2 text-sm font-medium" role="alert">{err}</p>}
        <motion.div variants={rise} className="mt-6 flex flex-wrap items-center gap-2">
          <span className="text-sm text-white/75">Try a demo (public landmarks):</span>
          {DEMOS.map((d) => (
            <button key={d.label} type="button" onClick={() => { setAddress(d.address); go(d.address); }}
              className="rounded-full bg-white/15 px-3.5 py-2 text-left text-sm font-semibold leading-tight backdrop-blur transition hover:bg-white/25 cursor-pointer">
              {d.label}<span className="block text-[11px] font-medium text-white/75">{d.hint}</span>
            </button>
          ))}
        </motion.div>
        <p className="mt-6 flex items-center gap-2 text-xs text-white/70"><ShieldCheck className="size-4" aria-hidden />
          Fair Housing friendly: we report property and place facts only, never who lives in a neighborhood.</p>
      </motion.section>

      <section className="mt-10">
        <h2 className="text-xl font-bold">Recent reports</h2>
        <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {recent.isLoading && [0, 1, 2].map((i) => <Skeleton key={i} className="h-28" />)}
          {(recent.data || []).map((r, i) => {
            const a = splitAddress(r.address);
            return (
              <motion.div key={r.id} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.05 }} whileHover={{ y: -3 }}>
                <Link to={`/property/${r.id}`} className="group flex items-center gap-4 rounded-2xl border border-sand-200 bg-white p-4 shadow-soft transition-shadow hover:shadow-lift">
                  <ScoreRing score={r.fit} size={72} stroke={8} label="fit" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-semibold">{a.street}</div>
                    <div className="truncate text-sm text-ink-3">{a.city}</div>
                    <div className="mt-1 text-sm text-ink-2">{verdict(r.fit)}</div>
                  </div>
                  <ArrowRight className="size-5 text-ink-3 transition-transform group-hover:translate-x-1" aria-hidden />
                </Link>
              </motion.div>
            );
          })}
          {recent.data?.length === 0 && <p className="text-ink-3">No reports yet. Try a demo address above.</p>}
        </div>
      </section>
    </Page>
  );
}
