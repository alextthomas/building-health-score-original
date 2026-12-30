/* Each browser gets a random conversation id for its outbox. It is not an account: it only keeps this browser's
   drafts and replies apart from everyone else's, so treat the drafts as visible to anyone with the passphrase until
   real sign-in exists (see ARCHITECTURE.md). */
const KEY = "bh-mail-thread";
const OK = /^[a-z0-9]{8,40}$/;

export function mailThreadId(): string {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved && OK.test(saved)) return saved;
    const id = Array.from(crypto.getRandomValues(new Uint8Array(14)), (b) => (b % 36).toString(36)).join("");
    localStorage.setItem(KEY, id);
    return id;
  } catch {
    return "t" + Math.random().toString(36).slice(2, 14).padEnd(11, "0"); // storage blocked: works until the page reloads
  }
}

export const BUYER_KEY = "bh-buyer-name";
export const getBuyerName = () => { try { return (localStorage.getItem(BUYER_KEY) || "").replace(/[\r\n<>[\]]/g, "").trim().slice(0, 60); } catch { return ""; } };
export const setBuyerName = (v: string) => { try { localStorage.setItem(BUYER_KEY, v.replace(/[\r\n<>[\]]/g, "").slice(0, 60)); } catch { /* ignore */ } };
