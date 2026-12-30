package net.dorlab.dory

import android.app.Activity
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.widget.Toast
import java.nio.charset.StandardCharsets
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec
import org.json.JSONObject

/**
 * Receives a one-time pairing handoff from Dory Dev (protected by signature
 * permission `net.dorlab.dory.permission.DEV_HANDOFF`), pairs with the local
 * worktree tunnel on `127.0.0.1:<port>`, and opens it in [MainActivity].
 */
class TrialHandoffActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val address = intent?.getStringExtra(EXTRA_ADDRESS)?.trim().orEmpty()
        val code = intent?.getStringExtra(EXTRA_CODE)?.trim().orEmpty()
        val hubPort = intent?.getIntExtra(EXTRA_HUB_PORT, 0) ?: 0
        val worktreeId = intent?.getStringExtra(EXTRA_WORKTREE_ID)?.trim().orEmpty()
        if (!isLoopbackAddress(address) || code.isEmpty()) {
            finishWithError("Datos de emparejamiento de Dory Prueba no válidos.")
            return
        }
        TrialApp.configureLiveWww(hubPort, worktreeId)

        sendVisibilityPing()
        Thread {
            try {
                val seen = arrayOfNulls<String>(1)
                val body = JSONObject()
                    .put("code", code)
                    .put("name", Build.MODEL)
                    .toString()
                val conn = Pin.open("https://$address/device/v1/pair", null, seen)
                val out = JSONObject(DoryPlugin.send(conn, "POST", null, body))
                val pin = seen[0] ?: throw IllegalStateException("No se recibió certificado del entorno.")
                if (out.optString("proof") != proof(code, "$pin|device") || pin != out.optString("pin")) {
                    throw IllegalStateException("El entorno no demostró conocer el código.")
                }
                val token = out.optString("token")
                if (token.isEmpty()) {
                    throw IllegalStateException("El entorno no devolvió token de sesión.")
                }
                val node = JSONObject()
                    .put("address", address)
                    .put("pin", pin)
                    .put("token", token)
                    .put("name", out.optString("name", "Dory Prueba"))
                val open = Intent(this, MainActivity::class.java)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                    .putExtra(MainActivity.NOTICE_NODE, node.toString())
                    .putExtra(MainActivity.NOTICE_URL, "/")
                runOnUiThread {
                    startActivity(open)
                    finish()
                }
            } catch (e: Exception) {
                finishWithError(e.message?.takeIf { it.isNotBlank() } ?: "No se pudo abrir Dory Prueba.")
            }
        }.start()
    }

    private fun sendVisibilityPing() {
        val ping = Intent(ACTION_TRIAL_VISIBLE)
            .setPackage(DEV_PACKAGE)
        sendBroadcast(ping, PERMISSION_HANDOFF)
    }

    private fun finishWithError(message: String) {
        runOnUiThread {
            Toast.makeText(this, message, Toast.LENGTH_LONG).show()
            finish()
        }
    }

    companion object {
        const val EXTRA_ADDRESS = "address"
        const val EXTRA_CODE = "code"
        const val EXTRA_HUB_PORT = "hub_port"
        const val EXTRA_WORKTREE_ID = "worktree_id"
        const val DEV_PACKAGE = "net.dorlab.dory.dev"
        const val ACTION_TRIAL_VISIBLE = "net.dorlab.dory.action.TRIAL_VISIBLE"
        const val PERMISSION_HANDOFF = "net.dorlab.dory.permission.DEV_HANDOFF"

        fun isLoopbackAddress(address: String): Boolean {
            if (!address.startsWith("127.0.0.1:")) return false
            val port = address.substringAfter("127.0.0.1:").toIntOrNull() ?: return false
            return port in 1..65535
        }

        private fun proof(code: String, msg: String): String {
            val mac = Mac.getInstance("HmacSHA256")
            mac.init(SecretKeySpec(code.toByteArray(StandardCharsets.UTF_8), "HmacSHA256"))
            return mac.doFinal(msg.toByteArray(StandardCharsets.UTF_8))
                .joinToString("") { "%02x".format(it) }
        }
    }
}
