import { useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { AnimatePresence, motion } from "framer-motion";
import {
  AlertTriangle, ArrowLeft, Building2, Calculator, CheckCircle2, ExternalLink, FileText, GraduationCap, Info, ListChecks, Map as MapIcon,
  MessageCircleQuestion, Printer, RefreshCw, Settings2, ShieldAlert, Sparkles, Droplets, Home as HomeIcon,
} from "lucide-react";
import { api } from "@/lib/api";
import { Page, ScoreRing, AnimatedNumber, rise, stagger } from "@/components/common";
import {
  Accordion, AccordionItem, Badge, Button, Card, CardHeader, Dialog, DialogContent, Skeleton, Slider, StatusBadge,
  Tabs, TabsContent, TabsList, TabsTrigger, Term, Tip, ToggleGroup, ToggleItem,
} from "@/components/ui";
import { cn, dist, money, scoreBand, splitAddress, titleCase } from "@/lib/utils";
import {
  CAT, CATS, FALLBACK_TIERS, PERSONAS, PRIORITY, RATING_BAND, RATING_LEVEL, SECTIONS, TIER, fitScore, tierOf, verdict,
  type Cat, type SectionKey, type Thresholds, type Weights,
} from "./model";
import { NeighborhoodMap, type Place } from "./NeighborhoodMap";
import { ErrandStrip, type ErrandRow } from "./ErrandStrip";

const ok = (r: any, k: string) => (r?.sources?.[k]?.status === "ok" ? r.sources[k].data : null);
const SRC_TAG = /\[(FEMA flood map|FEMA Risk Index|FBI crime data|NCES schools|OpenStreetMap|Census ACS)\]/g;
function Cited({ text }: { text: string }) {
  const parts = text.split(SRC_TAG);
  return <>{parts.map((p, i) => (i % 2 ? <Badge key={i} className="ml-1 bg-brand-50 align-middle text-[11px] text-brand-700">{p}</Badge> : <span key={i}>{p}</span>))}</>;
}

/** Home financing page prefilled with this property's state, county and the area's median home value. */
function financingLink(r: any): string {
  const p = new URLSearchParams({ from: r.id, address: r.address || "" });
  if (r.state) p.set("state", r.state);
  if (/^\d{11}$/.test(r.tract || "")) p.set("county", r.tract.slice(0, 5)); // tract GEOID starts with the county FIPS
  const median = ok(r, "housing")?.median_home_value;
  if (median > 0) p.set("price", String(Math.round(median)));
  return `/financing?${p}`;
}

export function PropertyReport() {
  const { id = "" } = useParams();
  const nav = useNavigate();
  const q = useQuery({ queryKey: ["property", id], queryFn: () => api(`/api/property/${id}`) });
  const meta = useQuery({ queryKey: ["property-meta"], queryFn: () => api("/api/property/meta"), staleTime: Infinity });
  const thresholds: Thresholds = { ...FALLBACK_TIERS, ...(meta.data?.tiers || {}), schools: meta.data?.school_tiers || FALLBACK_TIERS.schools };
  const [persona, setPersona] = useState("balanced");
  const [weights, setWeights] = useState<Weights>(PERSONAS[0].w);
  const [custom, setCustom] = useState(false);
  const [tab, setTab] = useState("overview");

  if (q.isLoading) return <Page><Skeleton className="h-64" /><div className="mt-5 grid gap-4 sm:grid-cols-5">{[...Array(5)].map((_, i) => <Skeleton key={i} className="h-28" />)}</div></Page>;
  if (q.error || !q.data) return <Page><Card className="p-8"><h2 className="text-xl font-semibold">We couldn't load this report.</h2><p className="mt-2 text-ink-3">{(q.error as any)?.message}</p><Button className="mt-4" onClick={() => nav("/property")}>New search</Button></Card></Page>;

  const r = q.data;
  const a = splitAddress(r.address);
  const fit = fitScore(r.sections, weights);
  const base = fitScore(r.sections, PERSONAS[0].w);

  return (
    <Page>
      <div className="no-print mb-4 flex items-center justify-between gap-3">
        <Button variant="ghost" size="sm" onClick={() => nav("/property")}><ArrowLeft className="size-4" />New search</Button>
        <div className="flex gap-2">
          <Button variant="secondary" size="sm" onClick={() => nav(financingLink(r))}><Calculator className="size-4" />What can I afford?</Button>
          <Button variant="secondary" size="sm" onClick={() => nav(`/property/research/${id}`)}><RefreshCw className="size-4" />Refresh data</Button>
          <Button variant="secondary" size="sm" onClick={() => window.print()}><Printer className="size-4" />Print</Button>
        </div>
      </div>

      {/* ---------- Answer first ---------- */}
      <Card className="overflow-hidden">
        <div className="grid gap-6 bg-gradient-to-br from-brand-50 via-white to-sand-50 p-6 sm:p-8 lg:grid-cols-[auto_1fr]">
          <div className="flex flex-col items-center gap-2">
            <ScoreRing score={fit} size={168} label="your fit" />
            <Tip content="Your personal score: each section is weighted by the priorities you choose below.">
              <button className="flex items-center gap-1 text-xs text-ink-3 cursor-help"><Info className="size-3.5" />How is this calculated?</button>
            </Tip>
          </div>
          <div className="min-w-0">
            <motion.div key={verdict(fit)} initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} className="text-sm font-bold uppercase tracking-wide text-brand-700">{verdict(fit)}</motion.div>
            <h1 className="mt-1 text-3xl font-bold tracking-tight sm:text-4xl">{a.street}</h1>
            <p className="text-lg text-ink-3">{a.city}</p>
            <ThingsToKnow r={r} />
            <div className="no-print mt-6">
              <div className="mb-2 text-sm font-semibold text-ink-2">Who's buying? Pick a profile to re-weight the score</div>
              <ToggleGroup type="single" value={custom ? "custom" : persona}
                onValueChange={(v: string) => {
                  if (!v) return;
                  if (v === "custom") { setCustom(true); return; }
                  const p = PERSONAS.find((x) => x.key === v)!;
                  setPersona(v); setWeights(p.w); setCustom(false);
                }}>
                {PERSONAS.map((p) => <ToggleItem key={p.key} value={p.key}>{p.label}</ToggleItem>)}
                <ToggleItem value="custom"><Settings2 className="size-4" aria-hidden />Custom</ToggleItem>
              </ToggleGroup>
              <p className="mt-2 text-sm text-ink-3" aria-live="polite">
                {custom ? "Custom priorities" : PERSONAS.find((p) => p.key === persona)?.blurb}
                {fit != null && base != null && fit !== base && <> · {fit > base ? "▲" : "▼"} {Math.abs(fit - base)} points vs. balanced</>}
              </p>
            </div>
          </div>
        </div>
        {/* section tiles */}
        <motion.div variants={stagger} initial="hidden" animate="show" className="grid grid-cols-2 gap-px border-t border-sand-200 bg-sand-200 sm:grid-cols-5">
          {SECTIONS.map((s) => {
            const sec = r.sections[s.key];
            const band = scoreBand(sec?.score);
            const tabFor: Record<SectionKey, string> = { hazards: "risks", safety: "risks", schools: "schools", convenience: "neighborhood", quiet: "neighborhood" };
            return (
              <motion.button key={s.key} variants={rise} onClick={() => setTab(tabFor[s.key])}
                className="group bg-white p-4 text-left transition-colors hover:bg-sand-50 cursor-pointer">
                <div className="flex items-center gap-2 text-sm font-semibold text-ink-2"><s.icon className="size-4 text-brand-600" aria-hidden />{s.short}</div>
                <div className="mt-2 flex items-end gap-2">
                  <span className="text-3xl font-bold">{sec?.score ?? "—"}</span>
                  <span className="mb-1 text-xs text-ink-3">weight: {PRIORITY[weights[s.key]].toLowerCase()}</span>
                </div>
                {sec?.score != null ? <StatusBadge band={band} className="mt-2">{({ good: "Strong", warn: "Fair", serious: "Weak", critical: "Concern" } as const)[band]}</StatusBadge>
                  : <Badge className="mt-2">No data</Badge>}
              </motion.button>
            );
          })}
        </motion.div>
      </Card>

      <PriorityDialog open={custom} onClose={() => setCustom(false)} weights={weights} setWeights={setWeights} sections={r.sections} />

      {/* ---------- Details on demand ---------- */}
      <Tabs value={tab} onValueChange={setTab} className="mt-8">
        <TabsList className="no-print sticky top-[72px] z-[1200] shadow-soft">
          <TabsTrigger value="overview"><Sparkles className="size-4" />Overview</TabsTrigger>
          <TabsTrigger value="risks"><ShieldAlert className="size-4" />Risks</TabsTrigger>
          <TabsTrigger value="neighborhood"><MapIcon className="size-4" />Neighborhood</TabsTrigger>
          <TabsTrigger value="schools"><GraduationCap className="size-4" />Schools</TabsTrigger>
          <TabsTrigger value="sources"><FileText className="size-4" />Sources</TabsTrigger>
        </TabsList>
        <AnimatePresence mode="wait">
          <motion.div key={tab} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.2 }} className="mt-5">
            <TabsContent value="overview" forceMount hidden={tab !== "overview"}><Overview r={r} /></TabsContent>
            <TabsContent value="risks" forceMount hidden={tab !== "risks"}><Risks r={r} /></TabsContent>
            <TabsContent value="neighborhood" forceMount hidden={tab !== "neighborhood"}>{tab === "neighborhood" && <Neighborhood r={r} thresholds={thresholds} />}</TabsContent>
            <TabsContent value="schools" forceMount hidden={tab !== "schools"}><Schools r={r} thresholds={thresholds} /></TabsContent>
            <TabsContent value="sources" forceMount hidden={tab !== "sources"}><Sources r={r} /></TabsContent>
          </motion.div>
        </AnimatePresence>
      </Tabs>
    </Page>
  );
}

/* ---------- 3 things to know ---------- */
function ThingsToKnow({ r }: { r: any }) {
  const items: { good: boolean; text: string }[] = [];
  const sev = { high: 0, medium: 1, low: 2 } as Record<string, number>;
  [...r.implications].sort((x: any, y: any) => sev[x.severity] - sev[y.severity]).slice(0, 2).forEach((i: any) => items.push({ good: false, text: i.title }));
  const flood = ok(r, "flood");
  if (flood && !flood.sfha && flood.zone) items.push({ good: true, text: "Low flood risk (FEMA zone " + flood.zone + ")" });
  const am = ok(r, "amenities");
  if (am?.grocery?.nearest_km != null) {
    const g = am.grocery.nearest_km;
    items.push({ good: g <= 5, text: `Grocery ${dist(g)} away (${g <= 1 ? "walkable" : g <= 5 ? "short drive" : "longer drive"})` });
  }
  for (const s of SECTIONS) if ((r.sections[s.key]?.score ?? 0) >= 90 && items.length < 5) items.push({ good: true, text: `Strong ${s.label.toLowerCase()}` });
  return (
    <motion.ul variants={stagger} initial="hidden" animate="show" className="mt-4 flex flex-wrap gap-2" aria-label="Things to know">
      {items.slice(0, 5).map((i, k) => (
        <motion.li key={k} variants={rise} className={cn("inline-flex items-center gap-2 rounded-full px-3.5 py-2 text-sm font-semibold",
          i.good ? "bg-white text-good-ink shadow-soft" : "bg-amber-50 text-warn-ink ring-1 ring-amber-200")}>
          {i.good ? <CheckCircle2 className="size-4 text-good" aria-hidden /> : <AlertTriangle className="size-4 text-serious" aria-hidden />}{i.text}
        </motion.li>
      ))}
    </motion.ul>
  );
}

/* ---------- Custom priorities ---------- */
function PriorityDialog({ open, onClose, weights, setWeights, sections }: any) {
  const fit = fitScore(sections, weights);
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent side="right" title="What matters to you?" description="Drag each slider. Your fit score updates instantly.">
        <div className="mb-6 flex items-center gap-4 rounded-2xl bg-brand-50 p-4">
          <ScoreRing score={fit} size={88} stroke={9} label="fit" />
          <p className="text-[15px] text-ink-2">{verdict(fit)}</p>
        </div>
        <div className="space-y-6">
          {SECTIONS.map((s) => (
            <div key={s.key}>
              <div className="mb-2 flex items-center justify-between">
                <span className="flex items-center gap-2 font-semibold"><s.icon className="size-4 text-brand-600" aria-hidden />{s.label}</span>
                <Badge className={weights[s.key] === 0 ? "" : "bg-brand-50 text-brand-700"}>{PRIORITY[weights[s.key]]}</Badge>
              </div>
              <Slider min={0} max={4} step={1} value={[weights[s.key]]} aria-label={`${s.label} priority`}
                onValueChange={([v]) => setWeights({ ...weights, [s.key]: v })} />
              <p className="mt-1 text-xs text-ink-3">This section scores {sections[s.key]?.score ?? "n/a"} for this address.</p>
            </div>
          ))}
        </div>
        <Button className="mt-8 w-full" onClick={onClose}>Done</Button>
      </DialogContent>
    </Dialog>
  );
}

/* ---------- Overview ---------- */
function Overview({ r }: { r: any }) {
  const brief = r.brief || {};
  const sev = { high: 0, medium: 1, low: 2 } as Record<string, number>;
  const imps = [...r.implications].sort((x: any, y: any) => sev[x.severity] - sev[y.severity]);
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Card>
        <CardHeader icon={<Sparkles className="size-5" />} title="What to know before you buy" subtitle="Written by local AI from the public data below; Fair Housing guardrails applied" />
        <div className="px-6 pb-6">
          {(brief.what_to_know || []).length ? (
            <ul className="space-y-3">{brief.what_to_know.map((b: string, i: number) => (
              <li key={i} className="flex gap-3 text-[15px] leading-relaxed text-ink-2"><span className="mt-2 size-2 shrink-0 rounded-full bg-brand-500" /><span><Cited text={b} /></span></li>
            ))}</ul>
          ) : <p className="text-ink-3">The AI brief isn't available (local AI offline). All facts are still in the other tabs.</p>}
        </div>
      </Card>
      <div className="grid gap-5">
        <Card>
          <CardHeader icon={<ListChecks className="size-5" />} title="Before you make an offer" subtitle="Insurance, inspection and disclosure items" />
          <div className="px-6 pb-2">
            {imps.length ? (
              <Accordion type="multiple" defaultValue={imps.filter((i: any) => i.severity === "high").map((i: any) => i.title)}>
                {imps.map((i: any) => (
                  <AccordionItem key={i.title} value={i.title} trigger={
                    <div className="flex flex-wrap items-center gap-2">
                      <StatusBadge band={i.severity === "high" ? "critical" : i.severity === "medium" ? "serious" : "warn"}>{i.severity === "high" ? "Important" : i.severity === "medium" ? "Check" : "Note"}</StatusBadge>
                      <span className="font-semibold">{i.title}</span>
                    </div>}>
                    {i.detail} <Badge className="ml-1">{i.source}</Badge>
                  </AccordionItem>
                ))}
              </Accordion>
            ) : <p className="pb-4 text-ink-3">No major insurance or inspection items found in public data.</p>}
          </div>
        </Card>
        {(brief.questions || []).length > 0 && (
          <Card>
            <CardHeader icon={<MessageCircleQuestion className="size-5" />} title="Questions to ask" subtitle="For the seller, your agent, the inspector or your insurer" />
            <ol className="space-y-2 px-6 pb-6">{brief.questions.map((qq: string, i: number) => (
              <li key={i} className="flex gap-3 text-[15px] text-ink-2"><span className="grid size-6 shrink-0 place-items-center rounded-full bg-brand-50 text-xs font-bold text-brand-700">{i + 1}</span><Cited text={qq} /></li>
            ))}</ol>
          </Card>
        )}
      </div>
    </div>
  );
}

/* ---------- Risks ---------- */
function Risks({ r }: { r: any }) {
  const flood = ok(r, "flood"), nri = ok(r, "nri"), crime = ok(r, "crime");
  const [all, setAll] = useState(false);
  const hazards = nri ? Object.entries(nri.hazards as Record<string, string>).filter(([, v]) => v in RATING_LEVEL)
    .sort((x, y) => RATING_LEVEL[y[1]] - RATING_LEVEL[x[1]]) : [];
  const shown = all ? hazards : hazards.filter(([, v]) => RATING_LEVEL[v] >= 2);
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Card>
        <CardHeader icon={<Droplets className="size-5" />} title="Flood" subtitle="FEMA National Flood Hazard Layer" />
        <div className="px-6 pb-6">
          {flood ? (
            <div className={cn("rounded-2xl p-5", flood.sfha ? "bg-red-50" : "bg-emerald-50")}>
              <StatusBadge band={flood.sfha ? "critical" : "good"}>{flood.sfha ? "High-risk flood zone" : "Lower flood risk"}</StatusBadge>
              <div className="mt-3 text-2xl font-bold">Zone {flood.zone || "not mapped"}</div>
              <p className="mt-2 text-[15px] leading-relaxed text-ink-2">
                {flood.sfha ? <>This is a <Term k="SFHA">Special Flood Hazard Area</Term>. If you use a federally backed mortgage, <b>flood insurance is required</b>. Get quotes before you offer.
                  {flood.bfe > 0 && <> The <Term k="BFE">base flood elevation</Term> here is {flood.bfe} ft; ask for an elevation certificate.</>}</>
                  : <>FEMA rates this location as {String(flood.subtype || "outside the high-risk zone").toLowerCase()}. Flood insurance is optional but still worth pricing.</>}
              </p>
            </div>
          ) : <p className="text-ink-3">{r.sources.flood?.note || "Unavailable"}</p>}
        </div>
      </Card>
      <Card>
        <CardHeader icon={<ShieldAlert className="size-5" />} title="Natural hazards" subtitle={<>From the <Term k="NRI">FEMA Risk Index</Term> for this census tract</>}
          right={hazards.length > shown.length || all ? <Button variant="ghost" size="sm" onClick={() => setAll(!all)}>{all ? "Show fewer" : `All ${hazards.length}`}</Button> : null} />
        <div className="space-y-3 px-6 pb-6">
          {nri && <p className="text-sm text-ink-3">Overall rating: <b className="text-ink">{nri.overall_rating}</b></p>}
          {shown.map(([h, v]) => {
            const lvl = RATING_LEVEL[v];
            const band = RATING_BAND[lvl];
            return (
              <div key={h} className="grid grid-cols-[130px_1fr_auto] items-center gap-3">
                <span className="text-[15px] font-medium">{h}</span>
                <div className="h-3 overflow-hidden rounded-full bg-sand-100">
                  <motion.div initial={{ width: 0 }} animate={{ width: `${(lvl + 1) * 20}%` }} transition={{ duration: 0.6 }}
                    className="h-full rounded-full" style={{ background: `var(--color-${band === "warn" ? "warn" : band})` }} />
                </div>
                <StatusBadge band={band}>{v.replace("Relatively ", "")}</StatusBadge>
              </div>
            );
          })}
          {nri && shown.length === 0 && <p className="text-[15px] text-good-ink">No hazard is rated moderate or higher here.</p>}
          {!nri && <p className="text-ink-3">{r.sources.nri?.note || "Unavailable"}</p>}
        </div>
      </Card>
      <Card className="lg:col-span-2">
        <CardHeader icon={<ShieldAlert className="size-5" />} title="Reported crime" subtitle="FBI Crime Data Explorer · offenses per 100,000 residents · city/county level, not your block" />
        <div className="grid gap-6 px-6 pb-6 md:grid-cols-2">
          {crime ? (["violent_crime", "property_crime"] as const).map((k) => <CrimeBars key={k} title={k === "violent_crime" ? "Violent crime" : "Property crime"} d={crime[k]} crime={crime} />)
            : <p className="text-ink-3 md:col-span-2">{r.sources.crime?.note || "Crime data unavailable for this area."}</p>}
        </div>
      </Card>
    </div>
  );
}
function CrimeBars({ title, d, crime }: { title: string; d: any; crime: any }) {
  if (!d || d.local == null) return null;
  const rows = [{ l: crime.agency.replace(" Police Department", " PD"), v: d.local, me: true }, { l: crime.state_name || "State", v: d.state }, { l: "United States", v: d.us }].filter((x) => x.v != null);
  const max = Math.max(...rows.map((x) => x.v));
  const ratio = d.state ? d.local / d.state : null;
  return (
    <div>
      <div className="mb-3 flex items-baseline justify-between"><h4 className="font-semibold">{title}</h4>
        {ratio != null && <span className="text-sm text-ink-3">{ratio >= 1 ? `${ratio.toFixed(1)}× the state rate` : `${Math.round((1 - ratio) * 100)}% below the state rate`}</span>}</div>
      <div className="space-y-2.5">
        {rows.map((x) => (
          <div key={x.l} className="grid grid-cols-[120px_1fr_64px] items-center gap-3 text-sm">
            <span className={cn("truncate", x.me && "font-semibold")}>{x.l}</span>
            <div className="h-3 rounded-full bg-sand-100"><motion.div initial={{ width: 0 }} animate={{ width: `${(x.v / max) * 100}%` }} transition={{ duration: 0.6 }}
              className={cn("h-full rounded-full", x.me ? "bg-brand-600" : "bg-sand-300")} /></div>
            <span className="text-right font-semibold tabular-nums">{Math.round(x.v).toLocaleString()}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Shown instead of a blank or misleading section when a public data service couldn't be reached. */
function SourceDown({ r, src, what }: { r: any; src: string; what: string }) {
  const nav = useNavigate();
  const note: string | undefined = r.sources?.[src]?.note;
  // older saved reports hold a raw error such as "JSONDecodeError: ..."; show a plain sentence for those
  const msg = note && !/^[A-Za-z]+(Error|Timeout|Exception)\b/.test(note) ? note : "OpenStreetMap's free servers didn't answer. Try again in a few minutes.";
  return (
    <div role="status" className="mx-6 mb-6 rounded-2xl bg-amber-50 p-4 text-sm text-warn-ink">
      <p><b>{what} couldn't be loaded.</b> {msg}</p>
      <Button variant="secondary" size="sm" className="no-print mt-3" onClick={() => nav(`/property/research/${r.id}`)}><RefreshCw className="size-4" />Try again</Button>
    </div>
  );
}

/* ---------- Neighborhood ---------- */
function Neighborhood({ r, thresholds }: { r: any; thresholds: Thresholds }) {
  const am = ok(r, "amenities") || {}, env = ok(r, "environment") || {}, hs = ok(r, "housing"), sch = ok(r, "schools") || [];
  const [on, setOn] = useState<Set<Cat>>(new Set(["grocery", "pharmacy", "healthcare", "park", "schools", "dining"]));
  const [active, setActive] = useState<string | null>(null);
  const amOk = r.sources?.amenities?.status === "ok", envOk = r.sources?.environment?.status === "ok";

  const places = useMemo<Place[]>(() => {
    const out: Place[] = [];
    for (const c of CATS) {
      if (!on.has(c.key)) continue;
      const pts = c.key === "schools" ? sch : (am[c.key]?.points || []);
      pts.slice(0, c.key === "transit" ? 12 : 6).forEach((p: any, i: number) => out.push({
        id: `${c.key}-${i}`, cat: c.key, name: c.key === "schools" ? titleCase(p.name) : p.name, km: p.km, lat: p.lat, lon: p.lon, tier: tierOf(c.key, p.km, thresholds),
      }));
    }
    return out;
  }, [r, on]);

  const errands: ErrandRow[] = CATS.filter((c) => c.key !== "transit").map((c) => c.key === "schools"
    ? { cat: c.key, km: sch[0]?.km ?? null, name: sch[0] ? titleCase(sch[0].name) : null, count: sch.length, radius: 10 }
    : { cat: c.key, km: am[c.key]?.nearest_km ?? null, name: am[c.key]?.nearest ?? null, count: am[c.key]?.count ?? 0, radius: am[c.key]?.radius_km ?? 0 }).filter((e) => amOk || e.cat === "schools");
  const transit = am.transit?.nearest_km;
  const nearestList = CATS.filter((c) => on.has(c.key)).map((c) => places.find((p) => p.cat === c.key)).filter(Boolean) as Place[];

  return (
    <div className="grid gap-5">
      <Card className="overflow-hidden">
        <CardHeader icon={<MapIcon className="size-5" />} title="Around this home" subtitle="Tap a category to show or hide it. Rings show walking and short-drive distance." />
        <div className="no-print flex flex-wrap gap-2 px-6 pb-4" role="group" aria-label="Map layers">
          {CATS.map((c) => {
            const active_ = on.has(c.key);
            return (
              <button key={c.key} type="button" aria-pressed={active_}
                onClick={() => setOn((s) => { const n = new Set(s); n.has(c.key) ? n.delete(c.key) : n.add(c.key); return n; })}
                className={cn("inline-flex h-10 items-center gap-2 rounded-full border px-3.5 text-sm font-semibold transition-all cursor-pointer",
                  active_ ? "border-transparent text-white shadow-soft" : "border-sand-300 bg-white text-ink-2 hover:border-ink-3")}
                style={active_ ? { background: c.color } : undefined}>
                <c.icon className="size-4" style={active_ ? undefined : { color: c.color }} aria-hidden />{c.label}
              </button>
            );
          })}
        </div>
        {!amOk && <p className="px-6 pb-3 text-sm text-warn-ink" role="status">Nearby places couldn't be loaded right now. Details are below.</p>}
        <div className="grid lg:grid-cols-[1fr_320px]">
          <div className="px-4 pb-4 lg:pr-0"><NeighborhoodMap lat={r.lat} lon={r.lon} places={places} activeId={active} onSelect={setActive} /></div>
          <div className="max-h-[476px] overflow-y-auto px-4 pb-4">
            <div className="mb-2 px-2 text-xs font-semibold uppercase tracking-wide text-ink-3">Nearest of each</div>
            {nearestList.map((p) => {
              const c = CAT[p.cat];
              return (
                <button key={p.id} onMouseEnter={() => setActive(p.id)} onFocus={() => setActive(p.id)} onClick={() => setActive(p.id)}
                  className={cn("flex w-full items-center gap-3 rounded-xl px-2 py-2.5 text-left transition-colors cursor-pointer", active === p.id ? "bg-sand-100" : "hover:bg-sand-50")}>
                  <span className="grid size-9 shrink-0 place-items-center rounded-full text-white" style={{ background: c.color }}><c.icon className="size-4" aria-hidden /></span>
                  <span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold">{p.name}</span><span className="text-xs text-ink-3">{c.label}</span></span>
                  <span className="text-right">
                    <span className="block text-sm font-semibold tabular-nums">{dist(p.km)}</span>
                    {p.tier && <span className="text-xs font-semibold" style={{ color: TIER[p.tier].hex }}>{TIER[p.tier].label}</span>}
                  </span>
                </button>
              );
            })}
            {!nearestList.length && <p className="px-2 text-sm text-ink-3">Turn on a category above.</p>}
          </div>
        </div>
      </Card>

      <Card>
        <CardHeader icon={<ListChecks className="size-5" />} title="How far are your everyday errands?" subtitle={!amOk ? "Distances to shops, parks and transit need OpenStreetMap data" : transit != null ? `Nearest transit stop: ${dist(transit)}` : `Car-dependent: no transit stop within ${dist(1)}`} />
        {!amOk && <SourceDown r={r} src="amenities" what="Errand distances" />}
        <div className="px-6 pb-6"><ErrandStrip rows={errands} thresholds={thresholds} /></div>
      </Card>

      <div className="grid gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader icon={<Info className="size-5" />} title="Noise & environment" subtitle="Highways, rail, airports and industry nearby (OpenStreetMap)" />
          {!envOk && <SourceDown r={r} src="environment" what="Noise and environment data" />}
          <div className={cn("grid grid-cols-2 gap-3 px-6 pb-6 sm:grid-cols-3", !envOk && "hidden")}>
            {Object.entries(env as Record<string, any>).map(([k, v]) => (
              <div key={k} className={cn("rounded-2xl p-4", v.nearest_km != null ? "bg-amber-50" : "bg-sand-50")}>
                <div className="text-sm capitalize text-ink-3">{k}</div>
                <div className="mt-1 text-lg font-bold">{v.nearest_km != null ? dist(v.nearest_km) : "None nearby"}</div>
                <div className="text-xs text-ink-3">searched {dist(v.radius_km)}</div>
              </div>
            ))}
          </div>
        </Card>
        <Card>
          <CardHeader icon={<HomeIcon className="size-5" />} title="Housing in this area" subtitle={`US Census ${hs?.release || "ACS"} · ${hs?.geography || ""}`} />
          {hs ? (
            <div className="grid grid-cols-2 gap-3 px-6 pb-4">
              {[["Median home value", money(hs.median_home_value)], ["Median rent", hs.median_gross_rent ? `${money(hs.median_gross_rent)}/mo` : "—"],
                ["Owner-occupied", hs.owner_occupied_pct != null ? `${hs.owner_occupied_pct}%` : "—"], ["Typical year built", hs.median_year_built ? String(Math.round(hs.median_year_built)) : "—"]]
                .map(([l, v]) => <div key={l} className="rounded-2xl bg-sand-50 p-4"><div className="text-sm text-ink-3">{l}</div><div className="mt-1 text-xl font-bold">{v}</div></div>)}
            </div>
          ) : <p className="px-6 pb-4 text-ink-3">Unavailable</p>}
          <p className="px-6 pb-4 text-xs text-ink-3">Housing facts only. Information about residents is intentionally excluded (Fair Housing).</p>
          <Link to={financingLink(r)} className="no-print mx-6 mb-3 flex items-center gap-3 rounded-2xl bg-brand-50 p-4 text-brand-700 transition hover:bg-brand-100">
            <Calculator className="size-5" aria-hidden /><span className="flex-1 text-sm"><b>What can I afford here?</b> Estimate your mortgage pre-approval and find lenders in {r.county || "this county"}.</span>
          </Link>
          <Link to="/condo" className="no-print mx-6 mb-6 flex items-center gap-3 rounded-2xl bg-brand-50 p-4 text-brand-700 transition hover:bg-brand-100">
            <Building2 className="size-5" aria-hidden /><span className="flex-1 text-sm"><b>Condo or HOA?</b> The association's finances matter too. Run an HOA document analysis.</span>
          </Link>
        </Card>
      </div>
    </div>
  );
}

/* ---------- Schools ---------- */
function Schools({ r, thresholds }: { r: any; thresholds: Thresholds }) {
  const sch = ok(r, "schools") || [];
  const levels = ["elementary", "middle", "high"] as const;
  return (
    <div className="grid gap-5 lg:grid-cols-[1fr_1.3fr]">
      <Card>
        <CardHeader icon={<GraduationCap className="size-5" />} title="Nearest by level" subtitle="Public schools (NCES), by straight-line distance" />
        <div className="space-y-3 px-6 pb-6">
          {levels.map((lv) => {
            const s = sch.find((x: any) => x.level === lv);
            const t = s ? tierOf("schools", s.km, thresholds) : null;
            return (
              <div key={lv} className="flex items-center gap-4 rounded-2xl bg-sand-50 p-4">
                <span className="grid size-11 place-items-center rounded-xl text-white" style={{ background: CAT.schools.color }}><GraduationCap className="size-5" aria-hidden /></span>
                <div className="min-w-0 flex-1"><div className="text-xs font-semibold uppercase tracking-wide text-ink-3">{lv}</div>
                  <div className="truncate font-semibold">{s ? titleCase(s.name) : `None identified within ${dist(10)}`}</div></div>
                {s && <div className="text-right"><div className="font-bold tabular-nums">{dist(s.km)}</div>{t && <div className="text-xs font-semibold" style={{ color: TIER[t].hex }}>{TIER[t].label}</div>}</div>}
              </div>
            );
          })}
          <p className="flex gap-2 rounded-xl bg-amber-50 p-3 text-sm text-warn-ink"><Info className="mt-0.5 size-4 shrink-0" aria-hidden />
            Assigned schools depend on district attendance zones, and many suburban students ride the bus. Confirm with the district. Quality ratings would come from a licensed source in production.</p>
        </div>
      </Card>
      <Card>
        <CardHeader title="All nearby public schools" subtitle={`${sch.length} within ${dist(10)}`} />
        <div className="max-h-[440px] overflow-y-auto px-6 pb-6">
          <table className="w-full text-[15px]">
            <thead className="sticky top-0 bg-white text-left text-xs uppercase tracking-wide text-ink-3"><tr><th className="py-2">School</th><th>Level*</th><th className="text-right">Distance</th></tr></thead>
            <tbody>{sch.map((s: any) => (
              <tr key={s.name + s.km} className="border-t border-sand-100"><td className="py-2.5 pr-2">{titleCase(s.name)}</td>
                <td><Badge className="capitalize">{s.level}</Badge></td><td className="text-right tabular-nums">{dist(s.km)}</td></tr>
            ))}</tbody>
          </table>
          <p className="mt-2 text-xs text-ink-3">*Level is inferred from the school's name.</p>
        </div>
      </Card>
    </div>
  );
}

/* ---------- Sources ---------- */
const SRC_LABEL: Record<string, string> = { geocode: "Address match", flood: "Flood zone", nri: "Natural hazards", crime: "Crime", schools: "Schools",
  amenities: "Errands", environment: "Noise & environment", housing: "Housing context" };
function Sources({ r }: { r: any }) {
  return (
    <Card>
      <CardHeader icon={<FileText className="size-5" />} title="Where every number comes from" subtitle={`Researched ${r.analyzed_at.replace("T", " ")} · AI brief by ${r.model} (runs locally)`} />
      <div className="overflow-x-auto px-6 pb-4">
        <table className="w-full text-[15px]">
          <thead className="text-left text-xs uppercase tracking-wide text-ink-3"><tr><th className="py-2">Data</th><th>Source</th><th>Status</th><th>Retrieved</th></tr></thead>
          <tbody>{Object.entries(r.sources as Record<string, any>).map(([k, s]) => (
            <tr key={k} className="border-t border-sand-100">
              <td className="py-3 font-medium">{SRC_LABEL[k] || k}</td>
              <td>{/^https?:\/\//.test(s.url || "") ? <a className="inline-flex items-center gap-1 text-brand-700 underline-offset-2 hover:underline" href={s.url} target="_blank" rel="noopener noreferrer">{s.source}<ExternalLink className="size-3.5" /></a> : s.source}</td>
              <td>{s.status === "ok" ? <StatusBadge band="good">OK</StatusBadge> : <Tip content={s.note || "Unavailable"}><span><StatusBadge band="warn">Unavailable</StatusBadge></span></Tip>}</td>
              <td className="text-sm text-ink-3">{(s.retrieved_at || "").replace("T", " ")}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      <p className="px-6 pb-6 text-sm leading-relaxed text-ink-3">
        This is informational research from public data. It is not an appraisal, inspection, insurance quote or legal advice. Crime statistics are reported at the
        city/county agency level. This report does not use or describe the characteristics of residents (Fair Housing Act). Property-specific records (sale history,
        permits, tax) would come from licensed data in production (e.g. PropMix).
      </p>
    </Card>
  );
}
