import asyncio
import os
from datetime import datetime, timezone
from uuid import uuid4

from sqlalchemy import insert, select, update

from .agents import AGENTS, run_agent
from .storage import database, workflows


class Conflict(Exception):
    pass


def now():
    return datetime.now(timezone.utc).isoformat()


def event(run, actor, message, **details):
    run["history"].append({"at": now(), "actor": actor, "message": message, **details})


def read(run_id=None):
    query = select(workflows.c.document)
    if run_id:
        query = query.where(workflows.c.id == run_id)
    with database.connect() as conn:
        return conn.execute(query).scalar_one_or_none() if run_id else sorted(
            conn.execute(query).scalars(), key=lambda run: run["created"], reverse=True)


def save(run):
    old = run["version"]
    run["version"] += 1
    with database.begin() as conn:
        result = conn.execute(update(workflows).where(
            workflows.c.id == run["id"], workflows.c.version == old
        ).values(version=run["version"], document=run))
        if result.rowcount != 1:
            raise Conflict("The workflow changed. Refresh and try again.")


def create(title, task, stages, actor):
    run = {"id": str(uuid4()), "version": 0, "created": now(), "title": title,
           "task": task, "status": "Running", "cursor": 0, "attempt": 0, "history": [],
           "stages": [{"agent": index, "status": "Idle", "result": None} for index in stages]}
    run["stages"][0]["status"] = "Running"
    event(run, actor, "Submitted workflow")
    with database.begin() as conn:
        conn.execute(insert(workflows).values(id=run["id"], version=0, document=run))
    return run


def transition(run, action, actor, expected, reason):
    if run["version"] != expected:
        raise Conflict("The workflow changed. Refresh and try again.")
    status = run["status"]
    stage = run["stages"][run["cursor"]]
    if action in ("approve", "reject") and status == stage["status"] == "Awaiting Approval":
        event(run, actor, action.capitalize() + (f": {reason}" if reason else ""),
              decision=action, comment=reason, agent=stage["agent"], stage=run["cursor"])
        stage["status"] = "Completed" if action == "approve" else "Running"
        if action == "reject":
            stage.setdefault("rework_history", []).append({
                "result": stage["result"], "comment": reason, "reviewer": actor, "at": now()
            })
            stage["review_feedback"] = reason or "Reviewer requested another review."
            stage["result"] = None
            run.update(status="Running", attempt=0)
            event(run, "Supervisor", f"Returned {AGENTS[stage['agent']].name} for rework.",
                  agent=stage["agent"], stage=run["cursor"])
        elif run["cursor"] == len(run["stages"]) - 1:
            run["status"] = "Completed"
            event(run, "Supervisor", "All selected stages approved; workflow completed.")
        else:
            run["cursor"] += 1
            run["stages"][run["cursor"]]["status"] = run["status"] = "Running"
            run["attempt"] = 0
            next_agent = run["stages"][run["cursor"]]["agent"]
            event(run, "Supervisor", f"Delegated next stage to {AGENTS[next_agent].name}.",
                  agent=next_agent, stage=run["cursor"])
        save(run)
        return run
    elif action == "pause" and status in ("Running", "Awaiting Approval"):
        run["resume_status"] = status
        run["status"] = "Paused"
    elif action == "resume" and status == "Paused":
        run["status"] = run.pop("resume_status")
    elif action == "cancel" and status in ("Running", "Awaiting Approval", "Paused", "Failed"):
        stage["status"] = run["status"] = "Cancelled"
    elif action == "retry" and status == "Failed":
        stage.update(status="Running", result=None)
        run.update(status="Running", attempt=0)
    elif action == "restart" and status in ("Completed", "Cancelled", "Failed"):
        return create(run["title"], run["task"], [item["agent"] for item in run["stages"]], f"{actor} (restart of {run['id']})")
    else:
        raise Conflict("This action is unavailable in the current state.")
    event(run, actor, action.capitalize() + (f": {reason}" if reason else ""))
    save(run)
    return run


async def execute(snapshot):
    index = snapshot["cursor"]
    stage = snapshot["stages"][index]
    run_id = snapshot["id"]
    try:
        await asyncio.sleep(0.55)
        prior = "\n".join(
            f"{AGENTS[entry['agent']].name}: {entry['result']['body'][:2000]}"
            for entry in snapshot["stages"][:index] if entry["status"] == "Completed"
        )
        feedback = stage.get("review_feedback")
        if feedback:
            prior += "\nReviewer feedback for rework: " + feedback
        result = await asyncio.to_thread(run_agent, stage["agent"], snapshot["task"], prior)
        if feedback and result.get("mode") in ("simulation", "sample fixture"):
            result["body"] += "\n\nSimulation rework — reviewer feedback: " + feedback
        body = result.get("body")
        if not isinstance(body, str) or not body.strip() or len(body) > 20000:
            raise ValueError("Invalid agent response")
        key = os.getenv("AI_API_KEY")
        if key:
            result["body"] = body.replace(key, "[redacted]")
    except Exception:
        result = None

    current = read(run_id)
    if current["version"] != snapshot["version"] or current["status"] != "Running":
        return
    stage = current["stages"][index]
    if result:
        stage["result"] = result
        stage["status"] = current["status"] = "Awaiting Approval"
        validation = f"Validated response format for {AGENTS[stage['agent']].name}. Human review requested."
        stage["validation"] = {"message": validation, "at": now()}
        event(current, "Supervisor", validation, agent=stage["agent"], stage=index)
    else:
        current["attempt"] += 1
        if current["attempt"] >= 2:
            stage["status"] = current["status"] = "Failed"
            event(current, "Supervisor", "Agent could not return a valid response. Escalated for operator review.")
        else:
            event(current, "Supervisor", "Agent could not return a valid response. Retrying.")
    try:
        save(current)
    except Conflict:
        return


async def worker():
    active = {}
    try:
        while True:
            active = {key: task for key, task in active.items() if not task.done()}
            for run in read():
                if len(active) >= 4:
                    break
                if run["status"] == "Running" and run["id"] not in active:
                    active[run["id"]] = asyncio.create_task(execute(run))
            await asyncio.sleep(0.25)
    finally:
        for task in active.values():
            task.cancel()
        await asyncio.gather(*active.values(), return_exceptions=True)

