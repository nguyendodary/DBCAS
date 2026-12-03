"""Deployment guards; unsafe bootstrap credentials fail startup.

Public demo passwords can only reach a database through development-mode code
(the demo seed, or a development API accepting any password). Outside
development every password write goes through security.hash_chosen_password,
which refuses them as plain text. So one full bcrypt scan proves a database
clean, and the result is kept in system_setting until development touches the
database again. Without the marker every restart re-hashed every account
against every demo password: about 6 s per account on the free Render CPU, so
204 accounts kept the demo API from starting for almost two hours.
"""
import logging

from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import SQLAlchemyError

from ..credential_policy import DEMO_ACCOUNT_PASSWORDS, DEMO_PASSWORDS_VERIFIED_KEY as VERIFIED_KEY
from ..models import SystemSetting
from ..repositories import CurriculumRepository
from ..security import verify_password


def mark_unverified(db):
    """Development may store demo passwords; the next deployment must rescan."""
    db.execute(delete(SystemSetting).where(SystemSetting.setting_key == VERIFIED_KEY))
    db.commit()


def validate_deployment_accounts(db, settings):
    if settings.deployment_mode == "development":
        try:
            mark_unverified(db)
        except SQLAlchemyError as exc:
            # A development start never depended on the database being ready;
            # a database it cannot write cannot receive demo passwords from it.
            db.rollback()
            logging.getLogger("dbcas").warning("Could not reset the demo password check: %s", type(exc).__name__)
        return
    if db.scalar(select(SystemSetting.setting_key).where(SystemSetting.setting_key == VERIFIED_KEY)):
        return
    # Account status can later change. Even disabled demo accounts must rotate
    # their public password before this database is promoted out of development.
    for account in CurriculumRepository(db).list_accounts():
        if any(verify_password(password, account.password_hash) for password in DEMO_ACCOUNT_PASSWORDS):
            raise RuntimeError("Unsafe development account credentials detected. Rotate known demo passwords before deployment.")
    db.execute(insert(SystemSetting).values(setting_key=VERIFIED_KEY, value={"verified": True})
               .on_conflict_do_nothing(index_elements=[SystemSetting.setting_key]))
    db.commit()
