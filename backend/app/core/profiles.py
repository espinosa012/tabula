"""Saved connection profiles declared in config.json.

Example ``config.json``::

    {
      "env_file": "~/projects/my-workspace/.env",
      "connections": [
        {
          "name": "vps-mongo",
          "label": "VPS MongoDB",
          "type": "mongodb",
          "host": "127.0.0.1",
          "port": 27017,
          "user": "${MONGO_USER}",
          "password": "${MONGO_PASSWORD}",
          "auth_source": "admin",
          "auto_connect": true,
          "ssh_tunnel": {
            "host": "${VPS_HOST}",
            "user": "${VPS_SSH_USER}",
            "password": "${VPS_SSH_PASSWORD}",
            "local_port": 27018
          }
        }
      ]
    }

String values may reference ``${VAR}`` (or ``${VAR:-default}``); they are
resolved at connect time from the process environment first and then from
``env_file`` (relative to config.json's folder), so secrets never need to live in
config.json. MongoDB profiles are server-level: ``database`` is optional (it only
picks the initially active database) and the UI lists every database on the server.
Set ``TABULA_CONFIG`` to use a config file outside the repo. Profiles are
listed to the UI without user names, passwords or URIs.
"""
import os
import re
from typing import Any, Dict, List, Optional, Tuple

from backend.app.core.config import config_path, get_config
from backend.app.core.tunnel import SSHTunnel

_VAR_RE = re.compile(r"\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}")
SUPPORTED_TYPES = ("mongodb", "postgresql", "sqlite")
DEFAULT_REMOTE_PORTS = {"mongodb": 27017, "postgresql": 5432}


class ProfileError(Exception):
    """A profile is missing, malformed or references undefined variables."""


def read_env_file(path: str) -> Dict[str, str]:
    """Parse a simple KEY=VALUE .env file (comments, ``export`` and quotes allowed).

    A relative path is resolved against the folder that holds config.json.
    """
    values: Dict[str, str] = {}
    if not path:
        return values
    full = os.path.expanduser(path)
    if not os.path.isabs(full):
        full = os.path.join(os.path.dirname(config_path()), full)
    if not os.path.isfile(full):
        raise ProfileError(f"env_file not found: {path}")
    with open(full, "r", encoding="utf-8") as handle:
        for raw in handle:
            line = raw.strip()
            if not line or line.startswith("#"):
                continue
            if line.startswith("export "):
                line = line[7:].strip()
            if "=" not in line:
                continue
            key, value = line.split("=", 1)
            value = value.strip()
            if len(value) >= 2 and value[0] == value[-1] and value[0] in ("'", '"'):
                value = value[1:-1]
            values[key.strip()] = value
    return values


def _interpolate(value: Any, env: Dict[str, str]) -> Any:
    if isinstance(value, dict):
        return {k: _interpolate(v, env) for k, v in value.items()}
    if isinstance(value, list):
        return [_interpolate(v, env) for v in value]
    if not isinstance(value, str):
        return value

    def repl(match: "re.Match[str]") -> str:
        name, default = match.group(1), match.group(2)
        found = os.environ.get(name) or env.get(name)
        if found:
            return found
        if default is not None:
            return default
        raise ProfileError(f"Variable '{name}' is not defined (environment or env_file).")

    return _VAR_RE.sub(repl, value)


def _raw_profiles(config: Optional[Dict[str, Any]] = None) -> List[Dict[str, Any]]:
    config = config if config is not None else get_config()
    profiles = config.get("connections") or []
    if not isinstance(profiles, list):
        return []
    return [p for p in profiles if isinstance(p, dict) and p.get("name")]


def get_profile(name: str, config: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Return the profile with every ``${VAR}`` resolved."""
    config = config if config is not None else get_config()
    for profile in _raw_profiles(config):
        if profile["name"] == name:
            env = read_env_file(config.get("env_file") or "")
            resolved = _interpolate(profile, env)
            ptype = resolved.get("type", "mongodb")
            if ptype not in SUPPORTED_TYPES:
                raise ProfileError(f"Unsupported profile type '{ptype}'.")
            resolved["type"] = ptype
            return resolved
    raise ProfileError(f"Connection profile '{name}' not found.")


def list_profiles(config: Optional[Dict[str, Any]] = None) -> List[Dict[str, Any]]:
    """Public summary of every profile (no credentials, unresolved placeholders hidden)."""
    summaries = []
    for profile in _raw_profiles(config):
        def public(key: str) -> Optional[str]:
            val = profile.get(key)
            if val is None or (isinstance(val, str) and "${" in val):
                return None
            return str(val)

        summaries.append({
            "name": profile["name"],
            "label": profile.get("label") or profile["name"],
            "type": profile.get("type", "mongodb"),
            "host": public("host"),
            "database": public("database") or (public("path") if profile.get("type") == "sqlite" else None),
            "ssh_tunnel": bool(profile.get("ssh_tunnel")),
            "auto_connect": bool(profile.get("auto_connect")),
        })
    return summaries


def auto_connect_profile(config: Optional[Dict[str, Any]] = None) -> Optional[str]:
    """Name of the first profile flagged ``auto_connect``, if any."""
    for profile in _raw_profiles(config):
        if profile.get("auto_connect"):
            return profile["name"]
    return None


def open_tunnel(profile: Dict[str, Any]) -> Optional[SSHTunnel]:
    """Start the profile's SSH tunnel, if it declares one."""
    spec = profile.get("ssh_tunnel")
    if not spec:
        return None
    if profile.get("uri"):
        raise ProfileError("ssh_tunnel cannot be combined with 'uri'; use host/port parameters.")
    remote_port = spec.get("remote_port") or profile.get("port") or DEFAULT_REMOTE_PORTS.get(profile["type"])
    tunnel = SSHTunnel(
        host=spec.get("host", ""),
        user=spec.get("user") or None,
        port=int(spec.get("port") or 22),
        remote_host=spec.get("remote_host") or profile.get("host") or "127.0.0.1",
        remote_port=int(remote_port),
        local_port=int(spec.get("local_port") or 0),
        key_path=spec.get("key_path") or None,
        password=spec.get("password") or None,
    )
    try:
        return tunnel.start()
    except (RuntimeError, ValueError) as exc:
        raise ProfileError(str(exc))


def connect_profile(name: str, config: Optional[Dict[str, Any]] = None) -> Tuple[Any, Optional[SSHTunnel]]:
    """Open (tunnel and) data source for a profile; the caller activates it."""
    from backend.app.adapters.mongo import MongoDataSource
    from backend.app.adapters.postgres import PostgreSQLDataSource
    from backend.app.adapters.sqlite import SQLiteDataSource

    profile = get_profile(name, config)
    ptype = profile["type"]
    if ptype == "sqlite":
        ds = SQLiteDataSource()
        ds.connect(os.path.expanduser(profile.get("path", "")))
        return ds, None

    tunnel = open_tunnel(profile)
    host = "127.0.0.1" if tunnel else (profile.get("host") or "localhost")
    port = tunnel.local_port if tunnel else int(profile.get("port") or DEFAULT_REMOTE_PORTS[ptype])
    try:
        if ptype == "mongodb":
            ds = MongoDataSource()
            if profile.get("uri"):
                ds.connect(path=profile["uri"])
            else:
                ds.connect(
                    host=host,
                    port=port,
                    database=profile.get("database") or None,
                    user=profile.get("user") or None,
                    password=profile.get("password") or None,
                    auth_source=profile.get("auth_source") or "admin",
                    tls=bool(profile.get("tls", False)),
                )
        else:
            ds = PostgreSQLDataSource()
            if profile.get("uri"):
                ds.connect(path=profile["uri"])
            else:
                ds.connect(
                    host=host,
                    port=port,
                    database=profile.get("database") or "postgres",
                    user=profile.get("user") or "",
                    password=profile.get("password") or "",
                    sslmode=profile.get("sslmode") or "prefer",
                )
    except Exception:
        if tunnel:
            tunnel.stop()
        raise
    return ds, tunnel
