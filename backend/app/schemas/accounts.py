from pydantic import BaseModel


class ConnectedAccounts(BaseModel):
    current: str | None
    accounts: list[str]


class DisconnectedAccount(BaseModel):
    """`accounts` is null when the account was removed but the remaining ones could not be read."""

    disconnected: str
    revoked: bool
    current: str | None
    accounts: list[str] | None
