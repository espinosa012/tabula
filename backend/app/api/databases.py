"""Router for servers that hold several databases (MongoDB).

A connection is server-level: the sidebar lists every database with its
collections and switching between them reuses the same client (and SSH tunnel).
"""
from typing import List

from fastapi import APIRouter, HTTPException, Query

from backend.app.core.manager import db_manager
from backend.app.core.models import ConnectionInfo, DatabaseSummary, SelectDatabaseRequest

router = APIRouter(prefix="/api/databases", tags=["Databases"])


def _multi_db_source():
    try:
        source = db_manager.get_active_source()
    except RuntimeError as e:
        raise HTTPException(status_code=400, detail=str(e))
    if not hasattr(source, "list_databases") or not hasattr(source, "use_database"):
        raise HTTPException(status_code=400, detail="The active connection does not support multiple databases.")
    return source


@router.get("", response_model=List[DatabaseSummary])
def list_databases(collections: bool = Query(True, description="Include each database's collections")):
    """List every database on the server, flagging the active one."""
    source = _multi_db_source()
    try:
        return source.list_databases(include_collections=collections)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Error listing databases: {str(e)}")


@router.post("/select", response_model=ConnectionInfo)
def select_database(req: SelectDatabaseRequest):
    """Switch the active database without reconnecting."""
    source = _multi_db_source()
    try:
        source.use_database(req.name)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Error selecting database: {str(e)}")
    return db_manager.get_connection_info()
