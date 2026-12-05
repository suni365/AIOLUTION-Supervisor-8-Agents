import asyncio
import hmac
import os
import secrets
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal

from dotenv import load_dotenv
from fastapi import Depends, FastAPI, HTTPException, Request, Response, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

load_dotenv()
from . import supervisor
from .agents import AGENTS, PIPELINE, SAMPLE_LOG
from .storage import database, metadata

sessions = {}
COOKIE = "aiolution_session"


@asynccontextmanager
async def lifespan(app):
    metadata.create_all(database)
    worker = asyncio.create_task(supervisor.worker())
    try:
        yield
    finally:
        worker.cancel()
        await asyncio.gather(worker, return_exceptions=True)


app = FastAPI(title="AIOLUTION", lifespan=lifespan)


def identity(cookies):
    if os.getenv("AUTH_MODE", "demo") == "demo":
        return "operator", "Demo operator"
    session = sessions.get(cookies.get(COOKIE))
    if session and session[2] > asyncio.get_running_loop().time():
        return session[:2]
    return None


async def member(request: Request):
    user = identity(request.cookies)
    if not user:
        raise HTTPException(401, "Sign in to continue.")
    return user


async def operator(user=Depends(member)):
    if user[0] != "operator":
        raise HTTPException(403, "Operator access required.")
    return user


class Login(BaseModel):
    token: str = Field(max_length=512)


@app.post("/api/login")
async def login(data: Login, response: Response):
    for role in ("operator", "viewer"):
        token = os.getenv(f"{role.upper()}_TOKEN", "")
        if token and hmac.compare_digest(token.encode(), data.token.encode()):
            session = secrets.token_urlsafe(32)
            time = asyncio.get_running_loop().time()
            for expired in [key for key, value in sessions.items() if value[2] <= time]:
                sessions.pop(expired)
            sessions[session] = (role, role.title(), time + 28800)
            response.set_cookie(COOKIE, session, max_age=28800, httponly=True, samesite="strict",
                                secure=os.getenv("SECURE_COOKIE", "1") == "1")
            return {"role": role}
    raise HTTPException(401, "Invalid access token.")


@app.post("/api/logout")
async def logout(request: Request, response: Response):
    sessions.pop(request.cookies.get(COOKIE), None)
    response.delete_cookie(COOKIE)
    return {"ok": True}


@app.get("/api/config")
async def config(user=Depends(member)):
    return {"mode": os.getenv("AI_MODE", "simulation"), "model": os.getenv("AI_MODEL", ""),
            "source_available": bool(os.getenv("SOURCE_ARCHIVE_PATH")),
            "role": user[0], "user": user[1], "auth": os.getenv("AUTH_MODE", "demo"),
            "agents": [{"name": a.name, "category": a.category, "scope": a.scope} for a in AGENTS]}


@app.get("/api/workflows")
async def list_workflows(user=Depends(member)):
    return supervisor.read()


class Submission(BaseModel):
    title: str = Field(min_length=1, max_length=120)
    task: str = Field(min_length=1, max_length=12000)
    scope: Literal["full", "diagnostics", "release", "report", "single"] = "full"
    agent: int | None = Field(default=None, ge=0, lt=len(AGENTS))


@app.post("/api/workflows", status_code=201)
async def submit(data: Submission, user=Depends(operator)):
    stages = {"full": PIPELINE, "diagnostics": (0, 1), "release": (2, 4, 5, 3), "report": (6, 7)}
    if not data.title.strip() or not data.task.strip():
        raise HTTPException(422, "Enter a title and task.")
    if data.scope == "single" and data.agent is None:
        raise HTTPException(422, "Select a single agent.")
    selected = (data.agent,) if data.scope == "single" else stages[data.scope]
    return supervisor.create(data.title.strip(), data.task.strip(), selected, user[1])


@app.post("/api/demo", status_code=201)
async def demo(user=Depends(operator)):
    return supervisor.create("Checkout service incident", SAMPLE_LOG, PIPELINE, user[1])


class Decision(BaseModel):
    version: int = Field(ge=0)
    reason: str = Field(default="", max_length=500)


@app.post("/api/workflows/{run_id}/{action}")
async def act(run_id: str, action: Literal["approve", "reject", "pause", "resume", "cancel", "retry", "restart"],
              data: Decision, user=Depends(operator)):
    run = supervisor.read(run_id)
    if not run:
        raise HTTPException(404, "Workflow not found.")
    try:
        return supervisor.transition(run, action, user[1], data.version, data.reason.strip())
    except supervisor.Conflict as error:
        raise HTTPException(409, str(error)) from None


@app.get("/api/workflows/{run_id}/report")
async def report(run_id: str, response: Response, user=Depends(member)):
    run = supervisor.read(run_id)
    if not run:
        raise HTTPException(404, "Workflow not found.")
    response.headers["Content-Disposition"] = f'attachment; filename="aiolution-{run_id}.json"'
    return run


@app.get("/api/source")
async def source(user=Depends(member)):
    archive = os.getenv("SOURCE_ARCHIVE_PATH")
    if not archive or not Path(archive).is_file():
        raise HTTPException(404, "Source archive is unavailable.")
    return FileResponse(archive, filename="AIOLUTION.zip", media_type="application/zip")


@app.websocket("/ws")
async def websocket(socket: WebSocket):
    origin = socket.headers.get("origin")
    host = socket.headers.get("host")
    allowed = {f"https://{host}", f"http://{host}", os.getenv("APP_ORIGIN", "")}
    if (origin and origin not in allowed) or not identity(socket.cookies):
        await socket.close(code=1008)
        return
    await socket.accept()
    prior = None
    try:
        while identity(socket.cookies):
            runs = supervisor.read()
            signature = [(run["id"], run["version"]) for run in runs]
            if signature != prior:
                await socket.send_json(runs)
                prior = signature
            try:
                await asyncio.wait_for(socket.receive_text(), 0.8)
            except TimeoutError:
                continue
        await socket.close(code=1008)
    except WebSocketDisconnect:
        return


dist = Path(__file__).resolve().parents[1] / "frontend" / "dist"
if dist.is_dir():
    app.mount("/assets", StaticFiles(directory=dist / "assets"), name="assets")

    @app.get("/", include_in_schema=False)
    async def index():
        return FileResponse(dist / "index.html")

