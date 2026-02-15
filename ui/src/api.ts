// ui/src/api.ts
export const API_BASE = "http://127.0.0.1:8000";

export type Project = {
  id: string;
  name: string;
  description?: string | null;
  workdir: string;
  entrypoint: string;
  python: string;
  env: Record<string, string>;
  created_at: string;
  updated_at: string;

  // status fields (from GET /projects)
  status: "running" | "stopped" | "exited";
  pid?: number | null;
  exit_code?: number | null;
  log_path?: string | null;
};

export type LogsResponse = {
  project_id: string;
  log_path: string;
  lines: string[];
};

export type Run = {
  id: number;
  project_id: string;
  pid?: number | null;
  started_at: string; // UTC ISO
  finished_at?: string | null;
  exit_code?: number | null;
  log_path?: string | null;
};

/** Small, user-friendly error with HTTP status and short body preview */
export class ApiError extends Error {
  status?: number;
  url?: string;
  details?: string;

  constructor(message: string, opts?: { status?: number; url?: string; details?: string }) {
    super(message);
    this.name = "ApiError";
    this.status = opts?.status;
    this.url = opts?.url;
    this.details = opts?.details;
  }
}

function normalizeBodyPreview(text: string, maxLen = 300) {
  const t = (text ?? "").toString().replace(/\s+/g, " ").trim();
  if (!t) return "";
  return t.length > maxLen ? t.slice(0, maxLen) + "…" : t;
}

function isJsonResponse(res: Response) {
  const ct = res.headers.get("content-type") || "";
  return ct.includes("application/json");
}

/**
 * Core request helper:
 * - timeout (default 8s)
 * - robust json/text handling
 * - concise errors (no huge HTML stack traces in UI)
 */
async function request<T>(path: string, init?: RequestInit & { timeoutMs?: number }): Promise<T> {
  const url = `${API_BASE}${path}`;
  const timeoutMs = init?.timeoutMs ?? 8000;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url, {
      ...init,
      signal: controller.signal,
      headers: {
        ...(init?.headers || {}),
        // only set JSON header if we are sending a body or explicitly want it
        ...(init?.body ? { "Content-Type": "application/json" } : {}),
      },
    });

    // 204 No Content
    if (res.status === 204) return undefined as unknown as T;

    if (!res.ok) {
      // Try to read body (could be JSON or text)
      let details = "";
      try {
        if (isJsonResponse(res)) {
          const j: any = await res.json();
          details = normalizeBodyPreview(typeof j === "string" ? j : JSON.stringify(j));
        } else {
          details = normalizeBodyPreview(await res.text());
        }
      } catch {
        // ignore body parse errors
      }

      const msg = `${res.status} ${res.statusText}` + (details ? `: ${details}` : "");
      throw new ApiError(msg, { status: res.status, url, details });
    }

    // Successful response: parse JSON if possible, else return text as any
    if (isJsonResponse(res)) {
      return (await res.json()) as T;
    }

    // If backend returns plain text (rare), still handle it gracefully
    const txt = await res.text();
    return txt as unknown as T;
  } catch (e: any) {
    // Abort / network errors: make them short and stable
    if (e?.name === "AbortError") {
      throw new ApiError(`timeout after ${timeoutMs}ms`, { url });
    }
    if (e instanceof ApiError) throw e;

    const message = e?.message ? String(e.message) : String(e);
    // Typical fetch error: "Failed to fetch"
    throw new ApiError(message, { url });
  } finally {
    clearTimeout(timer);
  }
}

export const api = {
  listProjects: () => request<Project[]>("/projects"),

  startProject: (id: string) =>
    request<any>(`/projects/${id}/start`, { method: "POST" }),

  stopProject: (id: string) =>
    request<any>(`/projects/${id}/stop`, { method: "POST" }),

  getLogs: (id: string, tail = 200) =>
    request<LogsResponse>(`/projects/${id}/logs?tail=${tail}`, { timeoutMs: 15000 }),

  listRuns: (projectId?: string, limit = 200) => {
    const qs = new URLSearchParams();
    if (projectId) qs.set("project_id", projectId);
    qs.set("limit", String(limit));
    return request<Run[]>(`/runs?${qs.toString()}`);
  },
};
