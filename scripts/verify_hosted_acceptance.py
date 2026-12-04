"""Hosted acceptance & safety check runner for Cloud Run deployment (Steps 2 & 6)."""
from __future__ import annotations

import argparse
import json
import sys
import urllib.error
import urllib.request


def _request(url: str, *, method: str = "GET", headers: dict | None = None, body: dict | None = None):
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers=headers or {})
    if data is not None:
        req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            return resp.status, json.loads(raw) if raw.startswith("{") else raw
    except urllib.error.HTTPError as err:
        raw = err.read().decode("utf-8", errors="replace")
        try:
            payload = json.loads(raw)
        except Exception:
            payload = raw
        return err.code, payload


def verify(base_url: str) -> dict:
    base = base_url.rstrip("/")
    checks = {}

    status, health = _request(f"{base}/health")
    checks["health"] = {"status": status, "ok": status == 200 and isinstance(health, dict) and health.get("status") == "healthy"}

    status, ready = _request(f"{base}/ready")
    checks["ready"] = {"status": status, "ok": status == 200 and isinstance(ready, dict) and ready.get("status") == "ready"}

    status, cfg = _request(f"{base}/api/v1/auth/config")
    checks["auth_config"] = {
        "status": status,
        "ok": status == 200 and isinstance(cfg, dict) and bool(cfg.get("google_client_id")) and cfg.get("development_login_enabled") is False,
    }

    status, dash = _request(f"{base}/dashboard/")
    checks["dashboard_ui"] = {"status": status, "ok": status == 200}

    status, unauth_wf = _request(f"{base}/api/v1/workflow/recovery")
    checks["unauthenticated_workflow_rejected"] = {
        "status": status,
        "ok": status == 401 and isinstance(unauth_wf, dict) and "error" in unauth_wf,
    }

    status, bad_origin = _request(
        f"{base}/api/v1/auth/google",
        method="POST",
        headers={"Origin": "https://evil.example.com"},
        body={"credential": "invalid"},
    )
    checks["untrusted_origin_rejected"] = {"status": status, "ok": status == 403}

    all_ok = all(item["ok"] for item in checks.values())
    return {"base_url": base, "all_ok": all_ok, "checks": checks}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--base-url", required=True)
    args = parser.parse_args()
    report = verify(args.base_url)
    print(json.dumps(report, indent=2))
    raise SystemExit(0 if report["all_ok"] else 1)
