"""Disconnecting a stored Gmail account."""

import logging

from app.services.google_oauth import revoke_token
from app.services.persistence import remove_account

logger = logging.getLogger("uvicorn.error")


class AccountNotFoundError(Exception):
    pass


def disconnect_account(address: str) -> bool:
    """Remove the account locally, then revoke its grant at Google on a best-effort basis.

    Returns whether Google confirmed the revoke. Storage errors propagate before any revoke.
    """
    tokens = remove_account(address)
    if tokens is None:
        raise AccountNotFoundError(address)
    revoked = revoke_token(tokens.refresh_token or tokens.access_token)
    logger.info("Gmail account disconnected: revoked=%s", revoked)
    return revoked
