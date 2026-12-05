import base64
import json
import os
import sys
import unittest

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import realtime


class FakeSocket:
    def __init__(self, events):
        self.events = list(events)
        self.sent = []
        self.closed = False

    def recv(self):
        if not self.events:
            raise RuntimeError("fake socket exhausted")
        return json.dumps(self.events.pop(0))

    def send(self, raw):
        self.sent.append(json.loads(raw))

    def close(self):
        self.closed = True


class RealtimeClientTests(unittest.TestCase):
    def setUp(self):
        self.previous_key = os.environ.get("OPENAI_API_KEY")
        self.previous_enabled = os.environ.get("JARVIS_REALTIME")
        os.environ["OPENAI_API_KEY"] = "test-key"
        os.environ["JARVIS_REALTIME"] = "1"

    def tearDown(self):
        if self.previous_key is None:
            os.environ.pop("OPENAI_API_KEY", None)
        else:
            os.environ["OPENAI_API_KEY"] = self.previous_key
        if self.previous_enabled is None:
            os.environ.pop("JARVIS_REALTIME", None)
        else:
            os.environ["JARVIS_REALTIME"] = self.previous_enabled

    def test_resample_preserves_short_pcm(self):
        source = np.array([0, 1000, -1000], dtype=np.int16)
        result = realtime.resample_pcm16(source, 24_000)
        np.testing.assert_array_equal(result, source)

    def test_turn_collects_audio_and_transcript(self):
        pcm = np.array([0, 500, -500, 0], dtype=np.int16)
        audio = np.array([100, -100], dtype=np.int16).tobytes()
        socket = FakeSocket([
            {"type": "session.created"},
            {"type": "session.updated"},
            {"type": "response.output_audio.delta", "delta": base64.b64encode(audio).decode("ascii")},
            {"type": "response.output_audio_transcript.delta", "delta": "Tudo certo."},
            {"type": "response.done", "response": {"output": []}},
        ])

        result = realtime.complete_turn(pcm, source_rate=24_000, ws_factory=lambda *args, **kwargs: socket)

        np.testing.assert_array_equal(result.audio, np.frombuffer(audio, dtype=np.int16))
        self.assertEqual(result.text, "Tudo certo.")
        self.assertTrue(socket.closed)
        self.assertEqual(socket.sent[0]["type"], "session.update")
        self.assertIn("input_audio_buffer.append", [event["type"] for event in socket.sent])
        self.assertIn("input_audio_buffer.commit", [event["type"] for event in socket.sent])

    def test_tool_call_is_sent_to_handler_before_final_audio(self):
        socket = FakeSocket([
            {"type": "session.created"},
            {"type": "session.updated"},
            {
                "type": "response.done",
                "response": {
                    "output": [{
                        "type": "function_call",
                        "name": "jarvis_request",
                        "call_id": "call_123",
                        "arguments": json.dumps({"text": "abra minha agenda"}),
                    }],
                },
            },
            {"type": "response.output_audio_transcript.delta", "delta": "Aqui está."},
            {"type": "response.done", "response": {"output": []}},
        ])
        calls = []

        result = realtime.complete_turn(
            np.zeros(8, dtype=np.int16),
            source_rate=24_000,
            tool_handler=lambda text: calls.append(text) or {"text": "Agenda enviada."},
            ws_factory=lambda *args, **kwargs: socket,
        )

        self.assertEqual(calls, ["abra minha agenda"])
        self.assertEqual(result.text, "Aqui está.")
        function_output = next(event for event in socket.sent if event["type"] == "conversation.item.create")
        self.assertEqual(function_output["item"]["call_id"], "call_123")
        self.assertIn("Agenda enviada", function_output["item"]["output"])


if __name__ == "__main__":
    unittest.main()
