from pydantic import BaseModel


class ConnectedAccounts(BaseModel):
    current: str | None
    accounts: list[str]


class DisconnectedAccount(ConnectedAccounts):
    disconnected: str
    revoked: bool
