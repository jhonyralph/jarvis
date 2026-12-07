package chat.jarvis.live

import android.content.Context
import android.content.Intent

internal object JarvisLiveEvents {
    const val ACTION_STATE = "chat.jarvis.app.JARVIS_LIVE_STATE"
    const val EXTRA_STATE = "state"
    const val EXTRA_LIVE_SESSION_ID = "liveSessionId"
    const val EXTRA_SESSION_ID = "sessionId"
    const val EXTRA_RUNNER_ID = "runnerId"
    const val EXTRA_ERROR_CODE = "errorCode"
    const val EXTRA_REASON = "reason"

    fun broadcast(
        context: Context,
        state: String,
        liveSessionId: String? = null,
        sessionId: String? = null,
        runnerId: String? = null,
        errorCode: String? = null,
        reason: String? = null,
    ) {
        val intent = Intent(ACTION_STATE).setPackage(context.packageName)
            .putExtra(EXTRA_STATE, state)
        liveSessionId?.let { intent.putExtra(EXTRA_LIVE_SESSION_ID, it) }
        sessionId?.let { intent.putExtra(EXTRA_SESSION_ID, it) }
        runnerId?.let { intent.putExtra(EXTRA_RUNNER_ID, it) }
        errorCode?.let { intent.putExtra(EXTRA_ERROR_CODE, it) }
        reason?.let { intent.putExtra(EXTRA_REASON, it) }
        context.sendBroadcast(intent)
    }
}
