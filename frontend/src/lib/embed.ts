import { useEffect } from "react";
import { useLocation, useNavigate } from "react-router-dom";

/** True when the app is loaded from /embed (inside a host site's iframe). */
export const IS_EMBED = window.location.pathname === "/embed";

const VIEWS: Record<string, string> = { home: "/", property: "/property", condo: "/condo", financing: "/financing" };

/** Origin of the host page, taken from the referrer. Messages go only there, never to "*". */
function hostOrigin(): string | null {
  try { return document.referrer ? new URL(document.referrer).origin : null; } catch { return null; }
}

function tell(msg: Record<string, unknown>) {
  const o = hostOrigin();
  if (o && window.parent !== window) window.parent.postMessage({ source: "building-health", ...msg }, o);
}

/**
 * Embed-only behaviour, rendered once inside the router:
 *  - opens the page named by ?view= (home, property, condo, financing) when no page is chosen yet
 *  - reports content height, so the host can size the iframe, and page changes
 * Host messages: none are accepted. The host controls the page through the iframe URL.
 */
export function EmbedBridge() {
  const nav = useNavigate();
  const loc = useLocation();

  useEffect(() => {
    if (!IS_EMBED) return;
    const q = new URLSearchParams(window.location.search);
    const view = VIEWS[q.get("view") ?? ""];
    if (view && loc.pathname === "/") {
      const address = q.get("address");
      nav(view === "/property" && address ? `/property?address=${encodeURIComponent(address.slice(0, 200))}` : view, { replace: true });
    }
    tell({ type: "ready" });
  }, []);  // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!IS_EMBED) return;
    tell({ type: "navigate", path: loc.pathname });
  }, [loc.pathname]);

  useEffect(() => {
    if (!IS_EMBED) return;
    let last = 0;
    const send = () => {
      const h = Math.ceil(document.documentElement.scrollHeight);
      if (h !== last) { last = h; tell({ type: "height", height: h }); }
    };
    const ro = new ResizeObserver(send);
    ro.observe(document.body);
    send();
    return () => ro.disconnect();
  }, []);

  return null;
}
