# AIOLUTION – Intelligent Supervisor & 8 Agentic AI Platform

Founded by Sunita Panicker.

AIOLUTION coordinates software maintenance workflows through one Supervisor and eight specialized agents. FastAPI serves the React dashboard, REST API and WebSocket stream from one origin. SQLite stores each workflow, its approved handoffs and its audit history. SQLAlchemy keeps database access portable.

## Run locally on Windows

Install Python 3.12 and Node.js 22.12+ or 24 LTS. Extract the source archive and open PowerShell at the project root.

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
Copy-Item .env.example .env
Set-Location frontend
npm.cmd ci
npm.cmd run build
Set-Location ..
.\.venv\Scripts\python.exe -m uvicorn backend.main:app --host 127.0.0.1 --port 3000
```

Open http://127.0.0.1:3000. Use **Run demo workflow**, inspect the severity and evidence, and approve each stage to advance. The deployment stage returns a proposed plan and rollback. Download the run and its audit trail from **Reports**. Open http://127.0.0.1:3000/docs for the API.

Run the tests from the project root with `.\.venv\Scripts\python.exe -m pytest -q`.

## Deploy on Linux

1. Install Python 3.12 with venv support and Node.js 22.12+ or 24 LTS. Extract the project into a directory owned by the application account.
2. From the project root, install dependencies and build the frontend.

   ```sh
   python3.12 -m venv .venv
   .venv/bin/python -m pip install -r requirements.txt
   cp .env.example .env
   (cd frontend && npm ci && npm run build)
   .venv/bin/python -m pytest -q
   ```

3. Set `AUTH_MODE=token`, generate distinct high-entropy `OPERATOR_TOKEN` and `VIEWER_TOKEN` values (for example with `openssl rand -hex 32`), keep `SECURE_COOKIE=1`, and set `APP_ORIGIN` to the HTTPS origin. Restrict `.env` to the service account with `chmod 600 .env`. Store the database on a persistent volume and back it up.
4. Test startup with `.venv/bin/python -m uvicorn backend.main:app --host 127.0.0.1 --port 3000`. Have a TLS reverse proxy forward HTTP and WebSocket traffic to this address, preserving the original host. Apply your usual rate limits to sign-in. Use a single process.
5. For systemd, adapt this unit to the absolute project path and dedicated user, then install it as `/etc/systemd/system/aiolution.service` and run `sudo systemctl daemon-reload` and `sudo systemctl enable --now aiolution`.

   ```ini
   [Unit]
   Description=AIOLUTION Supervisor Console
   After=network.target

   [Service]
   User=aiolution
   WorkingDirectory=/opt/aiolution
   ExecStart=/opt/aiolution/.venv/bin/python -m uvicorn backend.main:app --host 127.0.0.1 --port 3000
   Restart=on-failure

   [Install]
   WantedBy=multi-user.target
   ```

## Workflow and permissions

Open **Approvals** or open the current agent's **Agent Details** while a workflow is awaiting approval. An operator can enter optional reviewer comments and select **Approve & Continue** or **Reject & Rework**. Approval delegates the next stage or completes the workflow. Rejection records the prior output and reviewer feedback, returns the same agent for rework, and requires a fresh approval before continuing. The pending count can return to its prior value once rework or the next stage awaits review. Reviewer comments and Supervisor delegation are recorded in **Activity log** and included in the downloadable workflow report.

Choose a single agent, full lifecycle, diagnostics, release readiness, or documentation and reporting workflow. The Supervisor derives the stage list from that scope, starts the selected stage, checks the output format, and waits for an operator decision. It passes only approved preceding outputs to the next agent. QA and repository review precede the deployment plan. Use the audit log to see submissions, format checks, approvals, rejections, retries and lifecycle changes. An operator can pause, resume, cancel or retry a run. Restart submits a new run with the previous scope and input. Persisted versions reject stale decisions. The single worker resumes eligible workflows from SQLite on startup and retries invalid responses once before escalation.

Demo mode grants operator access to everyone who can reach the service. Token mode gives operators mutation access and viewers read-only access. MVP identities represent roles, and sessions are process-local. A service restart clears sessions and preserves workflows. Enterprise identity, per-user attribution, database migrations and multi-worker leasing are future extensions. PostgreSQL is a future target through SQLAlchemy with a PostgreSQL driver, migrations and integration tests.

## Simulation and live model integration

- **Simulation** classifies supplied logs with deterministic rules. Checkout-specific agents use bundled sample proposals. The QA stage runs three fixed checks against the bundled in-memory checkout fixture.
- **OpenAI-compatible inference** uses `AI_MODE=openai`, a server-side `AI_BASE_URL` ending in `/v1`, `AI_MODEL` and `AI_API_KEY`. The adapter sends submitted evidence and approved handoffs to the configured endpoint. Review what evidence you submit in live mode.
- **NVIDIA NIM** uses `AI_MODE=nim` with the AIOLUTION Central Server's OpenAI-compatible base URL and model ID. The adapter uses `/chat/completions`. Endpoint compatibility and authentication need verification against your Central Server.
- In all modes, generated fixes are proposals and release artifacts are plans. Approvals release only the next advisory stage. The agents have no command, repository-write or deployment tools. Bundled QA runs trusted fixture code only. Git and deployment operations are simulated. Live inference output receives a format check and human review, and role prompts guide model output. API credentials stay server-side.


Approval decisions are recorded using the current demo operator or authenticated role identity; no email or OTP is requested. After updating source, rebuild the React bundle and restart the existing server using the same persistent SQLite database. Browser clients reconcile newer workflow versions over delayed WebSocket messages and poll the API as a fallback. Run frontend state and rendered-control integration tests with `cd frontend && npm run build && npm test` (Python dependencies must already be installed). The integration test starts an isolated local FastAPI server and temporary SQLite database; it does not touch existing workflow data.
