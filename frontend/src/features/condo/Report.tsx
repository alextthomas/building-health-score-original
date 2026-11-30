import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowLeft, BadgeCheck, Camera, ClipboardCheck, FileText, Flag, Loader2, MessageSquare, Printer, RefreshCw, Send, Sparkles, TrendingUp,
} from "lucide-react";
import { Bar, BarChart, CartesianGrid, Cell, Line, LineChart, ReferenceDot, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api, postJSON } from "@/lib/api";
import { AnimatedNumber, Page, ScoreRing } from "@/components/common";
import {
  Badge, Button, Card, CardHeader, Dialog, DialogContent, Skeleton, Slider, StatusBadge, Tabs, TabsContent, TabsList, TabsTrigger, Term,
} from "@/components/ui";
import { cn, money, pct, scoreBand } from "@/lib/utils";
import { CONDO_BAND, CONDO_LABEL } from "./Portfolio";

type Cite = { doc: string; page: number; quote?: string };
const LOWERS = "#2a78d6", RAISES = "#e34948"; // diverging pair (blue <-> red), validated reference palette

export function CondoReport() {
  const { id = "" } = useParams();
  const nav = useNavigate();
  const q = useQuery({ queryKey: ["building", id], queryFn: () => api(`/api/buildings/${id}`) });
  const [cite, setCite] = useState<Cite | null>(null);
  const [tab, setTab] = useState("summary");
  if (q.isLoading) return <Page><Skeleton className="h-56" /><Skeleton className="mt-5 h-96" /></Page>;
  if (q.error || !q.data) return <Page><Card className="p-8"><h2 className="text-xl font-semibold">This building hasn't been analyzed yet.</h2><Button className="mt-4" onClick={() => nav(`/condo/analyze/${id}`)}>Analyze now</Button></Card></Page>;
  const r = q.data;
  const sa = r.special_assessment, sc = r.score, v = r.verification;
  const band = CONDO_BAND[sc.band as keyof typeof CONDO_BAND];
  const topFlags = r.red_flags.filter((f: any) => f.verified && f.severity === "high").slice(0, 3);

  return (
    <Page>
      <div className="no-print mb-4 flex items-center justify-between gap-3">
        <Button variant="ghost" size="sm" onClick={() => nav("/condo")}><ArrowLeft className="size-4" />Portfolio</Button>
        <div className="flex gap-2">
          <Button variant="secondary" size="sm" onClick={() => nav(`/condo/analyze/${id}`)}><RefreshCw className="size-4" />Re-run</Button>
          <Button variant="secondary" size="sm" onClick={() => window.print()}><Printer className="size-4" />Print</Button>
        </div>
      </div>

      <Card className="overflow-hidden">
        <div className="grid gap-6 bg-gradient-to-br from-sand-100 via-white to-white p-6 sm:p-8 lg:grid-cols-[auto_1fr]">
          <ScoreRing score={sc.overall} size={168} label="health score" />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge band={band}>{CONDO_LABEL[sc.band as keyof typeof CONDO_LABEL]}</StatusBadge>
              <Badge className="bg-emerald-50 text-good-ink"><BadgeCheck className="size-3.5" />{v.facts_verified}/{v.facts_total} facts citation-verified</Badge>
            </div>
            <h1 className="mt-2 text-3xl font-bold tracking-tight">{r.name}</h1>
            <p className="text-ink-3">{r.address}</p>
            <div className="mt-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
              <Stat label={<Term k="special assessment">Special assessment risk</Term>} value={pct(sa.probability)} sub="within 3 years" band={sa.probability >= 0.5 ? "critical" : sa.probability >= 0.25 ? "warn" : "good"} />
              <Stat label={<Term k="percent funded">Reserves funded</Term>} value={`${Math.round(r.features.pct_funded)}%`} sub="of fully funded" band={scoreBand(r.features.pct_funded)} />
              <Stat label="Reserve contribution" value={`${r.features.reserve_contrib_pct.toFixed(1)}%`} sub="of assessments (15% rule)" band={r.features.reserve_contrib_pct >= 15 ? "good" : r.features.reserve_contrib_pct >= 10 ? "warn" : "critical"} />
              <Stat label="Fannie Mae" value={r.fannie.summary.split(" ").slice(0, 2).join(" ")} sub={r.fannie.summary} band={r.fannie.summary.startsWith("Not") ? "critical" : r.fannie.summary.startsWith("Meets") ? "good" : "warn"} />
            </div>
            {topFlags.length > 0 && (
              <ul className="mt-4 flex flex-wrap gap-2">{topFlags.map((f: any) => (
                <li key={f.title}><button onClick={() => setCite(f)} className="inline-flex items-center gap-2 rounded-full bg-red-50 px-3.5 py-2 text-sm font-semibold text-[#a12a2a] ring-1 ring-red-100 transition hover:ring-red-300 cursor-pointer">
                  <Flag className="size-4" aria-hidden />{f.title}</button></li>))}</ul>
            )}
          </div>
        </div>
      </Card>

      <Tabs value={tab} onValueChange={setTab} className="mt-8">
        <TabsList className="no-print sticky top-[72px] z-[1200] shadow-soft">
          <TabsTrigger value="summary"><Sparkles className="size-4" />Summary</TabsTrigger>
          <TabsTrigger value="drivers"><TrendingUp className="size-4" />Risk & what-if</TabsTrigger>
          <TabsTrigger value="fannie"><ClipboardCheck className="size-4" />Fannie Mae</TabsTrigger>
          <TabsTrigger value="evidence"><FileText className="size-4" />Evidence</TabsTrigger>
          <TabsTrigger value="photos"><Camera className="size-4" />Photos</TabsTrigger>
          <TabsTrigger value="ask"><MessageSquare className="size-4" />Ask the documents</TabsTrigger>
        </TabsList>
        <AnimatePresence mode="wait">
          <motion.div key={tab} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.2 }} className="mt-5">
            <TabsContent value="summary" forceMount hidden={tab !== "summary"}><Summary r={r} onCite={setCite} /></TabsContent>
            <TabsContent value="drivers" forceMount hidden={tab !== "drivers"}>{tab === "drivers" && <Drivers r={r} />}</TabsContent>
            <TabsContent value="fannie" forceMount hidden={tab !== "fannie"}><Fannie r={r} onCite={setCite} /></TabsContent>
            <TabsContent value="evidence" forceMount hidden={tab !== "evidence"}><Evidence r={r} onCite={setCite} /></TabsContent>
            <TabsContent value="photos" forceMount hidden={tab !== "photos"}><Photos r={r} /></TabsContent>
            <TabsContent value="ask" forceMount hidden={tab !== "ask"}><Ask id={id} /></TabsContent>
          </motion.div>
        </AnimatePresence>
      </Tabs>

      <Dialog open={!!cite} onOpenChange={(o) => !o && setCite(null)}>
        {cite && (
          <DialogContent side="right" title={`${cite.doc} · page ${cite.page}`} description="The exact sentence the AI relied on is highlighted.">
            {cite.quote && <blockquote className="mb-4 rounded-2xl border-l-4 border-brand-500 bg-brand-50 p-4 text-[15px] italic text-ink-2">"{cite.quote}"</blockquote>}
            <img className="w-full rounded-2xl border border-sand-200 shadow-soft" alt={`${cite.doc} page ${cite.page}`}
              src={`/api/buildings/${id}/page?doc=${encodeURIComponent(cite.doc)}&page=${cite.page}&q=${encodeURIComponent(cite.quote || "")}`} />
          </DialogContent>
        )}
      </Dialog>
    </Page>
  );
}

function Stat({ label, value, sub, band }: { label: React.ReactNode; value: string; sub: string; band: any }) {
  return (
    <div className="rounded-2xl bg-white p-4 shadow-soft">
      <div className="text-sm text-ink-3">{label}</div>
      <div className="mt-1 flex items-center gap-2 text-2xl font-bold"><span className="size-2.5 rounded-full" style={{ background: `var(--color-${band === "warn" ? "warn" : band})` }} aria-hidden />{value}</div>
      <div className="text-xs text-ink-3">{sub}</div>
    </div>
  );
}

/* ---------- Summary ---------- */
function Summary({ r, onCite }: { r: any; onCite: (c: Cite) => void }) {
  const parts = String(r.summary).split(/\[([\w.\-]+\.pdf) p\.(\d+)\]/g);
  const nodes: React.ReactNode[] = [];
  for (let i = 0; i < parts.length; i += 3) {
    nodes.push(<span key={i}>{parts[i]}</span>);
    if (parts[i + 1]) nodes.push(
      <button key={`c${i}`} onClick={() => onCite({ doc: parts[i + 1], page: Number(parts[i + 2]) })}
        className="mx-0.5 rounded-md bg-brand-50 px-1.5 py-0.5 align-middle text-xs font-semibold text-brand-700 hover:bg-brand-100 cursor-pointer">{parts[i + 1].replace(".pdf", "")} p.{parts[i + 2]}</button>);
  }
  return (
    <div className="grid gap-5 lg:grid-cols-[1.4fr_1fr]">
      <Card>
        <CardHeader icon={<Sparkles className="size-5" />} title="Executive summary" subtitle="Written by local AI from citation-verified facts only. Click a citation to see the page." />
        <p className="px-6 pb-6 text-[16px] leading-[1.75] text-ink-2">{nodes}</p>
      </Card>
      <Card>
        <CardHeader title="Score breakdown" subtitle="Overall = 75% weighted sections + 25% (1 − special-assessment probability)" />
        <div className="space-y-4 px-6 pb-6">
          {r.score.subscores.map((s: any) => {
            const b = scoreBand(s.score);
            return (
              <div key={s.key}>
                <div className="mb-1.5 flex justify-between text-sm"><span className="font-medium">{s.label} <span className="text-ink-3">· {Math.round(s.weight * 100)}%</span></span><b>{s.score}</b></div>
                <div className="h-2.5 rounded-full bg-sand-100"><motion.div initial={{ width: 0 }} animate={{ width: `${s.score}%` }} transition={{ duration: 0.7 }}
                  className="h-full rounded-full" style={{ background: `var(--color-${b === "warn" ? "warn" : b})` }} /></div>
              </div>
            );
          })}
        </div>
      </Card>
    </div>
  );
}

/* ---------- Risk drivers + what-if ---------- */
function Drivers({ r }: { r: any }) {
  const sa = r.special_assessment, f = r.features;
  const [w, setW] = useState({ pct_funded: Math.round(f.pct_funded), reserve_contrib_pct: Number(f.reserve_contrib_pct.toFixed(1)),
    contrib_vs_recommended: Number(f.contrib_vs_recommended.toFixed(2)), structural_finding: f.structural_finding });
  const [res, setRes] = useState<{ p: number; s: number } | null>(null);
  const t = useRef<any>(null);
  useEffect(() => {
    clearTimeout(t.current);
    t.current = setTimeout(async () => {
      const out = await postJSON(`/api/buildings/${r.id}/whatif`, { overrides: w });
      setRes({ p: out.special_assessment.probability, s: out.score.overall });
    }, 150);
  }, [w]);
  const data = sa.drivers.map((d: any) => ({ name: d.label, impact: d.impact, value: d.value }));
  const sens = sa.sensitivity_pct_funded.map((p: any) => ({ x: p.x, p: Math.round(p.p * 100) }));
  const p = res?.p ?? sa.probability, s = res?.s ?? r.score.overall;
  const sliders = [
    { k: "pct_funded", l: "Reserves funded", min: 5, max: 120, step: 1, fmt: (v: number) => `${v}%` },
    { k: "reserve_contrib_pct", l: "Yearly contribution (% of dues)", min: 1, max: 30, step: 0.5, fmt: (v: number) => `${v}%` },
    { k: "contrib_vs_recommended", l: "Contribution vs. study advice", min: 0.1, max: 1.5, step: 0.01, fmt: (v: number) => `${Math.round(v * 100)}%` },
    { k: "structural_finding", l: "Structural issue outstanding", min: 0, max: 1, step: 1, fmt: (v: number) => (v ? "Yes" : "Fixed") },
  ] as const;
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Card>
        <CardHeader icon={<TrendingUp className="size-5" />} title={`Why the model says ${pct(sa.probability)}`} subtitle="How much each factor pushes risk up or down, vs. an average building" />
        <div className="h-[340px] px-2 pb-2">
          <ResponsiveContainer>
            <BarChart data={data} layout="vertical" margin={{ left: 8, right: 24, top: 4, bottom: 4 }}>
              <CartesianGrid horizontal={false} stroke="#e1e0d9" />
              <XAxis type="number" tick={{ fontSize: 12, fill: "#6b645c" }} axisLine={{ stroke: "#c3c2b7" }} tickLine={false} />
              <YAxis type="category" dataKey="name" width={190} tick={{ fontSize: 13, fill: "#1c1917" }} axisLine={false} tickLine={false} />
              <ReferenceLine x={0} stroke="#c3c2b7" />
              <Tooltip cursor={{ fill: "#f8f4ec" }} contentStyle={{ borderRadius: 12, border: "1px solid #efe8da" }}
                formatter={(val: any, _n, item: any) => [`${val > 0 ? "+" : ""}${Number(val).toFixed(2)} log-odds (value: ${Number(item.payload.value).toFixed(2)})`, Number(val) > 0 ? "Raises risk" : "Lowers risk"]} />
              <Bar dataKey="impact" radius={4} barSize={16}>
                {data.map((d: any, i: number) => <Cell key={i} fill={d.impact > 0 ? RAISES : LOWERS} />)}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
        <div className="flex gap-5 px-6 pb-5 text-sm text-ink-2">
          <span className="inline-flex items-center gap-2"><span className="size-3 rounded" style={{ background: RAISES }} />Raises risk</span>
          <span className="inline-flex items-center gap-2"><span className="size-3 rounded" style={{ background: LOWERS }} />Lowers risk</span>
        </div>
      </Card>
      <Card>
        <CardHeader icon={<Sparkles className="size-5" />} title="What if the board acted?" subtitle="Drag the sliders and the model re-scores live" />
        <div className="space-y-5 px-6">
          {sliders.map((sl) => (
            <div key={sl.k}>
              <div className="mb-2 flex justify-between text-sm"><span className="font-medium">{sl.l}</span><b className="tabular-nums">{sl.fmt((w as any)[sl.k])}</b></div>
              <Slider min={sl.min} max={sl.max} step={sl.step} value={[(w as any)[sl.k]]} aria-label={sl.l} onValueChange={([val]) => setW({ ...w, [sl.k]: val })} />
            </div>
          ))}
        </div>
        <div className="m-6 grid grid-cols-2 gap-3">
          <Delta label="Special assessment risk" value={Math.round(p * 100)} suffix="%" base={Math.round(sa.probability * 100)} lowerIsBetter />
          <Delta label="Health score" value={s} base={r.score.overall} />
        </div>
      </Card>
      <Card className="lg:col-span-2">
        <CardHeader title="Risk vs. reserve funding" subtitle="Model forecast if only the funding level changed; the dot is this building" />
        <div className="h-[260px] px-2 pb-4">
          <ResponsiveContainer>
            <LineChart data={sens} margin={{ left: 8, right: 24, top: 10, bottom: 10 }}>
              <CartesianGrid stroke="#e1e0d9" vertical={false} />
              <XAxis dataKey="x" type="number" domain={[10, 100]} tickFormatter={(v) => `${v}%`} tick={{ fontSize: 12, fill: "#6b645c" }} axisLine={{ stroke: "#c3c2b7" }} tickLine={false}
                label={{ value: "Reserves funded", position: "insideBottom", offset: -4, fontSize: 12, fill: "#6b645c" }} />
              <YAxis domain={[0, 100]} tickFormatter={(v) => `${v}%`} tick={{ fontSize: 12, fill: "#6b645c" }} axisLine={false} tickLine={false} width={44} />
              <Tooltip formatter={(v: any) => [`${v}%`, "Special assessment risk"]} labelFormatter={(l) => `${l}% funded`} contentStyle={{ borderRadius: 12, border: "1px solid #efe8da" }} />
              <Line type="monotone" dataKey="p" stroke="#0f766e" strokeWidth={2} dot={{ r: 4, fill: "#0f766e" }} activeDot={{ r: 6 }} />
              <ReferenceDot x={Math.min(100, Math.max(10, Math.round(r.features.pct_funded)))} y={Math.round(sa.probability * 100)} r={8} fill="#ec835a" stroke="#fff" strokeWidth={2}
                label={{ value: "this building", position: "top", fontSize: 12, fill: "#9a3f1c" }} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      </Card>
    </div>
  );
}
function Delta({ label, value, base, suffix = "", lowerIsBetter }: { label: string; value: number; base: number; suffix?: string; lowerIsBetter?: boolean }) {
  const d = value - base, better = lowerIsBetter ? d < 0 : d > 0;
  return (
    <div className="rounded-2xl bg-sand-50 p-4">
      <div className="text-sm text-ink-3">{label}</div>
      <div className="text-3xl font-bold"><AnimatedNumber value={value} />{suffix}</div>
      {d !== 0 && <div className={cn("text-sm font-semibold", better ? "text-good-ink" : "text-[#a12a2a]")}>{d > 0 ? "▲" : "▼"} {Math.abs(d)}{suffix} vs. today</div>}
    </div>
  );
}

/* ---------- Fannie Mae ---------- */
const FN_BAND: Record<string, any> = { pass: "good", fail: "critical", review: "warn", unknown: "warn" };
function Fannie({ r, onCite }: { r: any; onCite: (c: Cite) => void }) {
  return (
    <Card>
      <CardHeader icon={<ClipboardCheck className="size-5" />} title="Fannie Mae condo project review" subtitle="Deterministic rule checks · the 15% reserve minimum takes effect Jan 4, 2027" />
      <div className="divide-y divide-sand-100 px-6 pb-4">
        {r.fannie.results.map((x: any) => (
          <div key={x.rule} className="grid gap-2 py-4 sm:grid-cols-[110px_1fr_auto] sm:items-center">
            <StatusBadge band={FN_BAND[x.status]}>{x.status === "pass" ? "Pass" : x.status === "fail" ? "Fail" : "Review"}</StatusBadge>
            <div><div className="font-semibold">{x.rule}{x.effective && <Badge className="ml-2 bg-brand-50 text-brand-700">from {x.effective}</Badge>}</div><div className="text-sm text-ink-3">{x.detail}</div></div>
            {x.citation && <Button variant="soft" size="sm" onClick={() => onCite(x.citation)}><FileText className="size-4" />{x.citation.doc.replace(".pdf", "")} p.{x.citation.page}</Button>}
          </div>
        ))}
      </div>
    </Card>
  );
}

/* ---------- Evidence: red flags + facts ---------- */
const FACTS: Record<string, string> = { year_built: "Year built", units: "Units", annual_assessment_income: "Annual assessment income", annual_reserve_contribution: "Annual reserve contribution",
  recommended_reserve_contribution: "Recommended contribution", reserve_balance: "Reserve balance", percent_funded: "Percent funded", reserve_study_date: "Reserve study date",
  insurance_premium_current: "Insurance premium", insurance_premium_prior: "Prior premium", insurance_nonrenewal_or_surplus: "Non-renewal / surplus lines",
  structural_concern: "Structural concern", major_repair_cost: "Major repair cost", litigation: "Active litigation", special_assessment_discussed: "Special assessment discussed",
  special_assessment_per_unit: "Special assessment per unit" };
const MONEY = new Set(["annual_assessment_income", "annual_reserve_contribution", "recommended_reserve_contribution", "reserve_balance", "insurance_premium_current", "insurance_premium_prior", "major_repair_cost", "special_assessment_per_unit"]);
function Evidence({ r, onCite }: { r: any; onCite: (c: Cite) => void }) {
  const flags = r.red_flags.filter((f: any) => f.verified);
  const fmt = (k: string, v: any) => v === true ? "Yes" : v === false ? "No" : MONEY.has(k) ? money(v) : k === "percent_funded" ? `${Math.round(v)}%` : String(v);
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Card>
        <CardHeader icon={<Flag className="size-5" />} title="Red flags" subtitle="Every flag links to the page it came from" />
        <div className="space-y-2 px-4 pb-4">
          {flags.map((f: any) => (
            <button key={f.title} onClick={() => onCite(f)} className="flex w-full gap-3 rounded-2xl p-3 text-left transition hover:bg-sand-50 cursor-pointer">
              <StatusBadge band={f.severity === "high" ? "critical" : f.severity === "medium" ? "serious" : "warn"}>{f.severity}</StatusBadge>
              <div className="min-w-0"><div className="font-semibold">{f.title}</div><div className="text-sm text-ink-2">{f.detail}</div>
                <div className="mt-1 text-xs text-brand-700">{f.doc} · p.{f.page} →</div></div>
            </button>
          ))}
        </div>
      </Card>
      <Card>
        <CardHeader icon={<BadgeCheck className="size-5" />} title="Key facts extracted" subtitle="Value · source page · verified against the PDF" />
        <div className="divide-y divide-sand-100 px-6 pb-4">
          {Object.keys(FACTS).filter((k) => r.facts[k]).map((k) => {
            const x = r.facts[k];
            return (
              <div key={k} className="flex items-center gap-3 py-2.5">
                <span className="flex-1 text-sm text-ink-2">{FACTS[k]}</span><b className="text-sm">{fmt(k, x.value)}</b>
                {x.verified ? <button onClick={() => onCite(x)} className="rounded-md bg-brand-50 px-2 py-1 text-xs font-semibold text-brand-700 hover:bg-brand-100 cursor-pointer">p.{x.page}</button>
                  : <Badge>unverified</Badge>}
              </div>
            );
          })}
        </div>
      </Card>
    </div>
  );
}

/* ---------- Photos ---------- */
function Photos({ r }: { r: any }) {
  const [open, setOpen] = useState<any>(null);
  if (!r.vision) return <Card className="p-8 text-ink-3">No photos were supplied; roof and facade were assumed fair (3/5).</Card>;
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {r.vision.photos.map((p: any) => (
          <motion.button key={p.photo} whileHover={{ y: -3 }} onClick={() => setOpen(p)} className="overflow-hidden rounded-2xl bg-white text-left shadow-soft cursor-pointer">
            <img src={`/api/buildings/${r.id}/photo/${encodeURIComponent(p.photo)}`} alt={p.observations?.join(", ") || p.photo} className="h-48 w-full object-cover" />
            <div className="p-4">
              <div className="flex gap-2"><Badge className="capitalize">{p.view}</Badge>
                {p.facade_condition && <StatusBadge band={p.facade_condition >= 4 ? "good" : p.facade_condition >= 3 ? "warn" : "critical"}>Facade {p.facade_condition}/5</StatusBadge>}
                {p.roof_condition && <StatusBadge band={p.roof_condition >= 4 ? "good" : p.roof_condition >= 3 ? "warn" : "critical"}>Roof {p.roof_condition}/5</StatusBadge>}</div>
              <p className="mt-2 text-sm text-ink-2">{(p.observations || []).join(" · ")}</p>
            </div>
          </motion.button>
        ))}
      </div>
      <Dialog open={!!open} onOpenChange={(o) => !o && setOpen(null)}>
        {open && (
          <DialogContent title={open.photo} description="Illustrative stock photo; condition rated by the local vision model">
            <img src={`/api/buildings/${r.id}/photo/${encodeURIComponent(open.photo)}`} alt="" className="w-full rounded-2xl" />
            <p className="mt-3 text-ink-2">{(open.observations || []).join(" · ")}</p>
            {open.credit && <p className="mt-2 text-xs text-ink-3">Photo: "{open.credit.title}" by {open.credit.creator || "unknown"}, {open.credit.license}{" "}
              {/^https?:/.test(open.credit.source_url) && <a className="underline" href={open.credit.source_url} target="_blank" rel="noopener noreferrer">source</a>}</p>}
          </DialogContent>
        )}
      </Dialog>
    </>
  );
}

/* ---------- Ask ---------- */
function Ask({ id }: { id: string }) {
  const [msgs, setMsgs] = useState<{ role: "user" | "ai"; text: string }[]>([]);
  const [qq, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const SUGGEST = ["Has the board discussed a special assessment? How much per unit?", "What did the engineer find?", "How much did insurance go up?"];
  const ask = async (text: string) => {
    if (!text.trim()) return;
    setMsgs((m) => [...m, { role: "user", text }]); setQ(""); setBusy(true);
    try { const r = await postJSON(`/api/buildings/${id}/ask`, { question: text }); setMsgs((m) => [...m, { role: "ai", text: r.answer }]); }
    catch (e: any) { setMsgs((m) => [...m, { role: "ai", text: e.message }]); }
    finally { setBusy(false); }
  };
  return (
    <Card>
      <CardHeader icon={<MessageSquare className="size-5" />} title="Ask the documents" subtitle="Local retrieval + LLM; answers cite pages" />
      <div className="min-h-48 space-y-3 px-6">
        {msgs.length === 0 && <div className="flex flex-wrap gap-2">{SUGGEST.map((s) => <Button key={s} variant="secondary" size="sm" onClick={() => ask(s)}>{s}</Button>)}</div>}
        {msgs.map((m, i) => (
          <motion.div key={i} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }}
            className={cn("max-w-[85%] rounded-2xl px-4 py-3 text-[15px] leading-relaxed", m.role === "user" ? "ml-auto bg-brand-600 text-white" : "bg-sand-100 text-ink-2")}>{m.text}</motion.div>
        ))}
        {busy && <div className="flex items-center gap-2 text-sm text-ink-3"><Loader2 className="size-4 animate-spin" />Reading the document package…</div>}
      </div>
      <form onSubmit={(e) => { e.preventDefault(); ask(qq); }} className="m-6 flex gap-2">
        <input value={qq} onChange={(e) => setQ(e.target.value)} placeholder="Ask anything about this association's documents…" aria-label="Question"
          className="h-12 flex-1 rounded-xl border border-sand-300 px-4 outline-none focus:border-brand-500 focus:ring-4 focus:ring-brand-100" />
        <Button type="submit" disabled={busy || !qq.trim()}><Send className="size-4" />Ask</Button>
      </form>
    </Card>
  );
}
