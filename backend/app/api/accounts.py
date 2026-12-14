from asyncio import to_thread

from fastapi import APIRouter, HTTPException
from sqlalchemy.exc import SQLAlchemyError

from app.schemas.accounts import ConnectedAccounts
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
