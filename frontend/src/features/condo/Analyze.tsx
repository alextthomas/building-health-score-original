import { useNavigate, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Building2, Camera, FileSearch, Gauge, ShieldCheck, Sparkles, TrendingUp } from "lucide-react";
import { api } from "@/lib/api";
import { useEventStream } from "@/lib/useEventStream";
import { Page, Stepper } from "@/components/common";
import { Badge, Card, CardHeader } from "@/components/ui";

const LABELS: Record<string, string> = { read: "Reading documents", extract: "AI extracting facts", verify: "Verifying citations", vision: "Inspecting photos",
  forecast: "Forecasting risk", score: "Scoring", summary: "Writing summary", complete: "Done" };
const HOW = [
  { icon: FileSearch, t: "Document AI", d: "A local LLM (Qwen 2.5 32B) reads every page: reserves, budget, insurance, litigation, engineering, special assessments." },
  { icon: ShieldCheck, t: "Citation check", d: "Every fact must quote its page. We verify the quote against the PDF; anything unproven is excluded." },
  { icon: Camera, t: "Photo inspection", d: "A local vision model rates roof and facade condition." },
  { icon: TrendingUp, t: "Risk forecast", d: "A gradient-boosted model estimates the chance of a special assessment over $5k/unit within 3 years." },
  { icon: Gauge, t: "Rules & score", d: "Fannie Mae condo checks (including the 15% reserve rule from Jan 4, 2027) and the 0-100 Building Health Score." },
];

export function CondoAnalyze() {
  const { id = "" } = useParams();
  const nav = useNavigate();
  const list = useQuery({ queryKey: ["buildings"], queryFn: () => api<any[]>("/api/buildings") });
  const b = list.data?.find((x) => x.id === id);
  const { rows, error } = useEventStream(`/api/buildings/${id}/analyze`, () => setTimeout(() => nav(`/condo/${id}`, { replace: true }), 800));
  const demo = rows.some((r) => r.demo);
  return (
    <Page>
      <div className="mb-6 flex items-center gap-3">
        <span className="grid size-12 place-items-center rounded-2xl bg-ink text-white"><Building2 className="size-6" aria-hidden /></span>
        <div>
          <h1 className="text-2xl font-bold sm:text-3xl">Analyzing {b?.short || "building"}…</h1>
          <p className="text-ink-3">Usually 1.5–2 minutes on local AI. {demo && <Badge className="ml-1 bg-amber-50 text-warn-ink">Demo mode: replaying cached run</Badge>}</p>
        </div>
      </div>
      <div className="grid gap-5 lg:grid-cols-[1.2fr_1fr]">
        <Card className="p-6">
          <Stepper rows={rows} labels={LABELS} total={14} />
          {error && <p className="mt-4 rounded-xl bg-red-50 px-4 py-3 text-sm text-critical" role="alert">{error}</p>}
        </Card>
        <Card>
          <CardHeader icon={<Sparkles className="size-5" />} title="What's happening" />
          <ol className="space-y-3 px-6 pb-6">
            {HOW.map((h, i) => (
              <li key={h.t} className="flex gap-3">
                <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-sand-100 text-brand-700"><h.icon className="size-4.5" aria-hidden /></span>
                <div><div className="text-sm font-semibold">{i + 1}. {h.t}</div><div className="text-sm text-ink-3">{h.d}</div></div>
              </li>
            ))}
          </ol>
        </Card>
      </div>
    </Page>
  );
}
