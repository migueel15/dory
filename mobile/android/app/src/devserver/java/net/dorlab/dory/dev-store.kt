package net.dorlab.dory

import android.content.Context
import android.content.SharedPreferences
import java.nio.charset.StandardCharsets
import java.util.Base64
import org.json.JSONObject

data class DevNode(
    val id: String,
    val name: String,
    val address: String,
    val pin: String,
    val token: String,
    val active: Boolean = false
) {
    fun toPublicJson(): JSONObject = JSONObject()
        .put("id", id)
        .put("name", name)
        .put("address", address)
        .put("active", active)

    fun encode(): String = listOf(id, name, address, pin, token, active.toString())
        .joinToString("\t") { Base64.getUrlEncoder().withoutPadding().encodeToString(it.toByteArray(StandardCharsets.UTF_8)) }

    companion object {
        fun decode(line: String): DevNode? {
            val parts = line.split("\t")
            if (parts.size < 6) return null
            val dec = { s: String -> String(Base64.getUrlDecoder().decode(s), StandardCharsets.UTF_8) }
            return try {
                DevNode(
                    id = dec(parts[0]),
                    name = dec(parts[1]),
                    address = dec(parts[2]),
                    pin = dec(parts[3]),
                    token = dec(parts[4]),
                    active = dec(parts[5]).toBoolean()
                )
            } catch (_: Exception) {
                null
            }
        }
    }
}

data class WorktreeSession(
    val token: String,
    val pin: String
)

/** Simple key-value abstraction so persistence and port allocation are unit-testable on the JVM. */
interface KeyValueStore {
    fun getString(key: String): String?
    fun putString(key: String, value: String?)
}

class PrefsKeyValueStore(context: Context) : KeyValueStore {
    private val prefs: SharedPreferences =
        context.getSharedPreferences(DevStore.PREFS_NAME, Context.MODE_PRIVATE)

    override fun getString(key: String): String? = prefs.getString(key, null)

    override fun putString(key: String, value: String?) {
        val edit = prefs.edit()
        if (value == null) edit.remove(key) else edit.putString(key, value)
        edit.apply()
    }
}

class InMemoryKeyValueStore : KeyValueStore {
    private val data = LinkedHashMap<String, String>()
    override fun getString(key: String): String? = data[key]
    override fun putString(key: String, value: String?) {
        if (value == null) data.remove(key) else data[key] = value
    }
}

/**
 * Stores paired nodes, active node selection, fixed worktree ports (47000..47999)
 * and worktree device tokens in the dedicated `dory-dev` preferences file.
 */
class DevStore(private val kv: KeyValueStore) {
    fun nodes(): List<DevNode> {
        val raw = kv.getString(KEY_NODES) ?: return emptyList()
        if (raw.isEmpty()) return emptyList()
        return raw.split("\n").mapNotNull { DevNode.decode(it) }
    }

    private fun saveNodes(list: List<DevNode>) {
        kv.putString(KEY_NODES, list.joinToString("\n") { it.encode() })
    }

    @Synchronized
    fun addOrUpdate(node: DevNode): DevNode {
        val current = nodes().toMutableList()
        val idx = current.indexOfFirst { it.id == node.id }
        val makeActive = current.isEmpty() || (idx >= 0 && current[idx].active)
        val saved = node.copy(active = makeActive)
        if (idx >= 0) current[idx] = saved else current.add(saved)
        saveNodes(current)
        return saved
    }

    @Synchronized
    fun forget(id: String) {
        val remaining = nodes().filterNot { it.id == id }
        val normalized = if (remaining.isNotEmpty() && remaining.none { it.active }) {
            remaining.mapIndexed { i, n -> n.copy(active = i == 0) }
        } else {
            remaining
        }
        saveNodes(normalized)
    }

    @Synchronized
    fun setActive(id: String): DevNode? {
        val current = nodes()
        if (current.none { it.id == id }) return null
        val updated = current.map { it.copy(active = it.id == id) }
        saveNodes(updated)
        return updated.firstOrNull { it.active }
    }

    fun activeNode(): DevNode? {
        val list = nodes()
        return list.firstOrNull { it.active } ?: list.firstOrNull()
    }

    fun findNode(id: String): DevNode? = nodes().firstOrNull { it.id == id }

    /**
     * Returns the fixed local port in [PORT_MIN]..[PORT_MAX] for [worktreeId],
     * assigning and persisting a new one if it does not exist yet.
     */
    @Synchronized
    fun portFor(worktreeId: String): Int {
        val map = loadPorts().toMutableMap()
        map[worktreeId]?.let { return it }
        val used = map.values.toSet()
        for (port in PORT_MIN..PORT_MAX) {
            if (port !in used) {
                map[worktreeId] = port
                savePorts(map)
                return port
            }
        }
        throw IllegalStateException("No hay puertos locales libres entre $PORT_MIN y $PORT_MAX")
    }

    private fun loadPorts(): Map<String, Int> {
        val raw = kv.getString(KEY_PORTS) ?: return emptyMap()
        if (raw.isEmpty()) return emptyMap()
        val result = LinkedHashMap<String, Int>()
        raw.split("\n").forEach { line ->
            val parts = line.split("\t")
            if (parts.size == 2) {
                val id = String(Base64.getUrlDecoder().decode(parts[0]), StandardCharsets.UTF_8)
                val port = parts[1].toIntOrNull()
                if (port != null && port in PORT_MIN..PORT_MAX) result[id] = port
            }
        }
        return result
    }

    private fun savePorts(map: Map<String, Int>) {
        val enc = { s: String -> Base64.getUrlEncoder().withoutPadding().encodeToString(s.toByteArray(StandardCharsets.UTF_8)) }
        kv.putString(KEY_PORTS, map.entries.joinToString("\n") { (k, v) -> "${enc(k)}\t$v" })
    }

    @Synchronized
    fun saveWorktreeSession(worktreeId: String, session: WorktreeSession) {
        val enc = { s: String -> Base64.getUrlEncoder().withoutPadding().encodeToString(s.toByteArray(StandardCharsets.UTF_8)) }
        kv.putString(KEY_WT_SESSION_PREFIX + worktreeId, "${enc(session.token)}\t${enc(session.pin)}")
    }

    fun worktreeSession(worktreeId: String): WorktreeSession? {
        val raw = kv.getString(KEY_WT_SESSION_PREFIX + worktreeId) ?: return null
        val parts = raw.split("\t")
        if (parts.size != 2) return null
        return try {
            val dec = { s: String -> String(Base64.getUrlDecoder().decode(s), StandardCharsets.UTF_8) }
            val token = dec(parts[0])
            val pin = dec(parts[1])
            if (token.isEmpty() || pin.isEmpty()) null else WorktreeSession(token, pin)
        } catch (_: Exception) {
            null
        }
    }

    companion object {
        const val PREFS_NAME = "dory-dev"
        const val PORT_MIN = 47000
        const val PORT_MAX = 47999
        private const val KEY_NODES = "nodes"
        private const val KEY_PORTS = "worktree_ports"
        private const val KEY_WT_SESSION_PREFIX = "wt_session_"

        fun from(context: Context): DevStore = DevStore(PrefsKeyValueStore(context.applicationContext))
    }
}

/**
 * Tries the active node first; on failure, probes remaining paired nodes
 * with `/api/mesh` and promotes the first one that responds.
 */
object NodeSwitcher {
    fun <T> callWithFailover(
        store: DevStore,
        probe: (DevNode) -> Unit,
        action: (DevNode) -> T
    ): T {
        val all = store.nodes()
        if (all.isEmpty()) {
            throw IllegalStateException("No hay ningún nodo emparejado")
        }
        val active = store.activeNode()
        val ordered = if (active != null) {
            listOf(active) + all.filterNot { it.id == active.id }
        } else {
            all
        }
        var lastError: Exception? = null
        for ((index, node) in ordered.withIndex()) {
            try {
                if (index > 0) {
                    probe(node)
                    store.setActive(node.id)
                }
                return action(node)
            } catch (e: Exception) {
                lastError = e
            }
        }
        throw lastError ?: IllegalStateException("Ningún nodo responde")
    }
}
