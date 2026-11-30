import { useEffect, useRef, useState } from "react";
import { api } from "./api";

export type StreamEvent = { step: string; status: string; message: string; progress?: number; demo?: boolean; result_id?: string };
export type StepRow = StreamEvent & { key: number };

/** Subscribes to an SSE analysis stream. Collapses "running" rows into their result (one row per unit of work). */
export function useEventStream(url: string | null, onComplete?: (e: StreamEvent) => void) {
  const [rows, setRows] = useState<StepRow[]>([]);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const keyRef = useRef(0);
  const cb = useRef(onComplete);
  cb.current = onComplete;

  useEffect(() => {
    if (!url) return;
    setRows([]); setDone(false); setError(null);
    const es = new EventSource(url);
    es.onmessage = (m) => {
      const e: StreamEvent = JSON.parse(m.data);
      setRows((prev) => {
        const last = prev[prev.length - 1];
        if (last && last.status === "running" && last.step === e.step && e.status !== "running") {
          return [...prev.slice(0, -1), { ...e, key: last.key }];
        }
        const closed = last && last.status === "running" ? [...prev.slice(0, -1), { ...last, status: "done" }] : prev;
        return [...closed, { ...e, key: ++keyRef.current }];
      });
      if (e.step === "complete") { setDone(true); es.close(); cb.current?.(e); }
      if (e.step === "error") { setError(e.message); es.close(); }
    };
    es.onerror = () => {
      es.close();
      api("/api/status").catch(() => {});
      api("/api/property").catch(() => {}); // triggers the login dialog if the session expired
    };
    return () => es.close();
  }, [url]);

  return { rows, done, error };
}
