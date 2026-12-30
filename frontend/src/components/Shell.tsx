import { useEffect, useState } from "react";
import { NavLink, Outlet, useLocation } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Building2, Calculator, Home, Lock, MapPinned, Sigma } from "lucide-react";
import { api, postJSON } from "@/lib/api";
import { Button, Dialog, DialogContent } from "./ui";
import { cn } from "@/lib/utils";
import { IS_EMBED } from "@/lib/embed";

const NAV = [
  { to: "/", label: "Home", icon: Home, end: true },
  { to: "/property", label: "Property Intelligence", icon: MapPinned },
  { to: "/condo", label: "Condo & HOA Risk", icon: Building2 },
  { to: "/financing", label: "Home financing", icon: Calculator },
  { to: "/model", label: "Model card", icon: Sigma },
];

export function Shell() {
  const loc = useLocation();
  const qc = useQueryClient();
  const [loginOpen, setLoginOpen] = useState(false);
  const status = useQuery({ queryKey: ["status"], queryFn: () => api("/api/status"), refetchInterval: 15000 });

  useEffect(() => {
    const h = () => setLoginOpen(true);
    window.addEventListener("auth-required", h);
    return () => window.removeEventListener("auth-required", h);
  }, []);
  // Braces matter: newer browsers return a Promise from scrollTo(), and React would call
  // an arrow's return value as the effect cleanup, crashing the app on the next navigation.
  useEffect(() => { window.scrollTo({ top: 0 }); }, [loc.pathname]);

  return (
    <div className="min-h-screen">
      <header hidden={IS_EMBED} className="no-print sticky top-0 z-[1500] border-b border-sand-200/80 bg-white/85 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-6xl items-center gap-4 px-4 sm:px-6">
          <NavLink to="/" className="flex items-center gap-2.5">
            <svg viewBox="0 0 32 32" className="size-9" aria-hidden><rect width="32" height="32" rx="9" fill="#0f766e" /><path d="M8 24V13l8-6 8 6v11h-5v-6h-6v6z" fill="#fef3c7" /></svg>
            <div className="hidden leading-tight sm:block">
              <div className="font-bold">Building Health</div>
              <div className="text-xs text-ink-3">Real estate risk intelligence</div>
            </div>
          </NavLink>
          <nav className="ml-2 flex flex-1 gap-1 overflow-x-auto" aria-label="Main">
            {NAV.map(({ to, label, icon: Icon, end }) => (
              <NavLink key={to} to={to} end={end}
                className={({ isActive }) => cn("flex h-10 shrink-0 items-center gap-2 rounded-xl px-3 text-sm font-semibold transition-colors",
                  isActive ? "bg-brand-50 text-brand-700" : "text-ink-3 hover:bg-sand-100 hover:text-ink")}>
                <Icon className="size-4" aria-hidden /><span className="hidden md:inline">{label}</span>
              </NavLink>
            ))}
          </nav>
          <span className={cn("hidden shrink-0 items-center gap-2 rounded-full px-3 py-1.5 text-xs font-semibold sm:inline-flex",
            status.data?.ollama ? "bg-brand-50 text-brand-700" : "bg-sand-100 text-warn-ink")}
            title={status.data?.ollama ? (status.data.models || []).join(", ") : "Showing cached results"}>
            <span className={cn("size-2 rounded-full", status.data?.ollama ? "bg-good animate-pulse" : "bg-warn")} />
            {status.data?.ollama ? "Local AI online" : "Demo mode"}
          </span>
        </div>
      </header>
      <Outlet />
      <footer hidden={IS_EMBED} className="no-print mx-auto max-w-6xl px-6 pb-10 text-center text-xs text-ink-3">
        Proof of concept · condo sector uses fictional buildings and synthetic training data · {!status.data ? "AI features use a language model" : !status.data.ollama ? "AI is offline, so cached demo results are shown" : status.data.backend === "gemini" ? "AI is provided by Google Gemini, so document text, photos and PDFs you analyze are sent to Google" : "AI runs on local models, condo documents never leave the network"} ·
        property research queries public government and OpenStreetMap data for the searched address only
      </footer>
      {IS_EMBED && loginOpen && <p className="mx-auto max-w-md p-6 text-center text-sm text-ink-2" role="alert">This embedded session has expired. Reload the page to start a new one.</p>}
      <LoginDialog open={loginOpen && !IS_EMBED} onDone={() => { setLoginOpen(false); qc.invalidateQueries(); }} />
    </div>
  );
}

function LoginDialog({ open, onDone }: { open: boolean; onDone: () => void }) {
  const [pass, setPass] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setErr("");
    try { await postJSON("/api/login", { passphrase: pass }); setPass(""); onDone(); }
    catch { setErr("That passphrase didn't work. Try again."); }
    finally { setBusy(false); }
  };
  return (
    <Dialog open={open}>
      <DialogContent title="Welcome" description="This proof-of-concept demo is protected. Enter the passphrase to continue."
        className="w-[min(92vw,420px)]" hideClose onEscapeKeyDown={(e) => e.preventDefault()} onPointerDownOutside={(e) => e.preventDefault()}>
        <form onSubmit={submit} className="space-y-3">
          <label className="block text-sm font-semibold text-ink-2" htmlFor="pass">Passphrase</label>
          <div className="relative">
            <Lock className="absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
            <input id="pass" type="password" autoFocus value={pass} onChange={(e) => setPass(e.target.value)} autoComplete="current-password"
              className="h-12 w-full rounded-xl border border-sand-300 pl-10 pr-3 text-base outline-none focus:border-brand-500 focus:ring-4 focus:ring-brand-100" />
          </div>
          {err && <p className="text-sm font-medium text-critical" role="alert">{err}</p>}
          <Button type="submit" className="w-full" disabled={busy || !pass}>{busy ? "Checking…" : "Continue"}</Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
