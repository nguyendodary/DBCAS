"""Outbound email for self-service password recovery.

Development and tests point SMTP at the `mailpit` compose service
(`mailpit:1025` inside Compose, no credentials); production configures a
real relay through the same SMTP_* settings. The reset-request endpoint
probes the relay before accepting a request, so an unreachable relay is
reported as unavailable instead of pretending a link was sent; the probe
does not depend on the address, so it cannot reveal whether an account
exists. Failures after a successful probe are logged without the
recipient, the token or the reset URL.
"""

import logging
import smtplib
from email.message import EmailMessage

from ..config import Settings

logger = logging.getLogger(__name__)


class Mailer:
    def __init__(self, settings: Settings):
        self.settings = settings

    @property
    def configured(self) -> bool:
        return bool(self.settings.smtp_host.strip() and self.settings.smtp_from.strip())

    def relay_available(self) -> bool:
        """Open, greet and close the configured relay without sending mail."""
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
        message = EmailMessage()
        message["From"] = self.settings.smtp_from
        message["To"] = to_email
        message["Subject"] = "DBCAS password reset / Đặt lại mật khẩu DBCAS"
        message.set_content(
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
