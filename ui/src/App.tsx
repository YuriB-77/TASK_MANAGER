import { useEffect, useMemo, useRef, useState } from "react";

import { api } from "./api";
import type { Project, Run } from "./api";

/* ================= helpers ================= */

function StatusBadge({ status }: { status: Project["status"] }) {
  const label =
    status === "running" ? "RUNNING" :
    status === "exited"  ? "EXITED"  :
    "STOPPED";

  return (
    <span
      style={{
        padding: "2px 8px",
        border: "1px solid #999",
        borderRadius: 999,
        fontSize: 12,
      }}
    >
      {label}
    </span>
  );
}

function fmtKZ(iso?: string | null) {
  if (!iso) return "-";
  const d = new Date(iso);
  return d.toLocaleString("ru-RU", {
    timeZone: "Asia/Almaty",
    hour12: false,
  });
}

/* ================= App ================= */

export default function App() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [runs, setRuns] = useState<Run[]>([]);
  const [logs, setLogs] = useState<string[]>([]);
  const [logsPath, setLogsPath] = useState("");

  const [selectedId, setSelectedId] = useState<string | null>(null);

  const [loading, setLoading] = useState(false);
  const [backendOk, setBackendOk] = useState(true);
  const [err, setErr] = useState<string | null>(null);

  // защита от параллельных refresh (polling race)
  const refreshingRef = useRef(false);

  const selected = useMemo(
    () => projects.find((p) => p.id === selectedId) ?? null,
    [projects, selectedId]
  );

  const projectNameById = useMemo(() => {
    const m = new Map<string, string>();
    for (const p of projects) m.set(p.id, p.name);
    return m;
  }, [projects]);

  /* ================= data ================= */

  async function refresh() {
    if (refreshingRef.current) return;

    refreshingRef.current = true;
    setLoading(true);

    try {
      const [projectsData, runsData] = await Promise.all([
        api.listProjects(),
        api.listRuns(undefined, 200),
      ]);

      setProjects(projectsData);
      setRuns(runsData);
      setBackendOk(true);

      // если выбран проект — мягко обновляем логи
      if (selectedId) {
        try {
          const lr = await api.getLogs(selectedId, 200);
          setLogs(lr.lines ?? []);
          setLogsPath(lr.log_path ?? "");
        } catch {
          // логов может не быть — это нормально
        }
      }
    } catch {
      // важно: никаких throw, никаких красных экранов
      setBackendOk(false);
    } finally {
      setLoading(false);
      refreshingRef.current = false;
    }
  }

  async function start(id: string) {
    setErr(null);
    try {
      await api.startProject(id);
      await refresh();
    } catch (e: any) {
      setErr(e?.message ?? String(e));
    }
  }

  async function stop(id: string) {
    setErr(null);
    try {
      await api.stopProject(id);
      await refresh();
    } catch (e: any) {
      setErr(e?.message ?? String(e));
    }
  }

  async function openLogs(id: string) {
    setSelectedId(id);
    setErr(null);

    try {
      const lr = await api.getLogs(id, 200);
      setLogs(lr.lines ?? []);
      setLogsPath(lr.log_path ?? "");
    } catch (e: any) {
      setLogs([]);
      setLogsPath("");
      setErr(e?.message ?? String(e));
    }
  }

  /* ================= lifecycle ================= */

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 5000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ================= render ================= */

  return (
    <div
      style={{
        maxWidth: 1100,
        margin: "0 auto",
        padding: 16,
        fontFamily:
          "system-ui, -apple-system, Segoe UI, Roboto, sans-serif",
      }}
    >
      <h2 style={{ marginTop: 0 }}>Task Manager UI</h2>

      <div
        style={{
          display: "flex",
          gap: 12,
          alignItems: "center",
          marginBottom: 12,
        }}
      >
        <button onClick={refresh} disabled={loading}>
          {loading ? "Refreshing..." : "Refresh"}
        </button>

        {!backendOk && (
          <span style={{ color: "#666", fontSize: 12 }}>
            backend temporarily unavailable (auto-retry)
          </span>
        )}

        {err && <div style={{ color: "crimson" }}>{err}</div>}
      </div>

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "1fr 420px",
          gap: 16,
        }}
      >
        {/* ================= projects ================= */}
        <div>
          <div
            style={{
              border: "1px solid #ddd",
              borderRadius: 8,
              overflow: "hidden",
            }}
          >
            <table
              style={{
                width: "100%",
                borderCollapse: "collapse",
                color: "#444",
              }}
            >
              <thead>
                <tr style={{ background: "#f6f6f6", color: "#777" }}>
                  <th style={{ textAlign: "left", padding: 10 }}>Name</th>
                  <th style={{ textAlign: "left", padding: 10 }}>Status</th>
                  <th style={{ textAlign: "left", padding: 10 }}>PID</th>
                  <th style={{ textAlign: "left", padding: 10 }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {projects.map((p) => (
                  <tr key={p.id} style={{ borderTop: "1px solid #eee" }}>
                    <td style={{ padding: 10 }}>
                      <div style={{ fontWeight: 600 }}>{p.name}</div>
                      <div style={{ fontSize: 12, opacity: 0.8 }}>
                        {p.entrypoint}
                      </div>
                    </td>

                    <td style={{ padding: 10 }}>
                      <StatusBadge status={p.status} />
                      {p.status === "exited" &&
                        typeof p.exit_code === "number" && (
                          <span
                            style={{
                              marginLeft: 8,
                              fontSize: 12,
                              opacity: 0.8,
                            }}
                          >
                            code={p.exit_code}
                          </span>
                        )}
                    </td>

                    <td
                      style={{
                        padding: 10,
                        fontFamily:
                          "ui-monospace, Menlo, monospace",
                      }}
                    >
                      {p.pid ?? "-"}
                    </td>

                    <td
                      style={{
                        padding: 10,
                        display: "flex",
                        gap: 8,
                      }}
                    >
                      <button
                        onClick={() => start(p.id)}
                        disabled={p.status === "running"}
                      >
                        Start
                      </button>
                      <button
                        onClick={() => stop(p.id)}
                        disabled={p.status !== "running"}
                      >
                        Stop
                      </button>
                      <button onClick={() => openLogs(p.id)}>
                        Logs
                      </button>
                    </td>
                  </tr>
                ))}

                {projects.length === 0 && (
                  <tr>
                    <td colSpan={4} style={{ padding: 12, opacity: 0.8 }}>
                      No projects yet. Create via Swagger for now.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {/* ================= runs ================= */}
          <div
            style={{
              marginTop: 16,
              border: "1px solid #ddd",
              borderRadius: 8,
              overflow: "hidden",
            }}
          >
            <div
              style={{
                background: "#f6f6f6",
                padding: 10,
                fontWeight: 700,
                color: "#555",
              }}
            >
              runs_gmt+5 (history)
            </div>

            <table
              style={{
                width: "100%",
                borderCollapse: "collapse",
              }}
            >
              <thead>
                <tr style={{ background: "#fafafa", color: "#777" }}>
                  <th style={{ textAlign: "left", padding: 10 }}>
                    When (GMT+5)
                  </th>
                  <th style={{ textAlign: "left", padding: 10 }}>
                    Project
                  </th>
                  <th style={{ textAlign: "left", padding: 10 }}>
                    PID
                  </th>
                  <th style={{ textAlign: "left", padding: 10 }}>
                    Exit
                  </th>
                </tr>
              </thead>
              <tbody>
                {runs.map((r) => (
                  <tr key={r.id} style={{ borderTop: "1px solid #eee" }}>
                    <td
                      style={{
                        padding: 10,
                        fontFamily:
                          "ui-monospace, Menlo, monospace",
                      }}
                    >
                      <div>start: {fmtKZ(r.started_at)}</div>
                      <div>finish: {fmtKZ(r.finished_at)}</div>
                    </td>

                    <td style={{ padding: 10 }}>
                      <div style={{ fontWeight: 600 }}>
                        {projectNameById.get(r.project_id) ??
                          "(unknown project)"}
                      </div>
                      <div
                        style={{
                          fontSize: 12,
                          opacity: 0.75,
                          fontFamily:
                            "ui-monospace, Menlo, monospace",
                        }}
                      >
                        {r.project_id}
                      </div>
                    </td>

                    <td style={{ padding: 10 }}>
                      {r.pid ?? "-"}
                    </td>
                    <td style={{ padding: 10 }}>
                      {r.exit_code ?? "-"}
                    </td>
                  </tr>
                ))}

                {runs.length === 0 && (
                  <tr>
                    <td colSpan={4} style={{ padding: 12, opacity: 0.8 }}>
                      No runs yet (start a project).
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <div style={{ marginTop: 10, fontSize: 12, opacity: 0.75 }}>
            API:{" "}
            <span
              style={{
                fontFamily: "ui-monospace, Menlo, monospace",
              }}
            >
              http://127.0.0.1:8000
            </span>
          </div>
        </div>

        {/* ================= logs ================= */}
        <div
          style={{
            border: "1px solid #ddd",
            borderRadius: 8,
            padding: 12,
          }}
        >
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 8,
            }}
          >
            <div style={{ fontWeight: 700 }}>
              Logs{selected ? `: ${selected.name}` : ""}
            </div>

            {selectedId && (
              <button
                onClick={() => openLogs(selectedId)}
                style={{ fontSize: 12 }}
              >
                Reload logs
              </button>
            )}
          </div>

          <div style={{ marginTop: 8, fontSize: 12, opacity: 0.7 }}>
            {logsPath ? (
              <div>File: {logsPath}</div>
            ) : (
              <div>Select a project → Logs</div>
            )}
          </div>

          <pre
            style={{
              marginTop: 10,
              height: 420,
              overflow: "auto",
              background: "#0b0b0b",
              color: "#eaeaea",
              padding: 12,
              borderRadius: 8,
              fontSize: 12,
            }}
          >
            {logs.length ? logs.join("\n") : ""}
          </pre>
        </div>
      </div>
    </div>
  );
}
