import time

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine

from backend import main, supervisor
from backend.agents import AGENTS, PIPELINE, run_agent


@pytest.fixture
def client(monkeypatch, tmp_path):
    db = create_engine(f"sqlite:///{tmp_path / 'test.db'}")
    monkeypatch.setattr(main, "database", db)
    monkeypatch.setattr(supervisor, "database", db)
    monkeypatch.setenv("AUTH_MODE", "demo")
    monkeypatch.setenv("AI_MODE", "simulation")
    with TestClient(main.app) as client:
        yield client
    db.dispose()


def wait_for(client, run_id, status):
    deadline = time.monotonic() + 6
    while time.monotonic() < deadline:
        run = next(run for run in client.get("/api/workflows").json() if run["id"] == run_id)
        if run["status"] == status:
            return run
        time.sleep(0.06)
    pytest.fail(f"Expected {status}, found {run['status']}")


def action(client, run, name, **body):
    return client.post(f"/api/workflows/{run['id']}/{name}", json={"version": run["version"], **body})


def test_complete_demo(client):
    run = client.post("/api/demo").json()
    assert [stage["agent"] for stage in run["stages"]] == list(PIPELINE)
    for index, agent in enumerate(PIPELINE):
        run = wait_for(client, run["id"], "Awaiting Approval")
        assert run["cursor"] == index
        assert run["stages"][index]["result"]["body"]
        if agent == 4:
            assert "PASS" in run["stages"][index]["result"]["body"]
        assert action(client, run, "approve").status_code == 200
    run = wait_for(client, run["id"], "Completed")
    assert len([entry for entry in run["history"] if entry.get("decision") == "approve"]) == len(AGENTS)
    assert client.get(f"/api/workflows/{run['id']}/report").headers["content-disposition"].startswith("attachment")
    assert action(client, run, "restart").json()["id"] != run["id"]


def test_gate_reject_pause_retry_and_cancel(client):
    run = client.post("/api/demo").json()
    assert action(client, run, "approve").status_code == 409
    run = wait_for(client, run["id"], "Awaiting Approval")
    paused = action(client, run, "pause").json()
    assert paused["status"] == "Paused"
    assert action(client, run, "approve").status_code == 409
    run = action(client, paused, "resume").json()
    run = action(client, run, "reject", reason="Evidence incomplete").json()
    assert run["status"] == "Running"
    assert run["history"][-2]["message"] == "Reject: Evidence incomplete"
    assert run["stages"][0]["review_feedback"] == "Evidence incomplete"
    assert action(client, run, "cancel").json()["status"] == "Cancelled"


def test_auth_roles(client, monkeypatch):
    monkeypatch.setenv("AUTH_MODE", "token")
    monkeypatch.setenv("SECURE_COOKIE", "0")
    monkeypatch.setenv("VIEWER_TOKEN", "viewer-fixture")
    monkeypatch.setenv("OPERATOR_TOKEN", "operator-fixture")
    assert client.get("/api/workflows").status_code == 401
    assert client.post("/api/login", json={"token": "viewer-fixture"}).status_code == 200
    assert client.get("/api/config").json()["role"] == "viewer"
    assert client.post("/api/demo").status_code == 403
    client.post("/api/login", json={"token": "operator-fixture"})
    assert client.post("/api/demo").status_code == 201
    client.post("/api/logout")
    assert client.get("/api/config").status_code == 401


def test_websocket_and_scope(client):
    with client.websocket_connect("/ws") as socket:
        assert socket.receive_json() == []
        run = client.post("/api/workflows", json={
            "title": "Diagnostics", "task": "FATAL startup failure", "scope": "diagnostics"
        }).json()
        streamed = socket.receive_json()[0]
        assert streamed["id"] == run["id"]
        assert len(streamed["stages"]) == 2


def test_severity(monkeypatch):
    monkeypatch.setenv("AI_MODE", "simulation")
    assert run_agent(0, "FATAL startup failure", "")["severity"] == "Critical"
    assert run_agent(0, "WARN delayed response", "")["severity"] == "Medium"
    assert run_agent(0, "OK", "")["severity"] == "Info"


def test_provider_adapter_and_secret_redaction(client, monkeypatch):
    import httpx

    monkeypatch.setenv("AI_MODE", "nim")
    monkeypatch.setenv("AI_BASE_URL", "https://nim.example.test/v1")
    monkeypatch.setenv("AI_MODEL", "sample-model")
    monkeypatch.setenv("AI_API_KEY", "fixture-provider-secret")
    calls = []

    def handler(request):
        import json

        assert str(request.url) == "https://nim.example.test/v1/chat/completions"
        assert request.headers["authorization"] == "Bearer fixture-provider-secret"
        calls.append(json.loads(request.content))
        return httpx.Response(200, json={"choices": [{"message": {"content": "Review fixture-provider-secret"}}]})

    original = httpx.Client

    def mocked_client(**kwargs):
        return original(transport=httpx.MockTransport(handler), **kwargs)

    monkeypatch.setattr(httpx, "Client", mocked_client)
    run = client.post("/api/demo").json()
    run = wait_for(client, run["id"], "Awaiting Approval")
    assert run["stages"][0]["result"] == {"mode": "nim", "body": "Review [redacted]"}
    assert "fixture-provider-secret" not in client.get("/api/config").text
    assert action(client, run, "approve").status_code == 200
    wait_for(client, run["id"], "Awaiting Approval")
    assert "[redacted]" in calls[1]["messages"][1]["content"]


def test_retry_escalation_and_persistence(client, monkeypatch):
    def broken(*args):
        raise RuntimeError("private provider error")

    monkeypatch.setattr(supervisor, "run_agent", broken)
    run = client.post("/api/demo").json()
    failed = wait_for(client, run["id"], "Failed")
    assert failed["attempt"] == 2
    assert "Escalated" in failed["history"][-1]["message"]
    assert "private provider error" not in client.get("/api/workflows").text
    with TestClient(main.app) as restarted:
        assert restarted.get("/api/workflows").json()[0] == failed


def test_review_comments_delegation_and_rejection_survive_restart(client):
    run = client.post("/api/workflows", json={
        "title": "Review test", "task": "ERROR timeout", "scope": "diagnostics"
    }).json()
    first = wait_for(client, run["id"], "Awaiting Approval")
    assert first["stages"][1]["status"] == "Idle"
    response = action(client, first, "approve", reason="Validated error evidence")
    assert response.status_code == 200
    approved = response.json()
    decision, delegation = approved["history"][-2:]
    assert (decision["actor"], decision["decision"], decision["comment"], decision["agent"]) == (
        "Demo operator", "approve", "Validated error evidence", 0
    )
    assert (delegation["actor"], delegation["agent"]) == ("Supervisor", 1)
    assert action(client, first, "reject").status_code == 409

    second = wait_for(client, run["id"], "Awaiting Approval")
    rejected = action(client, second, "reject", reason="Need upstream traces").json()
    assert rejected["status"] == "Running"
    assert rejected["cursor"] == 1
    assert rejected["stages"][0]["status"] == "Completed"
    assert rejected["history"][-2]["comment"] == "Need upstream traces"
    assert rejected["history"][-2]["agent"] == 1
    assert rejected["stages"][1]["rework_history"][0]["result"] == second["stages"][1]["result"]
    assert action(client, second, "approve").status_code == 409
    revised = wait_for(client, run["id"], "Awaiting Approval")
    assert revised["cursor"] == 1
    assert "Need upstream traces" in revised["stages"][1]["result"]["body"]
    finished = action(client, revised, "approve").json()
    assert finished["status"] == "Completed"

    with TestClient(main.app) as restarted:
        assert restarted.get(f"/api/workflows/{run['id']}/report").json() == finished



def test_single_agent_approval_and_duplicate_submission(client):
    assert client.post("/api/workflows", json={"title": "Single", "task": "ERROR timeout", "scope": "single"}).status_code == 422
    run = client.post("/api/workflows", json={"title": "Single", "task": "ERROR timeout", "scope": "single", "agent": 0}).json()
    review = wait_for(client, run["id"], "Awaiting Approval")
    assert len(review["stages"]) == 1
    assert review["stages"][0]["validation"]["message"]
    finished = action(client, review, "approve", reason="Confirmed").json()
    assert finished["status"] == "Completed"
    assert finished["stages"][0]["status"] == "Completed"
    assert action(client, review, "approve").status_code == 409
    assert action(client, finished, "approve").status_code == 409
    assert not any(item["status"] == "Awaiting Approval" for item in client.get("/api/workflows").json())


def test_viewer_cannot_approve_or_reject(client, monkeypatch):
    run = client.post("/api/demo").json()
    pending = wait_for(client, run["id"], "Awaiting Approval")
    monkeypatch.setenv("AUTH_MODE", "token")
    monkeypatch.setenv("SECURE_COOKIE", "0")
    monkeypatch.setenv("VIEWER_TOKEN", "viewer-fixture")
    assert action(client, pending, "approve").status_code == 401
    assert client.post("/api/login", json={"token": "viewer-fixture"}).status_code == 200
    assert action(client, pending, "approve").status_code == 403
    assert action(client, pending, "reject").status_code == 403
    assert client.get("/api/workflows").json()[0] == pending
