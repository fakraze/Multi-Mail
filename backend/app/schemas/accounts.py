from pydantic import BaseModel


class ConnectedAccounts(BaseModel):
    current: str | None
    accounts: list[str]
