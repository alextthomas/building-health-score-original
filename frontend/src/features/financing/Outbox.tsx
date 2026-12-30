import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Clock, FlaskConical, Info, Loader2, Mail, MailCheck, Send, Trash2, Undo2 } from "lucide-react";
import { api, postJSON } from "@/lib/api";
import { Badge, Button, Card, CardHeader } from "@/components/ui";
import { cn } from "@/lib/utils";
import { AnalysisView, type Analysis, type Change } from "./Followup";
import { isEmail } from "./offerModel";

/* Emails the assistant has drafted for the user. The assistant can only create drafts. Nothing leaves "Draft"
   until the user reads it and presses Send here; after Send there is a short hold with an Undo button, then the
   server sends it in the background. In demo mode nothing is delivered: a simulated lender answers instead. */

export type Reply = {
  id: string; received_at: string; from: string; subject: string; body: string; applied: boolean;
  analysis: Omit<Analysis, "source"> | null; analysis_error: string | null;
};
export type Proposal = {
  id: string; kind: "quote_request" | "follow_up"; created_at: string; lender: string; to: string; subject: string; body: string;
  content_hash: string; source: "ai" | "template"; note: string | null; status: "proposed" | "queued" | "sent" | "cancelled" | "failed";
  context: { offer?: Record<string, any> }; replies: Reply[]; demo: { scenario?: string; reply_due_at?: string | null };
  events: { at: string; what: string }[]; send_at?: string; sent_at?: string; error?: string;
};
export type MailStatus = {
  demo: boolean; recipient_policy: string; transport: string; hold_seconds: number; reply_delay_seconds: number;
  max_sends_per_hour: number; scenarios: Record<string, string>;
};

const isActive = (p: Proposal) => p.status === "queued" || (p.status === "sent" && p.replies.length === 0 && !!p.demo?.reply_due_at);
const PLACEHOLDER = /\[[^\]\n]{1,40}\]/g;
const when = (iso?: string) => { const d = iso ? new Date(iso) : null; return d && !Number.isNaN(d.getTime()) ? d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", second: "2-digit" }) : ""; };
const field = "h-10 w-full rounded-lg border border-sand-300 bg-white px-2.5 text-[15px] outline-none focus:border-brand-500 focus:ring-4 focus:ring-brand-100";
const area = "w-full rounded-lg border border-sand-300 bg-white p-3 text-[15px] leading-relaxed outline-none focus:border-brand-500 focus:ring-4 focus:ring-brand-100";

function useNow(active: boolean) {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setTick((n) => n + 1), 500);   // re-render twice a second while counting down
    return () => clearInterval(t);
  }, [active]);
  return Date.now();   // read at render time, so the first frame after Send is already correct
}

export const proposalsKey = (thread: string) => ["mail-proposals", thread];

export function Outbox({ thread, onApply }: { thread: string; onApply: (p: Proposal, changes: Change[]) => void }) {
  const qc = useQueryClient();
  const status = useQuery({ queryKey: ["mail-status"], queryFn: () => api<MailStatus>("/api/mortgage/mail/status"), staleTime: Infinity });
  const q = useQuery({
    queryKey: proposalsKey(thread), queryFn: () => api<Proposal[]>(`/api/mortgage/mail/proposals?thread=${thread}`),
    refetchInterval: (query) => (((query.state.data as Proposal[] | undefined) || []).some(isActive) ? 2000 : false),
  });
  const list = useMemo(() => [...(q.data || [])].reverse(), [q.data]);   // newest first
  if (!list.length) return null;

  const wipe = async () => {
    if (!confirm("Delete all of the emails in this outbox from the server? This can't be undone.")) return;
    await api(`/api/mortgage/mail/proposals?thread=${thread}`, { method: "DELETE" }).catch(() => {});
    qc.invalidateQueries({ queryKey: proposalsKey(thread) });
  };

  return (
    <Card id="outbox">
      <CardHeader icon={<Mail className="size-5" />} title="Emails to lenders"
        subtitle="Drafts the assistant wrote for you. Nothing is sent until you read it and press Send."
        right={<Button variant="ghost" size="sm" onClick={wipe}><Trash2 className="size-4" />Delete all</Button>} />
      {status.data?.demo && (
        <p className="mx-6 mb-3 flex items-start gap-2 rounded-xl bg-amber-50 px-4 py-3 text-sm text-warn-ink">
          <FlaskConical className="mt-0.5 size-4 shrink-0" />
          <span><b>Demo mode.</b> No email is delivered to anyone. After you press Send, a simulated lender answers about {status.data.reply_delay_seconds}s later, and the app reads that reply for you.</span>
        </p>
      )}
      <div className="space-y-4 px-6 pb-6">
        {list.map((p) => <MailCard key={p.id} p={p} thread={thread} status={status.data} onApply={onApply} />)}
      </div>
    </Card>
  );
}

const STATUS_BADGE: Record<Proposal["status"], { label: string; cls: string }> = {
  proposed: { label: "Draft, not sent", cls: "bg-amber-50 text-warn-ink" },
  queued: { label: "Sending…", cls: "bg-brand-50 text-brand-700" },
  sent: { label: "Sent", cls: "bg-brand-50 text-brand-700" },
  cancelled: { label: "Cancelled", cls: "bg-sand-100 text-ink-3" },
  failed: { label: "Not sent", cls: "bg-red-50 text-critical" },
};

function MailCard({ p, thread, status, onApply }: { p: Proposal; thread: string; status?: MailStatus; onApply: (p: Proposal, changes: Change[]) => void }) {
  const qc = useQueryClient();
  const [to, setTo] = useState(p.to), [subject, setSubject] = useState(p.subject), [body, setBody] = useState(p.body);
  const [scenario, setScenario] = useState("friendly");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const now = useNow(p.status === "queued");
  const base = `/api/mortgage/mail/proposals/${p.id}`;
  const key = proposalsKey(thread);
  const put = (np: Proposal) => qc.setQueryData<Proposal[]>(key, (old) => (old || []).map((x) => (x.id === np.id ? np : x)));

  const dirty = to.trim() !== p.to || subject !== p.subject || body !== p.body;
  const placeholders = [...new Set((subject + "\n" + body).match(PLACEHOLDER) || [])];
  const emailOk = isEmail(to.trim());
  const canSend = p.status === "proposed" && emailOk && subject.trim().length >= 3 && body.trim().length >= 20 && placeholders.length === 0 && !busy;

  const saveEdits = async () => {
    const np = await postJSON<Proposal>(`${base}/edit`, { thread, to: to.trim(), subject, body });
    put(np);
    return np;
  };
  const guarded = async (fn: () => Promise<unknown>) => {
    setBusy(true); setErr(null);
    try { await fn(); } catch (e: any) { setErr(e.message || "Something went wrong."); } finally { setBusy(false); }
  };
  const saveOnBlur = () => { if (p.status === "proposed" && dirty && emailOk && subject.trim().length >= 3 && body.trim().length >= 20) saveEdits().catch((e) => setErr(e.message)); };
  const send = () => guarded(async () => {
    const cur = dirty ? await saveEdits() : p;
    put(await postJSON<Proposal>(`${base}/confirm`, { thread, content_hash: cur.content_hash, demo_scenario: scenario }));
    qc.invalidateQueries({ queryKey: key });
  });
  const cancel = () => guarded(async () => {
    put(await postJSON<Proposal>(`${base}/cancel`, { thread }));
    qc.invalidateQueries({ queryKey: key });
  });

  const badge = STATUS_BADGE[p.status];
  const secs = p.send_at ? Math.max(0, Math.ceil((Date.parse(p.send_at) - now) / 1000)) : 0;
  const waiting = p.status === "sent" && p.replies.length === 0 && !!p.demo?.reply_due_at;

  return (
    <section id={`mail-${p.id}`} tabIndex={-1} aria-label={`Email to ${p.lender}`}
      className="rounded-2xl border border-sand-200 p-4 outline-none focus:ring-4 focus:ring-brand-100">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-[16px] font-semibold">{p.kind === "quote_request" ? "Rate quote request" : "Follow-up"} to {p.lender}</h3>
        <Badge className={cn("text-[11px]", badge.cls)}>{badge.label}</Badge>
        <span className="ml-auto text-xs text-ink-3">{when(p.created_at)}</span>
      </div>

      {p.status === "proposed" ? (
        <div className="mt-3 space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-[13px] font-semibold text-ink-2">To
              <input className={cn(field, "mt-0.5", to.trim() && !emailOk && "border-critical")} type="email" value={to} maxLength={254}
                aria-invalid={!!to.trim() && !emailOk} onChange={(e) => setTo(e.target.value)} onBlur={saveOnBlur} />
              {to.trim() && !emailOk && <span className="mt-0.5 block text-[11px] font-normal text-critical">Enter one valid email address.</span>}
            </label>
            <label className="block text-[13px] font-semibold text-ink-2">Subject
              <input className={cn(field, "mt-0.5")} value={subject} maxLength={150} onChange={(e) => setSubject(e.target.value.replace(/[\r\n]/g, " "))} onBlur={saveOnBlur} />
            </label>
          </div>
          <label className="block text-[13px] font-semibold text-ink-2">Message
            <textarea className={cn(area, "mt-0.5 min-h-52")} value={body} maxLength={4000} rows={9} onChange={(e) => setBody(e.target.value)} onBlur={saveOnBlur} />
          </label>
          <p className="text-xs text-ink-3">
            {p.source === "ai" ? "Written by AI using only the figures from your scenario." : "A standard template filled in with your figures."} Read it and edit anything before you send.
            It will not include your income, debts or other private details.
          </p>
          {p.note && <p className="text-sm text-warn-ink">{p.note}</p>}
          {placeholders.length > 0 && <p className="text-sm text-warn-ink" role="alert">Replace {placeholders.join(", ")} before sending. The Send button unlocks when the brackets are gone.</p>}
          <div className="flex flex-wrap items-end gap-3 border-t border-sand-100 pt-3">
            {status?.demo && (
              <label className="block text-[13px] font-semibold text-ink-2">Simulated lender replies
                <select className={cn(field, "mt-0.5 w-auto min-w-64")} value={scenario} onChange={(e) => setScenario(e.target.value)}>
                  {Object.entries(status.scenarios).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
                </select>
              </label>
            )}
            <Button onClick={send} disabled={!canSend}>{busy ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}Send email</Button>
            <Button variant="ghost" onClick={cancel} disabled={busy}>Discard</Button>
          </div>
        </div>
      ) : (
        <div className="mt-2 text-sm text-ink-2">
          <p><span className="text-ink-3">To</span> {p.to} <span className="mx-1 text-ink-3">·</span> <span className="text-ink-3">Subject</span> {p.subject}</p>
          <details className="mt-1"><summary className="cursor-pointer text-xs font-semibold text-brand-700">Show the email that was {p.status === "cancelled" ? "drafted" : "sent"}</summary>
            <p className="mt-1 whitespace-pre-line rounded-xl bg-sand-50 p-3 text-ink-3">{p.body}</p></details>
        </div>
      )}

      {p.status === "queued" && (
        <div className="mt-3 flex flex-wrap items-center gap-3 rounded-xl bg-brand-50 p-3 text-sm text-ink-2" role="status">
          <Loader2 className="size-4 animate-spin text-brand-700" />
          <span className="flex-1">{secs > 0 ? `Sending in ${secs}s. You can still undo it.` : "Sending…"}</span>
          {secs > 0 && <Button size="sm" variant="secondary" onClick={cancel} disabled={busy}><Undo2 className="size-4" />Undo</Button>}
        </div>
      )}
      {p.status === "sent" && (
        <p className="mt-3 flex items-center gap-2 text-sm text-ink-2" role="status">
          <MailCheck className="size-4 text-brand-700" />Sent at {when(p.sent_at)}.{status?.demo ? " Demo: nothing was delivered." : ""}
          {waiting && <><Loader2 className="ml-2 size-4 animate-spin text-ink-3" /><span className="text-ink-3">Waiting for the lender's reply…</span></>}
        </p>
      )}
      {p.status === "failed" && <p className="mt-3 text-sm text-critical" role="alert">{p.error || "This email couldn't be sent."}</p>}
      {err && <p className="mt-2 text-sm text-critical" role="alert">{err}</p>}

      {p.replies.map((r) => <ReplyView key={r.id} p={p} r={r} thread={thread} onApply={onApply} />)}

      {p.events.length > 0 && (
        <details className="mt-3">
          <summary className="flex cursor-pointer items-center gap-1 text-xs font-semibold text-ink-3"><Clock className="size-3.5" />Activity</summary>
          <ul className="mt-1 space-y-0.5 text-xs text-ink-3">{p.events.map((e, i) => <li key={i}><span className="tabular-nums">{when(e.at)}</span> · {e.what}</li>)}</ul>
        </details>
      )}
    </section>
  );
}

function ReplyView({ p, r, thread, onApply }: { p: Proposal; r: Reply; thread: string; onApply: (p: Proposal, changes: Change[]) => void }) {
  const qc = useQueryClient();
  const a: Analysis | null = r.analysis ? { ...r.analysis, source: "email" } : null;
  const [checked, setChecked] = useState<Record<string, boolean>>(() => Object.fromEntries((a?.changes || []).map((c) => [c.field, true])));
  const finish = async (apply: boolean) => {
    if (!apply || !a) return;
    onApply(p, a.changes.filter((c) => checked[c.field]));
    try {
      const np = await postJSON<Proposal>(`/api/mortgage/mail/proposals/${p.id}/replies/${r.id}/applied`, { thread });
      qc.setQueryData<Proposal[]>(proposalsKey(thread), (old) => (old || []).map((x) => (x.id === np.id ? np : x)));
    } catch { /* the offers were updated; only the "applied" mark failed */ }
  };
  return (
    <div className="mt-3 rounded-xl border border-sand-200 bg-white p-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Badge className="bg-amber-50 text-[11px] text-warn-ink">Lender replied</Badge>
        <span className="font-medium text-ink-2">{r.from}</span><span className="text-xs text-ink-3">{when(r.received_at)}</span>
        {r.applied && <Badge className="ml-auto bg-brand-50 text-[11px] text-brand-700"><Check className="mr-1 inline size-3" />Applied to your offers</Badge>}
      </div>
      <p className="mt-0.5 text-sm font-semibold">{r.subject}</p>
      <p className="mt-1 whitespace-pre-line text-[15px] text-ink-2">{r.body}</p>
      {a && !r.applied && (
        <AnalysisView a={a} checked={checked} setChecked={setChecked} finish={finish} skipText={null}
          heading="Terms in this reply. Untick any that look wrong, then add them to your offers."
          applyText={(n) => `Add ${n} term${n === 1 ? "" : "s"} to my offers`} />
      )}
      {a && r.applied && a.flags.length > 0 && <p className="mt-2 text-xs text-critical">This message had warning signs of a scam. Confirm by phone before acting on it.</p>}
      {!a && <p className="mt-2 flex items-center gap-1.5 text-sm text-ink-3"><Info className="size-4" />This reply couldn't be read automatically. Read it above and enter any new numbers by hand.</p>}
    </div>
  );
}
