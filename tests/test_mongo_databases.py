"""Server-level MongoDB connections: listing every database and switching between them."""
import mongomock
import pytest
from fastapi.testclient import TestClient

import backend.app.adapters.mongo as mongo_module
from backend.app.adapters.mongo import MongoDataSource
from backend.app.main import app

client = TestClient(app)


@pytest.fixture
def fake_server(monkeypatch):
    server = mongomock.MongoClient()
    server["shop"]["orders"].insert_many([{"n": 1}, {"n": 2}])
    server["shop"]["customers"].insert_one({"name": "Ana"})
    server["blog"]["posts"].insert_one({"title": "hola"})
    server["admin"]["system.version"].insert_one({"v": 1})
    monkeypatch.setattr(mongo_module, "MongoClient", lambda *args, **kwargs: server)
    client.post("/api/connection/close")
    yield server
    client.post("/api/connection/close")


def test_connect_without_database_picks_first_user_database(fake_server):
    source = MongoDataSource()
    info = source.connect(host="localhost", port=27017)
    assert info.database == "blog"
    source.close()


def test_list_databases_hides_system_ones_and_includes_collections(fake_server):
    source = MongoDataSource()
    source.connect(host="localhost", port=27017, database="shop")
    dbs = {d.name: d for d in source.list_databases()}
    assert set(dbs) == {"blog", "shop"}
    assert dbs["shop"].active is True and dbs["blog"].active is False
    assert [c.name for c in dbs["shop"].collections] == ["customers", "orders"]
    assert dbs["shop"].collections[1].row_count == 2
    source.close()


def test_active_empty_database_is_listed(fake_server):
    source = MongoDataSource()
    source.connect(host="localhost", port=27017, database="fresh")
    names = [d.name for d in source.list_databases(include_collections=False)]
    assert names == ["blog", "fresh", "shop"]
    source.close()


def test_use_database_switches_and_validates(fake_server):
    source = MongoDataSource()
    source.connect(host="localhost", port=27017, database="shop")
    info = source.use_database("blog")
    assert info.database == "blog"
    assert [c.name for c in source.list_collections()] == ["posts"]
    with pytest.raises(ValueError):
        source.use_database("bad/name")
    with pytest.raises(ValueError):
        source.use_database("  ")
    source.close()


def test_api_databases_list_and_select(fake_server):
    res = client.post("/api/connection/mongo/connect", json={"mode": "params", "params": {"host": "localhost"}})
    assert res.status_code == 200
    assert res.json()["database"] == "blog"

    res = client.get("/api/databases")
    assert res.status_code == 200
    data = res.json()
    assert [d["name"] for d in data] == ["blog", "shop"]
    assert data[0]["active"] is True

    res = client.post("/api/databases/select", json={"name": "shop"})
    assert res.status_code == 200
    assert res.json()["database"] == "shop"
    tables = client.get("/api/tables").json()
    assert [t["name"] for t in tables] == ["customers", "orders"]

    assert client.post("/api/databases/select", json={"name": "a.b"}).status_code == 400


def test_api_databases_requires_multi_db_source(tmp_path):
    client.post("/api/connection/close")
    assert client.get("/api/databases").status_code == 400
    db_path = tmp_path / "x.sqlite"
    assert client.post("/api/connection/create", json={"path": str(db_path)}).status_code == 200
    assert client.get("/api/databases").status_code == 400
    client.post("/api/connection/close")
