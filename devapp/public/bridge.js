// Bridge between the Dory Dev list page and the native host (Android, desktop, or demo).

/**
 * @typedef {Object} DevNode
 * @property {string} id
 * @property {string} name
 * @property {string} address
 * @property {boolean} active
 */

/**
 * @typedef {Object} PairRequest
 * @property {string} address
 * @property {string} code
 */

/**
 * @typedef {Object} HubRequest
 * @property {string} nodeId
 * @property {string} threadId
 * @property {string} method
 * @property {string} path
 * @property {unknown} [body]
 */

/**
 * @typedef {Object} HubResponse
 * @property {number} status
 * @property {unknown} body
 */

/**
 * @typedef {Object} OpenRequest
 * @property {string} nodeId
 * @property {string} threadId
 * @property {string} worktree
 * @property {string} title
 */

/**
 * @typedef {Object} InstalledState
 * @property {string|null} dev
 * @property {string|null} trial
 */

/**
 * @typedef {Object} ProgressEvent
 * @property {string} worktreeId
 * @property {"build"|"download"|"install"|"open"|"error"} phase
 * @property {number} percent
 * @property {string} message
 */

/**
 * @typedef {Object} DoryDevBridge
 * @property {"android"|"desktop"|"demo"} platform
 * @property {() => Promise<DevNode[]>} nodes
 * @property {(req: PairRequest) => Promise<DevNode>} pair
 * @property {(req: {id: string}) => Promise<void>} forget
 * @property {(req: {path: string}) => Promise<unknown>} api
 * @property {(req: HubRequest) => Promise<HubResponse>} hub
 * @property {(req: OpenRequest) => Promise<void>} open
 * @property {(req: OpenRequest) => Promise<void>} install
 * @property {(req: {nodeId: string, threadId: string}) => Promise<void>} updateSelf
 * @property {() => Promise<InstalledState>} installed
 * @property {() => Promise<void>} resetTrial
 * @property {(cb: (event: ProgressEvent) => void) => Promise<() => void>} onProgress
 */

(function () {
  "use strict";

  function toSpanishError(err, fallback) {
    if (err instanceof Error && err.message) {
      return err;
    }
    if (err && typeof err === "object" && typeof err.message === "string" && err.message) {
      return new Error(err.message);
    }
    return new Error(fallback || "Error inesperado en Dory Dev");
  }

  function unwrapItems(res) {
    if (Array.isArray(res)) {
      return res;
    }
    if (res && Array.isArray(res.items)) {
      return res.items;
    }
    return [];
  }

  function createAndroidBridge(plugin) {
    return {
      platform: "android",
      async nodes() {
        try {
          return unwrapItems(await plugin.nodes());
        } catch (err) {
          throw toSpanishError(err, "No se pudieron cargar los nodos");
        }
      },
      async pair(req) {
        try {
          return await plugin.pair(req);
        } catch (err) {
          throw toSpanishError(err, "No se pudo emparejar el nodo");
        }
      },
      async forget(req) {
        try {
          await plugin.forget(req);
        } catch (err) {
          throw toSpanishError(err, "No se pudo olvidar el nodo");
        }
      },
      async api(req) {
        try {
          const res = await plugin.api(req);
          // Android wraps top-level lists as {items: [...]}.
          return res && Array.isArray(res.items) && Object.keys(res).length === 1 ? res.items : res;
        } catch (err) {
          throw toSpanishError(err, "No se pudo consultar el nodo activo");
        }
      },
      async hub(req) {
        try {
          return await plugin.hub(req);
        } catch (err) {
          throw toSpanishError(err, "No se pudo contactar con el hub de desarrollo");
        }
      },
      async open(req) {
        try {
          await plugin.open(req);
        } catch (err) {
          throw toSpanishError(err, "No se pudo abrir el entorno");
        }
      },
      async install(req) {
        try {
          await plugin.install(req);
        } catch (err) {
          throw toSpanishError(err, "No se pudo instalar Dory Prueba");
        }
      },
      async updateSelf(req) {
        try {
          await plugin.updateSelf(req);
        } catch (err) {
          throw toSpanishError(err, "No se pudo actualizar Dory Dev");
        }
      },
      async installed() {
        try {
          const res = await plugin.installed();
          return {
            dev: res && res.dev ? res.dev : null,
            trial: res && res.trial ? res.trial : null,
          };
        } catch (err) {
          throw toSpanishError(err, "No se pudo comprobar las versiones instaladas");
        }
      },
      async resetTrial() {
        try {
          await plugin.resetTrial();
        } catch (err) {
          throw toSpanishError(err, "No se pudieron abrir los ajustes de Dory Prueba");
        }
      },
      async onProgress(cb) {
        try {
          const handle = await plugin.addListener("progress", cb);
          return function () {
            if (handle && typeof handle.remove === "function") {
              handle.remove();
            }
          };
        } catch (err) {
          throw toSpanishError(err, "No se pudo escuchar el progreso");
        }
      },
    };
  }

  function createDesktopBridge(desktop) {
    return {
      platform: "desktop",
      nodes: () => desktop.nodes().catch((e) => { throw toSpanishError(e, "No se pudieron cargar los nodos"); }),
      pair: (req) => desktop.pair(req).catch((e) => { throw toSpanishError(e, "No se pudo emparejar el nodo"); }),
      forget: (req) => desktop.forget(req).catch((e) => { throw toSpanishError(e, "No se pudo olvidar el nodo"); }),
      api: (req) => desktop.api(req).catch((e) => { throw toSpanishError(e, "No se pudo consultar el nodo activo"); }),
      hub: (req) => desktop.hub(req).catch((e) => { throw toSpanishError(e, "No se pudo contactar con el hub de desarrollo"); }),
      open: (req) => desktop.open(req).catch((e) => { throw toSpanishError(e, "No se pudo abrir el entorno"); }),
      install: async () => {
        throw new Error("Instalar Dory Prueba solo está disponible en Android");
      },
      updateSelf: async () => {
        throw new Error("Actualizar Dory Dev solo está disponible en Android");
      },
      installed: () => desktop.installed().catch((e) => { throw toSpanishError(e, "No se pudo comprobar las versiones instaladas"); }),
      resetTrial: async () => {
        throw new Error("Restablecer Dory Prueba solo está disponible en Android");
      },
      async onProgress(cb) {
        try {
          const off = desktop.onProgress(cb);
          return typeof off === "function" ? off : function () {};
        } catch (err) {
          throw toSpanishError(err, "No se pudo escuchar el progreso");
        }
      },
    };
  }

  function createDemoBridge() {
    const now = "2026-12-29T03:00:00Z";
    const nodes = [
      { id: "node-pc", name: "PC principal", address: "127.0.0.1:7720", active: true },
      { id: "node-lab", name: "Servidor lab", address: "100.64.0.12:7720", active: false },
    ];
    const listeners = new Set();

    // Six worktrees covering every UI state:
    // ready, starting, stopped, failed, outdated, offline node, missing hub service.
    const worktrees = [
      {
        id: "wt-ready",
        name: "thr-ready",
        path: "/home/dev/.dory/data/worktrees/dory/thr-ready",
        branch: "feat/lista-dev",
        status: "ready",
        error: "",
        build_error: "",
        outdated: false,
        started_by_hub: true,
        seed: "demo",
        core_port: 17701,
        mesh_port: 17721,
        changes: { mobile: true, desktop: false },
      },
      {
        id: "wt-starting",
        name: "thr-starting",
        path: "/home/dev/.dory/data/worktrees/dory/thr-starting",
        branch: "feat/atajos-teclado",
        status: "starting",
        error: "",
        build_error: "",
        outdated: false,
        started_by_hub: true,
        seed: "copy",
        core_port: 17702,
        mesh_port: 17722,
        changes: { mobile: false, desktop: true },
      },
      {
        id: "wt-stopped",
        name: "thr-stopped",
        path: "/home/dev/.dory/data/worktrees/dory/thr-stopped",
        branch: "fix/scroll-chat",
        status: "stopped",
        error: "",
        build_error: "",
        outdated: false,
        started_by_hub: false,
        seed: "empty",
        core_port: 0,
        mesh_port: 0,
        changes: { mobile: false, desktop: false },
      },
      {
        id: "wt-failed",
        name: "thr-failed",
        path: "/home/dev/.dory/data/worktrees/dory/thr-failed",
        branch: "feat/dictado-rapido",
        status: "failed",
        error: "El núcleo no respondió en 30 segundos",
        build_error: "exit status 1: compilar core",
        outdated: false,
        started_by_hub: true,
        seed: "demo",
        core_port: 0,
        mesh_port: 0,
        changes: { mobile: true, desktop: true },
      },
      {
        id: "wt-outdated",
        name: "thr-outdated",
        path: "/home/dev/.dory/data/worktrees/dory/thr-outdated",
        branch: "feat/antigua-rama",
        status: "stopped",
        error: "",
        build_error: "",
        outdated: true,
        started_by_hub: false,
        seed: "empty",
        core_port: 0,
        mesh_port: 0,
        changes: { mobile: false, desktop: false },
      },
      {
        id: "wt-offline",
        name: "thr-offline",
        path: "/home/dev/.dory/data/worktrees/dory/thr-offline",
        branch: "feat/sync-remoto",
        status: "stopped",
        error: "",
        build_error: "",
        outdated: false,
        started_by_hub: false,
        seed: "copy",
        core_port: 0,
        mesh_port: 0,
        changes: { mobile: false, desktop: true },
      },
    ];

    const threads = [
      {
        id: "thr-ready",
        node_id: "node-pc",
        project_id: "proj-dory",
        task_id: null,
        task_linked_at: null,
        parent_id: null,
        origin_id: null,
        side_of: null,
        provider: "claude",
        model: "sonnet",
        effort: "medium",
        runtime_mode: "normal",
        mode: "code",
        title: "Lista de pruebas en Dory Dev",
        kind: "feature",
        branch: "feat/lista-dev",
        status: "active",
        unread: false,
        pinned_at: null,
        read_at: now,
        last_activity_at: now,
        snoozed_until: null,
        settled_at: null,
        created_at: now,
        updated_at: now,
        archived_at: null,
      },
      {
        id: "thr-starting",
        node_id: "node-pc",
        project_id: "proj-dory",
        task_id: null,
        task_linked_at: null,
        parent_id: null,
        origin_id: null,
        side_of: null,
        provider: "claude",
        model: "sonnet",
        effort: "medium",
        runtime_mode: "normal",
        mode: "code",
        title: "Atajos de teclado en escritorio",
        kind: "feature",
        branch: "feat/atajos-teclado",
        status: "active",
        unread: true,
        pinned_at: null,
        read_at: null,
        last_activity_at: now,
        snoozed_until: null,
        settled_at: null,
        created_at: now,
        updated_at: now,
        archived_at: null,
      },
      {
        id: "thr-stopped",
        node_id: "node-pc",
        project_id: "proj-dory",
        task_id: null,
        task_linked_at: null,
        parent_id: null,
        origin_id: null,
        side_of: null,
        provider: "codex",
        model: "o4-mini",
        effort: "low",
        runtime_mode: "normal",
        mode: "code",
        title: "Corregir scroll del chat",
        kind: "fix",
        branch: "fix/scroll-chat",
        status: "idle",
        unread: false,
        pinned_at: null,
        read_at: now,
        last_activity_at: now,
        snoozed_until: null,
        settled_at: null,
        created_at: now,
        updated_at: now,
        archived_at: null,
      },
      {
        id: "thr-failed",
        node_id: "node-pc",
        project_id: "proj-dory",
        task_id: null,
        task_linked_at: null,
        parent_id: null,
        origin_id: null,
        side_of: null,
        provider: "claude",
        model: "sonnet",
        effort: "high",
        runtime_mode: "normal",
        mode: "code",
        title: "Dictado rápido sin red",
        kind: "feature",
        branch: "feat/dictado-rapido",
        status: "idle",
        unread: false,
        pinned_at: null,
        read_at: now,
        last_activity_at: now,
        snoozed_until: null,
        settled_at: null,
        created_at: now,
        updated_at: now,
        archived_at: null,
      },
      {
        id: "thr-outdated",
        node_id: "node-pc",
        project_id: "proj-dory",
        task_id: null,
        task_linked_at: null,
        parent_id: null,
        origin_id: null,
        side_of: null,
        provider: "claude",
        model: "sonnet",
        effort: "low",
        runtime_mode: "normal",
        mode: "code",
        title: "Rama desactualizada",
        kind: "feature",
        branch: "feat/antigua-rama",
        status: "idle",
        unread: false,
        pinned_at: null,
        read_at: now,
        last_activity_at: now,
        snoozed_until: null,
        settled_at: null,
        created_at: now,
        updated_at: now,
        archived_at: null,
      },
      {
        id: "thr-offline",
        node_id: "node-lab",
        project_id: "proj-dory",
        task_id: null,
        task_linked_at: null,
        parent_id: null,
        origin_id: null,
        side_of: null,
        provider: "codex",
        model: "o4-mini",
        effort: "medium",
        runtime_mode: "normal",
        mode: "code",
        title: "Sincronización remota",
        kind: "feature",
        branch: "feat/sync-remoto",
        status: "idle",
        unread: false,
        pinned_at: null,
        read_at: now,
        last_activity_at: now,
        snoozed_until: null,
        settled_at: null,
        created_at: now,
        updated_at: now,
        archived_at: null,
      },
    ];

    const meshState = {
      node_id: "node-pc",
      fingerprint: "DEMO-PC-0001",
      port: 7720,
      peers: [
        {
          id: "node-lab",
          name: "Servidor lab",
          public_key: "demo-pub-lab",
          fingerprint: "DEMO-LAB-0002",
          address: "100.64.0.12:7720",
          connected: false,
          last_seen: now,
          info: {},
          revoked: false,
          protocol: 1,
          incompatible: false,
          disabled: false,
        },
      ],
      discovered: [],
    };

    function emit(event) {
      listeners.forEach((cb) => cb(event));
    }

    return {
      platform: "demo",
      async nodes() {
        return nodes.map((n) => ({ ...n }));
      },
      async pair(req) {
        if (!req || !req.address || !req.code) {
          throw new Error("Dirección y código son obligatorios");
        }
        const added = {
          id: "node-" + (nodes.length + 1),
          name: req.address,
          address: req.address,
          active: false,
        };
        nodes.push(added);
        return { ...added };
      },
      async forget(req) {
        const idx = nodes.findIndex((n) => n.id === (req && req.id));
        if (idx >= 0) nodes.splice(idx, 1);
      },
      async api(req) {
        const path = req && req.path ? String(req.path).split("?")[0] : "";
        if (path === "/api/mesh") {
          return meshState;
        }
        if (path === "/api/threads") {
          return threads;
        }
        return { error: { code: "not_found", message: "Ruta de ejemplo no encontrada" } };
      },
      async hub(req) {
        const method = ((req && req.method) || "GET").toUpperCase();
        const rawPath = (req && req.path) || "";
        const path = rawPath.split("?")[0];

        if (req && req.nodeId === "node-lab") {
          return {
            status: 503,
            body: { error: { code: "not_found", message: "El nodo no está conectado" } },
          };
        }
        if (req && req.nodeId === "node-missing-service") {
          return {
            status: 503,
            body: { error: { code: "tools_missing", message: "Falta el servicio dory-dev en el nodo" } },
          };
        }
        if (method === "GET" && path === "/v1/info") {
          return { status: 200, body: { protocol: 1, host: "pc-principal" } };
        }
        if (method === "GET" && path === "/v1/worktrees") {
          return { status: 200, body: { worktrees } };
        }
        const match = path.match(/^\/v1\/worktrees\/([^/]+)\/([^/]+)$/);
        if (match) {
          const wt = worktrees.find((w) => w.id === match[1]);
          if (!wt) {
            return { status: 404, body: { error: { code: "not_found", message: "Entorno no encontrado" } } };
          }
          const action = match[2];
          if (method === "POST" && action === "open") {
            wt.status = "starting";
            wt.started_by_hub = true;
            return { status: 202, body: { ...wt } };
          }
          if (method === "POST" && action === "stop") {
            wt.status = "stopped";
            wt.core_port = 0;
            wt.mesh_port = 0;
            return { status: 202, body: { ...wt } };
          }
          if (method === "POST" && action === "restart") {
            wt.status = "starting";
            return { status: 202, body: { ...wt } };
          }
          if (method === "POST" && action === "seed") {
            if (wt.status === "ready" || wt.status === "starting") {
              return { status: 409, body: { error: { code: "busy", message: "El entorno está en marcha" } } };
            }
            wt.seed = (req.body && req.body.mode) || "empty";
            return { status: 202, body: { ...wt } };
          }
          if (method === "POST" && action === "keepalive") {
            return { status: 204, body: null };
          }
          if (method === "POST" && action === "pair") {
            return { status: 200, body: { code: "1234-5678", mesh_port: wt.mesh_port || 17721 } };
          }
          if (method === "GET" && action === "logs") {
            return { status: 200, body: "[demo] entorno " + wt.branch + " (" + wt.status + ")\n" };
          }
          if (method === "POST" && action === "apk") {
            return {
              status: 200,
              body: { state: "ready", fingerprint: "demo-fp-1", sha256: "demo-sha", size: 12345678, error: "" },
            };
          }
        }
        return { status: 404, body: { error: { code: "not_found", message: "Ruta de hub no encontrada" } } };
      },
      async open(req) {
        emit({
          worktreeId: (req && req.worktree) || "",
          phase: "open",
          percent: 100,
          message: "Entorno de ejemplo abierto",
        });
      },
      async install(req) {
        emit({
          worktreeId: (req && req.worktree) || "",
          phase: "install",
          percent: 100,
          message: "Instalación simulada en modo ejemplo",
        });
      },
      async updateSelf() {
        emit({ worktreeId: "", phase: "open", percent: 100, message: "Dory Dev actualizado (ejemplo)" });
      },
      async installed() {
        return { dev: "demo-dev-fp", trial: null };
      },
      async resetTrial() {},
      async onProgress(cb) {
        listeners.add(cb);
        return function () {
          listeners.delete(cb);
        };
      },
    };
  }

  const capPlugin =
    window.Capacitor &&
    window.Capacitor.Plugins &&
    window.Capacitor.Plugins.DoryDev;

  /** @type {DoryDevBridge} */
  window.doryDev = capPlugin
    ? createAndroidBridge(capPlugin)
    : window.doryDevDesktop
      ? createDesktopBridge(window.doryDevDesktop)
      : createDemoBridge();
})();
