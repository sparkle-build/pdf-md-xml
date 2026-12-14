// Types and calls for the Python API (src/webapp.py).

export interface Party {
  name: string; street: string; city: string; postcode: string; country: string; vat_id: string;
  tax_number?: string; email: string; contact_name?: string; phone?: string; contact_email?: string;
}
export interface Line { name: string; quantity: string; unit: string; unit_price: string; vat_category: string; vat_rate: string; description?: string }
export interface Allowance { reason: string; amount: string; percent: string; base: string; vat_category: string; vat_rate: string; charge: string }
export interface Invoice {
  [key: string]: unknown;
  seller: Partial<Party>; buyer: Partial<Party>; lines: Partial<Line>[]; allowances?: Partial<Allowance>[];
  totals?: Record<string, string>;
}
export type Level = "error" | "warning" | "information";
export interface Message { source: string; level: Level; text: string; code: string; location: string }
export interface Validation {
  scenario: string | null; accepted: boolean; recommendation: string;
  counts: Record<Level, number>; messages: Message[];
}
export interface Result {
  id?: string; filename?: string; invoice: Invoice; notes: string[];
  validation: Validation | null; original_validation?: Validation | null;
  engine?: string; source_text?: string;
}
export type Engine = "auto" | "layout" | "docling";
export interface Engines { docling: boolean }

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(url, init);
  const j = await r.json();
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j as T;
}

export const upload = (file: File, engine: Engine) => {
  const fd = new FormData();
  fd.append("file", file);
  fd.append("engine", engine);
  return call<Result>("/api/upload", { method: "POST", body: fd });
};

export const rebuild = (invoice: Invoice) =>
  call<Result>("/api/build", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ invoice }) });

export const engines = () => call<Engines>("/api/engines");

export const artifactUrl = (id: string, what: "pdf" | "xml" | "report" | "report-xml" | "original-report", download = false) =>
  `/api/${id}/${what}${download ? "?download=1" : ""}`;
