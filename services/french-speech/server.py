"""Internal-only Piper server, reachable solely through its Container Durable Object."""
import json
import os
import subprocess
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

VOICE = 'fr_FR-siwis-medium'
MODEL = '/app/voices/' + VOICE + '.onnx'
MAX_BODY = 4096
MAX_CHARS = 200
capacity = threading.BoundedSemaphore(1)


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        # Do not log text, audio or request headers.
        pass

    def reply(self, status, body=b'', content_type='application/json'):
        self.send_response(status)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        self.reply(200 if self.path == '/health' else 404, b'{}')

    def do_POST(self):
        if self.path != '/synthesize':
            return self.reply(404, b'{}')
        try:
            length = int(self.headers.get('Content-Length', '0'))
            if length <= 0 or length > MAX_BODY:
                return self.reply(413, b'{}')
            payload = json.loads(self.rfile.read(length))
            if not isinstance(payload, dict):
                return self.reply(400, b'{}')
            text = payload.get('text')
            if (not isinstance(text, str) or not text.strip() or len(text) > MAX_CHARS
                    or payload.get('language') != 'fr' or payload.get('voice') != VOICE):
                return self.reply(400, b'{}')
        except (ValueError, UnicodeDecodeError):
            return self.reply(400, b'{}')
        if not capacity.acquire(blocking=False):
            return self.reply(429, b'{}')
        try:
            result = subprocess.run(
                ['piper', '--model', MODEL, '--output_file', '-'],
                input=text.strip().replace('\n', ' ').encode('utf-8'),
                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=70, check=True,
            )
            if len(result.stdout) < 44 or len(result.stdout) > 2_000_000:
                return self.reply(502, b'{}')
            self.reply(200, result.stdout, 'audio/wav')
        except (OSError, subprocess.SubprocessError):
            self.reply(502, b'{}')
        finally:
            capacity.release()


if __name__ == '__main__':
    ThreadingHTTPServer(('0.0.0.0', int(os.environ.get('PORT', '8080'))), Handler).serve_forever()
