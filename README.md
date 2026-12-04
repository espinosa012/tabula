# tabula

A local, 100% offline web tool for inspecting, editing, and managing SQLite, PostgreSQL, and MongoDB databases with Semantic UI (Fomantic-UI) and FastAPI.

---

## Features

- **Connection Management**:
  - Open any SQLite database by entering its path directly or using the assisted local file browser.
  - Create new SQLite databases from scratch.
  - Connect to local or remote PostgreSQL databases with either host/port/user parameters or a `postgresql://` URI.
  - Connect to local or remote MongoDB servers with either host/port/user parameters or a `mongodb://` / `mongodb+srv://` URI.
    MongoDB connections are server-level: the sidebar lists every database on the server as a
    collapsible group with its collections, and clicking a collection of another database
    switches to it without reconnecting (`GET /api/databases`, `POST /api/databases/select`).
  - Test a PostgreSQL or MongoDB connection before activating it.
  - History of recent databases for one-click access.
  - Saved connection profiles in `config.json` (MongoDB, PostgreSQL, SQLite) with `${VAR}`
    placeholders resolved from the environment or an `env_file`, optional SSH tunnel and
    auto-connect on startup (see [Saved connections](#saved-connections)).
- **Data Viewer & Editor (DML)**:
  - Tabular navigation with configurable pagination (25, 50, 100, 200 rows).
  - Real-time search and sorting by any column (ascending/descending).
  - Inserting, editing, and deleting records (with a safety confirmation).
- **Schema Designer (DDL)**:
  - Guided visual assistant to create new tables with SQLite types (`INTEGER`, `TEXT`, `REAL`, `BLOB`, `NUMERIC`) and constraints (`PRIMARY KEY`, `AUTOINCREMENT`, `NOT NULL`, `DEFAULT`).
  - Add columns to existing tables (`ALTER TABLE ADD COLUMN`).
  - Safe table deletion (`DROP TABLE`).
- **Interactive SQL Console**:
  - Execution of arbitrary SQL statements (`SELECT`, `INSERT`, `UPDATE`, `CREATE INDEX`, aggregations, and `JOIN`s) on SQLite and PostgreSQL.
  - Execution of JSON commands (`find`, `aggregate`, `count`, `insertOne`, `updateOne`, `deleteOne`, etc.) on MongoDB.
  - Dynamic results table with execution time and affected rows metrics.
- **100% Offline & Zero-Build**:
  - Served entirely by FastAPI.
  - No frontend build steps (no Node.js or npm).
  - All assets (CSS, JS, fonts, and icons) packaged locally.
- **Modern dependency manager**:
  - Based on `uv` and the standard [`pyproject.toml`](./pyproject.toml) specification (PEP 621 / PEP 735).

---

## Requirements

- Python 3.9 or higher
- [uv](https://github.com/astral-sh/uv) (blazing-fast Python package manager)

---

## Getting Started with `uv`

1. **Sync the virtual environment and install dependencies:**
   ```bash
   uv sync
   ```

2. **Start the application:**
   ```bash
   uv run python run.py
   ```

3. **Open in your browser:**
   Navigate to [http://127.0.0.1:8000](http://127.0.0.1:8000).

---

## Saved connections

`config.json` (git-ignored; copy [`config.example.json`](./config.example.json)) can declare
connection profiles that appear under **Saved Connections** on the start screen:

- `type`: `mongodb`, `postgresql` or `sqlite` (`path`), plus the usual `host`, `port`,
  `database`, `user`, `password`, `auth_source`/`tls` (MongoDB), `sslmode` (PostgreSQL) or `uri`.
  For MongoDB `database` is optional and only picks the initially active database: without it
  the first user database is opened, and every database on the server is browsable anyway.
- Any string may use `${VAR}` or `${VAR:-default}`. Values come from the process environment
  first, then from `env_file` (a `KEY=VALUE` file, relative to `config.json`'s folder), so
  passwords never have to be written in `config.json`. The UI only receives names, labels,
  types and non-templated hosts/databases.
- `ssh_tunnel`: `{host, user, port, password | key_path, local_port, remote_host, remote_port}`.
  tabula runs `ssh -N -L` (password auth needs `sshpass`) and connects through
  `127.0.0.1:local_port`; if that port is already listening, the existing tunnel is reused.
  The tunnel is closed on disconnect and on shutdown.
- `auto_connect: true` connects the first such profile when the server starts.
- `TABULA_CONFIG=/path/to/config.json` uses a config file outside the repository.

---

## Running Tests

To run the full unit and end-to-end integration test suite with `uv`:

```bash
uv run pytest
```
