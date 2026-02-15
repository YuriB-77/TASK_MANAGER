from fastapi import FastAPI, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel, Field
from datetime import datetime
from typing import Dict, Optional
from uuid import uuid4
import subprocess
import os
import sqlite3
import json
from pathlib import Path
from dataclasses import dataclass
from fastapi.middleware.cors import CORSMiddleware


app = FastAPI(title="Task Manager API", version="0.3.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# -------------------------
# Models
# -------------------------
class ProjectCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    description: Optional[str] = Field(default=None, max_length=1000)
    workdir: str = Field(..., min_length=1, max_length=500)
    entrypoint: str = Field(..., min_length=1, max_length=500)
    python: str = Field(default="python3", min_length=1, max_length=200)
    env: Dict[str, str] = Field(default_factory=dict)

class Project(ProjectCreate):
    id: str
    created_at: str
    updated_at: str

class ProjectWithStatus(Project):
    status: str               # "running" | "stopped" | "exited"
    pid: Optional[int] = None
    exit_code: Optional[int] = None
    log_path: Optional[str] = None
# -------------------------
# In-memory storage
# -------------------------
LOGS_DIR = Path("./logs")

@dataclass
class RunningInfo:
    process: subprocess.Popen
    log_path: str
    log_file: object
    run_id: int

RUNNING_PROCESSES: Dict[str, RunningInfo] = {}



def now_utc_iso() -> str:
    return datetime.utcnow().isoformat() + "Z"

BASE_DIR = Path(__file__).resolve().parents[1]  # корень проекта (папка task-manager)
DB_PATH = str(BASE_DIR / "task_manager.db")

def db_conn():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn

def db_init():
    with db_conn() as con:
        con.execute("""
        CREATE TABLE IF NOT EXISTS projects (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            description TEXT,
            workdir TEXT NOT NULL,
            entrypoint TEXT NOT NULL,
            python TEXT NOT NULL,
            env_json TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
        """)
        con.commit()

        con.execute("""
        CREATE TABLE IF NOT EXISTS runs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            project_id TEXT NOT NULL,
            pid INTEGER,
            started_at TEXT NOT NULL,   -- UTC ISO string
            finished_at TEXT,           -- UTC ISO string
            exit_code INTEGER,
            log_path TEXT,
            FOREIGN KEY(project_id) REFERENCES projects(id)
        )
        """)
        con.commit()

def db_row_to_project(row) -> Project:
    return Project(
        id=row["id"],
        name=row["name"],
        description=row["description"],
        workdir=row["workdir"],
        entrypoint=row["entrypoint"],
        python=row["python"],
        env=json.loads(row["env_json"] or "{}"),
        created_at=row["created_at"],
        updated_at=row["updated_at"],
    )

def compute_status(project_id: str) -> tuple[str, Optional[int], Optional[int], Optional[str]]:
    info = RUNNING_PROCESSES.get(project_id)
    if info:
        rc = info.process.poll()
        if rc is None:
            return ("running", info.process.pid, None, info.log_path)

        # процесс завершился — подчистим running
        try:
            info.log_file.write(f"[{now_utc_iso()}] EXIT code={rc}\n")
            info.log_file.flush()
            info.log_file.close()
        except Exception:
            pass
        finished_at = now_utc_iso()
        with db_conn() as con:
            con.execute(
                "UPDATE runs SET finished_at=?, exit_code=? WHERE id=? AND finished_at IS NULL",
                (finished_at, rc, info.run_id),
            )
            con.commit()
        del RUNNING_PROCESSES[project_id]
        return ("exited", info.process.pid, rc, info.log_path)

    # не запущен — попробуем найти последний лог
    candidates = sorted(LOGS_DIR.glob(f"{project_id}_*.log"))
    last_log = str(candidates[-1]) if candidates else None
    return ("stopped", None, None, last_log)


# -------------------------
# Basics
# -------------------------
@app.get("/health")
def health():
    return {"ok": True, "ts": now_utc_iso(), "version": "0.3.0"}


@app.get("/favicon.ico", include_in_schema=False)
def favicon():
    return Response(status_code=204)

@app.on_event("startup")
def on_startup():
    db_init()

# -------------------------
# Projects CRUD
# -------------------------
@app.get("/projects", response_model=list[ProjectWithStatus])
def list_projects():
    with db_conn() as con:
        rows = con.execute("SELECT * FROM projects ORDER BY updated_at DESC").fetchall()
    projects = [db_row_to_project(r) for r in rows]

    out: list[ProjectWithStatus] = []
    for p in projects:
        status, pid, exit_code, log_path = compute_status(p.id)
        out.append(ProjectWithStatus(**p.model_dump(), status=status, pid=pid, exit_code=exit_code, log_path=log_path))
    return out


@app.post("/projects", response_model=Project, status_code=201)
def create_project(payload: ProjectCreate):
    pid = str(uuid4())
    ts = now_utc_iso()
    project = Project(id=pid, created_at=ts, updated_at=ts, **payload.model_dump())

    with db_conn() as con:
        con.execute(
            """INSERT INTO projects (id,name,description,workdir,entrypoint,python,env_json,created_at,updated_at)
               VALUES (?,?,?,?,?,?,?,?,?)""",
            (
                project.id,
                project.name,
                project.description,
                project.workdir,
                project.entrypoint,
                project.python,
                json.dumps(project.env, ensure_ascii=False),
                project.created_at,
                project.updated_at,
            ),
        )
        con.commit()

    return project

@app.delete("/projects/{project_id}")
def delete_project(project_id: str):
    # нельзя удалять, если запущен
    if project_id in RUNNING_PROCESSES:
        raise HTTPException(status_code=400, detail="Project is running")

    with db_conn() as con:
        cur = con.execute("DELETE FROM projects WHERE id=?", (project_id,))
        con.commit()

    if cur.rowcount == 0:
        raise HTTPException(status_code=404, detail="Project not found")

    return {"status": "deleted", "id": project_id}


@app.get("/projects/{project_id}", response_model=Project)
def get_project(project_id: str):
    with db_conn() as con:
        row = con.execute("SELECT * FROM projects WHERE id=?", (project_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Project not found")
    return db_row_to_project(row)


@app.put("/projects/{project_id}", response_model=Project)
def update_project(project_id: str, payload: ProjectCreate):
    with db_conn() as con:
        row = con.execute("SELECT * FROM projects WHERE id=?", (project_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Project not found")

        existing = db_row_to_project(row)
        ts = now_utc_iso()

        updated = Project(
            id=project_id,
            created_at=existing.created_at,
            updated_at=ts,
            **payload.model_dump(),
        )

        con.execute(
            """UPDATE projects
               SET name=?, description=?, workdir=?, entrypoint=?, python=?, env_json=?, updated_at=?
               WHERE id=?""",
            (
                updated.name,
                updated.description,
                updated.workdir,
                updated.entrypoint,
                updated.python,
                json.dumps(updated.env, ensure_ascii=False),
                updated.updated_at,
                updated.id,
            ),
        )
        con.commit()

    return updated


@app.delete("/projects/{project_id}", status_code=204)
def delete_project(project_id: str):
    if project_id not in PROJECTS:
        raise HTTPException(status_code=404, detail="Project not found")
    del PROJECTS[project_id]
    return None


# -------------------------
# Start project (NEW POST)
# -------------------------
@app.post("/projects/{project_id}/start")
def start_project(project_id: str):
    project = get_project(project_id)
    if not project:
        raise HTTPException(status_code=404, detail="Project not found")

    if project_id in RUNNING_PROCESSES:
        raise HTTPException(status_code=400, detail="Project already running")

    env = os.environ.copy()
    env.update(project.env)

    cmd = [project.python, project.entrypoint]

    LOGS_DIR.mkdir(parents=True, exist_ok=True)
    ts = datetime.utcnow().strftime("%Y%m%d_%H%M%S")
    log_path = str(LOGS_DIR / f"{project_id}_{ts}.log")

    # Важно: пишем stdout+stderr сразу в файл (так не будет зависаний на PIPE)
    log_f = open(log_path, "a", encoding="utf-8", buffering=1)
    log_f.write(f"[{now_utc_iso()}] START cmd={' '.join(cmd)} cwd={project.workdir}\n")

     # создаём запись о запуске (run) в SQLite
    started_at = now_utc_iso()
    with db_conn() as con:
        cur = con.execute(
            "INSERT INTO runs (project_id, started_at, log_path) VALUES (?,?,?)",
            (project_id, started_at, log_path),
        )
        con.commit()
        run_id = int(cur.lastrowid)

    process = subprocess.Popen(
        cmd,
        cwd=project.workdir,
        env=env,
        stdout=log_f,
        stderr=log_f,
        text=True,
    )

     # обновим pid в записи run
    with db_conn() as con:
        con.execute("UPDATE runs SET pid=? WHERE id=?", (process.pid, run_id))
        con.commit()

    RUNNING_PROCESSES[project_id] = RunningInfo(process=process, log_path=log_path, log_file=log_f, run_id=run_id)

    return {"status": "started", "pid": process.pid, "cmd": " ".join(cmd), "log_path": log_path}

#@app.post("/projects/{project_id}/stop")
@app.post("/projects/{project_id}/stop")
def stop_project(project_id: str):
    info = RUNNING_PROCESSES.get(project_id)
    if not info:
        raise HTTPException(status_code=404, detail="Project not running")

    # пишем в лог
    try:
        info.log_file.write(f"[{now_utc_iso()}] STOP requested\n")
        info.log_file.flush()
    except Exception:
        pass

    # останавливаем процесс
    info.process.terminate()
    rc = info.process.poll()  # exit_code
    finished_at = now_utc_iso()

    with db_conn() as con:
        con.execute(
            "UPDATE runs SET finished_at=?, exit_code=? WHERE id=?",
            (finished_at, rc, info.run_id),
        )
        con.commit()

    # закрываем лог
    try:
        info.log_file.write(f"[{now_utc_iso()}] STOPPED pid={info.process.pid}\n")
        info.log_file.flush()
        info.log_file.close()
    except Exception:
        pass

    del RUNNING_PROCESSES[project_id]
    return {"status": "stopped", "pid": info.process.pid}


@app.get("/projects/{project_id}/logs")
def get_logs(project_id: str, tail: int = 200):
    # 1) если проект сейчас запущен — берём его log_path
    info = RUNNING_PROCESSES.get(project_id)
    log_path = info.log_path if info else None

    # 2) если не запущен — попробуем найти последний лог-файл по project_id
    if not log_path:
        LOGS_DIR.mkdir(parents=True, exist_ok=True)
        candidates = sorted(LOGS_DIR.glob(f"{project_id}_*.log"))
        if not candidates:
            raise HTTPException(status_code=404, detail="No logs found for this project")
        log_path = str(candidates[-1])  # самый свежий

    p = Path(log_path)
    if not p.exists():
        raise HTTPException(status_code=404, detail="Log file not found")

    # простой tail: читаем файл целиком (для старта ок)
    text = p.read_text(encoding="utf-8", errors="replace")
    lines = text.splitlines()
    tail = max(1, min(int(tail), 5000))
    last = lines[-tail:]

    return {"project_id": project_id, "log_path": log_path, "lines": last}

@app.get("/projects/{project_id}/status")
def project_status(project_id: str):
    project = PROJECTS.get(project_id)
    if not project:
        raise HTTPException(status_code=404, detail="Project not found")

    info = RUNNING_PROCESSES.get(project_id)
    if not info:
        # проект не в списке запущенных -> либо не запускали, либо уже завершился
        # попробуем найти последний лог
        candidates = sorted(LOGS_DIR.glob(f"{project_id}_*.log"))
        last_log = str(candidates[-1]) if candidates else None
        return {"project_id": project_id, "status": "stopped", "pid": None, "exit_code": None, "log_path": last_log}

    proc = info.process
    rc = proc.poll()  # None если ещё работает, иначе exit code

    if rc is None:
        return {"project_id": project_id, "status": "running", "pid": proc.pid, "exit_code": None, "log_path": info.log_path}

    # если завершился — закроем лог и уберём из running (авто-уборка)
    try:
        info.log_file.write(f"[{now_utc_iso()}] EXIT code={rc}\n")
        info.log_file.flush()
        info.log_file.close()
    except Exception:
        pass

    del RUNNING_PROCESSES[project_id]
    return {"project_id": project_id, "status": "exited", "pid": proc.pid, "exit_code": rc, "log_path": info.log_path}

@app.get("/runs")
def list_runs(project_id: Optional[str] = None, limit: int = 200):
    limit = max(1, min(int(limit), 2000))

    with db_conn() as con:
        if project_id:
            rows = con.execute(
                "SELECT * FROM runs WHERE project_id=? ORDER BY id DESC LIMIT ?",
                (project_id, limit),
            ).fetchall()
        else:
            rows = con.execute(
                "SELECT * FROM runs ORDER BY id DESC LIMIT ?",
                (limit,),
            ).fetchall()

    # отдаём как простые dict
    out = []
    for r in rows:
        out.append({
            "id": r["id"],
            "project_id": r["project_id"],
            "pid": r["pid"],
            "started_at": r["started_at"],
            "finished_at": r["finished_at"],
            "exit_code": r["exit_code"],
            "log_path": r["log_path"],
        })
    return out
