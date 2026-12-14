// What the tools hand to the in-chat view (MCP Apps structuredContent). Kept small: no report HTML, no PDF bytes
// (the view fetches the PDF through the app-only tool read_invoice_pdf when it shows the preview).
export interface Finding { level: "error" | "warning" | "information"; code: string; text: string; source: string }
export interface Verdict { accepted: boolean; scenario: string; findings: Finding[] }
export interface Check {
  label: string;
  kosit: Verdict | null;
  kositError: string;
  kositInfo: string;
  app: Verdict;
  agree: boolean | null;
  differences: string[];
}
export interface Totals { net: string; vat: string; gross: string; prepaid: string; payable: string; currency: string }
/** one invoice in the folder table or the overview; xml is empty when no XRechnung was written */
export interface Row {
  file: string; xml: string; number: string; seller: string;
  kosit: string; app: string; agree: string; errors: string; payable: string; hint: string;
  /** labels of the fields the errors point at */
  missing?: string;
}
export interface ViewData {
  kind: "invoice" | "validation" | "folder" | "overview" | "scan" | "error";
  title: string;
  message?: string;
  /** the XRechnung XML next to the invoice: pass it back to build_xrechnung as file to update it in place */
  xml?: string;
  files?: string[];
  pdf?: string;
  checks?: Check[];
  notes?: string[];
  totals?: Totals;
  invoice?: Record<string, unknown>;
  rows?: Row[];
  /** the overview page (Uebersicht.html) */
  board?: string;
}
