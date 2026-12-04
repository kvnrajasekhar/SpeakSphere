"""Idempotent versioned PostgreSQL migration runner with SHA-256 verification."""
from __future__ import annotations

import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import sys
import psycopg
from psycopg.rows import dict_row

MIGRATIONS_DIR = Path(__file__).resolve().parent.parent / "models" / "migrations"


def apply_migrations(database_url: str, migrations_dir: Path = MIGRATIONS_DIR) -> dict:
    if not database_url:
        raise ValueError("DATABASE_URL is required")
    files = sorted(migrations_dir.glob("*.sql"))
    applied_now: list[str] = []
    skipped: list[str] = []

    with psycopg.connect(database_url, autocommit=False, row_factory=dict_row) as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS schema_migrations (
                version text PRIMARY KEY,
                sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
                applied_at timestamptz NOT NULL DEFAULT now()
            )
            """
        )
        conn.commit()

        existing = {
            row["version"]: row["sha256"]
            for row in conn.execute("SELECT version, sha256 FROM schema_migrations").fetchall()
        }

        for path in files:
            version = path.name
            sql = path.read_text(encoding="utf-8")
            digest = sha256(sql.encode("utf-8")).hexdigest()
            if version in existing:
                if existing[version] != digest:
                    raise RuntimeError(
                        f"Migration checksum mismatch for {version}: expected {existing[version]}, got {digest}"
                    )
                skipped.append(version)
                continue
            with conn.transaction():
                conn.execute(sql)
                conn.execute(
                    "INSERT INTO schema_migrations(version, sha256) VALUES (%s, %s) ON CONFLICT (version) DO NOTHING",
                    (version, digest),
                )
            applied_now.append(version)

    return {"applied": applied_now, "skipped": skipped}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--database-url", default=os.getenv("DATABASE_URL", ""))
    args = parser.parse_args()
    try:
        result = apply_migrations(args.database_url)
        print(json.dumps(result))
    except Exception as exc:
        print(json.dumps({"error": str(exc)}), file=sys.stderr)
        raise SystemExit(1)
