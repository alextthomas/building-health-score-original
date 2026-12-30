import { useRef, useState } from "react";
import { AlertTriangle, Check, Copy, ExternalLink, Loader2, Mail, Reply, ShieldAlert, Trash2, Upload } from "lucide-react";
import { api, postJSON } from "@/lib/api";
import { Badge, Button, Dialog, DialogContent, DialogTrigger } from "@/components/ui";
import { cn } from "@/lib/utils";
import { isEmail, toApiOffer, toFollowupOffer, type OfferForm, type ThreadItem } from "./offerModel";

/* Follow up with a lender by email. The app never sends or reads email: it drafts the message, the buyer sends
   it from their own mail account (so the lender sees the buyer's real address), and the buyer brings the reply
   back by pasting it or uploading a revised Loan Estimate. Nothing changes in the offer until the buyer confirms. */

type Goal = "ask_rate" | "lower_rate" | "match_offer" | "lock" | "fees" | "reply";
const GOALS: { key: Goal; label: string }[] = [
  { key: "ask_rate", label: "Ask for today's rate and an updated Loan Estimate" },
  { key: "lower_rate", label: "Ask to lower the rate, points or fees" },
  { key: "match_offer", label: "Ask them to match or beat another offer" },
  { key: "lock", label: "Ask about locking the rate" },
  { key: "fees", label: "Ask them to explain the fees" },
  { key: "reply", label: "Reply to their last message" },
];

export type Change = { field: string; label: string; old: unknown; new: unknown; old_display: string; new_display: string };
export type Analysis = {
  ai: boolean; summary: string | null; quote_type: string; changes: Change[]; not_verified: string[]; questions: string[];
  documents_requested: string[]; deadline: string | null; next_step: string | null; flags: string[]; note?: string;
  source: string; // "text" or the PDF's file name
};

const field = "h-10 w-full rounded-lg border border-sand-300 bg-white px-2.5 text-[15px] outline-none focus:border-brand-500 focus:ring-4 focus:ring-brand-100";
const area = "w-full rounded-lg border border-sand-300 bg-white p-3 text-[15px] leading-relaxed outline-none focus:border-brand-500 focus:ring-4 focus:ring-brand-100";
const LINK_LIMIT = 1900; // Gmail and Outlook web ignore very long compose links
const PLACEHOLDER = /\[[^\]\n]{1,40}\]/g;

export function mailLinks(to: string, subject: string, body: string) {
  const q = encodeURIComponent;
  return {
    mailto: `mailto:${to}?subject=${q(subject)}&body=${q(body.replace(/\r?\n/g, "\r\n"))}`,
    gmail: `https://mail.google.com/mail/?view=cm&fs=1&to=${q(to)}&su=${q(subject)}&body=${q(body)}`,
    outlook: `https://outlook.office.com/mail/deeplink/compose?to=${q(to)}&subject=${q(subject)}&body=${q(body)}`,
  };
}

const uid = () => Math.random().toString(36).slice(2);
const when = (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? "" : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }); };

export function Followup({ o, others, onChange, gemini }:
  { o: OfferForm; others: OfferForm[]; onChange: (p: Partial<OfferForm>) => void; gemini: boolean }) {
  const payload = toFollowupOffer(o);
  const thread = o.thread || [];
  const lastReply = [...thread].reverse().find((t) => t.kind === "reply");
  const rivals = others.filter((x) => toApiOffer(x));
  const ai = gemini ? "Google Gemini" : "this server's AI model";

  // 1. write
  const [goal, setGoal] = useState<Goal>("ask_rate");
  const [note, setNote] = useState("");
  const [buyer, setBuyer] = useState(() => localStorage.getItem("bh-buyer-name") || "");
  const [rivalId, setRivalId] = useState("");
  const [nameRival, setNameRival] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // 2. send
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [meta, setMeta] = useState<{ source: string; note: string | null } | null>(null);
  const [copied, setCopied] = useState(false);
  const [logged, setLogged] = useState(false);
  // 3. reply
  const [reply, setReply] = useState("");
  const [reading, setReading] = useState(false);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [checked, setChecked] = useState<Record<string, boolean>>({});
  const [done, setDone] = useState<string | null>(null);
  const [replyErr, setReplyErr] = useState<string | null>(null);
  const pdf = useRef<HTMLInputElement>(null);

  const email = o.contact_email.trim();
  const emailOk = isEmail(email);
  const placeholders = [...new Set((subject + "\n" + body).match(PLACEHOLDER) || [])];
  const links = emailOk && subject && body ? mailLinks(email, subject, body) : null;
  const tooLong = !!links && (links.gmail.length > LINK_LIMIT || links.outlook.length > LINK_LIMIT);
  const canSend = !!links && placeholders.length === 0;
  const rival = rivals.find((r) => r.id === rivalId) || null;

  const addToThread = (item: Omit<ThreadItem, "id" | "at">, extra: Partial<OfferForm> = {}) =>
    onChange({ ...extra, thread: [...thread, { id: uid(), at: new Date().toISOString(), ...item }].slice(-30) });

  const makeDraft = async () => {
    if (!payload) return;
    const message = goal === "reply" ? (reply.trim() || lastReply?.body || "").slice(0, 6000) : "";
    if (goal === "reply" && !message) { setErr("Paste the lender's message first, or save their reply below."); return; }
    const name = buyer.replace(/[\r\n<>[\]]/g, "").trim().slice(0, 60);
    localStorage.setItem("bh-buyer-name", name);
    setDrafting(true); setErr(null); setLogged(false); setCopied(false);
    try {
      const r = await postJSON("/api/mortgage/followup/draft", {
        offer: payload, goal, ...(note.trim() ? { note: note.trim().slice(0, 600) } : {}), ...(name ? { buyer_name: name } : {}),
        ...(goal === "match_offer" && rival ? { competing: [toApiOffer(rival)], name_competitor: nameRival } : {}),
        ...(goal === "reply" ? { lender_message: message } : {}),
      });
      setSubject(r.subject); setBody(r.body); setMeta({ source: r.source, note: r.note });
    } catch (e: any) { setErr(e.message || "Couldn't write the draft."); } finally { setDrafting(false); }
  };

  const copy = () => {
    navigator.clipboard?.writeText(`To: ${email}\nSubject: ${subject}\n\n${body}`).then(() => { setCopied(true); setTimeout(() => setCopied(false), 4000); }).catch(() => {});
  };
  const markSent = () => { addToThread({ kind: "sent", subject, body: body.slice(0, 6000) }); setLogged(true); };

  const analyzed = (r: any, source: string) => {
    setAnalysis({ ...r, source }); setDone(null);
    setChecked(Object.fromEntries((r.changes || []).map((c: Change) => [c.field, true])));
  };
  const readText = async () => {
    if (!payload) return;
    setReading(true); setReplyErr(null); setAnalysis(null);
    try { analyzed(await postJSON("/api/mortgage/followup/analyze", { offer: payload, reply_text: reply.trim() }), "text"); }
    catch (e: any) { setReplyErr(e.message || "Couldn't read that reply."); } finally { setReading(false); }
  };
  const readPdf = async (f: File) => {
    if (!payload) return;
    if (f.size > 10 * 1024 * 1024) { setReplyErr("That PDF is over 10 MB."); return; }
    setReading(true); setReplyErr(null); setAnalysis(null);
    try {
      const fd = new FormData(); fd.append("file", f); fd.append("offer", JSON.stringify(payload));
      analyzed(await api("/api/mortgage/followup/analyze-pdf", { method: "POST", body: fd }), f.name.slice(0, 80));
    } catch (e: any) { setReplyErr(e.message || "Couldn't read that PDF."); } finally { setReading(false); if (pdf.current) pdf.current.value = ""; }
  };

  const finish = (apply: boolean) => {
    if (!analysis) return;
    const patch: Partial<OfferForm> = {};
    const applied = apply ? analysis.changes.filter((c) => checked[c.field]) : [];
    for (const c of applied) (patch as any)[c.field] = String(c.new);
    if (applied.length) patch.unverified = (o.unverified || []).filter((k) => !applied.some((c) => c.field === k));
    const text = analysis.source === "text" ? reply.trim().slice(0, 6000) : `Revised Loan Estimate (${analysis.source})`;
    const summary = [analysis.summary, applied.length ? `Applied: ${applied.map((c) => `${c.label} ${c.old_display} to ${c.new_display}`).join("; ")}.` : null].filter(Boolean).join(" ");
    addToThread({ kind: "reply", body: text, summary: summary || undefined }, patch);
    setDone(applied.length ? `Updated ${applied.length} field${applied.length === 1 ? "" : "s"} in this offer. The comparison above now uses them.` : "Saved the reply to the conversation.");
    setAnalysis(null); setReply("");
  };

  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="secondary" size="sm" disabled={!payload} title={payload ? undefined : "Add the lender, loan amount and rate first"}>
          <Mail className="size-4" />Email this lender{thread.length > 0 && <Badge className="ml-1 bg-brand-50 text-[11px] text-brand-700">{thread.length}</Badge>}
        </Button>
      </DialogTrigger>
      <DialogContent title={`Email ${o.name || "this lender"}`}
        description="Draft a follow-up, send it from your own email, then bring the reply back here to update this offer.">
        <div className="space-y-5">
          <p className="rounded-xl bg-sand-100 px-4 py-3 text-sm text-ink-2">
            This app can't send or read email. It writes the message, opens it in <b>your</b> email so it comes from your own address, and reads the
            reply when you paste it in. Nothing in your offer changes until you confirm it.
          </p>

          {/* ---------------------------------------------------- 1 write */}
          <Block n={1} title="Write the email">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block text-[13px] font-semibold text-ink-2">Loan officer's name
                <input className={cn(field, "mt-0.5")} value={o.loan_officer} maxLength={120} placeholder="From page 3 of the Loan Estimate"
                  onChange={(e) => onChange({ loan_officer: e.target.value.replace(/[\r\n<>]/g, "") })} />
              </label>
              <label className="block text-[13px] font-semibold text-ink-2">Loan officer's email
                <input className={cn(field, "mt-0.5", email && !emailOk && "border-critical")} type="email" inputMode="email" value={o.contact_email} maxLength={254}
                  placeholder="name@lender.com" aria-invalid={!!email && !emailOk}
                  onChange={(e) => onChange({ contact_email: e.target.value.trim() })} />
                {email && !emailOk && <span className="mt-0.5 block text-[11px] font-normal text-critical">Enter one valid email address.</span>}
              </label>
              <label className="block text-[13px] font-semibold text-ink-2">Your name (for the signature)
                <input className={cn(field, "mt-0.5")} value={buyer} maxLength={60} onChange={(e) => setBuyer(e.target.value)} />
              </label>
              <label className="block text-[13px] font-semibold text-ink-2">What do you want to do?
                <select className={cn(field, "mt-0.5")} value={goal} onChange={(e) => setGoal(e.target.value as Goal)}>
                  {GOALS.map((g) => (
                    <option key={g.key} value={g.key} disabled={(g.key === "match_offer" && !rivals.length) || (g.key === "reply" && !lastReply && !reply.trim())}>
                      {g.label}{g.key === "match_offer" && !rivals.length ? " (add another offer first)" : g.key === "reply" && !lastReply && !reply.trim() ? " (no reply saved yet)" : ""}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {goal === "match_offer" && (
              <div className="mt-3 grid gap-2 sm:grid-cols-2">
                <label className="block text-[13px] font-semibold text-ink-2">Which offer do you hold?
                  <select className={cn(field, "mt-0.5")} value={rivalId} onChange={(e) => setRivalId(e.target.value)}>
                    <option value="">Choose…</option>
                    {rivals.map((r) => <option key={r.id} value={r.id}>{r.name} ({r.rate}%{r.apr ? `, APR ${r.apr}%` : ""})</option>)}
                  </select>
                </label>
                <label className="flex items-center gap-2 self-end pb-2 text-sm text-ink-2">
                  <input type="checkbox" className="size-4 accent-brand-600" checked={nameRival} onChange={(e) => setNameRival(e.target.checked)} />
                  Name that lender in the email
                </label>
              </div>
            )}
            <label className="mt-3 block text-[13px] font-semibold text-ink-2">Anything to add? (optional)
              <textarea className={cn(area, "mt-0.5 min-h-16")} value={note} maxLength={600} rows={2}
                placeholder={goal === "reply" ? "Your answers to their questions, e.g. I plan to close on January 15." : "e.g. I'd like to decide by Friday."}
                onChange={(e) => setNote(e.target.value)} />
            </label>
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <Button onClick={makeDraft} disabled={drafting || (goal === "match_offer" && !rival)}>
                {drafting ? <Loader2 className="size-4 animate-spin" /> : <Mail className="size-4" />}{subject ? "Write a new draft" : "Write the draft"}
              </Button>
              <span className="text-xs text-ink-3">The offer's numbers and your note are sent to {ai} to write the draft. Your email account is never connected.</span>
            </div>
            {err && <p className="mt-2 text-sm text-critical" role="alert">{err}</p>}
          </Block>

          {/* ---------------------------------------------------- 2 review + send */}
          {subject && (
            <Block n={2} title="Review and send">
              <label className="block text-[13px] font-semibold text-ink-2">Subject
                <input className={cn(field, "mt-0.5")} value={subject} maxLength={150} onChange={(e) => setSubject(e.target.value.replace(/[\r\n]/g, " "))} />
              </label>
              <label className="mt-3 block text-[13px] font-semibold text-ink-2">Message
                <textarea className={cn(area, "mt-0.5 min-h-56")} value={body} maxLength={4000} rows={10} onChange={(e) => setBody(e.target.value)} />
              </label>
              <p className="mt-1 text-xs text-ink-3">
                {meta?.source === "ai" ? `Written by ${ai} using only the numbers on your Loan Estimate.` : "A standard template, filled in with your Loan Estimate numbers."}{" "}
                Read it and edit anything before you send.
              </p>
              {meta?.note && <p className="mt-1 text-sm text-warn-ink">{meta.note}</p>}
              {placeholders.length > 0 && (
                <p className="mt-2 flex items-start gap-1.5 text-sm text-warn-ink"><AlertTriangle className="mt-0.5 size-4 shrink-0" />
                  Replace {placeholders.join(", ")} before sending. The send buttons unlock when the brackets are gone.</p>
              )}
              {!emailOk && <p className="mt-2 text-sm text-warn-ink">Enter the loan officer's email above to unlock the send buttons.</p>}
              <div className="mt-3 flex flex-wrap gap-2">
                <SendLink href={canSend ? links!.mailto : null}>Open in my email app</SendLink>
                <SendLink href={canSend && !tooLong ? links!.gmail : null} blank>Open in Gmail</SendLink>
                <SendLink href={canSend && !tooLong ? links!.outlook : null} blank>Open in Outlook</SendLink>
                <Button variant="secondary" size="sm" onClick={copy} disabled={!subject || !body}>
                  {copied ? <Check className="size-4" /> : <Copy className="size-4" />}{copied ? "Copied" : "Copy the email"}
                </Button>
              </div>
              {tooLong && <p className="mt-2 text-xs text-ink-3">This message is too long for a one-click Gmail or Outlook link. Use your email app, or copy it and paste it in.</p>}
              <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-sand-100 pt-3">
                <Button variant="ghost" size="sm" onClick={markSent} disabled={logged}><Check className="size-4" />{logged ? "Saved to the conversation" : "I sent it"}</Button>
                <span className="text-xs text-ink-3">{logged ? "When they answer, paste their reply below." : "Tap this after you send, so the conversation is saved with this offer."}</span>
              </div>
            </Block>
          )}

          {/* ---------------------------------------------------- 3 reply */}
          <Block n={subject ? 3 : 2} title="When they reply">
            <label className="block text-[13px] font-semibold text-ink-2">Paste the lender's reply
              <textarea className={cn(area, "mt-0.5 min-h-32")} value={reply} maxLength={15000} rows={5}
                placeholder="Copy the text of their email and paste it here." onChange={(e) => setReply(e.target.value)} />
            </label>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Button onClick={readText} disabled={reading || reply.trim().length < 20}>{reading ? <Loader2 className="size-4 animate-spin" /> : <Reply className="size-4" />}Read the reply</Button>
              <input ref={pdf} type="file" accept="application/pdf,.pdf" className="hidden" onChange={(e) => e.target.files?.[0] && readPdf(e.target.files[0])} />
              <Button variant="secondary" disabled={reading} onClick={() => pdf.current?.click()}><Upload className="size-4" />Or upload a revised Loan Estimate PDF</Button>
            </div>
            <p className="mt-1 text-xs text-ink-3">The reply text or PDF is sent to {ai} to read it, and isn't stored on the server.</p>
            {replyErr && <p className="mt-2 text-sm text-critical" role="alert">{replyErr}</p>}
            {done && <p className="mt-2 text-sm font-medium text-brand-700" role="status">{done}</p>}
            {analysis && <AnalysisView a={analysis} checked={checked} setChecked={setChecked} finish={finish} />}
          </Block>

          {/* ---------------------------------------------------- log */}
          {thread.length > 0 && (
            <Block title="Conversation" aside={<Button variant="ghost" size="sm" onClick={() => { if (confirm("Remove this conversation from your browser?")) onChange({ thread: [] }); }}><Trash2 className="size-4" />Clear</Button>}>
              <ul className="space-y-2">
                {thread.map((t) => (
                  <li key={t.id} className="rounded-xl border border-sand-200 p-3 text-sm">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge className={cn("text-[11px]", t.kind === "sent" ? "bg-brand-50 text-brand-700" : "bg-amber-50 text-warn-ink")}>{t.kind === "sent" ? "You sent" : "Lender replied"}</Badge>
                      <span className="text-xs text-ink-3">{when(t.at)}</span>
                      {t.subject && <span className="font-medium text-ink-2">{t.subject}</span>}
                    </div>
                    {t.summary && <p className="mt-1 text-ink-2">{t.summary}</p>}
                    <details className="mt-1"><summary className="cursor-pointer text-xs font-semibold text-brand-700">Show the message</summary>
                      <p className="mt-1 whitespace-pre-line text-ink-3">{t.body}</p></details>
                    {t.kind === "reply" && t.id === lastReply?.id && (
                      <Button variant="ghost" size="sm" className="mt-1" onClick={() => { setGoal("reply"); setErr(null); }}><Reply className="size-4" />Draft a reply to this</Button>
                    )}
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-xs text-ink-3">Saved in this browser only. Lender emails can contain personal details, so clear it when you're done.</p>
            </Block>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/* ---------------------------------------------------------------- pieces */

function Block({ n, title, children, aside }: { n?: number; title: string; children: React.ReactNode; aside?: React.ReactNode }) {
  return (
    <section className="rounded-2xl border border-sand-200 p-4">
      <div className="mb-3 flex items-center gap-2">
        {n != null && <span className="grid size-6 place-items-center rounded-full bg-brand-600 text-xs font-bold text-white" aria-hidden>{n}</span>}
        <h3 className="flex-1 text-[16px] font-semibold">{title}</h3>{aside}
      </div>
      {children}
    </section>
  );
}

function SendLink({ href, blank, children }: { href: string | null; blank?: boolean; children: React.ReactNode }) {
  if (!href) return <Button size="sm" disabled><Mail className="size-4" />{children}</Button>;
  return (
    <Button size="sm" asChild>
      <a href={href} {...(blank ? { target: "_blank", rel: "noopener noreferrer" } : {})}><Mail className="size-4" />{children}{blank && <ExternalLink className="size-3.5" />}</a>
    </Button>
  );
}

const QUOTE_NOTE: Record<string, string> = {
  firm: "An emailed quote isn't a Loan Estimate and isn't binding. Ask for an updated Loan Estimate before you rely on these terms.",
  estimate: "This sounds like a rough or conditional figure. Ask for an updated Loan Estimate before you rely on it.",
  none: "The lender didn't state new terms.",
  loan_estimate: "This is a Loan Estimate. After you apply it, compare it with your other offers above.",
};

export function AnalysisView({ a, checked, setChecked, finish, heading, applyText, skipText }:
  { a: Analysis; checked: Record<string, boolean>; setChecked: (v: Record<string, boolean>) => void; finish: (apply: boolean) => void;
    heading?: string; applyText?: (n: number) => string; skipText?: string | null }) {
  const picked = a.changes.filter((c) => checked[c.field]).length;
  return (
    <div className="mt-4 space-y-3 rounded-xl bg-sand-50 p-4" aria-live="polite">
      {a.flags.length > 0 && (
        <div className="rounded-xl border border-critical/40 bg-red-50 p-3 text-sm text-critical" role="alert">
          <b className="flex items-center gap-1.5"><ShieldAlert className="size-4" />Warning signs of a scam in this message</b>
          <ul className="mt-1 list-disc space-y-1 pl-5">{a.flags.map((f) => <li key={f}>{f}</li>)}</ul>
          <p className="mt-1">Don't act on it until you've confirmed by phone, using a number from the lender's official website or your Loan Estimate.</p>
        </div>
      )}
      {!a.ai && <p className="text-sm text-ink-2">{a.note} The checks above still ran.</p>}
      {a.summary && <p className="text-[15px] text-ink-2"><b>What they said:</b> {a.summary}</p>}
      {a.ai && <p className="text-xs text-ink-3">{QUOTE_NOTE[a.quote_type] || ""}</p>}

      {a.changes.length > 0 ? (
        <div>
          <p className="text-sm font-semibold text-ink-2">{heading ?? "Changes to this offer. Untick any that look wrong."}</p>
          <ul className="mt-1 divide-y divide-sand-100">
            {a.changes.map((c) => (
              <li key={c.field}>
                <label className="flex cursor-pointer items-center gap-2 py-2 text-[15px]">
                  <input type="checkbox" className="size-4 accent-brand-600" checked={!!checked[c.field]} onChange={(e) => setChecked({ ...checked, [c.field]: e.target.checked })} />
                  <span className="flex-1">{c.label}</span>
                  <span className="text-ink-3 line-through tabular-nums">{c.old_display}</span>
                  <span className="font-semibold tabular-nums">{c.new_display}</span>
                </label>
              </li>
            ))}
          </ul>
        </div>
      ) : a.ai && <p className="text-sm text-ink-3">No new numbers to apply.</p>}
      {a.not_verified.length > 0 && <p className="text-xs text-warn-ink">Left out because the number wasn't in the message: {a.not_verified.join(", ")}.</p>}

      {(a.questions.length > 0 || a.documents_requested.length > 0 || a.deadline || a.next_step) && (
        <div className="space-y-1 text-sm text-ink-2">
          {a.questions.length > 0 && <div><b>They asked:</b><ul className="list-disc pl-5">{a.questions.map((q) => <li key={q}>{q}</li>)}</ul></div>}
          {a.documents_requested.length > 0 && <div><b>Documents they want:</b><ul className="list-disc pl-5">{a.documents_requested.map((q) => <li key={q}>{q}</li>)}</ul>
            <span className="text-xs text-ink-3">Send documents only through the lender's secure portal.</span></div>}
          {a.deadline && <p><b>Deadline:</b> {a.deadline}</p>}
          {a.next_step && <p><b>Suggested next step:</b> {a.next_step}</p>}
        </div>
      )}

      <div className="flex flex-wrap gap-2 pt-1">
        {a.changes.length > 0 && <Button size="sm" disabled={picked === 0} onClick={() => finish(true)}><Check className="size-4" />{applyText ? applyText(picked) : `Apply ${picked} change${picked === 1 ? "" : "s"}`}</Button>}
        {skipText !== null && <Button size="sm" variant="secondary" onClick={() => finish(false)}>{skipText ?? (a.changes.length ? "Save the reply without applying" : "Save the reply")}</Button>}
      </div>
    </div>
  );
}
