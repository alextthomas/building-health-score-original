import { useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import { Bot, Loader2, Mail, RotateCcw, Send } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { getBuyerName, setBuyerName } from "./mailThread";
import { proposalsKey } from "./Outbox";
import { postJSON } from "@/lib/api";
import { Badge, Button, Card, CardHeader } from "@/components/ui";
import { cn } from "@/lib/utils";
import type { EngineInput } from "./model";

type Msg = { role: "user" | "assistant"; text: string; tools?: string[]; error?: boolean; proposals?: string[] };
const TOOL_LABEL: Record<string, string> = {
  estimate_preapproval: "Ran the calculator", find_lenders: "Searched HMDA lenders", check_lender_letter: "Checked a letter", compare_offers: "Compared your offers", propose_email: "Drafted an email (not sent)",
};
const SUGGEST = [
  "Based on my numbers, what can I afford?",
  "Would FHA get me more than conventional?",
  "How much would paying off my car loan help?",
  "I'd like to email a lender to ask for a rate quote.",
];
// Gemini sometimes adds Markdown despite the prompt; show plain text
const plain = (s: string) => s.replace(/\*\*(.+?)\*\*/g, "$1").replace(/^\s*[*-]\s+/gm, "• ");

/** Chat with the Gemini assistant. Every number it gives comes from the same engine as the calculator. */
export function Assistant({ inputs, offers, horizonYears, available, thread }:
  { inputs: EngineInput; offers: Record<string, unknown>[]; horizonYears: number; available: boolean; thread: string }) {
  const qc = useQueryClient();
  const [name, setName] = useState(getBuyerName);
  const jump = (id: string) => {   // bring the draft card (in the outbox below) into view and focus it
    const el = document.getElementById(`mail-${id}`);
    el?.scrollIntoView({ behavior: "smooth", block: "center" });
    el?.focus({ preventScroll: true });
  };
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [text, setText] = useState("");
  const [useMine, setUseMine] = useState(true);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  // scroll the chat box (not the page) to the newest message; skip on first render
  useEffect(() => {
    const el = box.current;
    if (el && msgs.length) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [msgs.length, busy]);

  const send = async (q: string) => {
    q = q.trim();
    if (!q || busy) return;
    const history = [...msgs.filter((m) => !m.error), { role: "user" as const, text: q }];
    setMsgs((m) => [...m, { role: "user", text: q }]); setText(""); setBusy(true);
    try {
      const r = await postJSON("/api/mortgage/chat", {
        messages: history.slice(-20).map(({ role, text }) => ({ role, text: text.slice(0, 4000) })),
        ...(useMine ? { calculator_inputs: inputs, ...(offers.length ? { offers, offers_horizon_years: horizonYears } : {}) } : {}),
        thread_id: thread, ...(name.trim() ? { buyer_name: name.trim() } : {}),
      });
      setMsgs((m) => [...m, { role: "assistant", text: r.reply || "(no answer)", tools: r.tools_used, proposals: r.proposals }]);
      if (r.proposals?.length) qc.invalidateQueries({ queryKey: proposalsKey(thread) });
    } catch (e: any) {
      setMsgs((m) => [...m, { role: "assistant", text: e.message || "Something went wrong.", error: true }]);
    } finally { setBusy(false); }
  };

  return (
    <Card>
      <CardHeader icon={<Bot className="size-5" />} title="Ask the financing assistant"
        subtitle="Gemini answers in plain language; every dollar figure comes from the calculator's engine"
        right={msgs.length > 0 && <Button variant="ghost" size="sm" onClick={() => setMsgs([])}><RotateCcw className="size-4" />New chat</Button>} />
      {!available ? (
        <p className="px-6 pb-6 text-sm text-ink-3">The assistant needs the Gemini AI backend, which isn't turned on for this server. The calculator and lender search above still work.</p>
      ) : (
        <>
          <div ref={box} className="max-h-[28rem] min-h-40 space-y-3 overflow-y-auto px-6" aria-live="polite">
            {msgs.length === 0 && <div className="flex flex-wrap gap-2">{[...SUGGEST, ...(offers.length > 1 ? ["Which of my offers is cheapest, and are the points worth it?"] : [])].map((s) => <Button key={s} variant="secondary" size="sm" onClick={() => send(s)}>{s}</Button>)}</div>}
            {msgs.map((m, i) => (
              <motion.div key={i} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} className={cn("max-w-[88%]", m.role === "user" && "ml-auto")}>
                <div className={cn("whitespace-pre-line rounded-2xl px-4 py-3 text-[15px] leading-relaxed",
                  m.role === "user" ? "bg-brand-600 text-white" : m.error ? "bg-red-50 text-critical" : "bg-sand-100 text-ink-2")}>
                  {m.role === "assistant" ? plain(m.text) : m.text}
                </div>
                {!!m.tools?.length && <div className="mt-1 flex flex-wrap gap-1">{[...new Set(m.tools)].map((t) => <Badge key={t} className="bg-brand-50 text-[11px] text-brand-700">{TOOL_LABEL[t] || t}</Badge>)}</div>}
                {!!m.proposals?.length && (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {m.proposals.map((id, i) => (
                      <Button key={id} size="sm" onClick={() => jump(id)}><Mail className="size-4" />Review draft {m.proposals!.length > 1 ? i + 1 : ""} (not sent)</Button>
                    ))}
                  </div>
                )}
              </motion.div>
            ))}
            {busy && <div className="flex items-center gap-2 text-sm text-ink-3"><Loader2 className="size-4 animate-spin" />Thinking… lender searches can take a few seconds.</div>}
          </div>
          <form onSubmit={(e) => { e.preventDefault(); send(text); }} className="mx-6 mt-4 flex gap-2">
            <input value={text} onChange={(e) => setText(e.target.value)} maxLength={2000} aria-label="Message"
              placeholder="e.g. I make 85k, 20k down, 700 credit. What can I get?"
              className="h-12 flex-1 rounded-xl border border-sand-300 px-4 outline-none focus:border-brand-500 focus:ring-4 focus:ring-brand-100" />
            <Button type="submit" disabled={busy || !text.trim()}><Send className="size-4" />Send</Button>
          </form>
          <label className="mx-6 mb-5 mt-2 flex items-center gap-2 text-sm text-ink-3">
            <input type="checkbox" className="size-4 accent-brand-600" checked={useMine} onChange={(e) => setUseMine(e.target.checked)} />
            Let the assistant see the numbers in my calculator{offers.length ? " and my Loan Estimates" : ""}
          </label>
          <p className="mx-6 mb-5 -mt-2 text-xs text-ink-3">Messages{useMine ? ` and ${offers.length ? "calculator and offer" : "calculator"} numbers` : ""} are sent to Google Gemini to answer. Don't include account numbers or your SSN.</p>
          <label className="mx-6 mb-3 flex flex-wrap items-center gap-2 text-sm text-ink-3">Your name, for email signatures
            <input value={name} maxLength={60} onChange={(e) => { setName(e.target.value); setBuyerName(e.target.value); }}
              className="h-9 w-56 rounded-lg border border-sand-300 px-2.5 text-[15px] text-ink outline-none focus:border-brand-500 focus:ring-4 focus:ring-brand-100" />
          </label>
          <p className="mx-6 mb-5 text-xs text-ink-3">The assistant can draft emails to lenders but never sends them: you read each draft and press Send yourself.</p>
        </>
      )}
    </Card>
  );
}
