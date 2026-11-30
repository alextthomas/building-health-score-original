/* shadcn-style primitives on Radix (accessible keyboard/focus handling built in). */
import * as React from "react";
import * as TabsP from "@radix-ui/react-tabs";
import * as DialogP from "@radix-ui/react-dialog";
import * as SliderP from "@radix-ui/react-slider";
import * as TooltipP from "@radix-ui/react-tooltip";
import * as ToggleGroupP from "@radix-ui/react-toggle-group";
import * as AccordionP from "@radix-ui/react-accordion";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { AlertTriangle, CheckCircle2, ChevronDown, HelpCircle, OctagonAlert, X, AlertCircle } from "lucide-react";
import { cn, type Band, BAND_COLOR, BAND_INK } from "@/lib/utils";

/* ---------- Button ---------- */
const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 rounded-xl font-semibold transition-all active:scale-[.98] disabled:opacity-50 disabled:pointer-events-none cursor-pointer",
  {
    variants: {
      variant: {
        primary: "bg-brand-600 text-white shadow-soft hover:bg-brand-700 hover:shadow-lift",
        secondary: "bg-white text-ink border border-sand-300 hover:border-brand-500 hover:text-brand-700",
        ghost: "text-ink-2 hover:bg-sand-100",
        soft: "bg-brand-50 text-brand-700 hover:bg-brand-100",
      },
      size: { sm: "h-9 px-3 text-sm", md: "h-11 px-5 text-[15px]", lg: "h-14 px-7 text-base" },
    },
    defaultVariants: { variant: "primary", size: "md" },
  },
);
export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}
export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(({ className, variant, size, asChild, ...p }, ref) => {
  const C = asChild ? Slot : "button";
  return <C ref={ref} className={cn(buttonVariants({ variant, size }), className)} {...p} />;
});

/* ---------- Card ---------- */
export function Card({ className, ...p }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("rounded-2xl border border-sand-200 bg-white shadow-soft", className)} {...p} />;
}
export function CardHeader({ title, subtitle, icon, right }: { title: React.ReactNode; subtitle?: React.ReactNode; icon?: React.ReactNode; right?: React.ReactNode }) {
  return (
    <div className="flex items-start gap-3 px-6 pt-5 pb-3">
      {icon && <div className="mt-0.5 grid size-9 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-700">{icon}</div>}
      <div className="min-w-0 flex-1">
        <h3 className="text-[17px] font-semibold leading-tight">{title}</h3>
        {subtitle && <p className="mt-0.5 text-sm text-ink-3">{subtitle}</p>}
      </div>
      {right}
    </div>
  );
}

/* ---------- Badges ---------- */
export function Badge({ className, ...p }: React.HTMLAttributes<HTMLSpanElement>) {
  return <span className={cn("inline-flex items-center gap-1 rounded-full bg-sand-100 px-2.5 py-0.5 text-xs font-semibold text-ink-2", className)} {...p} />;
}
const BAND_ICON = { good: CheckCircle2, warn: AlertCircle, serious: AlertTriangle, critical: OctagonAlert };
/** Status = color + icon + label (never color alone). */
export function StatusBadge({ band, children, className }: { band: Band; children: React.ReactNode; className?: string }) {
  const Icon = BAND_ICON[band];
  return (
    <span className={cn("inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold", className)}
      style={{ background: `color-mix(in oklab, ${BAND_COLOR[band]} 16%, white)`, color: BAND_INK[band] }}>
      <Icon className="size-3.5" style={{ color: BAND_COLOR[band] }} aria-hidden />{children}
    </span>
  );
}

/* ---------- Tabs ---------- */
export const Tabs = TabsP.Root;
export function TabsList({ className, ...p }: React.ComponentProps<typeof TabsP.List>) {
  return <TabsP.List className={cn("flex gap-1 overflow-x-auto rounded-2xl bg-sand-100 p-1.5", className)} {...p} />;
}
export function TabsTrigger({ className, ...p }: React.ComponentProps<typeof TabsP.Trigger>) {
  return (
    <TabsP.Trigger
      className={cn("flex h-11 shrink-0 items-center gap-2 rounded-xl px-4 text-[15px] font-semibold text-ink-3 transition-all hover:text-ink",
        "data-[state=active]:bg-white data-[state=active]:text-ink data-[state=active]:shadow-soft cursor-pointer", className)} {...p} />
  );
}
export const TabsContent = TabsP.Content;

/* ---------- Dialog / Sheet ---------- */
export const Dialog = DialogP.Root;
export const DialogTrigger = DialogP.Trigger;
export const DialogClose = DialogP.Close;
export function DialogContent({ className, children, title, description, side, hideClose, ...p }:
  React.ComponentProps<typeof DialogP.Content> & { title: string; description?: string; side?: "right"; hideClose?: boolean }) {
  return (
    <DialogP.Portal>
      <DialogP.Overlay className="fixed inset-0 z-[2000] bg-ink/40 backdrop-blur-[2px] data-[state=open]:animate-in" />
      <DialogP.Content
        className={cn("fixed z-[2001] bg-white shadow-lift outline-none",
          side === "right"
            ? "inset-y-0 right-0 w-full max-w-xl overflow-y-auto rounded-l-3xl p-6"
            : "left-1/2 top-1/2 max-h-[92vh] w-[min(92vw,880px)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-3xl p-6",
          className)} {...p}>
        <div className="mb-4 flex items-start gap-4">
          <div className="flex-1">
            <DialogP.Title className="text-xl font-semibold">{title}</DialogP.Title>
            {description && <DialogP.Description className="mt-1 text-sm text-ink-3">{description}</DialogP.Description>}
          </div>
          {!hideClose && <DialogP.Close className="grid size-10 place-items-center rounded-full hover:bg-sand-100 cursor-pointer" aria-label="Close"><X className="size-5" /></DialogP.Close>}
        </div>
        {children}
      </DialogP.Content>
    </DialogP.Portal>
  );
}

/* ---------- Slider ---------- */
export function Slider({ className, ...p }: React.ComponentProps<typeof SliderP.Root>) {
  return (
    <SliderP.Root className={cn("relative flex h-7 w-full touch-none select-none items-center", className)} {...p}>
      <SliderP.Track className="relative h-2 grow overflow-hidden rounded-full bg-sand-200">
        <SliderP.Range className="absolute h-full rounded-full bg-brand-500" />
      </SliderP.Track>
      <SliderP.Thumb className="block size-6 cursor-grab rounded-full border-2 border-brand-600 bg-white shadow-soft transition-transform hover:scale-110 active:cursor-grabbing" aria-label={p["aria-label"] as string} />
    </SliderP.Root>
  );
}

/* ---------- Tooltip + jargon term ---------- */
export const TooltipProvider = TooltipP.Provider;
export function Tip({ content, children }: { content: React.ReactNode; children: React.ReactNode }) {
  return (
    <TooltipP.Root delayDuration={150}>
      <TooltipP.Trigger asChild>{children}</TooltipP.Trigger>
      <TooltipP.Portal>
        <TooltipP.Content sideOffset={6} className="z-[3000] max-w-xs rounded-xl bg-ink px-3 py-2 text-[13px] leading-snug text-white shadow-lift">
          {content}<TooltipP.Arrow className="fill-ink" />
        </TooltipP.Content>
      </TooltipP.Portal>
    </TooltipP.Root>
  );
}
export const GLOSSARY: Record<string, string> = {
  SFHA: "Special Flood Hazard Area: FEMA's high-risk flood zone (1% chance of flooding each year). Lenders require flood insurance here.",
  BFE: "Base Flood Elevation: the height floodwater is expected to reach in a 1%-chance flood. Homes built above it pay less for flood insurance.",
  NRI: "FEMA National Risk Index: rates 18 natural hazards for every US census tract, from Very Low to Very High.",
  "percent funded": "How much money the association has saved versus what it should have saved for future repairs. Under 30% is weak; over 70% is strong.",
  "special assessment": "A one-time bill owners must pay when the association's savings can't cover a repair.",
  "fit score": "Your personal score: each section is weighted by the priorities you choose.",
};
export function Term({ k, children }: { k: keyof typeof GLOSSARY | string; children?: React.ReactNode }) {
  return (
    <Tip content={GLOSSARY[k] || k}>
      <button type="button" className="inline-flex items-center gap-0.5 border-b border-dashed border-ink-3/60 text-left font-medium cursor-help">
        {children || k}<HelpCircle className="size-3.5 text-ink-3" aria-hidden />
      </button>
    </Tip>
  );
}

/* ---------- Toggle group (persona presets) ---------- */
export function ToggleGroup({ className, ...p }: React.ComponentProps<typeof ToggleGroupP.Root>) {
  return <ToggleGroupP.Root className={cn("flex flex-wrap gap-2", className)} {...(p as any)} />;
}
export function ToggleItem({ className, ...p }: React.ComponentProps<typeof ToggleGroupP.Item>) {
  return (
    <ToggleGroupP.Item
      className={cn("inline-flex h-10 items-center gap-2 rounded-full border border-sand-300 bg-white px-4 text-sm font-semibold text-ink-2 transition-all cursor-pointer",
        "hover:border-brand-500 data-[state=on]:border-brand-600 data-[state=on]:bg-brand-600 data-[state=on]:text-white data-[state=on]:shadow-soft", className)} {...p} />
  );
}

/* ---------- Accordion ---------- */
export const Accordion = AccordionP.Root;
export function AccordionItem({ value, trigger, children, className }: { value: string; trigger: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <AccordionP.Item value={value} className={cn("border-b border-sand-200 last:border-0", className)}>
      <AccordionP.Header>
        <AccordionP.Trigger className="group flex w-full items-center gap-3 py-4 text-left cursor-pointer">
          <div className="min-w-0 flex-1">{trigger}</div>
          <ChevronDown className="size-5 shrink-0 text-ink-3 transition-transform group-data-[state=open]:rotate-180" aria-hidden />
        </AccordionP.Trigger>
      </AccordionP.Header>
      <AccordionP.Content className="overflow-hidden pb-4 text-[15px] leading-relaxed text-ink-2">{children}</AccordionP.Content>
    </AccordionP.Item>
  );
}

/* ---------- Skeleton ---------- */
export function Skeleton({ className }: { className?: string }) {
  return <div className={cn("animate-pulse rounded-xl bg-sand-200/70", className)} />;
}
