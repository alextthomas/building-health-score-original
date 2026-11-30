import { useQuery } from "@tanstack/react-query";
import { Info } from "lucide-react";
import { Bar, BarChart, CartesianGrid, Cell, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api } from "@/lib/api";
import { Page } from "@/components/common";
import { Card, CardHeader, Skeleton } from "@/components/ui";
import { pct } from "@/lib/utils";

const AXIS = { tick: { fontSize: 12, fill: "#6b645c" }, axisLine: { stroke: "#c3c2b7" }, tickLine: false } as const;
const TT = { contentStyle: { borderRadius: 12, border: "1px solid #efe8da" } };

export function ModelCard() {
  const q = useQuery({ queryKey: ["model-card"], queryFn: () => api("/api/model-card") });
  if (!q.data) return <Page><Skeleton className="h-96" /></Page>;
  const m = q.data, mt = m.metrics;
  const auc = [
    { n: "Funding-only rule", v: mt.auc_rule_pct_funded_only }, { n: "Logistic regression", v: mt.auc_logistic_regression },
    { n: "Our model", v: mt.auc, me: true }, { n: "Theoretical ceiling", v: mt.auc_oracle_true_probability },
  ];
  const roc = [{ fpr: 0, tpr: 0 }, ...m.roc];
  const imp = m.importance.slice(0, 10).map((d: any) => ({ n: d.label, v: Math.round(d.share * 1000) / 10 }));
  return (
    <Page>
      <div className="text-sm font-semibold uppercase tracking-wide text-ink-3">Transparency</div>
      <h1 className="mt-1 text-3xl font-bold tracking-tight sm:text-4xl">How the special-assessment model works</h1>
      <p className="mt-2 max-w-3xl text-ink-2">{m.target} · {m.model}</p>
      <div className="mt-5 flex gap-3 rounded-2xl bg-amber-50 p-4 text-[15px] text-warn-ink ring-1 ring-amber-200">
        <Info className="mt-0.5 size-5 shrink-0" aria-hidden />
        <p><b>Data note.</b> Trained on a synthetic portfolio of {(m.n_train + m.n_test).toLocaleString()} buildings calibrated to public statistics (e.g. 74% of associations under 70% funded).
          With a lender or insurer data partner, the same pipeline retrains on real outcomes.</p>
      </div>
      <div className="mt-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[["Accuracy (ROC AUC)", mt.auc.toFixed(3), "1.0 = perfect, 0.5 = coin flip"], ["Calibration error (Brier)", mt.brier.toFixed(3), "lower is better"],
          ["Base rate", pct(m.base_rate), "buildings with an assessment"], ["Train / test", `${m.n_train.toLocaleString()} / ${m.n_test.toLocaleString()}`, "held-out evaluation"]]
          .map(([l, v, s]) => <div key={l} className="rounded-2xl bg-white p-5 shadow-soft"><div className="text-sm text-ink-3">{l}</div><div className="mt-1 text-3xl font-bold">{v}</div><div className="text-xs text-ink-3">{s}</div></div>)}
      </div>
      <div className="mt-6 grid gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader title="Beats simpler approaches" subtitle="ROC AUC on held-out buildings (axis starts at 0.5 = random)" />
          <div className="h-64 px-2 pb-4"><ResponsiveContainer>
            <BarChart data={auc} layout="vertical" margin={{ left: 8, right: 40 }}>
              <CartesianGrid horizontal={false} stroke="#e1e0d9" />
              <XAxis type="number" domain={[0.5, 1]} {...AXIS} />
              <YAxis type="category" dataKey="n" width={150} tick={{ fontSize: 13, fill: "#1c1917" }} axisLine={false} tickLine={false} />
              <Tooltip {...TT} formatter={(v: any) => [Number(v).toFixed(3), "AUC"]} cursor={{ fill: "#f8f4ec" }} />
              <Bar dataKey="v" radius={4} barSize={18} label={{ position: "right", fontSize: 12, fill: "#44403c", formatter: (v: any) => Number(v).toFixed(3) }}>
                {auc.map((d, i) => <Cell key={i} fill={d.me ? "#0f766e" : "#c3c2b7"} />)}
              </Bar>
            </BarChart>
          </ResponsiveContainer></div>
        </Card>
        <Card>
          <CardHeader title="ROC curve" subtitle="True vs. false positive rate across thresholds; dashed line = random" />
          <div className="h-64 px-2 pb-4"><ResponsiveContainer>
            <LineChart data={roc} margin={{ left: 0, right: 20, top: 8, bottom: 8 }}>
              <CartesianGrid stroke="#e1e0d9" />
              <XAxis dataKey="fpr" type="number" domain={[0, 1]} {...AXIS} />
              <YAxis domain={[0, 1]} {...AXIS} width={36} />
              <ReferenceLine segment={[{ x: 0, y: 0 }, { x: 1, y: 1 }]} stroke="#898781" strokeDasharray="4 4" />
              <Tooltip {...TT} formatter={(v: any) => [Number(v).toFixed(2), "True positive rate"]} labelFormatter={(l) => `False positive rate ${Number(l).toFixed(2)}`} />
              <Line dataKey="tpr" stroke="#0f766e" strokeWidth={2} dot={false} />
            </LineChart>
          </ResponsiveContainer></div>
        </Card>
        <Card>
          <CardHeader title="Calibration" subtitle="When the model says 40%, about 40% of those buildings really got an assessment" />
          <div className="h-64 px-2 pb-4"><ResponsiveContainer>
            <LineChart data={m.calibration} margin={{ left: 0, right: 20, top: 8, bottom: 8 }}>
              <CartesianGrid stroke="#e1e0d9" />
              <XAxis dataKey="predicted" type="number" domain={[0, 1]} tickFormatter={(v) => pct(v)} {...AXIS} />
              <YAxis domain={[0, 1]} tickFormatter={(v) => pct(v)} {...AXIS} width={44} />
              <ReferenceLine segment={[{ x: 0, y: 0 }, { x: 1, y: 1 }]} stroke="#898781" strokeDasharray="4 4" />
              <Tooltip {...TT} formatter={(v: any) => [pct(Number(v)), "Observed"]} labelFormatter={(l) => `Predicted ${pct(Number(l))}`} />
              <Line dataKey="observed" stroke="#0f766e" strokeWidth={2} dot={{ r: 4, fill: "#0f766e" }} />
            </LineChart>
          </ResponsiveContainer></div>
        </Card>
        <Card>
          <CardHeader title="What the model relies on most" subtitle="Share of total importance (gain), top 10" />
          <div className="h-72 px-2 pb-4"><ResponsiveContainer>
            <BarChart data={imp} layout="vertical" margin={{ left: 8, right: 40 }}>
              <XAxis type="number" hide />
              <YAxis type="category" dataKey="n" width={210} tick={{ fontSize: 12.5, fill: "#1c1917" }} axisLine={false} tickLine={false} />
              <Tooltip {...TT} formatter={(v: any) => [`${v}%`, "Importance"]} cursor={{ fill: "#f8f4ec" }} />
              <Bar dataKey="v" fill="#0f766e" radius={4} barSize={14} label={{ position: "right", fontSize: 12, fill: "#44403c", formatter: (v: any) => `${v}%` }} />
            </BarChart>
          </ResponsiveContainer></div>
        </Card>
      </div>
    </Page>
  );
}
