package chat.jarvis.live

import android.content.Context
import android.os.Handler
import okhttp3.WebSocket
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.mockito.ArgumentMatchers.*
import org.mockito.Mockito.*
import org.webrtc.AudioSource
import org.webrtc.AudioTrack
import org.webrtc.DataChannel
import org.webrtc.PeerConnection
import org.webrtc.PeerConnectionFactory
import org.webrtc.RtpReceiver
import org.webrtc.audio.JavaAudioDeviceModule
import java.nio.ByteBuffer

class LiveRuntimeTest {
    // Exercise the production callbacks with native handles mocked, and a manually drained
    // main-looper queue. No JNI, microphone, network, or device is needed for these race tests.
    private class Fixture {
        val queue = ArrayDeque<Runnable>()
        val timers = mutableListOf<Runnable>()
        val events = mutableListOf<String>()
        val messages = mutableListOf<JSONObject>()
        val handler = mock(Handler::class.java)
        val socket = mock(WebSocket::class.java)
        val peer = mock(PeerConnection::class.java)
        val channel = mock(DataChannel::class.java)
        val microphone = mock(AudioTrack::class.java)
        val remote = mock(AudioTrack::class.java)
        val source = mock(AudioSource::class.java)
        val factory = mock(PeerConnectionFactory::class.java)
        val audio = mock(JavaAudioDeviceModule::class.java)
        val runtime: LiveRuntime

        init {
            `when`(handler.post(any(Runnable::class.java))).thenAnswer {
                queue.addLast(it.getArgument(0)); true
            }
            `when`(handler.postDelayed(any(Runnable::class.java), anyLong())).thenAnswer {
                timers.add(it.getArgument(0)); true
            }
            doAnswer { timers.remove(it.getArgument<Runnable>(0)); null }
                .`when`(handler).removeCallbacks(any(Runnable::class.java))
            `when`(socket.send(anyString())).thenAnswer {
                val message = JSONObject(it.getArgument<String>(0))
                messages.add(message)
                events.add(message.getString("t"))
                true
            }
            `when`(socket.close(anyInt(), anyString())).thenAnswer { events.add("socket.close"); true }
            `when`(channel.state()).thenReturn(DataChannel.State.OPEN)
            doAnswer { events.add("channel.unregister"); null }.`when`(channel).unregisterObserver()
            doAnswer { events.add("channel.dispose"); null }.`when`(channel).dispose()
            doAnswer { events.add("peer.dispose"); null }.`when`(peer).dispose()
            doAnswer { events.add("microphone.dispose"); null }.`when`(microphone).dispose()
            doAnswer { events.add("source.dispose"); null }.`when`(source).dispose()
            doAnswer { events.add("factory.dispose"); null }.`when`(factory).dispose()
            doAnswer { events.add("audio.release"); null }.`when`(audio).release()
            runtime = LiveRuntime(mock(Context::class.java), handler) { state, _, _ -> events.add(state) }
            set("socket", socket)
            set("liveSessionId", "live-test")
            set("peer", peer)
            set("dataChannel", channel)
            set("microphone", microphone)
            set("remoteAudio", remote)
            set("audioSource", source)
            set("factory", factory)
            set("audioModule", audio)
        }

        fun set(name: String, value: Any?) {
            LiveRuntime::class.java.getDeclaredField(name).apply { isAccessible = true }.set(runtime, value)
        }

        fun callback(name: String, generation: Long = 0L): Any = LiveRuntime::class.java
            .getDeclaredMethod(name, WebSocket::class.java, Long::class.javaPrimitiveType)
            .apply { isAccessible = true }.invoke(runtime, socket, generation)!!

        fun hubMessage(text: String) {
            LiveRuntime::class.java.getDeclaredMethod("handleHubMessage", WebSocket::class.java, String::class.java)
                .apply { isAccessible = true }.invoke(runtime, socket, text)
        }

        fun data(): DataChannel.Observer = callback("dataObserver") as DataChannel.Observer
        fun observer(): PeerConnection.Observer = callback("observer") as PeerConnection.Observer
        fun drain() { while (queue.isNotEmpty()) queue.removeFirst().run() }
        fun deliver(text: String, observer: DataChannel.Observer = data()) {
            observer.onMessage(DataChannel.Buffer(ByteBuffer.wrap(text.toByteArray()), false))
        }

        fun assertReleasedBeforeTerminal(terminal: String, ack: Boolean = true) {
            val expected = mutableListOf("channel.unregister", "channel.dispose", "peer.dispose",
                "microphone.dispose", "source.dispose", "factory.dispose", "audio.release")
            if (ack) expected.add("live_close_ack")
            expected.addAll(listOf("socket.close", terminal))
            assertEquals(expected, events.filter { it in expected })
            verify(remote, never()).dispose()
        }
    }

    @Test
    fun providerCloseUnwindsCallbackAndReleasesMediaBeforeAckOrStopped() {
        val f = Fixture()
        f.runtime.stop()
        f.deliver("""{"type":"session.closed"}""")
        assertFalse(f.events.contains("peer.dispose"))
        assertFalse(f.events.contains("stopped"))
        f.drain()
        f.assertReleasedBeforeTerminal("stopped")
        assertTrue(f.messages.single { it.getString("t") == "live_close_ack" }.getBoolean("providerClosed"))
        assertTrue(f.timers.isEmpty())
    }

    @Test
    fun duplicateStopAndProviderCloseAndServiceDestroyReleaseExactlyOnce() {
        val f = Fixture()
        f.runtime.stop()
        f.runtime.stop()
        f.runtime.pause()
        f.runtime.resume()
        assertEquals(1, f.timers.size)
        assertEquals(1, f.events.count { it == "stopping" })
        assertFalse(f.events.contains("paused"))
        assertFalse(f.events.contains("active"))
        f.deliver("""{"type":"session.closed"}""")
        f.deliver("""{"type":"session.closed"}""")
        f.drain()
        f.runtime.close("service_destroy")
        f.assertReleasedBeforeTerminal("stopped")
        verify(f.peer, times(1)).dispose()
        verify(f.factory, times(1)).dispose()
    }

    @Test
    fun timeoutWinsAgainstQueuedProviderCloseWithoutDoubleDisposal() {
        val f = Fixture()
        f.runtime.stop()
        f.deliver("""{"type":"session.closed"}""")
        f.timers.single().run()
        f.drain()
        f.assertReleasedBeforeTerminal("stopped")
        assertFalse(f.messages.single { it.getString("t") == "live_close_ack" }.getBoolean("providerClosed"))
    }

    @Test
    fun providerErrorAlsoReleasesOutsideCallbackBeforePublishingError() {
        val f = Fixture()
        f.deliver("""{"type":"error","error":{"message":"test"}}""")
        assertTrue(f.events.isEmpty())
        f.drain()
        f.assertReleasedBeforeTerminal("error")
    }

    @Test
    fun iceFailureQueuesReconnectAndIgnoresOldPeerEvents() {
        val f = Fixture()
        val oldData = f.data()
        f.observer().onIceConnectionChange(PeerConnection.IceConnectionState.FAILED)
        assertTrue(f.events.isEmpty())
        f.drain()
        verify(f.peer).dispose()
        verify(f.factory, never()).dispose()
        assertTrue(f.events.contains("reconnecting"))
        // Even with the same socket identity, the previous peer's callbacks must be discarded.
        f.set("socket", f.socket)
        f.deliver("""{"type":"session.closed"}""", oldData)
        f.drain()
        assertFalse(f.events.contains("stopped"))
        verify(f.factory, never()).dispose()
    }

    @Test
    fun lateRemoteTrackAndIceCallbacksCannotTouchDisposedResources() {
        val f = Fixture()
        val observer = f.observer()
        val receiver = mock(RtpReceiver::class.java)
        `when`(receiver.track()).thenReturn(f.remote)
        observer.onAddTrack(receiver, emptyArray())
        observer.onIceConnectionChange(PeerConnection.IceConnectionState.DISCONNECTED)
        f.runtime.close("service_destroy")
        f.drain()
        verify(f.remote, never()).setEnabled(anyBoolean())
        assertFalse(f.events.contains("reconnecting"))
        f.assertReleasedBeforeTerminal("stopped", ack = false)
    }

    @Test
    fun malformedAndBinaryMessagesAreIgnoredAndCallbackBufferIsCopied() {
        val f = Fixture()
        f.deliver("not json")
        f.data().onMessage(DataChannel.Buffer(ByteBuffer.wrap("{}".toByteArray()), true))
        f.drain()
        assertTrue(f.events.isEmpty())
        val bytes = """{"type":"session.closed"}""".toByteArray()
        f.data().onMessage(DataChannel.Buffer(ByteBuffer.wrap(bytes), false))
        bytes.fill(0)
        f.drain()
        f.assertReleasedBeforeTerminal("stopped")
    }

    @Test
    fun hubStopWinsAgainstQueuedProviderCloseAndPublishesTerminalState() {
        val f = Fixture()
        f.runtime.stop()
        f.deliver("""{"type":"session.closed"}""")
        f.hubMessage("""{"t":"live_state","state":"stopped","reason":"hub_timeout"}""")
        f.drain()
        f.assertReleasedBeforeTerminal("stopped", ack = false)
    }

    @Test
    fun delayedHubActiveAndAuthCannotRestartMediaWhileStopping() {
        val f = Fixture()
        f.runtime.stop()
        f.hubMessage("""{"t":"live_state","state":"active"}""")
        f.hubMessage("""{"t":"live_auth_ok"}""")
        verify(f.microphone, never()).setEnabled(anyBoolean())
        verify(f.peer, never()).dispose()
        assertFalse(f.events.contains("active"))
        f.timers.single().run()
        f.assertReleasedBeforeTerminal("stopped")
    }

    @Test
    fun closeBeforeMediaExistsIsIdempotent() {
        val states = mutableListOf<String>()
        val runtime = LiveRuntime(mock(Context::class.java), mock(Handler::class.java)) { state, _, _ -> states.add(state) }
        runtime.close("service_destroy")
        runtime.close("service_destroy")
        runtime.stop()
        assertEquals(listOf("stopped"), states)
    }
}
