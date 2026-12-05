/**
 * tabula - SPA Frontend Logic
 */

$(document).ready(function () {
    // ================= GLOBAL STATE =================
    const state = {
        connected: false,
        dbPath: "",
        dbType: "sqlite", // "sqlite", "postgres" or "mongo"
        tables: [],
        views: [],
        // MongoDB: every database of the server with its collections (sidebar tree).
        databases: [],
        activeDatabase: null,
        collapsedDbs: loadCollapsedDbs(),
        activeTable: null,
        activeView: null,
        activeSchema: null,
        activeTab: "tab-data",
        pagination: {
            page: 1,
            pageSize: 50,
            totalPages: 1,
            totalRecords: 0,
            sortBy: null,
            sortDir: "asc",
            search: "",
        },
        fsBrowser: {
            mode: "file", // "file" or "dir"
            targetInputId: null,
            currentPath: null,
        },
        editingRecordPk: null,
    };

    // CodeMirror instance for the console (null if the vendored library is missing).
    let sqlEditor = null;

    // ================= UI INITIALIZATION =================
    $("#connection-tabs .item").tab();
    $("#pg-connection-tabs .item").tab();
    $("#mongo-connection-tabs .item").tab();
    $("#workspace-tabs .item").tab({
        onVisible: function (tabPath) {
            state.activeTab = tabPath;
            if (tabPath === "tab-sql") {
                // The editor was likely initialized while its tab was hidden.
                refreshSqlEditor();
                suggestDefaultQuery();
            }
        },
    });
    $(".ui.dropdown").dropdown();

    // Check whether there is already an active connection on the server
    checkConnectionStatus();
    loadRecentDatabases();
    loadAppConfig();
    loadConnectionProfiles();

    // ================= API CLIENT =================
    async function apiRequest(endpoint, options = {}) {
        const config = {
            headers: {
                "Content-Type": "application/json",
            },
            ...options,
        };
        try {
            const resp = await fetch(endpoint, config);
            const data = await resp.json().catch(() => null);
            if (!resp.ok) {
                const errorMsg = data && data.detail ? data.detail : `HTTP error ${resp.status}`;
                throw new Error(errorMsg);
            }
            return data;
        } catch (err) {
            console.error(`API error at ${endpoint}:`, err);
            if (
                err.name === "TypeError" &&
                (err.message === "Failed to fetch" ||
                 err.message === "Load failed" ||
                 err.message.includes("fetch") ||
                 err.message.includes("NetworkError"))
            ) {
                throw new Error("Cannot connect to backend server. Make sure tabula is running at http://127.0.0.1:8000.");
            }
            throw err;
        }
    }

    function showToast(title, message, type = "info") {
        if ($.toast) {
            // Fomantic renders toast content as HTML; callers pass plain text
            // that may contain table names or server error messages.
            $.toast({
                title: escapeHtml(title),
                message: escapeHtml(message),
                class: type === "error" ? "error" : type === "success" ? "success" : "info",
                showIcon: type === "error" ? "exclamation circle" : type === "success" ? "check circle" : "info circle",
                displayTime: type === "error" ? 6000 : 3500,
                showProgress: "bottom",
                position: "bottom right",
            });
        } else {
            if (type === "error") {
                alert(`${title}: ${message}`);
            }
        }
    }

    // ================= CONNECTION MANAGEMENT =================
    async function loadAppConfig() {
        try {
            const config = await apiRequest("/api/config");
            if (config && config.default_db_path && !$("#input-open-path").val()) {
                $("#input-open-path").val(config.default_db_path);
            }
        } catch (e) {
            console.warn("Could not load app config:", e);
        }
    }

    function updateConnectionStatusDisplay(info) {
        state.connected = info.connected;
        state.dbPath = info.path;
        state.dbType = info.db_type || "sqlite";
        state.activeDatabase = info.database || null;

        let engineName = "SQLite";
        let target = info.path || "";
        if (state.dbType === "mongo") {
            engineName = "MongoDB";
            const hostDisplay = info.host ? `${info.host}:${info.port || 27017}` : "";
            target = [hostDisplay, info.database].filter(Boolean).join(" · ");
        } else if (state.dbType === "postgres") {
            engineName = "PostgreSQL";
            const hostDisplay = info.host ? `${info.host}:${info.port || 5432}` : "";
            target = [hostDisplay, info.database || "postgres"].filter(Boolean).join(" · ");
        }
        const size = info.size_bytes ? ` · ${formatBytes(info.size_bytes)}` : "";
        const statusHtml = `<span class="status-dot on"></span><strong>${engineName}</strong>` +
            `<span class="conn-path" title="${escapeHtml(info.path || "")}">${escapeHtml(target)}${escapeHtml(size)}</span>`;

        $("#nav-db-status").html(statusHtml);
    }

    async function checkConnectionStatus() {
        try {
            const status = await apiRequest("/api/connection/status");
            if (status.connected && status.path) {
                if (state.connected) {
                    updateConnectionStatusDisplay(status);
                } else {
                    setConnectedState(status);
                }
                return status;
            } else {
                setDisconnectedState();
                return null;
            }
        } catch (e) {
            setDisconnectedState();
            return null;
        }
    }

    function setConnectedState(info) {
        updateConnectionStatusDisplay(info);

        $("#btn-refresh-all, #btn-disconnect").show();
        $("#view-connection").hide();
        $("#view-workspace").show();
        applyDbTypeLabels();

        updateSqlTerminalTitle();
        Promise.all([loadTablesList(), loadViewsList()]).then(() => {
            restoreActiveSelection();
        });
        loadRecentDatabases();
    }

    function restoreActiveSelection() {
        try {
            const savedTable = sessionStorage.getItem("vg_active_table");
            const savedView = sessionStorage.getItem("vg_active_view");
            if (savedTable && state.tables.some((t) => t.name === savedTable)) {
                selectActiveTable(savedTable);
            } else if (savedView && state.views.some((v) => v.id === savedView)) {
                selectActiveView(savedView);
            }
        } catch (e) {}
    }

    function setDisconnectedState() {
        state.connected = false;
        state.dbPath = "";
        state.dbType = "sqlite";
        state.tables = [];
        state.views = [];
        state.databases = [];
        state.activeDatabase = null;
        state.activeTable = null;
        state.activeView = null;
        state.activeSchema = null;

        try {
            sessionStorage.removeItem("vg_active_table");
            sessionStorage.removeItem("vg_active_view");
        } catch (e) {}

        $("#views-list").empty();
        $("#count-views").text("0");
        $("#nav-db-status").html('<span class="status-dot"></span> Not connected');
        $("#btn-refresh-all, #btn-disconnect").hide();
        $("#view-workspace").hide();
        $("#view-connection").show();
        $("#active-table-panel").hide();
        $("#empty-table-state").show();
        applyDbTypeLabels();
        updateSqlTerminalTitle();
        resetSqlResults();
    }

    // Makes workspace labels follow the active engine (table vs collection, SQL vs JSON).
    function applyDbTypeLabels() {
        const isMongo = state.dbType === "mongo";
        const objectWord = isMongo ? "collection" : "table";
        const objectsWord = isMongo ? "Collections" : "Tables";
        const queryPlaceholder = isMongo
            ? '{"collection": "my_collection", "operation": "find", "limit": 50}'
            : "SELECT * FROM my_table LIMIT 50;";

        $("#lbl-tables-section").text(objectsWord);
        $("#filter-tables").attr("placeholder", `Filter ${objectsWord.toLowerCase()} & views`);
        $("#btn-filter-tables-toggle").attr("title", `Filter ${objectsWord.toLowerCase()} and views`);
        $("#lbl-new-table").text(isMongo ? "New collection" : "New table");
        $("#btn-modal-create-table").attr("title", isMongo ? "New collection" : "New table");
        $("#lbl-empty-heading").text(`Pick a ${objectWord} to start`);
        $("#lbl-empty-message").text(`Choose a ${objectWord} or custom view in the sidebar to browse its data, or create a new one.`);
        $("#lbl-tab-data").text("Data");
        $("#lbl-tab-schema").text("Structure");
        $("#lbl-tab-sql").text(isMongo ? "Query console" : "SQL console");
        $("#lbl-add-record").text(isMongo ? "New document" : "New record");
        $("#lbl-structure-title").text(isMongo ? "Collection structure" : "Structure and columns");
        $("#lbl-add-column").text(isMongo ? "Add field" : "Add column");
        $("#lbl-drop-table").text(isMongo ? "Drop collection" : "Drop table");
        $("#lbl-schema-type-header").text(isMongo ? "Inferred type" : "Type");
        $("#lbl-query-console-title").text(isMongo ? "MongoDB Query Console" : "SQL Query Console");
        $("#lbl-open-console").text(isMongo ? "Open query console" : "Open SQL console");
        $("#lbl-run-query").text("Run");
        $("#lbl-terminal-prompt").text(isMongo ? "mongo>" : state.dbType === "postgres" ? "psql>" : "sqlite>");
        $("#mongo-query-help").toggle(isMongo);
        $("#lbl-create-table-title").text(isMongo ? "Create collection" : "Create table");
        $("#lbl-create-table-name").text(isMongo ? "Collection name" : "Table name");
        $("#lbl-create-table-confirm").text(isMongo ? "Create collection" : "Create table");
        $("#lbl-column-definition").toggle(!isMongo);
        $("#create-tbl-columns-section").toggle(!isMongo);
        $("#mongo-create-note").toggle(isMongo);
        $("#lbl-add-column-title").text(isMongo ? "Add field to" : "Add column to");
        $("#lbl-add-column-name").text(isMongo ? "Field name" : "Column name");
        $("#lbl-add-column-confirm").text(isMongo ? "Add field" : "Add column");
        $("#lbl-view-query").text(isMongo ? "MongoDB query (JSON)" : "SQL query");
        $("#btn-sql-preset-select").text(isMongo ? "find" : "SELECT *");
        $("#btn-sql-preset-count").text(isMongo ? "count" : "COUNT(*)");
        $("#sql-query-input").attr("placeholder", queryPlaceholder);
        $("#input-search-records").attr("placeholder", isMongo ? "Search documents" : "Search in table");
        $("#input-view-sql").attr(
            "placeholder",
            isMongo
                ? '{"collection": "my_collection", "operation": "find", "filter": {}}'
                : "SELECT id, name FROM my_table WHERE ...;"
        );
        updateEmptyStateCreateButton();
        if (sqlEditor) sqlEditor.setOption("placeholder", queryPlaceholder);
    }

    function classifyRecentConnection(path) {
        if (/^mongodb(\+srv)?:\/\//i.test(path)) return "mongo";
        if (/^postgres(ql)?:\/\//i.test(path)) return "postgres";
        // Parameter-based PostgreSQL connections look like user@host:port/db.
        if (path.includes("@") && !path.startsWith("/") && !/^[A-Za-z]:[\\/]/.test(path)) return "postgres";
        return "sqlite";
    }

    const PROFILE_ICONS = { mongodb: "leaf", postgresql: "server", sqlite: "file alternate outline" };
    const PROFILE_NAMES = { mongodb: "MongoDB", postgresql: "PostgreSQL", sqlite: "SQLite" };

    async function loadConnectionProfiles() {
        try {
            const profiles = await apiRequest("/api/connection/profiles");
            const $list = $("#list-profiles");
            $list.empty();
            if (!profiles || profiles.length === 0) {
                $("#section-profiles").hide();
                return; // the finally block still refreshes the aside
            }
            profiles.forEach((profile) => {
                // Behind an SSH tunnel the configured host is the remote end (usually 127.0.0.1): hide it.
                const host = profile.ssh_tunnel ? null : profile.host;
                const details = [host, profile.database].filter(Boolean).join(" · ") || "—";
                const tags = [`<span class="tag"><i class="${PROFILE_ICONS[profile.type] || "database"} icon"></i>${escapeHtml(PROFILE_NAMES[profile.type] || profile.type)}</span>`];
                if (profile.ssh_tunnel) tags.push('<span class="tag"><i class="lock icon"></i>SSH tunnel</span>');
                if (profile.auto_connect) tags.push('<span class="tag accent">Auto-connect</span>');
                const $item = $(`
                    <div class="conn-item">
                        <div class="conn-item-body">
                            <div class="conn-item-title">${escapeHtml(profile.label)}</div>
                            <div class="conn-item-detail">${escapeHtml(details)}</div>
                            <div class="conn-item-tags">${tags.join("")}</div>
                        </div>
                        <button type="button" class="ui mini button btn-connect-profile">Connect</button>
                    </div>
                `);
                $item.find(".btn-connect-profile").on("click", function (e) {
                    e.stopPropagation();
                    connectToProfile(profile, $(this));
                });
                $list.append($item);
            });
            $("#section-profiles").show();
        } catch (e) {
            console.warn("Could not load connection profiles:", e);
        } finally {
            updateConnectionAside();
        }
    }

    async function connectToProfile(profile, $btn) {
        $btn.addClass("loading disabled");
        try {
            const info = await apiRequest(`/api/connection/profiles/${encodeURIComponent(profile.name)}/connect`, {
                method: "POST",
            });
            showToast("Connected", `Connected to ${profile.label}`, "success");
            setConnectedState(info);
        } catch (err) {
            showToast("Connection Error", err.message, "error");
        } finally {
            $btn.removeClass("loading disabled");
        }
    }

    async function loadRecentDatabases() {
        try {
            const recents = await apiRequest("/api/connection/recent");
            const $listSqlite = $("#list-recent-dbs");
            const $listPg = $("#list-recent-pg");
            const $listMongo = $("#list-recent-mongo");
            $listSqlite.empty();
            if ($listPg.length) $listPg.empty();
            if ($listMongo.length) $listMongo.empty();

            const sqliteRecents = [];
            const pgRecents = [];
            const mongoRecents = [];

            (recents || []).forEach((path) => {
                const kind = classifyRecentConnection(path);
                if (kind === "mongo") mongoRecents.push(path);
                else if (kind === "postgres") pgRecents.push(path);
                else sqliteRecents.push(path);
            });

            if (sqliteRecents.length > 0) {
                $("#section-recent-dbs").show();
                sqliteRecents.forEach((path) => {
                    const $item = $(`
                        <div class="conn-item clickable" title="Use this path">
                            <i class="history icon"></i>
                            <div class="conn-item-body">
                                <div class="conn-item-title">${escapeHtml(getFileName(path))}</div>
                                <div class="conn-item-detail">${escapeHtml(path)}</div>
                            </div>
                            <button type="button" class="ui mini button btn-connect-recent">Connect</button>
                        </div>
                    `);
                    $item.find(".btn-connect-recent").on("click", function (e) {
                        e.stopPropagation();
                        connectToDatabase(path);
                    });
                    $item.on("click", function () {
                        $("#input-open-path").val(path);
                    });
                    $listSqlite.append($item);
                });
            } else {
                $("#section-recent-dbs").hide();
            }

            if (pgRecents.length > 0 && $listPg.length) {
                $("#section-recent-pg").show();
                pgRecents.forEach((path) => {
                    const $item = $(`
                        <div class="conn-item clickable" title="Use this URL">
                            <i class="history icon"></i>
                            <div class="conn-item-body">
                                <div class="conn-item-detail" style="margin: 0; color: var(--ink);">${escapeHtml(path)}</div>
                            </div>
                            <button type="button" class="ui mini button btn-connect-recent-pg">Connect</button>
                        </div>
                    `);
                    $item.find(".btn-connect-recent-pg").on("click", function (e) {
                        e.stopPropagation();
                        connectToPostgres("uri", null, path);
                    });
                    $item.on("click", function () {
                        $("#pg-connection-tabs .item").tab("change tab", "tab-pg-uri");
                        $("#input-pg-uri").val(path);
                    });
                    $listPg.append($item);
                });
            } else if ($listPg.length) {
                $("#section-recent-pg").hide();
            }

            if (mongoRecents.length > 0 && $listMongo.length) {
                $("#section-recent-mongo").show();
                mongoRecents.forEach((path) => {
                    const $item = $(`
                        <div class="conn-item clickable" title="Use this URL">
                            <i class="history icon"></i>
                            <div class="conn-item-body">
                                <div class="conn-item-detail" style="margin: 0; color: var(--ink);">${escapeHtml(path)}</div>
                            </div>
                            <button type="button" class="ui mini button btn-connect-recent-mongo">Connect</button>
                        </div>
                    `);
                    $item.find(".btn-connect-recent-mongo").on("click", function (e) {
                        e.stopPropagation();
                        connectToMongo("uri", null, path);
                    });
                    $item.on("click", function () {
                        $("#mongo-connection-tabs .item").tab("change tab", "tab-mongo-uri");
                        $("#input-mongo-uri").val(path);
                    });
                    $listMongo.append($item);
                });
            } else if ($listMongo.length) {
                $("#section-recent-mongo").hide();
            }
        } catch (e) {
            console.warn("Could not load recent databases:", e);
        } finally {
            updateConnectionAside();
        }
    }

    async function connectToDatabase(path) {
        $("#btn-submit-open").addClass("loading disabled");
        try {
            const info = await apiRequest("/api/connection/open", {
                method: "POST",
                body: JSON.stringify({ path: path }),
            });
            showToast("Connected", `Database opened: ${getFileName(path)}`, "success");
            setConnectedState(info);
        } catch (err) {
            showToast("Connection Error", err.message, "error");
        } finally {
            $("#btn-submit-open").removeClass("loading disabled");
        }
    }

    async function createDatabase(path) {
        $("#btn-submit-create").addClass("loading disabled");
        try {
            const info = await apiRequest("/api/connection/create", {
                method: "POST",
                body: JSON.stringify({ path: path }),
            });
            showToast("Created Successfully", `New database created at: ${path}`, "success");
            setConnectedState(info);
        } catch (err) {
            showToast("Creation Error", err.message, "error");
        } finally {
            $("#btn-submit-create").removeClass("loading disabled");
        }
    }

    // Engine Selector Switcher: tiles + the matching form container. The recent
    // list in the aside follows the engine through #view-connection[data-engine].
    function selectEngine(engine) {
        $("#engine-selector .engine-tile").removeClass("active").attr("aria-pressed", "false");
        $(`#btn-select-engine-${engine}`).addClass("active").attr("aria-pressed", "true");
        $("#container-engine-sqlite").toggle(engine === "sqlite");
        $("#container-engine-pg").toggle(engine === "pg");
        $("#container-engine-mongo").toggle(engine === "mongo");
        $("#view-connection").attr("data-engine", engine);
        if (engine === "pg") $("#pg-connection-tabs .item").tab();
        if (engine === "mongo") $("#mongo-connection-tabs .item").tab();
        updateConnectionAside();
    }

    // Hide the aside (and let the form take the full width) when it has nothing to show.
    function updateConnectionAside() {
        const engine = $("#view-connection").attr("data-engine") || "sqlite";
        const recentId = { sqlite: "#section-recent-dbs", pg: "#section-recent-pg", mongo: "#section-recent-mongo" }[engine];
        const hasProfiles = $("#list-profiles").children().length > 0;
        const hasRecent = $(recentId).find(".conn-item").length > 0;
        $("#conn-layout").toggleClass("has-aside", hasProfiles || hasRecent);
    }

    $("#btn-select-engine-sqlite").on("click", () => selectEngine("sqlite"));
    $("#btn-select-engine-pg").on("click", () => selectEngine("pg"));
    $("#btn-select-engine-mongo").on("click", () => selectEngine("mongo"));

    // ================= THEME =================
    // index.html sets data-theme before first paint; this only toggles and persists it.
    function syncThemeToggle() {
        const dark = document.documentElement.getAttribute("data-theme") === "dark";
        const label = dark ? "Switch to light theme" : "Switch to dark theme";
        $("#btn-theme-toggle").attr({ "aria-label": label, title: label });
    }
    $("#btn-theme-toggle").on("click", function () {
        const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
        document.documentElement.setAttribute("data-theme", next);
        try {
            localStorage.setItem("tabula-theme", next);
        } catch (e) {}
        syncThemeToggle();
        if (sqlEditor) sqlEditor.refresh();
    });
    syncThemeToggle();

    // PostgreSQL Connection & Testing Logic
    function getPgParamsFromForm() {
        return {
            host: $("#input-pg-host").val().trim() || "localhost",
            port: parseInt($("#input-pg-port").val(), 10) || 5432,
            database: $("#input-pg-db").val().trim() || "postgres",
            user: $("#input-pg-user").val().trim() || "postgres",
            password: $("#input-pg-pass").val() || "",
            sslmode: $("#select-pg-sslmode").val() || "prefer",
        };
    }

    async function testPostgresConnection(mode, params, uri) {
        const $btn = mode === "uri" ? $("#btn-pg-test-uri") : $("#btn-pg-test-params");
        $btn.addClass("loading disabled");
        $("#pg-test-result").hide().removeClass("positive negative");

        try {
            const payload = mode === "uri" ? { mode: "uri", uri: uri } : { mode: "params", params: params };
            const res = await apiRequest("/api/connection/postgres/test", {
                method: "POST",
                body: JSON.stringify(payload),
            });

            if (res.success) {
                $("#pg-test-result")
                    .addClass("positive")
                    .html(`<i class="check circle icon"></i> <strong>Connection successful!</strong> ${escapeHtml(res.server_version || '')} (${escapeHtml(res.database || '')})`)
                    .show();
                showToast("Connection Test OK", "PostgreSQL server is reachable", "success");
            } else {
                $("#pg-test-result")
                    .addClass("negative")
                    .html(`<i class="times circle icon"></i> <strong>Connection failed:</strong> ${escapeHtml(res.message)}`)
                    .show();
                showToast("Connection Failed", res.message, "error");
            }
        } catch (err) {
            $("#pg-test-result")
                .addClass("negative")
                .html(`<i class="times circle icon"></i> <strong>Error:</strong> ${escapeHtml(err.message)}`)
                .show();
            showToast("Test Error", err.message, "error");
        } finally {
            $btn.removeClass("loading disabled");
        }
    }

    async function connectToPostgres(mode, params, uri) {
        const $btn = mode === "uri" ? $("#btn-pg-connect-uri") : $("#btn-pg-connect-params");
        $btn.addClass("loading disabled");
        $("#pg-test-result").hide();

        try {
            const payload = mode === "uri" ? { mode: "uri", uri: uri } : { mode: "params", params: params };
            const info = await apiRequest("/api/connection/postgres/connect", {
                method: "POST",
                body: JSON.stringify(payload),
            });
            showToast("Connected", `Connected to PostgreSQL: ${info.database || info.path}`, "success");
            setConnectedState(info);
        } catch (err) {
            showToast("PostgreSQL Connection Error", err.message, "error");
        } finally {
            $btn.removeClass("loading disabled");
        }
    }

    $("#btn-pg-test-params").on("click", function () {
        const params = getPgParamsFromForm();
        testPostgresConnection("params", params, null);
    });

    $("#form-pg-params").on("submit", function (e) {
        e.preventDefault();
        const params = getPgParamsFromForm();
        connectToPostgres("params", params, null);
    });

    $("#btn-pg-test-uri").on("click", function () {
        const uri = $("#input-pg-uri").val().trim();
        if (!uri) {
            showToast("Missing URI", "Please enter a PostgreSQL connection URL", "error");
            return;
        }
        testPostgresConnection("uri", null, uri);
    });

    $("#form-pg-uri").on("submit", function (e) {
        e.preventDefault();
        const uri = $("#input-pg-uri").val().trim();
        if (uri) connectToPostgres("uri", null, uri);
    });

    // MongoDB Connection & Testing Logic
    function getMongoParamsFromForm() {
        return {
            host: $("#input-mongo-host").val().trim() || "localhost",
            port: parseInt($("#input-mongo-port").val(), 10) || 27017,
            database: $("#input-mongo-db").val().trim() || null,
            user: $("#input-mongo-user").val().trim() || "",
            password: $("#input-mongo-pass").val() || "",
            auth_source: $("#input-mongo-authsource").val().trim() || "admin",
            tls: $("#check-mongo-tls").is(":checked"),
        };
    }

    async function testMongoConnection(mode, params, uri) {
        const $btn = mode === "uri" ? $("#btn-mongo-test-uri") : $("#btn-mongo-test-params");
        $btn.addClass("loading disabled");
        $("#mongo-test-result").hide().removeClass("positive negative");

        try {
            const payload = mode === "uri" ? { mode: "uri", uri: uri } : { mode: "params", params: params };
            const res = await apiRequest("/api/connection/mongo/test", {
                method: "POST",
                body: JSON.stringify(payload),
            });

            if (res.success) {
                $("#mongo-test-result")
                    .addClass("positive")
                    .html(`<i class="check circle icon"></i> <strong>Connection successful!</strong> ${escapeHtml(res.server_version || "")} (${escapeHtml(res.database || "")})`)
                    .show();
                showToast("Connection Test OK", "MongoDB server is reachable", "success");
            } else {
                $("#mongo-test-result")
                    .addClass("negative")
                    .html(`<i class="times circle icon"></i> <strong>Connection failed:</strong> ${escapeHtml(res.message)}`)
                    .show();
                showToast("Connection Failed", res.message, "error");
            }
        } catch (err) {
            $("#mongo-test-result")
                .addClass("negative")
                .html(`<i class="times circle icon"></i> <strong>Error:</strong> ${escapeHtml(err.message)}`)
                .show();
            showToast("Test Error", err.message, "error");
        } finally {
            $btn.removeClass("loading disabled");
        }
    }

    async function connectToMongo(mode, params, uri) {
        const $btn = mode === "uri" ? $("#btn-mongo-connect-uri") : $("#btn-mongo-connect-params");
        $btn.addClass("loading disabled");
        $("#mongo-test-result").hide();

        try {
            const payload = mode === "uri" ? { mode: "uri", uri: uri } : { mode: "params", params: params };
            const info = await apiRequest("/api/connection/mongo/connect", {
                method: "POST",
                body: JSON.stringify(payload),
            });
            showToast("Connected", `Connected to MongoDB: ${info.database || info.path}`, "success");
            setConnectedState(info);
        } catch (err) {
            showToast("MongoDB Connection Error", err.message, "error");
        } finally {
            $btn.removeClass("loading disabled");
        }
    }

    $("#btn-mongo-test-params").on("click", function () {
        testMongoConnection("params", getMongoParamsFromForm(), null);
    });

    $("#form-mongo-params").on("submit", function (e) {
        e.preventDefault();
        connectToMongo("params", getMongoParamsFromForm(), null);
    });

    $("#btn-mongo-test-uri").on("click", function () {
        const uri = $("#input-mongo-uri").val().trim();
        if (!uri) {
            showToast("Missing URI", "Please enter a MongoDB connection URL", "error");
            return;
        }
        testMongoConnection("uri", null, uri);
    });

    $("#form-mongo-uri").on("submit", function (e) {
        e.preventDefault();
        const uri = $("#input-mongo-uri").val().trim();
        if (uri) connectToMongo("uri", null, uri);
    });

    $("#form-open-db").on("submit", function (e) {
        e.preventDefault();
        const p = $("#input-open-path").val().trim();
        if (p) connectToDatabase(p);
    });

    $("#form-create-db").on("submit", function (e) {
        e.preventDefault();
        const dir = $("#input-create-dir").val().trim();
        let fname = $("#input-create-filename").val().trim();
        if (!fname.includes(".")) {
            fname += ".sqlite";
        }
        const fullPath = dir.endsWith("/") ? dir + fname : dir + "/" + fname;
        createDatabase(fullPath);
    });

    $("#btn-disconnect").on("click", async function () {
        try {
            await apiRequest("/api/connection/close", { method: "POST" });
            showToast("Disconnected", "Session closed successfully", "info");
            setDisconnectedState();
            loadRecentDatabases();
        } catch (e) {
            console.error(e);
        }
    });

    $("#btn-refresh-all").on("click", async function () {
        const $btn = $(this);
        const $icon = $btn.find("i");
        $icon.addClass("loading");
        $btn.css("pointer-events", "none").css("opacity", "0.7");

        try {
            await checkConnectionStatus();
            if (!state.connected) return;

            await Promise.all([loadTablesList(), loadViewsList()]);

            if (state.activeTable) {
                const stillExists = state.tables.some((t) => t.name === state.activeTable);
                if (stillExists) {
                    await loadActiveTable();
                } else {
                    state.activeTable = null;
                    state.activeSchema = null;
                    try { sessionStorage.removeItem("vg_active_table"); } catch (e) {}
                    $("#active-table-panel").hide();
                    $("#empty-table-state").show();
                    showToast("Table Removed", "The active table no longer exists in the database", "info");
                }
            } else if (state.activeView) {
                const updatedView = state.views.find((v) => v.id === state.activeView.id);
                if (updatedView) {
                    state.activeView = updatedView;
                    await loadActiveView();
                } else {
                    state.activeView = null;
                    try { sessionStorage.removeItem("vg_active_view"); } catch (e) {}
                    $("#active-table-panel").hide();
                    $("#empty-table-state").show();
                    showToast("View Removed", "The active custom view no longer exists", "info");
                }
            }

            if (state.activeTab === "tab-sql") {
                refreshSqlEditor();
            }

            showToast("Refreshed", "Catalog and data updated", "success");
        } catch (err) {
            showToast("Error refreshing", err.message, "error");
        } finally {
            $icon.removeClass("loading");
            $btn.css("pointer-events", "").css("opacity", "");
        }
    });

    // ================= FILESYSTEM BROWSER =================
    function openFsBrowser(mode, targetInputId, initialPath) {
        state.fsBrowser.mode = mode;
        state.fsBrowser.targetInputId = targetInputId;
        $("#btn-fs-select-current").toggle(mode === "dir");
        $("#fs-title").text(mode === "dir" ? "Choose a folder" : "Open a database file");
        $("#fs-hint").text(
            mode === "dir"
                ? "Open a folder, then use “Select this folder”."
                : "Click a database file to use it. Files marked .db, .sqlite or .sqlite3 are highlighted."
        );
        loadFsDirectory(initialPath || "");
        $("#modal-fs-browser").modal("show");
    }

    async function loadFsDirectory(path) {
        const $list = $("#fs-item-list");
        $list.html('<div class="fs-note"><div class="ui active mini inline loader"></div> Loading…</div>');

        try {
            const url = path ? `/api/fs/browse?path=${encodeURIComponent(path)}` : "/api/fs/browse";
            const data = await apiRequest(url);
            state.fsBrowser.currentPath = data.current_path;

            // Render breadcrumbs
            renderFsBreadcrumbs(data.current_path, data.parent_path);
            $("#fs-current-path").text(data.current_path).attr("title", data.current_path);

            $list.empty();

            // Option to go up to the parent directory
            if (data.parent_path) {
                const $parent = $(`
                    <button type="button" class="fs-item is-up" role="listitem">
                        <i class="level up alternate icon"></i>
                        <span class="fs-name">..</span>
                        <span class="fs-meta">Parent folder</span>
                    </button>
                `);
                $parent.on("click", () => loadFsDirectory(data.parent_path));
                $list.append($parent);
            }

            if (!data.items || data.items.length === 0) {
                $list.append('<div class="fs-note">This folder is empty.</div>');
                return;
            }

            data.items.forEach((item) => {
                const kind = item.is_dir ? "is-dir" : item.is_db ? "is-db" : "is-file";
                const iconClass = item.is_dir ? "folder icon" : item.is_db ? "database icon" : "file outline icon";
                const sizeLabel = item.size_bytes ? formatBytes(item.size_bytes) : "";
                const selectable = item.is_dir || state.fsBrowser.mode === "file";
                const $it = $(`
                    <button type="button" class="fs-item ${kind}" role="listitem" ${selectable ? "" : "disabled"}>
                        <i class="${iconClass}"></i>
                        <span class="fs-name">${escapeHtml(item.name)}</span>
                        <span class="fs-meta">${escapeHtml(sizeLabel)}</span>
                        ${item.is_dir ? '<i class="angle right icon fs-chevron"></i>' : ""}
                    </button>
                `);

                if (item.is_dir) {
                    $it.on("click", () => loadFsDirectory(item.path));
                } else if (state.fsBrowser.mode === "file") {
                    $it.on("click", () => {
                        $(`#${state.fsBrowser.targetInputId}`).val(item.path);
                        $("#modal-fs-browser").modal("hide");
                    });
                }
                $list.append($it);
            });
        } catch (err) {
            $list.html(`<div class="fs-note is-error"><i class="exclamation circle icon"></i> ${escapeHtml(err.message)}</div>`);
        }
    }

    function renderFsBreadcrumbs(currentPath, parentPath) {
        const $bc = $("#fs-breadcrumb");
        $bc.empty();
        const parts = currentPath.split("/").filter(Boolean);
        let accumulated = "";

        const $root = $('<button type="button" class="crumb" aria-label="Root folder"><i class="hdd outline icon"></i></button>');
        $root.on("click", () => loadFsDirectory("/"));
        $bc.append($root);

        parts.forEach((p, idx) => {
            accumulated += "/" + p;
            const target = accumulated;
            $bc.append('<span class="crumb-sep" aria-hidden="true">/</span>');
            if (idx === parts.length - 1) {
                $bc.append(`<span class="crumb active" aria-current="location">${escapeHtml(p)}</span>`);
            } else {
                const $sec = $(`<button type="button" class="crumb">${escapeHtml(p)}</button>`);
                $sec.on("click", () => loadFsDirectory(target));
                $bc.append($sec);
            }
        });
    }

    $("#btn-open-browse").on("click", function () {
        openFsBrowser("file", "input-open-path", ($("#input-open-path").val() || "").trim());
    });

    $("#btn-create-browse-dir").on("click", function () {
        openFsBrowser("dir", "input-create-dir", ($("#input-create-dir").val() || "").trim());
    });

    $("#btn-fs-select-current").on("click", function () {
        if (state.fsBrowser.currentPath && state.fsBrowser.targetInputId) {
            $(`#${state.fsBrowser.targetInputId}`).val(state.fsBrowser.currentPath);
            $("#modal-fs-browser").modal("hide");
        }
    });

    // ================= TABLES SIDEBAR =================
    // The empty-state button reads "Create First Table" only while the database
    // has no tables; once it has any, creating another one is "Add New Table".
    function updateEmptyStateCreateButton() {
        const hasTables = state.tables.length > 0;
        if (state.dbType === "mongo") {
            $("#btn-empty-create-table-label").text(hasTables ? "New collection" : "Create first collection");
        } else {
            $("#btn-empty-create-table-label").text(hasTables ? "New table" : "Create first table");
        }
    }

    async function loadTablesList() {
        try {
            const tables = await apiRequest("/api/tables");
            state.tables = tables;
            state.databases = [];
            if (state.dbType === "mongo") {
                try {
                    state.databases = await apiRequest("/api/databases?collections=true");
                } catch (e) {
                    console.warn("Could not list the server databases:", e);
                }
            }
            const total = state.databases.length
                ? state.databases.reduce((n, d) => n + (d.active ? tables.length : d.collections.length), 0)
                : tables.length;
            $("#count-tables").text(total);
            updateEmptyStateCreateButton();
            renderTablesList();
        } catch (err) {
            showToast("Error", err.message, "error");
        }
    }

    function loadCollapsedDbs() {
        try {
            return new Set(JSON.parse(sessionStorage.getItem("vg_collapsed_dbs") || "[]"));
        } catch (e) {
            return new Set();
        }
    }

    function saveCollapsedDbs() {
        try {
            sessionStorage.setItem("vg_collapsed_dbs", JSON.stringify([...state.collapsedDbs]));
        } catch (e) {}
    }

    // One sidebar row for a table/collection. `dbName` is the database it lives in
    // (MongoDB tree); acting on a collection of another database switches to it first.
    function buildTableItem(t, dbName) {
        const isView = t.type === "view";
        const isMongo = state.dbType === "mongo";
        const inActiveDb = !dbName || dbName === state.activeDatabase;
        const icon = isView ? "eye outline icon" : isMongo ? "file alternate outline icon" : "table icon";
        const countLabel = t.row_count !== null && t.row_count !== undefined
            ? `<span class="ws-item-count">${escapeHtml(formatCount(t.row_count))}</span>` : "";
        const activeClass = inActiveDb && state.activeTable === t.name ? "active" : "";
        const dropLabel = isView ? "Drop view" : isMongo ? "Drop collection" : "Drop table";
        const renameItem = isView
            ? ""
            : `<div class="item row-action-rename">
                            <i class="edit icon"></i> Rename ${isMongo ? "collection" : "table"}
                        </div>`;

        const $item = $(`
            <div class="ws-item ${activeClass} ${dbName ? "db-child" : ""}" data-table="${escapeHtml(t.name)}" role="button" tabindex="0">
                <i class="${icon}"></i>
                <span class="ws-item-name" title="${escapeHtml(t.name)}">${escapeHtml(t.name)}</span>
                ${countLabel}
                <div class="ui dropdown row-actions" aria-label="Actions for ${escapeHtml(t.name)}">
                    <i class="ellipsis horizontal icon"></i>
                    <div class="menu">
                        ${renameItem}
                        <div class="item row-action-drop">
                            <i class="trash icon"></i> ${dropLabel}
                        </div>
                    </div>
                </div>
            </div>
        `);

        const inDb = async (fn) => {
            if (!inActiveDb && !(await switchDatabase(dbName))) return;
            fn();
        };

        // Keep the actions menu from also selecting the table
        $item.find(".row-actions").on("click", function (e) {
            e.stopPropagation();
        });
        $item.find(".row-action-drop").on("click", function (e) {
            e.preventDefault();
            e.stopPropagation();
            inDb(() => confirmDropCollection(t.name, t.type));
        });
        $item.find(".row-action-rename").on("click", function (e) {
            e.preventDefault();
            e.stopPropagation();
            inDb(() => openRenameTableModal(t.name));
        });

        $item.on("click", function (e) {
            if ($(e.target).closest(".row-actions").length) return;
            inDb(() => selectActiveTable(t.name));
        });
        $item.on("keydown", function (e) {
            if ((e.key === "Enter" || e.key === " ") && e.target === this) {
                e.preventDefault();
                inDb(() => selectActiveTable(t.name));
            }
        });
        return $item;
    }

    function renderTablesList() {
        const filter = $("#filter-tables").val().toLowerCase().trim();
        const $list = $("#tables-list");
        $list.empty();

        if (state.dbType === "mongo" && state.databases.length) {
            renderDatabaseTree($list, filter);
        } else {
            const filtered = state.tables.filter((t) => t.name.toLowerCase().includes(filter));
            if (filtered.length === 0) {
                $list.append(`<div class="ws-list-note">${filter ? "No matching tables" : "No tables yet"}</div>`);
                return;
            }
            filtered.forEach((t) => $list.append(buildTableItem(t, null)));
        }

        // The list is re-rendered on every change, so (re)initialize the row menus.
        // `context` points at the scrolling list so the menu opens upward when it
        // would otherwise be clipped by the container's overflow.
        $list.find(".row-actions").dropdown({
            direction: "auto",
            context: "#tables-list",
        });
    }

    // MongoDB: the connection is server-level, so the sidebar shows every database
    // as a collapsible group with its collections. The filter matches database or
    // collection names and expands the groups it hits.
    function renderDatabaseTree($list, filter) {
        let shown = 0;
        state.databases.forEach((db) => {
            const isActive = db.name === state.activeDatabase;
            const collections = isActive ? state.tables : db.collections;
            const dbMatches = filter && db.name.toLowerCase().includes(filter);
            const visible = filter && !dbMatches
                ? collections.filter((c) => c.name.toLowerCase().includes(filter))
                : collections;
            if (filter && !dbMatches && visible.length === 0) return;
            shown++;

            const collapsed = !filter && state.collapsedDbs.has(db.name);
            const size = db.size_bytes ? ` · ${formatBytes(db.size_bytes)}` : "";
            const $header = $(`
                <button type="button" class="db-group-header ${isActive ? "db-active" : ""}" data-db="${escapeHtml(db.name)}"
                   aria-expanded="${collapsed ? "false" : "true"}"
                   title="${escapeHtml(db.name)}${size}${isActive ? " · active database" : " · click a collection to switch to this database"}">
                    <i class="angle ${collapsed ? "right" : "down"} icon"></i>
                    <i class="database icon"></i>
                    <span class="ws-item-name">${escapeHtml(db.name)}</span>
                    ${isActive ? '<span class="tag accent">active</span>' : ""}
                    <span class="ws-item-count">${collections.length}</span>
                </button>
            `);
            $header.on("click", function () {
                if (state.collapsedDbs.has(db.name)) state.collapsedDbs.delete(db.name);
                else state.collapsedDbs.add(db.name);
                saveCollapsedDbs();
                renderTablesList();
            });
            $list.append($header);

            if (collapsed) return;
            if (visible.length === 0) {
                $list.append('<div class="ws-list-note db-child">No collections</div>');
            }
            visible.forEach((c) => $list.append(buildTableItem(c, db.name)));
        });
        if (shown === 0) {
            $list.append('<div class="ws-list-note">No matching collections</div>');
        }
    }

    // Make another database of the same MongoDB server the active one.
    async function switchDatabase(name) {
        if (!name || name === state.activeDatabase) return true;
        try {
            const info = await apiRequest("/api/databases/select", {
                method: "POST",
                body: JSON.stringify({ name: name }),
            });
            state.activeTable = null;
            state.activeView = null;
            state.activeSchema = null;
            try {
                sessionStorage.removeItem("vg_active_table");
                sessionStorage.removeItem("vg_active_view");
            } catch (e) {}
            $("#active-table-panel").hide();
            $("#empty-table-state").show();
            updateConnectionStatusDisplay(info);
            updateSqlTerminalTitle();
            await Promise.all([loadTablesList(), loadViewsList()]);
            return true;
        } catch (err) {
            showToast("Error", err.message, "error");
            return false;
        }
    }

    // Sidebar "Filter tables & views" input: its icon doubles as a clear button, showing
    // a magnifier when empty and an "x" (which clears the filter) once there is text.
    function updateTablesFilterButton() {
        const hasText = $("#filter-tables").val().length > 0;
        $("#btn-filter-tables-toggle").toggle(hasText);
    }

    $("#filter-tables").on("input", function () {
        renderTablesList();
        renderViewsList();
        updateTablesFilterButton();
    });

    $("#btn-filter-tables-toggle").on("click", function () {
        if ($("#filter-tables").val().length > 0) {
            $("#filter-tables").val("");
            renderTablesList();
            renderViewsList();
            updateTablesFilterButton();
        } else {
            $("#filter-tables").focus();
        }
    });

    function selectActiveTable(tableName) {
        state.activeTable = tableName;
        state.activeView = null;
        try {
            sessionStorage.setItem("vg_active_table", tableName);
            sessionStorage.removeItem("vg_active_view");
        } catch (e) {}
        state.pagination.page = 1;
        state.pagination.search = "";
        state.pagination.sortBy = null;
        state.pagination.sortDir = "asc";
        $("#input-search-records").val("");
        updateSearchButton();

        renderTablesList();
        renderViewsList();
        loadActiveTable();
    }

    async function loadActiveTable() {
        if (!state.activeTable) return;

        $("#empty-table-state").hide();
        $("#active-table-panel").show();
        $("#active-table-name").text(state.activeTable);
        $("#badge-active-type").hide();
        $("#active-table-subheader").text("Loading…");
        $("#btn-add-record").show();
        $("#table-schema-actions").show();
        $("#view-schema-actions").hide();
        $("#schema-sql-view-title").text(state.dbType === "mongo" ? "Collection notes" : "CREATE statement");

        await loadTableSchema();
        await loadTableRecords();
    }

    // ================= CUSTOM VIEWS SIDEBAR & MANAGEMENT =================
    async function loadViewsList() {
        try {
            const views = await apiRequest("/api/views");
            state.views = views;
            $("#count-views").text(views.length);
            renderViewsList();
        } catch (err) {
            console.warn("Could not load custom views:", err);
        }
    }

    function renderViewsList() {
        const filter = $("#filter-tables").val().toLowerCase().trim();
        const $list = $("#views-list");
        $list.empty();

        if (state.views.length === 0) {
            $list.append(`
                <div class="ws-list-note">
                    No custom views yet. <a href="#" id="link-create-first-view">Create one</a>
                </div>
            `);
            $list.find("#link-create-first-view").on("click", function (e) {
                e.preventDefault();
                openCreateViewModal();
            });
            return;
        }

        const filtered = state.views.filter(
            (v) => v.name.toLowerCase().includes(filter) || (v.description && v.description.toLowerCase().includes(filter))
        );

        if (filtered.length === 0) {
            $list.append('<div class="ws-list-note">No matching views</div>');
            return;
        }

        filtered.forEach((v) => {
            const isActive = state.activeView && state.activeView.id === v.id;
            const activeClass = isActive ? "active" : "";

            const $item = $(`
                <div class="ws-item ${activeClass}" data-view-id="${escapeHtml(v.id)}" role="button" tabindex="0">
                    <i class="eye outline icon"></i>
                    <span class="ws-item-name" title="${escapeHtml(v.name)}">${escapeHtml(v.name)}</span>
                    <div class="ui dropdown row-actions" aria-label="Actions for ${escapeHtml(v.name)}">
                        <i class="ellipsis horizontal icon"></i>
                        <div class="menu">
                            <div class="item row-action-view-open-sql">
                                <i class="terminal icon"></i> Open in SQL Console
                            </div>
                            <div class="item row-action-view-edit">
                                <i class="edit icon"></i> Edit view
                            </div>
                            <div class="item row-action-view-delete">
                                <i class="trash icon"></i> Delete view
                            </div>
                        </div>
                    </div>
                </div>
            `);

            $item.find(".row-actions").on("click", function (e) {
                e.stopPropagation();
            });
            $item.find(".row-action-view-open-sql").on("click", function (e) {
                e.preventDefault();
                e.stopPropagation();
                openViewInSqlConsole(v);
            });
            $item.find(".row-action-view-edit").on("click", function (e) {
                e.preventDefault();
                e.stopPropagation();
                openEditViewModal(v);
            });
            $item.find(".row-action-view-delete").on("click", function (e) {
                e.preventDefault();
                e.stopPropagation();
                confirmDeleteView(v);
            });

            $item.on("click", function (e) {
                if ($(e.target).closest(".row-actions").length) return;
                selectActiveView(v.id);
            });
            $item.on("keydown", function (e) {
                if ((e.key === "Enter" || e.key === " ") && e.target === this) {
                    e.preventDefault();
                    selectActiveView(v.id);
                }
            });

            $list.append($item);
        });

        $list.find(".row-actions").dropdown({
            direction: "auto",
            context: "#views-list",
        });
    }

    function selectActiveView(viewId) {
        const view = state.views.find((v) => v.id === viewId);
        if (!view) return;

        state.activeView = view;
        state.activeTable = null;
        state.activeSchema = null;
        try {
            sessionStorage.setItem("vg_active_view", viewId);
            sessionStorage.removeItem("vg_active_table");
        } catch (e) {}
        state.pagination.page = 1;
        state.pagination.search = "";
        state.pagination.sortBy = null;
        state.pagination.sortDir = "asc";
        $("#input-search-records").val("");
        updateSearchButton();

        renderTablesList();
        renderViewsList();
        loadActiveView();
    }

    async function loadActiveView() {
        if (!state.activeView) return;

        $("#empty-table-state").hide();
        $("#active-table-panel").show();
        $("#active-table-name").text(state.activeView.name);
        $("#badge-active-type").text("Custom view · read-only").show();
        $("#active-table-subheader").text("Loading…");
        $("#btn-add-record").hide();

        $("#table-schema-actions").hide();
        $("#view-schema-actions").show();
        $("#schema-sql-view-title").text("View query · stored in views.json");
        $("#schema-sql-view").text(state.activeView.sql);

        await loadViewRecords();
    }

    async function loadViewRecords() {
        if (!state.activeView) return;
        const $head = $("#grid-head");
        const $body = $("#grid-body");
        $body.html('<tr><td colspan="100" class="center aligned"><div class="ui active inline loader"></div> Loading view data...</td></tr>');

        const params = new URLSearchParams({
            page: state.pagination.page,
            page_size: state.pagination.pageSize,
            sort_dir: state.pagination.sortDir,
        });
        if (state.pagination.sortBy) params.append("sort_by", state.pagination.sortBy);
        if (state.pagination.search) params.append("search", state.pagination.search);

        try {
            const data = await apiRequest(`/api/views/${encodeURIComponent(state.activeView.id)}/records?${params.toString()}`);

            // If records were deleted and current page is beyond total pages, clamp and reload
            if (data.total > 0 && state.pagination.page > data.total_pages) {
                state.pagination.page = data.total_pages;
                return loadViewRecords();
            }

            state.pagination.totalRecords = data.total;
            state.pagination.totalPages = data.total_pages;

            updatePagingInfo(data);
            renderRecordsTable(data, true);
        } catch (err) {
            $body.html(`<tr><td colspan="100" class="negative center aligned">${escapeHtml(err.message)}</td></tr>`);
        }
    }

    function openCreateViewModal(initialSql = "") {
        $("#modal-custom-view-title").text("New custom view");
        $("#input-view-id").val("");
        $("#input-view-name").val("");
        $("#input-view-description").val("");
        let defaultQuery = initialSql;
        if (!defaultQuery && state.activeTable) {
            defaultQuery = state.dbType === "mongo"
                ? JSON.stringify({ collection: state.activeTable, operation: "find", filter: {}, limit: 50 }, null, 2)
                : `SELECT * FROM "${state.activeTable}" LIMIT 50;`;
        }
        $("#input-view-sql").val(defaultQuery || "");
        $("#view-test-result").hide().empty();
        $("#btn-confirm-save-view").text("Save view");
        $("#modal-custom-view").modal("show");
    }

    function openEditViewModal(view) {
        $("#modal-custom-view-title").html(`Edit view <span class="mono">${escapeHtml(view.name)}</span>`);
        $("#input-view-id").val(view.id);
        $("#input-view-name").val(view.name);
        $("#input-view-description").val(view.description || "");
        $("#input-view-sql").val(view.sql);
        $("#view-test-result").hide().empty();
        $("#btn-confirm-save-view").text("Update view");
        $("#modal-custom-view").modal("show");
    }

    function openViewInSqlConsole(view) {
        setSqlQuery(view.sql);
        $("#empty-table-state").hide();
        $("#active-table-panel").show();
        $('#workspace-tabs .item[data-tab="tab-sql"]').click();
        refreshSqlEditor();
        focusSqlEditor();
    }

    function confirmDeleteView(view) {
        $("#confirm-delete-title").text("Delete custom view");
        $("#confirm-delete-message").html(
            `Delete the custom view <strong>${escapeHtml(view.name)}</strong>? It is removed from views.json; the database is not modified.`
        );

        $("#btn-confirm-delete-execute").text("Delete").off("click").on("click", async function () {
            try {
                await apiRequest(`/api/views/${encodeURIComponent(view.id)}`, { method: "DELETE" });
                showToast("View Deleted", `Custom view "${view.name}" deleted successfully`, "info");
                $("#modal-confirm-delete").modal("hide");

                if (state.activeView && state.activeView.id === view.id) {
                    state.activeView = null;
                    try { sessionStorage.removeItem("vg_active_view"); } catch (e) {}
                    $("#active-table-panel").hide();
                    $("#empty-table-state").show();
                }
                loadViewsList();
            } catch (err) {
                showToast("Error deleting view", err.message, "error");
            }
        });

        $("#modal-confirm-delete").modal("show");
    }

    // ================= TAB 1: DATA VIEWER AND EDITOR =================
    async function loadTableSchema() {
        try {
            const schema = await apiRequest(`/api/tables/${encodeURIComponent(state.activeTable)}/schema`);
            state.activeSchema = schema;
            renderSchemaTable(schema);
        } catch (err) {
            showToast("Error fetching schema", err.message, "error");
        }
    }

    async function loadTableRecords() {
        if (state.activeView) {
            return loadViewRecords();
        }
        if (!state.activeTable) return;
        const $head = $("#grid-head");
        const $body = $("#grid-body");
        $body.html('<tr><td colspan="100" class="center aligned"><div class="ui active inline loader"></div> Loading data...</td></tr>');

        const params = new URLSearchParams({
            page: state.pagination.page,
            page_size: state.pagination.pageSize,
            sort_dir: state.pagination.sortDir,
        });
        if (state.pagination.sortBy) params.append("sort_by", state.pagination.sortBy);
        if (state.pagination.search) params.append("search", state.pagination.search);

        try {
            const data = await apiRequest(`/api/tables/${encodeURIComponent(state.activeTable)}/records?${params.toString()}`);

            // If records were deleted and current page is beyond total pages, clamp and reload
            if (data.total > 0 && state.pagination.page > data.total_pages) {
                state.pagination.page = data.total_pages;
                return loadTableRecords();
            }

            state.pagination.totalRecords = data.total;
            state.pagination.totalPages = data.total_pages;

            updatePagingInfo(data);
            renderRecordsTable(data, false);
        } catch (err) {
            $body.html(`<tr><td colspan="100" class="negative center aligned">${escapeHtml(err.message)}</td></tr>`);
        }
    }

    // Subtitle ("1,284 records · 5 columns"), range text and pager labels.
    function updatePagingInfo(data) {
        const noun = state.dbType === "mongo" ? "document" : "record";
        const cols = (data.columns || []).length;
        const parts = [`${formatCount(data.total)} ${noun}${data.total === 1 ? "" : "s"}`];
        if (cols) parts.push(`${cols} ${state.dbType === "mongo" ? "field" : "column"}${cols === 1 ? "" : "s"}`);
        if (state.activeView && state.activeView.description) parts.push(state.activeView.description);
        $("#active-table-subheader").text(parts.join(" · "));

        const first = data.total ? (data.page - 1) * data.page_size + 1 : 0;
        const last = Math.min(data.page * data.page_size, data.total);
        $("#lbl-page-range").text(data.total ? `Showing ${formatCount(first)}–${formatCount(last)} of ${formatCount(data.total)}` : "");
        $("#lbl-page-current").text(data.page);
        $("#lbl-page-num").text(data.page);
        $("#lbl-page-total").text(Math.max(1, data.total_pages));
        $("#btn-page-first, #btn-page-prev").prop("disabled", data.page <= 1);
        $("#btn-page-next, #btn-page-last").prop("disabled", data.page >= data.total_pages);
    }

    function formatCount(n) {
        return typeof n === "number" ? n.toLocaleString("en-US") : String(n);
    }

    function renderRecordsTable(data, isCustomView = false) {
        const $head = $("#grid-head");
        const $body = $("#grid-body");
        $head.empty();
        $body.empty();

        if (!data.columns || data.columns.length === 0) {
            $head.append("<tr><th>No columns</th></tr>");
            $body.append('<tr><td class="center aligned">No columns returned</td></tr>');
            return;
        }

        // Header: name, type (from the loaded schema) and sort state; click to sort.
        const $trHead = $("<tr></tr>");
        const colTypes = {};
        if (!isCustomView && state.activeSchema && state.activeSchema.columns) {
            state.activeSchema.columns.forEach((c) => { colTypes[c.name] = c.type; });
        }

        data.columns.forEach((col) => {
            const isPk = data.pk_columns && data.pk_columns.includes(col);
            const isSorted = state.pagination.sortBy === col;
            let sortIcon = "";
            if (isSorted) {
                sortIcon = state.pagination.sortDir === "desc" ? '<i class="sort down icon"></i>' : '<i class="sort up icon"></i>';
            }
            const type = colTypes[col] ? `<span class="col-type">${escapeHtml(colTypes[col])}</span>` : "";

            const $th = $(`
                <th scope="col" aria-sort="${isSorted ? (state.pagination.sortDir === "desc" ? "descending" : "ascending") : "none"}">
                    <span class="th-inner">${isPk ? '<i class="key icon pk-icon" title="Primary key"></i>' : ""}${escapeHtml(col)}${type}${sortIcon}</span>
                </th>
            `);

            $th.on("click", () => {
                if (state.pagination.sortBy === col) {
                    state.pagination.sortDir = state.pagination.sortDir === "asc" ? "desc" : "asc";
                } else {
                    state.pagination.sortBy = col;
                    state.pagination.sortDir = "asc";
                }
                loadTableRecords();
            });

            $trHead.append($th);
        });
        if (!isCustomView) {
            $trHead.append('<th scope="col" class="actions-col"><span class="sr-only">Actions</span></th>');
        }
        $head.append($trHead);

        // Rows
        const totalColSpan = data.columns.length + (isCustomView ? 0 : 1);
        if (!data.records || data.records.length === 0) {
            const noun = state.dbType === "mongo" ? "documents" : "records";
            const msg = state.pagination.search ? `No ${noun} match “${escapeHtml(state.pagination.search)}”.` : `No ${noun} yet.`;
            $body.append(`<tr class="empty-row"><td colspan="${totalColSpan}">${msg}</td></tr>`);
            return;
        }

        data.records.forEach((row) => {
            const $tr = $("<tr></tr>");

            // Data cells
            data.columns.forEach((col) => {
                const val = row[col];
                let displayVal = val;
                let cellClass = "";
                if (val === null || val === undefined) {
                    displayVal = state.dbType === "mongo" ? "null" : "NULL";
                    cellClass = "cell-null";
                } else if (typeof val === "object") {
                    displayVal = JSON.stringify(val);
                } else if (typeof val === "number") {
                    cellClass = "cell-num";
                }

                const $td = $(`<td class="${cellClass}" title="${escapeHtml(String(displayVal))}">${escapeHtml(String(displayVal))}</td>`);
                $tr.append($td);
            });

            // Row actions (only for editable tables), at the end of the row
            if (!isCustomView) {
                const $tdActions = $('<td class="actions-col"></td>');
                const $btnEdit = $('<button type="button" class="icon-btn" title="Edit row" aria-label="Edit row"><i class="pencil alternate icon"></i></button>');
                const $btnDel = $('<button type="button" class="icon-btn danger" title="Delete row" aria-label="Delete row"><i class="trash alternate outline icon"></i></button>');

                $btnEdit.on("click", () => openEditRecordModal(row, data.pk_columns));
                $btnDel.on("click", () => confirmDeleteRecord(row, data.pk_columns));

                $tdActions.append($btnEdit).append($btnDel);
                $tr.append($tdActions);
            }

            $body.append($tr);
        });

        // For custom views, populate the structure tab with detected columns
        if (isCustomView) {
            const $schemaBody = $("#schema-body");
            $schemaBody.empty();
            data.columns.forEach((col) => {
                $schemaBody.append(`
                    <tr>
                        <td class="mono">${escapeHtml(col)}</td>
                        <td class="cell-muted">expression</td>
                        <td class="cell-muted">—</td>
                        <td class="cell-muted">—</td>
                        <td class="cell-muted">—</td>
                    </tr>
                `);
            });
        }
    }

    // Pagination and search
    $("#select-page-size").on("change", function () {
        state.pagination.pageSize = parseInt($(this).val(), 10);
        state.pagination.page = 1;
        loadTableRecords();
    });

    $("#btn-page-first").on("click", function () {
        if (state.pagination.page > 1) {
            state.pagination.page = 1;
            loadTableRecords();
        }
    });

    $("#btn-page-prev").on("click", function () {
        if (state.pagination.page > 1) {
            state.pagination.page--;
            loadTableRecords();
        }
    });

    $("#btn-page-next").on("click", function () {
        if (state.pagination.page < state.pagination.totalPages) {
            state.pagination.page++;
            loadTableRecords();
        }
    });

    $("#btn-page-last").on("click", function () {
        if (state.pagination.page < state.pagination.totalPages) {
            state.pagination.page = state.pagination.totalPages;
            loadTableRecords();
        }
    });

    // The search button doubles as a clear button: it shows a magnifier when
    // the field is empty and an "x" (which clears the text) once there is input.
    function updateSearchButton() {
        const hasText = $("#input-search-records").val().length > 0;
        $("#btn-search-records")
            .attr("title", hasText ? "Clear search" : "Search")
            .html(hasText ? '<i class="times icon"></i>' : '<i class="search icon"></i>');
    }

    function runRecordSearch() {
        state.pagination.search = $("#input-search-records").val().trim();
        state.pagination.page = 1;
        updateSearchButton();
        loadTableRecords();
    }

    function clearRecordSearch() {
        $("#input-search-records").val("");
        state.pagination.search = "";
        state.pagination.page = 1;
        updateSearchButton();
        loadTableRecords();
    }

    $("#btn-search-records").on("click", function () {
        if ($("#input-search-records").val().length > 0) {
            clearRecordSearch();
        } else {
            runRecordSearch();
        }
    });

    $("#input-search-records").on("input", updateSearchButton);

    $("#input-search-records").on("keyup", function (e) {
        if (e.key === "Enter") {
            runRecordSearch();
        }
    });

    $("#btn-refresh-records").on("click", async function () {
        const $btn = $(this);
        const $icon = $btn.find("i");
        $icon.addClass("loading");
        $btn.addClass("disabled");

        try {
            if (state.activeTable) {
                await loadTableSchema();
                await loadTableRecords();
                await loadTablesList();
            } else if (state.activeView) {
                await loadViewRecords();
            }
            showToast("Refreshed", "Records up to date", "success");
        } catch (err) {
            showToast("Error refreshing records", err.message, "error");
        } finally {
            $icon.removeClass("loading");
            $btn.removeClass("disabled");
        }
    });

    // ================= MODAL: INSERT / EDIT RECORD =================
    $("#btn-add-record").on("click", function () {
        openNewRecordModal();
    });

    function openNewRecordModal() {
        if (!state.activeSchema) return;
        state.editingRecordPk = null;
        const noun = state.dbType === "mongo" ? "Document" : "Record";
        $("#modal-record-title").html(`Insert ${noun.toLowerCase()} into <span class="mono">${escapeHtml(state.activeTable)}</span>`);
        renderRecordFields({});
        $("#modal-record-editor").modal("show");
    }

    function openEditRecordModal(row, pkCols) {
        if (!state.activeSchema) return;
        // Extract primary keys
        const pkValues = {};
        if (pkCols && pkCols.length > 0) {
            pkCols.forEach((pk) => {
                pkValues[pk] = row[pk];
            });
        } else if ("_rowid_" in row) {
            pkValues["_rowid_"] = row["_rowid_"];
        }

        state.editingRecordPk = pkValues;
        const noun = state.dbType === "mongo" ? "Document" : "Record";
        $("#modal-record-title").html(`Edit ${noun.toLowerCase()} in <span class="mono">${escapeHtml(state.activeTable)}</span>`);
        renderRecordFields(row);
        $("#modal-record-editor").modal("show");
    }

    function renderRecordFields(rowValues) {
        const $container = $("#record-fields-container");
        $container.empty();

        state.activeSchema.columns.forEach((col) => {
            const isAutoInc = col.auto_increment;
            const isEditing = state.editingRecordPk !== null;
            const currentVal = col.name in rowValues ? rowValues[col.name] : (col.default_value || "");
            const displayVal = currentVal !== null && typeof currentVal === "object"
                ? JSON.stringify(currentVal)
                : (currentVal ?? "");

            // Disable input if it is an autoincrement key when inserting
            const isDisabled = isAutoInc && !isEditing ? "disabled placeholder='Auto-numbered'" : "";
            const inputId = "rec-field-" + Math.random().toString(36).slice(2, 10);

            const $field = $(`
                <div class="field record-field">
                    <label for="${inputId}">
                        <span class="rf-name">${escapeHtml(col.name)}</span>
                        <span class="rf-type">${escapeHtml(col.type || "")}</span>
                        ${col.is_pk ? '<span class="tag accent">PK</span>' : ""}
                        ${col.not_null ? '<span class="tag">NOT NULL</span>' : ""}
                    </label>
                    <input type="text" id="${inputId}" class="field-record-input mono-input" data-col="${escapeHtml(col.name)}" value="${escapeHtml(String(displayVal))}" ${isDisabled}>
                </div>
            `);
            $container.append($field);
        });
    }

    $("#btn-confirm-save-record").on("click", async function () {
        const values = {};
        $(".field-record-input").each(function () {
            const col = $(this).data("col");
            if (!$(this).prop("disabled")) {
                let v = $(this).val();
                values[col] = v === "" ? null : v;
            }
        });

        try {
            if (state.editingRecordPk) {
                // Update
                await apiRequest(`/api/tables/${encodeURIComponent(state.activeTable)}/records`, {
                    method: "PUT",
                    body: JSON.stringify({
                        pk_values: state.editingRecordPk,
                        values: values,
                    }),
                });
                showToast("Updated", "Record updated successfully", "success");
            } else {
                // Insert
                await apiRequest(`/api/tables/${encodeURIComponent(state.activeTable)}/records`, {
                    method: "POST",
                    body: JSON.stringify({ values: values }),
                });
                showToast("Inserted", "Record saved successfully", "success");
            }
            $("#modal-record-editor").modal("hide");
            loadTableRecords();
            loadTablesList();
        } catch (err) {
            showToast("Error saving", err.message, "error");
        }
    });

    // ================= MODAL: DELETE RECORD =================
    function confirmDeleteRecord(row, pkCols) {
        const pkValues = {};
        if (pkCols && pkCols.length > 0) {
            pkCols.forEach((pk) => {
                pkValues[pk] = row[pk];
            });
        } else if ("_rowid_" in row) {
            pkValues["_rowid_"] = row["_rowid_"];
        }

        $("#confirm-delete-title").text(state.dbType === "mongo" ? "Delete document" : "Delete record");
        $("#confirm-delete-message").text(
            state.dbType === "mongo"
                ? `Delete this document from collection “${state.activeTable}”? This cannot be undone.`
                : `Delete this record from table “${state.activeTable}”? This cannot be undone.`
        );

        $("#btn-confirm-delete-execute").text("Delete").off("click").on("click", async function () {
            try {
                await apiRequest(`/api/tables/${encodeURIComponent(state.activeTable)}/records/delete`, {
                    method: "POST",
                    body: JSON.stringify({ pk_values: pkValues }),
                });
                showToast("Deleted", "Record deleted", "success");
                $("#modal-confirm-delete").modal("hide");
                loadTableRecords();
                loadTablesList();
            } catch (err) {
                showToast("Error deleting", err.message, "error");
            }
        });

        $("#modal-confirm-delete").modal("show");
    }

    // ================= TAB 2: STRUCTURE (DDL) =================
    function renderSchemaTable(schema) {
        const $body = $("#schema-body");
        $body.empty();

        schema.columns.forEach((col) => {
            const pkBadge = col.is_pk ? '<span class="tag accent"><i class="key icon"></i>Primary key</span>' : '<span class="cell-muted">—</span>';
            const notNullBadge = col.not_null ? "Yes" : '<span class="cell-muted">—</span>';
            const defaultText = col.default_value !== null && col.default_value !== undefined
                ? `<span class="mono">${escapeHtml(col.default_value)}</span>` : '<span class="cell-muted">—</span>';

            $body.append(`
                <tr>
                    <td class="mono">${escapeHtml(col.name)}</td>
                    <td class="mono cell-muted">${escapeHtml(col.type)}</td>
                    <td>${pkBadge}</td>
                    <td>${notNullBadge}</td>
                    <td>${defaultText}</td>
                </tr>
            `);
        });

        $("#schema-sql-view").text(schema.sql || (state.dbType === "mongo"
            ? "MongoDB collections are schemaless. Fields and types above are inferred from a sample of documents; every document always has a unique _id."
            : "-- Definition not available"));
    }

    // Create Table DDL Modal
    $("#btn-modal-create-table, #btn-empty-create-table").on("click", function () {
        $("#create-tbl-name").val("");
        const $container = $("#create-tbl-columns-container");
        $container.empty();

        // Default row: id INTEGER PRIMARY KEY AUTOINCREMENT
        addColumnRow("id", "INTEGER", true, true, true, "");
        // Second default row: name TEXT NOT NULL
        addColumnRow("name", "TEXT", false, false, true, "");

        $("#modal-create-table").modal("show");
    });

    $("#btn-add-column-row").on("click", function () {
        addColumnRow("", "TEXT", false, false, false, "");
    });

    function addColumnRow(name, type, isPk, autoInc, notNull, dflt) {
        const rowId = "col-row-" + Date.now() + "-" + Math.floor(Math.random() * 1000);
        const types = ["INTEGER", "TEXT", "REAL", "BLOB", "NUMERIC"];
        const options = types
            .map((t) => `<option value="${t}" ${t === type ? "selected" : ""}>${t}</option>`)
            .join("");
        const $row = $(`
            <div class="col-def-row" id="${rowId}">
                <input type="text" class="col-def-name mono-input" value="${escapeHtml(name)}" placeholder="column_name" aria-label="Column name" required>
                <select class="col-def-type" aria-label="Column type">${options}</select>
                <input type="checkbox" class="tb-check col-def-pk" aria-label="Primary key" ${isPk ? "checked" : ""}>
                <input type="checkbox" class="tb-check col-def-auto" aria-label="Auto increment" ${autoInc ? "checked" : ""}>
                <input type="checkbox" class="tb-check col-def-notnull" aria-label="Not null" ${notNull ? "checked" : ""}>
                <button type="button" class="icon-btn danger btn-remove-col-row" title="Remove column" aria-label="Remove column">
                    <i class="trash alternate outline icon"></i>
                </button>
            </div>
        `);

        $row.find(".btn-remove-col-row").on("click", function () {
            $row.remove();
        });

        $("#create-tbl-columns-container").append($row);
    }

    $("#btn-confirm-create-table").on("click", async function () {
        const tblName = $("#create-tbl-name").val().trim();
        if (!tblName) {
            showToast("Warning", "The table name is required", "error");
            return;
        }

        const columns = [];
        let valid = true;

        $("#create-tbl-columns-container .col-def-row").each(function () {
            const name = $(this).find(".col-def-name").val().trim();
            const type = $(this).find(".col-def-type").val();
            const isPk = $(this).find(".col-def-pk").is(":checked");
            const autoInc = $(this).find(".col-def-auto").is(":checked");
            const notNull = $(this).find(".col-def-notnull").is(":checked");

            if (!name) {
                valid = false;
                return false;
            }

            columns.push({
                name: name,
                type: type,
                is_pk: isPk,
                auto_increment: autoInc,
                not_null: notNull,
            });
        });

        if (!valid || columns.length === 0) {
            showToast("Warning", "All columns must have a name", "error");
            return;
        }

        try {
            await apiRequest("/api/tables/create", {
                method: "POST",
                body: JSON.stringify({
                    name: tblName,
                    columns: columns,
                }),
            });
            showToast("Table Created", `Table '${tblName}' created successfully`, "success");
            $("#modal-create-table").modal("hide");
            await loadTablesList();
            selectActiveTable(tblName);
        } catch (err) {
            showToast("Error creating table", err.message, "error");
        }
    });

    // Add Column Modal
    $("#btn-modal-add-column").on("click", function () {
        if (!state.activeTable) return;
        $("#modal-add-col-table").text(state.activeTable);
        $("#add-col-name").val("");
        $("#add-col-default").val("");
        $("#add-col-notnull").prop("checked", false);
        $("#modal-add-column").modal("show");
    });

    $("#btn-confirm-add-column").on("click", async function () {
        const colName = $("#add-col-name").val().trim();
        const colType = $("#add-col-type").val();
        const notNull = $("#add-col-notnull").is(":checked");
        const defaultVal = $("#add-col-default").val().trim();

        if (!colName) {
            showToast("Warning", "The column name is required", "error");
            return;
        }

        try {
            await apiRequest(`/api/tables/${encodeURIComponent(state.activeTable)}/alter`, {
                method: "POST",
                body: JSON.stringify({
                    column: {
                        name: colName,
                        type: colType,
                        not_null: notNull,
                        default_value: defaultVal || null,
                    },
                }),
            });
            showToast("Column Added", `Column '${colName}' added to '${state.activeTable}'`, "success");
            if (state.dbType === "mongo" && !defaultVal) {
                showToast(
                    "Schemaless collection",
                    "No default value was provided, so existing documents are unchanged. New or updated documents can now include this field.",
                    "info"
                );
            }
            $("#modal-add-column").modal("hide");
            loadActiveTable();
        } catch (err) {
            showToast("Error adding column", err.message, "error");
        }
    });

    // Shared rename flow — used by the table-list row menu.
    function openRenameTableModal(currentName) {
        $("#rename-tbl-original").text(currentName);
        $("#rename-tbl-name").val(currentName);
        $("#modal-rename-table").modal("show");

        const submit = async function () {
            const newName = $("#rename-tbl-name").val().trim();
            if (!newName) {
                showToast("Warning", "The new table name is required", "error");
                return;
            }
            if (newName === currentName) {
                $("#modal-rename-table").modal("hide");
                return;
            }

            $("#btn-confirm-rename-table").addClass("loading disabled");
            try {
                await apiRequest(`/api/tables/${encodeURIComponent(currentName)}/rename`, {
                    method: "POST",
                    body: JSON.stringify({ new_name: newName }),
                });
                showToast("Table Renamed", `${state.dbType === "mongo" ? "Collection" : "Table"} '${currentName}' renamed to '${newName}'`, "success");
                $("#modal-rename-table").modal("hide");

                // Keep the workspace pointed at the same (now renamed) table.
                if (state.activeTable === currentName) {
                    state.activeTable = newName;
                    try { sessionStorage.setItem("vg_active_table", newName); } catch (e) {}
                    $("#active-table-name").text(newName);
                }
                await loadTablesList();
                if (state.activeTable) loadActiveTable();
            } catch (err) {
                showToast("Error renaming", err.message, "error");
            } finally {
                $("#btn-confirm-rename-table").removeClass("loading disabled");
            }
        };

        $("#btn-confirm-rename-table").off("click").on("click", submit);
        $("#rename-tbl-name").off("keyup").on("keyup", function (e) {
            if (e.key === "Enter") {
                e.preventDefault();
                submit();
            }
        });
    }

    // Shared drop flow — used by the Structure-tab button and the table-list menu.
    // The target name/type come from the caller, never from the active-table state.
    function confirmDropCollection(name, type) {
        const isView = type === "view";
        const isMongo = state.dbType === "mongo";
        const kindLabel = isView ? "View" : isMongo ? "Collection" : "Table";

        $("#confirm-delete-title").text(`Drop ${kindLabel.toLowerCase()}`);
        $("#confirm-delete-message").html(
            isView
                ? `Are you sure you want to drop view <strong>${escapeHtml(name)}</strong>? The view will be removed, but its underlying data is preserved.`
                : isMongo
                ? `Are you sure you want to permanently drop collection <strong>${escapeHtml(name)}</strong>? All its documents will be destroyed.`
                : `Are you sure you want to permanently drop table <strong>${escapeHtml(name)}</strong>? All its data will be destroyed.`
        );

        $("#btn-confirm-delete-execute").text("Drop").off("click").on("click", async function () {
            try {
                await apiRequest(`/api/tables/${encodeURIComponent(name)}/drop`, {
                    method: "DELETE",
                });
                showToast(`${kindLabel} Dropped`, `${kindLabel} '${name}' dropped successfully`, "success");
                $("#modal-confirm-delete").modal("hide");

                // Only reset the workspace when the dropped entity was the selected one.
                if (state.activeTable === name) {
                    state.activeTable = null;
                    state.activeSchema = null;
                    try { sessionStorage.removeItem("vg_active_table"); } catch (e) {}
                    $("#active-table-panel").hide();
                    $("#empty-table-state").show();
                }
                loadTablesList();
            } catch (err) {
                showToast(`Error dropping ${isView ? "view" : "table"}`, err.message, "error");
            }
        });

        $("#modal-confirm-delete").modal("show");
    }

    // Drop Table Modal (DROP) — Structure-tab entry point
    $("#btn-modal-drop-table").on("click", function () {
        if (!state.activeTable) return;
        const type = state.activeSchema && state.activeSchema.type ? state.activeSchema.type : "table";
        confirmDropCollection(state.activeTable, type);
    });

    // ================= TAB 3: SQL CONSOLE =================
    // The console is a terminal-styled CodeMirror editor (vendored CodeMirror 5 +
    // SQL mode + Dracula dark theme). `sqlEditor` is null if the library failed to
    // load, in which case every helper below transparently falls back to the
    // plain <textarea> so the console keeps working.
    function initSqlEditor() {
        const el = document.getElementById("sql-query-input");
        if (!el || typeof CodeMirror === "undefined") return;

        sqlEditor = CodeMirror.fromTextArea(el, {
            mode: "text/x-sql",
            theme: "tabula",
            lineNumbers: true,
            lineWrapping: true,
            indentUnit: 4,
            tabSize: 4,
            extraKeys: {
                "Ctrl-Enter": executeSql,
                "Cmd-Enter": executeSql,
            },
        });
    }

    function getSqlQuery() {
        return sqlEditor ? sqlEditor.getValue() : $("#sql-query-input").val() || "";
    }

    function setSqlQuery(query) {
        if (sqlEditor) {
            sqlEditor.setValue(query);
            sqlEditor.refresh();
        } else {
            $("#sql-query-input").val(query);
        }
    }

    // CodeMirror cannot measure itself while its tab is hidden, so refresh the
    // editor whenever the SQL tab becomes visible.
    function refreshSqlEditor() {
        if (sqlEditor) {
            sqlEditor.refresh();
            setTimeout(function () {
                if (sqlEditor) sqlEditor.refresh();
            }, 50);
        }
    }

    function focusSqlEditor() {
        if (sqlEditor) {
            sqlEditor.focus();
        } else {
            $("#sql-query-input").focus();
        }
    }

    // Keeps the console bar showing the connected database (file name or database).
    function updateSqlTerminalTitle() {
        if (!state.connected || !state.dbPath) {
            $("#sql-terminal-title").text("not connected");
            return;
        }
        if (state.dbType === "mongo" || state.dbType === "postgres") {
            $("#sql-terminal-title").text(state.activeDatabase || state.dbPath);
        } else {
            $("#sql-terminal-title").text(getFileName(state.dbPath));
        }
    }

    // Show the run shortcut the way this platform writes it.
    if (/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)) {
        $("#lbl-run-shortcut").text("⌘ Enter");
    }

    initSqlEditor();

    $("#btn-empty-open-sql").on("click", function () {
        $("#empty-table-state").hide();
        $("#active-table-panel").show();
        $('#workspace-tabs .item[data-tab="tab-sql"]').click();
    });

    function suggestDefaultQuery() {
        if (state.activeTable && !getSqlQuery().trim()) {
            if (state.dbType === "mongo") {
                setSqlQuery(JSON.stringify({
                    collection: state.activeTable,
                    operation: "find",
                    filter: {},
                    limit: 50,
                }, null, 2));
            } else {
                setSqlQuery(`SELECT * FROM "${state.activeTable}" LIMIT 50;`);
            }
        } else if (state.activeView && !getSqlQuery().trim()) {
            setSqlQuery(state.activeView.sql);
        }
    }

    $("#btn-sql-preset-select").on("click", function () {
        if (state.activeView) {
            setSqlQuery(state.activeView.sql);
            return;
        }
        const tbl = state.activeTable || (state.dbType === "mongo" ? "my_collection" : "my_table");
        if (state.dbType === "mongo") {
            setSqlQuery(JSON.stringify({
                collection: tbl,
                operation: "find",
                filter: {},
                limit: 50,
            }, null, 2));
        } else {
            setSqlQuery(`SELECT * FROM "${tbl}" LIMIT 50;`);
        }
    });

    $("#btn-sql-preset-count").on("click", function () {
        if (state.dbType === "mongo") {
            if (state.activeView) {
                setSqlQuery(state.activeView.sql);
                return;
            }
            const coll = state.activeTable || "my_collection";
            setSqlQuery(JSON.stringify({ collection: coll, operation: "count", filter: {} }, null, 2));
            return;
        }
        if (state.activeView) {
            const clean = state.activeView.sql.replace(/;+\s*$/, "");
            setSqlQuery(`SELECT COUNT(*) as total_rows FROM (${clean}) AS _subquery;`);
            return;
        }
        const tbl = state.activeTable || "my_table";
        setSqlQuery(`SELECT COUNT(*) as total_rows FROM "${tbl}";`);
    });

    $("#btn-sql-clear").on("click", function () {
        setSqlQuery("");
        resetSqlResults();
        focusSqlEditor();
    });

    function resetSqlResults() {
        $("#sql-result-card").hide().removeClass("is-error");
        $("#sql-results-container").hide();
        $("#sql-idle").show();
    }

    // Status line above the result grid (success or error).
    function showSqlStatus(ok, title, detail) {
        $("#sql-idle").hide();
        $("#sql-result-card").show().toggleClass("is-error", !ok);
        $("#sql-message-area").html(
            `<i class="${ok ? "check" : "exclamation circle"} icon"></i>` +
            `<strong>${escapeHtml(title)}</strong>` +
            (detail ? `<span class="result-detail">${escapeHtml(detail)}</span>` : "")
        );
    }

    // Bound to the "Run SQL" button and to Ctrl/Cmd+Enter inside the editor.
    async function executeSql() {
        const query = getSqlQuery().trim();
        if (!query) {
            showToast("Warning", state.dbType === "mongo" ? "Enter a MongoDB JSON command to run" : "Enter a SQL statement to run", "info");
            return;
        }

        const $resContainer = $("#sql-results-container");
        $("#btn-execute-sql").addClass("loading disabled");

        try {
            const result = await apiRequest("/api/query", {
                method: "POST",
                body: JSON.stringify({ query: query }),
            });

            const hasGrid = result.columns && result.columns.length > 0;
            const rowCount = hasGrid ? (result.rows || []).length : null;
            const summary = hasGrid
                ? `${formatCount(rowCount)} row${rowCount === 1 ? "" : "s"} returned`
                : (result.message || "Executed successfully");
            const ms = typeof result.execution_time_ms === "number" ? ` · ${result.execution_time_ms} ms` : "";
            showSqlStatus(true, "Query OK", `· ${summary}${ms}`);

            if (hasGrid) {
                renderSqlResults(result);
                $resContainer.show();
            } else {
                $resContainer.hide();
                // If it ran DDL or an insert, refresh connection status, tables, views, and active table/schema
                await checkConnectionStatus();
                await Promise.all([loadTablesList(), loadViewsList()]);
                if (state.activeTable) {
                    const stillExists = state.tables.some((t) => t.name === state.activeTable);
                    if (stillExists) {
                        await loadTableSchema();
                        await loadTableRecords();
                    } else {
                        state.activeTable = null;
                        state.activeSchema = null;
                        try { sessionStorage.removeItem("vg_active_table"); } catch (e) {}
                        $("#active-table-panel").hide();
                        $("#empty-table-state").show();
                    }
                }
            }
        } catch (err) {
            showSqlStatus(false, "Query failed", err.message);
            $resContainer.hide();
        } finally {
            $("#btn-execute-sql").removeClass("loading disabled");
        }
    }

    $("#btn-execute-sql").on("click", executeSql);

    function renderSqlResults(result) {
        const $head = $("#grid-sql-head");
        const $body = $("#grid-sql-body");
        $head.empty();
        $body.empty();

        const $trHead = $("<tr></tr>");
        result.columns.forEach((col) => {
            $trHead.append(`<th scope="col">${escapeHtml(col)}</th>`);
        });
        $head.append($trHead);

        if (!result.rows || result.rows.length === 0) {
            $body.append(`<tr class="empty-row"><td colspan="${result.columns.length}">The query returned no rows.</td></tr>`);
            return;
        }

        result.rows.forEach((row) => {
            const $tr = $("<tr></tr>");
            result.columns.forEach((col) => {
                const val = row[col];
                let displayVal = val;
                let cellClass = "";
                if (val === null || val === undefined) {
                    displayVal = state.dbType === "mongo" ? "null" : "NULL";
                    cellClass = "cell-null";
                } else if (typeof val === "object") {
                    displayVal = JSON.stringify(val);
                } else if (typeof val === "number") {
                    cellClass = "cell-num";
                }
                $tr.append(`<td class="${cellClass}" title="${escapeHtml(String(displayVal))}">${escapeHtml(String(displayVal))}</td>`);
            });
            $body.append($tr);
        });
    }

    // ================= CUSTOM VIEW EVENT LISTENERS =================
    $("#btn-modal-create-view").on("click", function () {
        openCreateViewModal();
    });

    $("#btn-sql-save-as-view").on("click", function () {
        const query = getSqlQuery().trim();
        if (!query) {
            showToast("Empty Query", "Please enter a query in the console before saving as a view.", "warning");
            return;
        }
        openCreateViewModal(query);
    });

    $("#btn-schema-edit-view").on("click", function () {
        if (state.activeView) {
            openEditViewModal(state.activeView);
        }
    });

    $("#btn-schema-open-view-sql").on("click", function () {
        if (state.activeView) {
            openViewInSqlConsole(state.activeView);
        }
    });

    $("#btn-schema-delete-view").on("click", function () {
        if (state.activeView) {
            confirmDeleteView(state.activeView);
        }
    });

    $("#btn-test-view-sql").on("click", async function () {
        const sql = $("#input-view-sql").val().trim();
        if (!sql) {
            $("#view-test-result").html('<div class="test-note warn"><i class="info circle icon"></i> Enter a query to test it.</div>').show();
            return;
        }
        $("#btn-test-view-sql").addClass("loading disabled");
        try {
            const res = await apiRequest("/api/views/preview", {
                method: "POST",
                body: JSON.stringify({ name: "preview", sql: sql }),
            });
            $("#view-test-result").html(
                `<div class="test-note ok"><i class="check circle icon"></i><span><strong>Query OK</strong> · ${formatCount(res.total)} rows · ${res.columns.length} columns <span class="mono">${escapeHtml(res.columns.slice(0, 5).join(", "))}${res.columns.length > 5 ? "…" : ""}</span></span></div>`
            ).show();
        } catch (err) {
            $("#view-test-result").html(
                `<div class="test-note err"><i class="exclamation circle icon"></i><span><strong>Query failed</strong> · ${escapeHtml(err.message)}</span></div>`
            ).show();
        } finally {
            $("#btn-test-view-sql").removeClass("loading disabled");
        }
    });

    $("#btn-confirm-save-view").on("click", async function (e) {
        e.preventDefault();
        const id = $("#input-view-id").val();
        const name = $("#input-view-name").val().trim();
        const description = $("#input-view-description").val().trim();
        const sql = $("#input-view-sql").val().trim();

        if (!name) {
            showToast("Missing Name", "Please provide a name for the custom view.", "warning");
            return;
        }
        if (!sql) {
            showToast("Missing Query", "Please provide a query for the custom view.", "warning");
            return;
        }

        $("#btn-confirm-save-view").addClass("loading disabled");
        try {
            if (id) {
                const updated = await apiRequest(`/api/views/${encodeURIComponent(id)}`, {
                    method: "PUT",
                    body: JSON.stringify({ name: name, sql: sql, description: description }),
                });
                showToast("View Updated", `Custom view "${updated.name}" updated successfully.`, "success");
                $("#modal-custom-view").modal("hide");
                await loadViewsList();
                if (state.activeView && state.activeView.id === id) {
                    selectActiveView(id);
                }
            } else {
                const created = await apiRequest("/api/views", {
                    method: "POST",
                    body: JSON.stringify({ name: name, sql: sql, description: description }),
                });
                showToast("View Created", `Custom view "${created.name}" created successfully.`, "success");
                $("#modal-custom-view").modal("hide");
                await loadViewsList();
                selectActiveView(created.id);
            }
        } catch (err) {
            showToast("Error saving view", err.message, "error");
        } finally {
            $("#btn-confirm-save-view").removeClass("loading disabled");
        }
    });

    // ================= UTILITIES =================
    function getFileName(path) {
        if (!path) return "";
        return path.split("/").pop().split("\\").pop();
    }

    function formatBytes(bytes) {
        if (!bytes || bytes === 0) return "0 B";
        const k = 1024;
        const sizes = ["B", "KB", "MB", "GB"];
        const i = Math.floor(Math.log(bytes) / Math.log(k));
        return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + " " + sizes[i];
    }

    function escapeHtml(str) {
        if (str === null || str === undefined) return "";
        return String(str)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#039;");
    }
});
