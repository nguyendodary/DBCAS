"""Give every seeded demo account a private random password.

Staging/production refuse to start while any account still uses a public
development password (app.services.deployment_safety). This one-off keeps
the synthetic demo content but replaces those passwords, then writes the new
credentials to a file the operator chooses. Nothing is printed to stdout.

    python deploy/render/rotate_demo_passwords.py --output <path outside git>

Run it against the database that will be deployed (DATABASE_URL).
"""
import argparse
import os
import secrets
import string
import sys
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "backend"))

from app.credential_policy import DEMO_ACCOUNT_PASSWORDS  # noqa: E402
from app.db import get_session_factory  # noqa: E402
from app.models import Account  # noqa: E402
from app.security import hash_password, verify_password  # noqa: E402

ALPHABET = string.ascii_letters + string.digits


def new_password() -> str:
    # 20 random characters plus a fixed suffix keeps it typeable and >= 16.
    return "".join(secrets.choice(ALPHABET) for _ in range(20)) + "-Db1"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", required=True, help="credentials file (never commit it)")
    args = parser.parse_args()
    output = Path(args.output).resolve()
    repo = Path(__file__).resolve().parents[2]
    if repo in output.parents and not any(p.name in {"_review", ".git"} for p in output.parents):
        parser.error("write the credentials outside the repository or under the ignored _review/")
    rotated = []
    with get_session_factory()() as db:
        for account in db.query(Account).order_by(Account.account_id):
            if any(verify_password(pw, account.password_hash) for pw in DEMO_ACCOUNT_PASSWORDS):
                password = new_password()
                account.password_hash = hash_password(password)
                account.password_set = True
                account.password_changed_at = datetime.now(timezone.utc)
                rotated.append((account.email, password))
        db.commit()
    output.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(output, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as handle:
        handle.write("# DBCAS demo accounts (private; share only with evaluators)\n")
        for email, password in rotated:
            handle.write(f"{email}\t{password}\n")
    print(f"Rotated {len(rotated)} demo account password(s); credentials written to the output file.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
