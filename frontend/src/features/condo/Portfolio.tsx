import { useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { motion } from "framer-motion";
import { ArrowRight, Building2, FileUp, Plus, RefreshCw, UploadCloud } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { Page, ScoreRing, rise, stagger } from "@/components/common";
import { Badge, Button, Card, Dialog, DialogContent, Skeleton, StatusBadge } from "@/components/ui";
import { cn, pct } from "@/lib/utils";

export const CONDO_BAND = { green: "good", amber: "warn", red: "critical" } as const;
export const CONDO_LABEL = { green: "Low risk", amber: "Elevated risk", red: "High risk" } as const;

export function CondoPortfolio() {
  const q = useQuery({ queryKey: ["buildings"], queryFn: () => api<any[]>("/api/buildings") });
  const [open, setOpen] = useState(false);
  const list = q.data || [];
  const done = list.filter((b) => b.analyzed);
  const stats = [
    { l: "Buildings in queue", v: list.length },
    { l: "Average health score", v: done.length ? Math.round(done.reduce((s, b) => s + b.score, 0) / done.length) : "—" },
    { l: "High risk", v: done.filter((b) => b.band === "red").length },
    { l: "Not Fannie-eligible as submitted", v: done.filter((b) => (b.fannie || "").startsWith("Not eligible")).length },
  ];
  return (
    <Page>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="text-sm font-semibold uppercase tracking-wide text-ink-3">Condo & HOA Risk · lender review queue</div>
          <h1 className="mt-1 text-3xl font-bold tracking-tight sm:text-4xl">Building portfolio</h1>
          <p className="mt-2 max-w-2xl text-ink-2">AI reads each association's documents, proves every fact with a citation, inspects photos and forecasts special-assessment risk.</p>
        </div>
        <Button onClick={() => setOpen(true)}><Plus className="size-4" />Add a building</Button>
      </div>

      <motion.div variants={stagger} initial="hidden" animate="show" className="mt-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {stats.map((s) => <motion.div key={s.l} variants={rise} className="rounded-2xl bg-white p-5 shadow-soft"><div className="text-sm text-ink-3">{s.l}</div><div className="mt-1 text-3xl font-bold">{s.v}</div></motion.div>)}
      </motion.div>

      <motion.div variants={stagger} initial="hidden" animate="show" className="mt-6 grid gap-4 md:grid-cols-2 lg:grid-cols-3">
        {q.isLoading && [0, 1, 2].map((i) => <Skeleton key={i} className="h-64" />)}
        {list.map((b) => (
          <motion.div key={b.id} variants={rise} whileHover={{ y: -4 }} transition={{ type: "spring", stiffness: 300, damping: 24 }}>
            <Card className="flex h-full flex-col p-5 transition-shadow hover:shadow-lift">
              <div className="flex items-center gap-4">
                {b.analyzed ? <ScoreRing score={b.score} size={88} stroke={9} /> : <div className="grid size-[88px] place-items-center rounded-full bg-sand-100"><Building2 className="size-8 text-ink-3" /></div>}
                <div className="min-w-0">
                  <h2 className="truncate text-lg font-bold">{b.short}</h2>
                  <p className="line-clamp-2 text-sm text-ink-3">{b.address}</p>
                  {b.analyzed && <StatusBadge band={CONDO_BAND[b.band as keyof typeof CONDO_BAND]} className="mt-2">{CONDO_LABEL[b.band as keyof typeof CONDO_LABEL]}</StatusBadge>}
                </div>
              </div>
              {b.analyzed ? (
                <div className="mt-4 grid grid-cols-2 gap-2 text-sm">
                  <div className="rounded-xl bg-sand-50 p-3"><div className="text-ink-3">Special assessment risk</div><div className="text-lg font-bold">{pct(b.sa_probability)}</div></div>
                  <div className="rounded-xl bg-sand-50 p-3"><div className="text-ink-3">Serious red flags</div><div className="text-lg font-bold">{b.flags}</div></div>
                  <div className="col-span-2 rounded-xl bg-sand-50 p-3"><div className="text-ink-3">Fannie Mae review</div><div className="font-semibold">{b.fannie}</div></div>
                </div>
              ) : <p className="mt-4 text-sm text-ink-3">{b.documents} documents · {b.photos} photos · not analyzed yet</p>}
              <div className="mt-auto flex gap-2 pt-4">
                {b.analyzed && <Button asChild className="flex-1"><Link to={`/condo/${b.id}`}>Open report<ArrowRight className="size-4" /></Link></Button>}
                <Button asChild variant={b.analyzed ? "secondary" : "primary"} className={cn(!b.analyzed && "flex-1")}>
                  <Link to={`/condo/analyze/${b.id}`}><RefreshCw className="size-4" />{b.analyzed ? "Re-run" : "Analyze with AI"}</Link>
                </Button>
              </div>
            </Card>
          </motion.div>
        ))}
        <motion.button variants={rise} onClick={() => setOpen(true)}
          className="flex min-h-64 flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-sand-300 text-ink-3 transition hover:border-brand-500 hover:text-brand-700 cursor-pointer">
          <UploadCloud className="size-9" aria-hidden /><span className="font-semibold">Add a building</span><span className="text-sm">Drop the HOA document package</span>
        </motion.button>
      </motion.div>
      <UploadDialog open={open} onOpenChange={setOpen} />
    </Page>
  );
}

function UploadDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const nav = useNavigate();
  const [files, setFiles] = useState<File[]>([]);
  const [photos, setPhotos] = useState<File[]>([]);
  const [drag, setDrag] = useState(false);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const addFiles = (list: FileList | null) => {
    const arr = Array.from(list || []);
    setFiles((f) => [...f, ...arr.filter((x) => x.type === "application/pdf" || x.name.toLowerCase().endsWith(".pdf"))]);
    setPhotos((p) => [...p, ...arr.filter((x) => x.type.startsWith("image/"))]);
  };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setErr(""); setBusy(true);
    const fd = new FormData(form.current!);
    fd.delete("files"); fd.delete("photos");
    files.forEach((f) => fd.append("files", f));
    photos.forEach((p) => fd.append("photos", p));
    if (!fd.get("coastal")) fd.set("coastal", "false");
    try {
      const r = await fetch("/api/buildings", { method: "POST", body: fd, credentials: "same-origin" });
      if (r.status === 401) { window.dispatchEvent(new Event("auth-required")); throw new ApiError(401, "Please enter the passphrase"); }
      const j = await r.json();
      if (!r.ok) throw new Error(j.detail || "Upload failed");
      onOpenChange(false); nav(`/condo/analyze/${j.id}`);
    } catch (x: any) { setErr(x.message); } finally { setBusy(false); }
  };
  const input = "h-11 w-full rounded-xl border border-sand-300 px-3 outline-none focus:border-brand-500 focus:ring-4 focus:ring-brand-100";
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Add a building" description="Upload the association's budget, reserve study, minutes, insurance and engineering reports. Photos are optional.">
        <form ref={form} onSubmit={submit} className="space-y-4">
          <label className="block text-sm font-semibold">Association name<input name="name" required maxLength={120} className={cn(input, "mt-1")} placeholder="Ocean Crest Condominium Association" /></label>
          <div className="grid gap-3 sm:grid-cols-[1fr_100px]">
            <label className="block text-sm font-semibold">Address<input name="address" maxLength={200} className={cn(input, "mt-1")} /></label>
            <label className="block text-sm font-semibold">State<input name="state" maxLength={2} className={cn(input, "mt-1 uppercase")} placeholder="FL" /></label>
          </div>
          <label className="flex items-center gap-2 text-sm font-medium"><input type="checkbox" name="coastal" value="true" className="size-4 accent-brand-600" />Coastal location</label>
          <div onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
            onDrop={(e) => { e.preventDefault(); setDrag(false); addFiles(e.dataTransfer.files); }}
            className={cn("rounded-2xl border-2 border-dashed p-8 text-center transition", drag ? "border-brand-500 bg-brand-50" : "border-sand-300 bg-sand-50")}>
            <FileUp className="mx-auto size-9 text-brand-600" aria-hidden />
            <p className="mt-2 font-semibold">Drag PDFs and photos here</p>
            <label className="mt-2 inline-block cursor-pointer text-sm font-semibold text-brand-700 underline">or browse files
              <input type="file" multiple accept="application/pdf,image/*" className="sr-only" onChange={(e) => addFiles(e.target.files)} /></label>
          </div>
          {(files.length > 0 || photos.length > 0) && (
            <div className="flex flex-wrap gap-2">
              {files.map((f) => <Badge key={f.name}>{f.name}</Badge>)}
              {photos.map((f) => <Badge key={f.name} className="bg-brand-50 text-brand-700">{f.name}</Badge>)}
            </div>
          )}
          {err && <p className="text-sm font-medium text-critical" role="alert">{err}</p>}
          <Button type="submit" className="w-full" disabled={busy || !files.length}>{busy ? "Uploading…" : `Upload ${files.length || ""} document${files.length === 1 ? "" : "s"} & analyze`}</Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
