"""Outbound email for self-service password recovery.

Supports either an SMTP relay (development uses `mailpit`; production uses a
port-2525 relay with a verified domain) or an HTTPS mail webhook (such as a
Google Apps Script web app when outbound SMTP or a custom domain is
unavailable). The reset-request endpoint probes the active transport before
accepting a request so a broken relay reports 503 instead of pretending mail
was sent; failures after a successful probe never log the recipient, token,
URL or shared secret.
"""

import logging
import smtplib
from email.message import EmailMessage

import httpx

from ..config import Settings

logger = logging.getLogger(__name__)

_RESET_SUBJECT = "DBCAS password reset / Đặt lại mật khẩu DBCAS"


def _reset_body(reset_url: str, expires_minutes: int) -> str:
    return (
        "Hello,\n\n"
        "Someone requested a password reset for your DBCAS account. "
        f"Open the link below within {expires_minutes} minutes to choose a new password:\n\n"
        f"{reset_url}\n\n"
        "If you did not request this, ignore this email — your password will not change.\n\n"
        "—\n"
        "Xin chào,\n\n"
        "Đã có yêu cầu đặt lại mật khẩu cho tài khoản DBCAS của bạn. "
        f"Mở liên kết dưới đây trong vòng {expires_minutes} phút để đặt mật khẩu mới:\n\n"
        f"{reset_url}\n\n"
        "Nếu bạn không thực hiện yêu cầu này, hãy bỏ qua email — mật khẩu sẽ không thay đổi.\n"
    )


class Mailer:
    def __init__(self, settings: Settings):
        self.settings = settings

    @property
    def _webhook_configured(self) -> bool:
        return bool(self.settings.mail_webhook_url.strip())

    @property
    def _smtp_configured(self) -> bool:
        return bool(self.settings.smtp_host.strip() and self.settings.smtp_from.strip())

    @property
    def configured(self) -> bool:
        return self._webhook_configured or self._smtp_configured

    def relay_available(self) -> bool:
        """Verify the active transport without dispatching an email."""
        if self._webhook_configured:
            try:
                self._post_webhook({"action": "ping"})
            except (httpx.HTTPError, ValueError) as exc:
                logger.warning("Mail webhook unavailable: %s", exc.__class__.__name__)
                return False
            return True
        try:
            with self._connect() as client:
                client.noop()
        except (smtplib.SMTPException, OSError, ValueError) as exc:
            logger.warning("SMTP relay unavailable: %s", exc.__class__.__name__)
            return False
        return True

    def send_password_reset(
        self, to_email: str, reset_url: str, expires_minutes: int
    ) -> bool:
        body = _reset_body(reset_url, expires_minutes)
        if self._webhook_configured:
            try:
                self._post_webhook(
                    {
                        "action": "send",
                        "to": to_email,
                        "subject": _RESET_SUBJECT,
                        "text": body,
                    }
                )
            except (httpx.HTTPError, ValueError) as exc:
                logger.warning(
                    "Password reset email delivery failed: %s", exc.__class__.__name__
                )
                return False
            return True
        message = EmailMessage()
        message["From"] = self.settings.smtp_from
        message["To"] = to_email
        message["Subject"] = _RESET_SUBJECT
        message.set_content(body)
        try:
            self._deliver(message)
        except (smtplib.SMTPException, OSError, ValueError) as exc:
            # Never log the address, token or URL; the exception type is
            # enough to diagnose a broken relay.
            logger.warning(
                "Password reset email delivery failed: %s", exc.__class__.__name__
            )
            return False
        return True

    def _post_webhook(self, payload: dict[str, str]) -> None:
        body = dict(payload)
        if self.settings.mail_webhook_secret:
            body["secret"] = self.settings.mail_webhook_secret
        with httpx.Client(
            timeout=self.settings.smtp_timeout_seconds,
            follow_redirects=True,
        ) as client:
            resp = client.post(self.settings.mail_webhook_url, json=body)
        resp.raise_for_status()
        data = resp.json()
        if not isinstance(data, dict) or data.get("ok") is not True:
            raise ValueError("Mail webhook did not acknowledge ok=true")

    def _connect(self) -> smtplib.SMTP:
        s = self.settings
        if s.smtp_ssl:
            client = smtplib.SMTP_SSL(
                s.smtp_host, s.smtp_port, timeout=s.smtp_timeout_seconds
            )
        else:
            client = smtplib.SMTP(
                s.smtp_host, s.smtp_port, timeout=s.smtp_timeout_seconds
            )
        try:
            if s.smtp_starttls and not s.smtp_ssl:
                client.starttls()
            if s.smtp_username:
                client.login(s.smtp_username, s.smtp_password)
        except BaseException:
            client.close()
            raise
        return client

    def _deliver(self, message: EmailMessage) -> None:
        with self._connect() as client:
            client.send_message(message)
