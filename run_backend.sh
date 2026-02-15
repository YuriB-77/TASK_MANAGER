#!/bin/bash
set -e

APP_DIR="/Users/yb/Desktop/Task Manager"
PY="$APP_DIR/.venv/bin/python"

cd "$APP_DIR"
exec "$PY" -m uvicorn backend.main:app --host 127.0.0.1 --port 8000 --reload
