"""Levanta Caulky (build de frontend/dist + API) sobre una BD SQLite de demo.

    python serve_demo.py   -> http://127.0.0.1:7899 con demo@caulky.app

Usa el seeder del propio proyecto (app/routers/demo.py);
capture.py desplaza las fechas para que el mes en curso tenga datos. Nada sale de la BD real del usuario.
"""
import asyncio
import os
import sys
from pathlib import Path

HERE = Path(__file__).parent
DATA = HERE / "data" / "demo"
DATA.mkdir(parents=True, exist_ok=True)
db = DATA / "caulky.db"
if db.exists():
    db.unlink()
os.environ["PYTHONIOENCODING"] = "utf-8"
sys.stdout.reconfigure(encoding="utf-8")
sys.stderr.reconfigure(encoding="utf-8")
os.environ["CAULKY_DATA_DIR"] = str(DATA)
os.environ["CORS_ORIGINS"] = "http://127.0.0.1:7899"
BACKEND = HERE.parent.parent / "backend"
sys.path.insert(0, str(BACKEND))
os.chdir(BACKEND)

import standalone  # noqa: E402  (configura env + SPA)
from app.database import engine, Base  # noqa: E402
import uvicorn  # noqa: E402


async def prepare():
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)


if __name__ == "__main__":
    asyncio.run(prepare())
    uvicorn.run(standalone.app, host="127.0.0.1", port=7899, log_level="warning")
