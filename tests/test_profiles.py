"""Saved connection profiles (config.json) and SSH tunnels."""
import json
import socket

import mongomock
import pytest
from fastapi.testclient import TestClient

import backend.app.adapters.mongo as mongo_module
from backend.app.core import profiles
from backend.app.core.manager import db_manager
from backend.app.core.tunnel import SSHTunnel
from backend.app.main import app

client = TestClient(app)


@pytest.fixture
def config_file(tmp_path, monkeypatch):
    env_file = tmp_path / ".env"
    env_file.write_text(
        "# secrets\nMONGO_USER=admin\nexport MONGO_PASSWORD='s3cret'\nSSH_PASS=\"sshpw\"\n",
        encoding="utf-8",
    )
    config = {
        "env_file": ".env",  # relative to the config file's folder
        "connections": [
            {
                "name": "vps",
                "label": "VPS Mongo",
                "type": "mongodb",
                "host": "127.0.0.1",
                "port": 27017,
                "database": "roms",
                "user": "${MONGO_USER}",
                "password": "${MONGO_PASSWORD}",
                "ssh_tunnel": {"host": "${VPS_HOST:-1.2.3.4}", "user": "ubuntu", "password": "${SSH_PASS}"},
            },
            {
                "name": "local",
                "type": "mongodb",
                "host": "localhost",
                "database": "testdb",
                "auto_connect": True,
            },
            {"name": "broken", "type": "mongodb", "password": "${NOT_DEFINED_ANYWHERE}"},
        ],
    }
    path = tmp_path / "config.json"
    path.write_text(json.dumps(config), encoding="utf-8")
    monkeypatch.setenv("TABULA_CONFIG", str(path))
    monkeypatch.delenv("VPS_HOST", raising=False)
    monkeypatch.delenv("NOT_DEFINED_ANYWHERE", raising=False)
    return path


@pytest.fixture
def fake_mongo(monkeypatch):
    server = mongomock.MongoClient()
    monkeypatch.setattr(mongo_module, "MongoClient", lambda *a, **k: server)
    client.post("/api/connection/close")
    yield server
    client.post("/api/connection/close")


def test_resolve_profile_from_env_file(config_file):
    profile = profiles.get_profile("vps")
    assert profile["user"] == "admin"
    assert profile["password"] == "s3cret"
    assert profile["ssh_tunnel"]["host"] == "1.2.3.4"  # ${VAR:-default}
    assert profile["ssh_tunnel"]["password"] == "sshpw"


def test_environment_wins_over_env_file(config_file, monkeypatch):
    monkeypatch.setenv("MONGO_USER", "from-env")
    assert profiles.get_profile("vps")["user"] == "from-env"


def test_undefined_variable_and_unknown_profile(config_file):
    with pytest.raises(profiles.ProfileError, match="NOT_DEFINED_ANYWHERE"):
        profiles.get_profile("broken")
    with pytest.raises(profiles.ProfileError, match="not found"):
        profiles.get_profile("nope")


def test_list_profiles_endpoint_hides_credentials(config_file):
    res = client.get("/api/connection/profiles")
    assert res.status_code == 200
    data = res.json()
    assert [p["name"] for p in data] == ["vps", "local", "broken"]
    assert data[0]["label"] == "VPS Mongo"
    assert data[0]["ssh_tunnel"] is True
    assert data[1]["auto_connect"] is True
    assert "s3cret" not in res.text and "admin" not in res.text and "MONGO_" not in res.text


def test_connect_profile_endpoint(config_file, fake_mongo):
    fake_mongo["testdb"]["games"].insert_one({"title": "Zelda"})
    res = client.post("/api/connection/profiles/local/connect")
    assert res.status_code == 200, res.text
    info = res.json()
    assert info["connected"] is True
    assert info["database"] == "testdb"
    assert info["profile"] == "local"
    assert client.get("/api/connection/status").json()["profile"] == "local"
    tables = client.get("/api/tables").json()
    assert any(t["name"] == "games" for t in tables)


def test_connect_profile_errors(config_file, fake_mongo):
    assert client.post("/api/connection/profiles/nope/connect").status_code == 404
    res = client.post("/api/connection/profiles/broken/connect")
    assert res.status_code == 400
    assert "NOT_DEFINED_ANYWHERE" in res.json()["detail"]


def test_connect_through_tunnel_uses_local_port(config_file, fake_mongo, monkeypatch):
    started = {}

    def fake_start(self):
        started["remote"] = (self.host, self.remote_host, self.remote_port, self.password)
        self.local_port = 45678
        return self

    stopped = []
    monkeypatch.setattr(SSHTunnel, "start", fake_start)
    monkeypatch.setattr(SSHTunnel, "stop", lambda self: stopped.append(True))
    res = client.post("/api/connection/profiles/vps/connect")
    assert res.status_code == 200, res.text
    assert started["remote"] == ("1.2.3.4", "127.0.0.1", 27017, "sshpw")
    assert res.json()["port"] == 45678
    client.post("/api/connection/close")
    assert stopped == [True]  # closing the connection closes its tunnel


def test_ssh_command_never_contains_password():
    tunnel = SSHTunnel(host="1.2.3.4", user="ubuntu", password="sshpw", local_port=27018)
    cmd = tunnel.build_command()
    assert cmd[:2] == ["sshpass", "-e"]
    assert "127.0.0.1:27018:127.0.0.1:27017" in cmd
    assert "sshpw" not in " ".join(cmd)
    key_cmd = SSHTunnel(host="h", key_path="/k", local_port=1).build_command()
    assert key_cmd[0] == "ssh" and "BatchMode=yes" in key_cmd and "/k" in key_cmd


def test_tunnel_reuses_listening_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        sock.listen(16)
        port = sock.getsockname()[1]
        tunnel = SSHTunnel(host="1.2.3.4", local_port=port).start()
        assert tunnel.reused is True
        assert tunnel.is_alive() is True
        tunnel.stop()  # leaves the foreign listener alone


def test_auto_connect_on_startup(config_file, fake_mongo):
    db_manager.disconnect()
    with TestClient(app) as started_client:
        status = started_client.get("/api/connection/status").json()
        assert status["connected"] is True
        assert status["profile"] == "local"
    assert db_manager.is_connected() is False  # shutdown closes it
