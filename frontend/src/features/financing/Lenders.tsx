import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, ExternalLink, Landmark, Loader2, Search } from "lucide-react";
import { api } from "@/lib/api";
import { Badge, Button, Card, CardHeader } from "@/components/ui";
import { money } from "@/lib/utils";
import { PROGRAMS, STATES, pctf, type Program } from "./model";

const select = "h-11 w-full rounded-xl border border-sand-300 bg-white px-3 outline-none focus:border-brand-500 focus:ring-4 focus:ring-brand-100";

/** Lenders by county from public HMDA records (who actually lends here, not rate quotes). */
export function Lenders({ program, initialState, initialCounty }: { program: Program; initialState?: string; initialCounty?: string }) {
  const [state, setState] = useState(initialState && STATES.includes(initialState) ? initialState : "");
  const [county, setCounty] = useState(initialCounty || "");
  const [search, setSearch] = useState<{ state: string; county: string; program: Program } | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  const counties = useQuery({
    queryKey: ["mortgage-counties", state], enabled: !!state, staleTime: Infinity,
    queryFn: () => api<{ fips: string; name: string }[]>(`/api/mortgage/counties?state=${state}`),
  });
  // keep the county only if it belongs to the chosen state
  useEffect(() => {
    if (counties.data && county && !counties.data.some((c) => c.fips === county)) setCounty("");
  }, [counties.data]);

  const res = useQuery({
    queryKey: ["mortgage-lenders", search], enabled: !!search, staleTime: 3_600_000, retry: false,
    queryFn: () => api(`/api/mortgage/lenders?${new URLSearchParams({ state: search!.state, county: search!.county, program: search!.program, top: "10" })}`),
  });
  const progLabel = PROGRAMS.find((p) => p.key === (search?.program || program))?.label;

  return (
    <Card>
      <CardHeader icon={<Landmark className="size-5" />} title="Find a lender"
        subtitle="Who makes home-purchase loans in your county, from public HMDA lending records" />
      <form className="grid gap-3 px-6 pb-2 sm:grid-cols-[8rem_1fr_auto] sm:items-end"
        onSubmit={(e) => { e.preventDefault(); if (state) setSearch({ state, county, program }); }}>
        <label className="text-sm font-semibold text-ink-2">State
          <select className={`${select} mt-1`} value={state} onChange={(e) => setState(e.target.value)} aria-label="State">
            <option value="">Choose…</option>{STATES.map((s) => <option key={s}>{s}</option>)}
          </select>
        </label>
        <label className="text-sm font-semibold text-ink-2">County
          <select className={`${select} mt-1`} value={county} onChange={(e) => setCounty(e.target.value)} disabled={!counties.data} aria-label="County">
            <option value="">{state ? "Whole state" : "Choose a state first"}</option>
            {counties.data?.map((c) => <option key={c.fips} value={c.fips}>{c.name}</option>)}
          </select>
        </label>
        <Button type="submit" disabled={!state || res.isFetching}>
          {res.isFetching ? <Loader2 className="size-4 animate-spin" /> : <Search className="size-4" />}Find {PROGRAMS.find((p) => p.key === program)?.label} lenders
        </Button>
      </form>

      <div className="px-6 pb-6">
        {res.isFetching && <p className="mt-3 text-sm text-ink-3">Reading HMDA records… the first search for a county takes about 10 seconds.</p>}
        {res.error && <p className="mt-3 text-sm font-medium text-critical" role="alert">{(res.error as any).message}</p>}
        {res.data && !res.isFetching && (
          <div className="mt-4">
            <div className="flex flex-wrap items-center gap-2 text-sm text-ink-3">
              <Badge>{res.data.area}</Badge><Badge>{progLabel}</Badge><Badge>HMDA {res.data.year}</Badge>
            </div>
            {res.data.scope_note && <p className="mt-2 text-sm text-warn-ink">{res.data.scope_note}</p>}
            {res.data.lenders.length === 0 ? <p className="mt-3 text-ink-3">No lenders with {progLabel} home-purchase activity found here.</p> : (
              <div className="mt-3 overflow-x-auto">
                <table className="w-full min-w-[620px] text-sm">
                  <thead className="text-left text-xs uppercase tracking-wide text-ink-3">
                    <tr><th className="py-2">Lender</th><th className="text-right">{progLabel} purchase applications</th>
                      <th className="text-right">Purchase loans made*</th><th className="text-right">Avg loan*</th><th className="text-right">Denial rate*</th>
                      <th className="pl-3 text-right">License</th></tr>
                  </thead>
                  <tbody>
                    {res.data.lenders.map((l: any) => (
                      <tr key={l.lei} className="border-t border-sand-100">
                        <td className="py-2.5 pr-2 font-medium">{l.name}</td>
                        <td className="text-right tabular-nums">{l.program_applications.toLocaleString()}</td>
                        <td className="text-right tabular-nums">{l.purchase_loans.toLocaleString()}</td>
                        <td className="text-right tabular-nums">{money(l.avg_loan)}</td>
                        <td className="text-right tabular-nums">{pctf(l.denial_rate)}</td>
                        <td className="pl-3 text-right">
                          <a href="https://www.nmlsconsumeraccess.org/" target="_blank" rel="noopener noreferrer"
                            title="Opens NMLS Consumer Access and copies the lender's name so you can paste it into the search"
                            onClick={() => navigator.clipboard?.writeText(l.name).then(() => { setCopied(l.lei); setTimeout(() => setCopied(null), 4000); }).catch(() => {})}
                            className="inline-flex items-center gap-1 whitespace-nowrap font-semibold text-brand-700 underline">
                            {copied === l.lei ? <><Check className="size-3.5" />Name copied</> : <>Check<ExternalLink className="size-3" /></>}
                          </a>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="mt-3 text-xs text-ink-3">*All loan types. Ranked by {progLabel} home-purchase applications. {res.data.note}{" "}
              "Check" opens NMLS Consumer Access and copies the lender's name; automated NMLS lookups aren't allowed, so the search runs on their site.</p>
          </div>
        )}
      </div>
    </Card>
  );
}
