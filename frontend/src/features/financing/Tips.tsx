import { ExternalLink, Landmark, Scale, ShieldCheck } from "lucide-react";
import { Card } from "@/components/ui";

/* The three "Find a lender" cards from the original mortgage-agent page, each with its official link. */
const TIPS = [
  { icon: ShieldCheck, title: "Check a lender's license", href: "https://www.nmlsconsumeraccess.org/", link: "NMLS Consumer Access",
    text: "Every loan officer must be licensed. Look them up by name or NMLS ID before you share documents. The NMLS ID is on page 3 of the Loan Estimate." },
  { icon: Landmark, title: "See who lends near you", href: "https://ffiec.cfpb.gov/data-browser/", link: "HMDA Data Browser (CFPB)",
    text: "Public HMDA records show which lenders handle the most home loans in each county, and how often they deny them. The search below ranks them for you." },
  { icon: Scale, title: "Compare offers fairly", href: "https://www.consumerfinance.gov/owning-a-home/", link: "CFPB: Buying a house",
    text: "Ask each lender for a Loan Estimate on the same day. Compare the rate, the APR and page 2, section A (origination charges). The comparison below does the math." },
];

export function LenderTips() {
  return (
    <section aria-labelledby="lender-tips">
      <h2 id="lender-tips" className="text-2xl font-bold tracking-tight">Choosing a lender</h2>
      <p className="mt-1 max-w-3xl text-ink-2">Get quotes from at least three lenders. Pre-approvals differ by lender because each adds its own rules on top of the program limits above.</p>
      <div className="mt-4 grid gap-4 md:grid-cols-3">
        {TIPS.map(({ icon: Icon, title, text, href, link }) => (
          <Card key={title} className="flex flex-col p-5">
            <div className="flex items-center gap-2 text-[17px] font-semibold"><Icon className="size-5 text-brand-700" aria-hidden />{title}</div>
            <p className="mt-2 flex-1 text-sm text-ink-3">{text}</p>
            <a href={href} target="_blank" rel="noopener noreferrer" className="mt-3 inline-flex items-center gap-1 text-sm font-semibold text-brand-700 underline">
              {link}<ExternalLink className="size-3.5" aria-hidden /></a>
          </Card>
        ))}
      </div>
    </section>
  );
}
