#!/usr/bin/env python3
import json
import mimetypes
import os
import shutil
import subprocess
import tempfile
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen


SUAP_ORIGIN = "https://suap.ifmt.edu.br"


class Handler(SimpleHTTPRequestHandler):
    def proxy_suap(self):
        path = self.path.removeprefix("/api/suap")
        if not path.startswith("/"):
            path = "/" + path

        length = int(self.headers.get("Content-Length", "0") or "0")
        body = self.rfile.read(length) if length else None
        headers = {
            "Accept": self.headers.get("Accept", "application/json"),
            "Content-Type": self.headers.get("Content-Type", "application/json"),
            "User-Agent": "Mozilla/5.0 grade-enc",
        }
        authorization = self.headers.get("Authorization")
        if authorization:
            headers["Authorization"] = authorization

        url = SUAP_ORIGIN + "/api" + path
        try:
            status, payload = self.forward_suap(url, body, headers)
        except HTTPError as error:
            status = error.code
            payload = error.read()
        except (URLError, OSError, subprocess.SubprocessError):
            self.send_error(502, "Nao foi possivel conectar ao SUAP")
            return

        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        if payload:
            self.wfile.write(payload)

    def forward_suap(self, url, body, headers):
        if os.name == "posix" and shutil.which("curl"):
            with tempfile.TemporaryFile(mode="w+t") as config:
                config.write("request = " + json.dumps(self.command) + "\n")
                for name, value in headers.items():
                    config.write("header = " + json.dumps(name + ": " + value) + "\n")
                config.flush()
                command = [
                    "curl", "--silent", "--show-error", "--max-time", "30",
                    "--write-out", "\n%{http_code}", "--config",
                    f"/dev/fd/{config.fileno()}", "--url", url,
                ]
                if body is not None:
                    command.extend(["--data-binary", "@-"])
                response = subprocess.run(
                    command, input=body, capture_output=True, check=False,
                    pass_fds=(config.fileno(),),
                )
            if response.returncode:
                raise URLError("SUAP request failed")
            payload, status = response.stdout.rsplit(b"\n", 1)
            return int(status), payload

        request = Request(url, data=body, headers=headers, method=self.command)
        with urlopen(request, timeout=30) as response:
            return response.status, response.read()

    def do_OPTIONS(self):
        if self.path.startswith("/api/suap/"):
            self.send_response(204)
            self.send_header("Allow", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
        else:
            self.send_error(404)

    def do_GET(self):
        if self.path.startswith("/api/suap"):
            self.proxy_suap()
        else:
            super().do_GET()

    def do_POST(self):
        if self.path.startswith("/api/suap"):
            self.proxy_suap()
        else:
            self.send_error(404)


if __name__ == "__main__":
    mimetypes.add_type("application/manifest+json", ".webmanifest")
    server = ThreadingHTTPServer(("127.0.0.1", 5500), Handler)
    print("Grade ENC: http://127.0.0.1:5500")
    server.serve_forever()
