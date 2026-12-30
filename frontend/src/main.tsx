import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HashRouter, Route, Routes } from "react-router-dom";
import { EmbedBridge } from "@/lib/embed";
import "./index.css";
import { Shell } from "@/components/Shell";
import { TooltipProvider } from "@/components/ui";
import { Home } from "@/features/home/Home";
import { PropertySearch } from "@/features/property/Search";
import { PropertyResearch } from "@/features/property/Research";
import { PropertyReport } from "@/features/property/Report";
import { CondoPortfolio } from "@/features/condo/Portfolio";
import { CondoAnalyze } from "@/features/condo/Analyze";
import { CondoReport } from "@/features/condo/Report";
import { ModelCard } from "@/features/model/ModelCard";
import { Financing } from "@/features/financing/Financing";

const qc = new QueryClient({
  defaultOptions: { queries: { retry: (n, e: any) => e?.status !== 401 && e?.status !== 404 && n < 2, staleTime: 30_000, refetchOnWindowFocus: false } },
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={qc}>
      <TooltipProvider>
        <HashRouter>
          <EmbedBridge />
          <Routes>
            <Route element={<Shell />}>
              <Route index element={<Home />} />
              <Route path="property" element={<PropertySearch />} />
              <Route path="property/research/:id" element={<PropertyResearch />} />
              <Route path="property/:id" element={<PropertyReport />} />
              <Route path="condo" element={<CondoPortfolio />} />
              <Route path="condo/analyze/:id" element={<CondoAnalyze />} />
              <Route path="condo/:id" element={<CondoReport />} />
              <Route path="financing" element={<Financing />} />
              <Route path="model" element={<ModelCard />} />
              <Route path="*" element={<Home />} />
            </Route>
          </Routes>
        </HashRouter>
      </TooltipProvider>
    </QueryClientProvider>
  </StrictMode>,
);
