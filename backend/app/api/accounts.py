from asyncio import to_thread

from fastapi import APIRouter, HTTPException
from sqlalchemy.exc import SQLAlchemyError

from app.schemas.accounts import ConnectedAccounts, DisconnectedAccount
from app.services.accounts import AccountNotFoundError, disconnect_account
from app.services.persistence import stored_account_addresses

router = APIRouter(prefix="/api")


@router.get("/accounts", response_model=ConnectedAccounts)
async def list_accounts() -> ConnectedAccounts:
    """Connected Gmail addresses only, current account first; never tokens."""
    try:
        addresses = await to_thread(stored_account_addresses)
    except (OSError, SQLAlchemyError) as exc:
        raise HTTPException(status_code=500, detail="Could not read connected accounts.") from exc
    return ConnectedAccounts(current=addresses[0] if addresses else None, accounts=addresses)


@router.delete("/accounts/{address}", response_model=DisconnectedAccount)
async def disconnect(address: str) -> DisconnectedAccount:
    """Remove one account's local data, revoke its grant best-effort, and return the remaining accounts."""
    try:
        revoked = await to_thread(disconnect_account, address)
    except AccountNotFoundError as exc:
        raise HTTPException(status_code=404, detail="This Gmail account is not connected.") from exc
    except (OSError, SQLAlchemyError) as exc:
        raise HTTPException(status_code=500, detail="Could not disconnect the Gmail account.") from exc
    try:
        addresses = await to_thread(stored_account_addresses)
    except (OSError, SQLAlchemyError):
        # The account is already gone, so this is still a success.
        return DisconnectedAccount(disconnected=address, revoked=revoked, current=None, accounts=None)
    return DisconnectedAccount(disconnected=address, revoked=revoked,
                               current=addresses[0] if addresses else None, accounts=addresses)
