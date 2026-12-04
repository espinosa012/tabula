"""Manager for the active data source."""
from typing import Optional, List
from backend.app.core.interfaces import BaseDataSource
from backend.app.core.tunnel import SSHTunnel
from backend.app.core.models import ConnectionInfo


class DataSourceManager:
    """Manages the active connection and the connection history."""

    def __init__(self):
        self._active_source: Optional[BaseDataSource] = None
        self._recent_paths: List[str] = []
        self._tunnel: Optional[SSHTunnel] = None
        self._profile: Optional[str] = None

    def set_active_source(
        self,
        source: BaseDataSource,
        tunnel: Optional[SSHTunnel] = None,
        profile: Optional[str] = None,
    ) -> None:
        """Set the active data source, closing the previous one (and its SSH tunnel)."""
        if self._active_source and self._active_source.is_connected():
            try:
                self._active_source.close()
            except Exception:
                pass
        if self._tunnel is not None and self._tunnel is not tunnel:
            self._tunnel.stop()
        self._tunnel = tunnel
        self._profile = profile
        self._active_source = source
        info = source.get_connection_info()
        if info.path and info.path not in self._recent_paths:
            self._recent_paths.insert(0, info.path)
            # Keep at most 10 recent paths
            self._recent_paths = self._recent_paths[:10]

    def get_active_source(self) -> BaseDataSource:
        """Return the active source or raise an error if there is no connection."""
        if not self._active_source or not self._active_source.is_connected():
            raise RuntimeError("No database is connected.")
        return self._active_source

    def is_connected(self) -> bool:
        """Check whether there is an active connection."""
        return self._active_source is not None and self._active_source.is_connected()

    def get_connection_info(self) -> ConnectionInfo:
        """Get the current connection information."""
        if not self._active_source or not self._active_source.is_connected():
            return ConnectionInfo(path="", connected=False)
        info = self._active_source.get_connection_info()
        if self._profile:
            info = info.model_copy(update={"profile": self._profile})
        return info

    def disconnect(self) -> None:
        """Disconnect the active source."""
        if self._active_source:
            self._active_source.close()
            self._active_source = None
        if self._tunnel is not None:
            self._tunnel.stop()
            self._tunnel = None
        self._profile = None

    def get_recent_paths(self) -> List[str]:
        """Get the recent paths."""
        return list(self._recent_paths)


# Singleton instance of the manager
db_manager = DataSourceManager()
