import type { Subgraph, SearchResult } from "../../api/types.js";
import type { DirectoryEntry } from "./privacy/session.js";

const BASE = "/api";

export async function fetchNeighborhood(
  id: string,
  type = "Patient",
  maxNodes = 30,
  dateFrom?: string,
  dateTo?: string,
): Promise<Subgraph> {
  const params = new URLSearchParams({ id, type, maxNodes: String(maxNodes) });
  if (dateFrom) params.set("from", dateFrom);
  if (dateTo) params.set("to", dateTo);
  const res = await fetch(`${BASE}/graph/neighborhood?${params}`);
  if (!res.ok) throw new Error(`Failed to fetch neighborhood: ${res.status}`);
  return res.json();
}

export async function searchGraphNodes(
  query: string,
  limit = 10,
): Promise<SearchResult[]> {
  const params = new URLSearchParams({ q: query, limit: String(limit) });
  const res = await fetch(`${BASE}/graph/search?${params}`);
  if (!res.ok) throw new Error(`Failed to search: ${res.status}`);
  return res.json();
}

export interface ToolDeclaration {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export async function fetchToolDeclarations(): Promise<ToolDeclaration[]> {
  const res = await fetch(`${BASE}/tools`);
  if (!res.ok) throw new Error(`Failed to load tools: ${res.status}`);
  return res.json();
}

const TOOL_TIMEOUT_MS = 60_000;

/**
 * Runs one EHR tool on the hospital-side server. Arguments are real
 * (re-identified) values. Rejects after a minute, so a stuck query fails the
 * tool call instead of freezing the chat.
 */
export async function callTool(name: string, args: unknown): Promise<unknown> {
  const res = await fetch(`${BASE}/tools/${encodeURIComponent(name)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ args }),
    signal: AbortSignal.timeout(TOOL_TIMEOUT_MS),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return { error: data.error ?? `Tool ${name} failed (${res.status})` };
  return data.result;
}

export async function fetchPatientDirectory(): Promise<DirectoryEntry[]> {
  const res = await fetch(`${BASE}/patients/directory`);
  if (!res.ok) throw new Error(`Failed to load patient directory: ${res.status}`);
  return res.json();
}

export async function fetchClinicalVocabulary(): Promise<string[]> {
  const res = await fetch(`${BASE}/clinical-vocabulary`);
  if (!res.ok) throw new Error(`Failed to load clinical vocabulary: ${res.status}`);
  return res.json();
}

export async function saveDocument(filename: string, content: string): Promise<string> {
  const res = await fetch(`${BASE}/documents`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ filename, content }),
    signal: AbortSignal.timeout(TOOL_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Failed to save document: ${res.status}`);
  return (await res.json()).filename;
}

export async function fetchNodeCard(
  id: string,
  type: string,
  dateFrom?: string,
  dateTo?: string,
): Promise<Record<string, unknown>> {
  const params = new URLSearchParams({ id, type });
  if (dateFrom) params.set("from", dateFrom);
  if (dateTo) params.set("to", dateTo);
  const res = await fetch(`${BASE}/graph/card?${params}`);
  if (!res.ok) throw new Error(`Failed to fetch card: ${res.status}`);
  return res.json();
}
