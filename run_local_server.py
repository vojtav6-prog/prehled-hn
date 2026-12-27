"""Jednoduchý lokální vývojový server pro Přehled HN (obsluhuje frontend/ i data/ včetně MP3 Range hlaviček)."""

from __future__ import annotations

import http.server
import mimetypes
import os
import re
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent
FRONTEND_DIR = ROOT_DIR / "frontend"
DATA_DIR = ROOT_DIR / "data"
PORT = int(os.getenv("PORT", "8000"))

RANGE_RE = re.compile(r"bytes=(\d*)-(\d*)")


class PrehledRequestHandler(http.server.SimpleHTTPRequestHandler):
    def translate_path(self, path: str) -> str:
        clean = path.split("?", 1)[0].split("#", 1)[0]
        if clean.startswith("/data/"):
            rel = clean[len("/data/"):].lstrip("/")
            return str((DATA_DIR / rel).resolve())
        if clean in ("", "/"):
            return str((FRONTEND_DIR / "index.html").resolve())
        rel = clean.lstrip("/")
        return str((FRONTEND_DIR / rel).resolve())

    def send_head(self):
        path = self.translate_path(self.path)
        if not os.path.isfile(path):
            return super().send_head()

        range_header = self.headers.get("Range")
        if not range_header:
            return super().send_head()

        match = RANGE_RE.match(range_header.strip())
        if not match:
            return super().send_head()

        file_size = os.path.getsize(path)
        start = int(match.group(1)) if match.group(1) else 0
        end = int(match.group(2)) if match.group(2) else file_size - 1
        end = min(end, file_size - 1)
        if start > end or start >= file_size:
            self.send_error(416, "Requested Range Not Satisfiable")
            return None

        length = end - start + 1
        ctype = mimetypes.guess_type(path)[0] or "application/octet-stream"
        f = open(path, "rb")
        f.seek(start)

        self.send_response(206)
        self.send_header("Content-Type", ctype)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Range", f"bytes {start}-{end}/{file_size}")
        self.send_header("Content-Length", str(length))
        self.end_headers()
        self._range_remaining = length
        return f

    def copyfile(self, source, outputfile):
        remaining = getattr(self, "_range_remaining", None)
        if remaining is None:
            return super().copyfile(source, outputfile)
        try:
            chunk_size = 64 * 1024
            while remaining > 0:
                data = source.read(min(chunk_size, remaining))
                if not data:
                    break
                outputfile.write(data)
                remaining -= len(data)
        finally:
            self._range_remaining = None


if __name__ == "__main__":
    server = http.server.ThreadingHTTPServer(("127.0.0.1", PORT), PrehledRequestHandler)
    print(f"Přehled HN běží na http://127.0.0.1:{PORT}")
    print("Pro ukončení stiskněte Ctrl+C")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        server.server_close()
