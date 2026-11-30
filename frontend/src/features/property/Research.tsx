import { useNavigate, useParams } from "react-router-dom";
import { CloudLightning, Droplets, GraduationCap, Home, MapPin, Shield, Sparkles, Store, VolumeX } from "lucide-react";
import { Page, Stepper } from "@/components/common";
import { Card, CardHeader } from "@/components/ui";
import { useEventStream } from "@/lib/useEventStream";

const LABELS: Record<string, string> = {
  geocode: "Finding the address", flood: "FEMA flood map", nri: "Natural hazards (18 types)", crime: "Reported crime",
  schools: "Nearby schools", amenities: "Everyday errands", environment: "Noise & environment", housing: "Housing context",
  summary: "Writing your buyer brief", complete: "Report ready",
};
const CHECKS = [
  { icon: Droplets, t: "Flood zone", d: "Is flood insurance required?" },
  { icon: CloudLightning, t: "Natural hazards", d: "Hurricane, wildfire, hail, earthquake and more" },
  { icon: Shield, t: "Reported crime", d: "Compared with state and national rates" },
  { icon: GraduationCap, t: "Schools", d: "Nearest elementary, middle and high" },
  { icon: Store, t: "Errands", d: "Groceries, pharmacy, healthcare, parks" },
  { icon: VolumeX, t: "Noise", d: "Highways, rail, airports, industry" },
  { icon: Home, t: "Housing context", d: "Typical values, rents, building age" },
  { icon: Sparkles, t: "AI buyer brief", d: "Plain-English summary from the facts only" },
];

export function PropertyResearch() {
  const { id = "" } = useParams();
  const nav = useNavigate();
  const { rows, error } = useEventStream(`/api/property/${id}/analyze`, () => setTimeout(() => nav(`/property/${id}`, { replace: true }), 700));
  return (
    <Page>
      <div className="mb-6 flex items-center gap-3">
        <span className="grid size-12 place-items-center rounded-2xl bg-brand-600 text-white"><MapPin className="size-6" aria-hidden /></span>
        <div>
          <h1 className="text-2xl font-bold sm:text-3xl">Researching this address…</h1>
          <p className="text-ink-3">Usually 30–90 seconds. We're pulling public records and asking the local AI to summarize.</p>
        </div>
      </div>
      <div className="grid gap-5 lg:grid-cols-[1.2fr_1fr]">
        <Card className="p-6">
          <Stepper rows={rows} labels={LABELS} total={10} />
          {error && <p className="mt-4 rounded-xl bg-red-50 px-4 py-3 text-sm text-critical" role="alert">{error}</p>}
        </Card>
        <Card>
          <CardHeader title="What we're checking" subtitle="Every fact comes from a public source you can open" />
          <ul className="grid gap-1 px-4 pb-5">
            {CHECKS.map((c) => (
              <li key={c.t} className="flex items-center gap-3 rounded-xl px-2 py-2">
                <span className="grid size-9 place-items-center rounded-xl bg-sand-100 text-brand-700"><c.icon className="size-4.5" aria-hidden /></span>
                <div><div className="text-sm font-semibold">{c.t}</div><div className="text-sm text-ink-3">{c.d}</div></div>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </Page>
  );
}
