import http.client
import importlib.util
import json
import pathlib
import threading
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('speech_server', pathlib.Path(__file__).with_name('server.py'))
server = importlib.util.module_from_spec(spec)
spec.loader.exec_module(server)


class HandlerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.http = server.ThreadingHTTPServer(('127.0.0.1', 0), server.Handler)
        cls.thread = threading.Thread(target=cls.http.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.http.shutdown()
        cls.http.server_close()
        cls.thread.join()

    def post(self, data):
        conn = http.client.HTTPConnection('127.0.0.1', self.http.server_port, timeout=2)
        conn.request('POST', '/synthesize', body=json.dumps(data), headers={'Content-Type': 'application/json'})
        response = conn.getresponse()
        body = response.read()
        conn.close()
        return response.status, body

    def test_input_allowlist_and_limits(self):
        for data in ({'text': 'a' * 201, 'voice': server.VOICE, 'language': 'fr'},
                     {'text': 'Bonjour', 'voice': '../../bad', 'language': 'fr'},
                     {'text': 'Bonjour', 'voice': server.VOICE, 'language': 'en'}):
            self.assertEqual(self.post(data)[0], 400)

    def test_synthesizes_without_passing_text_on_command_line(self):
        audio = b'RIFF' + bytes(60)
        with patch.object(server.subprocess, 'run') as run:
            run.return_value.stdout = audio
            status, output = self.post({'text': 'Bonjour', 'voice': server.VOICE, 'language': 'fr'})
            self.assertEqual((status, output), (200, audio))
            self.assertEqual(run.call_args.kwargs['input'], b'Bonjour')
            self.assertNotIn('Bonjour', run.call_args.args[0])

    def test_failure_is_not_exposed(self):
        with patch.object(server.subprocess, 'run', side_effect=OSError('sensitive details')):
            self.assertEqual(self.post({'text': 'Bonjour', 'voice': server.VOICE, 'language': 'fr'}), (502, b'{}'))


if __name__ == '__main__':
    unittest.main()
