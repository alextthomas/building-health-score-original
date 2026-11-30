import { Link } from "react-router-dom";
import { motion } from "framer-motion";
import { ArrowRight, Building2, FileSearch, MapPinned, ShieldCheck, Sparkles, Sliders } from "lucide-react";
import { Page, rise, stagger } from "@/components/common";

const SECTORS = [
  {
    to: "/property", icon: MapPinned, tone: "from-brand-50 to-white", iconBg: "bg-brand-600",
    kicker: "For home buyers & agents", title: "Property Intelligence",
    body: "Type any US address. We research flood zones, natural hazards, crime, schools, everyday errands and noise, then explain what it means for you.",
    bullets: ["Answer in about a minute", "Your priorities, your score", "Every fact linked to its public source"],
    cta: "Research an address",
  },
  {
    to: "/condo", icon: Building2, tone: "from-sand-100 to-white", iconBg: "bg-ink",
    kicker: "For lenders & insurers", title: "Condo & HOA Risk",
    body: "Upload an association's documents. AI reads every page, proves each fact with a citation, inspects photos and forecasts special-assessment risk.",
    bullets: ["Fannie Mae 2027 reserve rule checks", "Click any claim to see the source page", "Explainable risk forecast"],
    cta: "Open condo portfolio",
  },
];
const HOW = [
  { icon: FileSearch, title: "We gather the facts", body: "Public records and documents, from FEMA, the FBI, the Census, schools, maps and HOA filings." },
  { icon: ShieldCheck, title: "We check our work", body: "Every number carries its source. Anything the AI can't prove is left out." },
  { icon: Sliders, title: "You decide what matters", body: "Set your priorities and see a score built around you, not a one-size grade." },
];

export function Home() {
  return (
    <Page>
      <motion.section variants={stagger} initial="hidden" animate="show" className="pt-6 text-center sm:pt-12">
        <motion.span variants={rise} className="inline-flex items-center gap-2 rounded-full bg-white px-3 py-1.5 text-sm font-semibold text-brand-700 shadow-soft">
          <Sparkles className="size-4" aria-hidden /> AI real estate risk intelligence
        </motion.span>
        <motion.h1 variants={rise} className="mx-auto mt-5 max-w-3xl text-4xl font-bold tracking-tight sm:text-5xl">
          Know what you're buying into <span className="text-brand-600">before</span> you sign.
        </motion.h1>
        <motion.p variants={rise} className="mx-auto mt-4 max-w-2xl text-lg text-ink-2">
          One platform that reads the documents and the public record, so buyers, agents, lenders and insurers see the risk early.
        </motion.p>
      </motion.section>

      <motion.div variants={stagger} initial="hidden" animate="show" className="mt-10 grid gap-5 md:grid-cols-2">
        {SECTORS.map((s) => (
          <motion.div key={s.to} variants={rise} whileHover={{ y: -4 }} transition={{ type: "spring", stiffness: 300, damping: 24 }}>
            <Link to={s.to} className={`group flex h-full flex-col rounded-3xl border border-sand-200 bg-gradient-to-br ${s.tone} p-7 shadow-soft transition-shadow hover:shadow-lift`}>
              <div className={`grid size-14 place-items-center rounded-2xl ${s.iconBg} text-white shadow-soft`}><s.icon className="size-7" aria-hidden /></div>
              <div className="mt-5 text-sm font-semibold uppercase tracking-wide text-ink-3">{s.kicker}</div>
              <h2 className="mt-1 text-2xl font-bold">{s.title}</h2>
              <p className="mt-3 text-[15px] leading-relaxed text-ink-2">{s.body}</p>
              <ul className="mt-4 space-y-2">
                {s.bullets.map((b) => <li key={b} className="flex items-center gap-2 text-[15px] text-ink-2"><span className="size-1.5 rounded-full bg-brand-500" />{b}</li>)}
              </ul>
              <span className="mt-7 inline-flex items-center gap-2 font-semibold text-brand-700">
                {s.cta}<ArrowRight className="size-4 transition-transform group-hover:translate-x-1" aria-hidden />
              </span>
            </Link>
          </motion.div>
        ))}
      </motion.div>

      <motion.section variants={stagger} initial="hidden" whileInView="show" viewport={{ once: true }} className="mt-14">
        <h2 className="text-center text-xl font-bold">How it works</h2>
        <div className="mt-6 grid gap-4 sm:grid-cols-3">
          {HOW.map((h, i) => (
            <motion.div key={h.title} variants={rise} className="rounded-2xl bg-white p-6 shadow-soft">
              <div className="flex items-center gap-3">
                <span className="grid size-10 place-items-center rounded-xl bg-brand-50 text-brand-700"><h.icon className="size-5" aria-hidden /></span>
                <span className="text-sm font-semibold text-ink-3">Step {i + 1}</span>
              </div>
              <h3 className="mt-3 text-lg font-semibold">{h.title}</h3>
              <p className="mt-1 text-[15px] text-ink-2">{h.body}</p>
            </motion.div>
          ))}
        </div>
      </motion.section>
    </Page>
  );
}
