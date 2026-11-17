"""Local server for Match Review. Run:  python3 serve.py   then open http://localhost:8765

Same as `python3 -m http.server`, but tells the browser not to cache, so a reload
always picks up the latest files.
"""
import http.server
import os
import sys

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8765


class Handler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


os.chdir(os.path.dirname(os.path.abspath(__file__)))
with http.server.ThreadingHTTPServer(("127.0.0.1", PORT), Handler) as httpd:
    print(f"Match Review running at http://localhost:{PORT}")
    httpd.serve_forever()
