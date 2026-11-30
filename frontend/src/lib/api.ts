/** Thin fetch wrapper. A 401 broadcasts "auth-required" so the shell can show the passphrase dialog. */
export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function api<T = any>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(path, { credentials: "same-origin", ...init });
  if (r.status === 401) {
    window.dispatchEvent(new Event("auth-required"));
    throw new ApiError(401, "Please enter the passphrase");
  }
  if (!r.ok) {
    const body = await r.json().catch(() => ({}));
    throw new ApiError(r.status, body.detail || r.statusText);
  }
  return r.json();
}

export const postJSON = <T = any>(path: string, body: unknown) =>
  api<T>(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
