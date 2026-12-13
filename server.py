import base64
import binascii
import json
import mimetypes
import re
import sqlite3
import threading
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlparse


ROOT = Path(__file__).resolve().parent
DATABASE = ROOT / "data" / "jawara.sqlite3"
MAX_UPLOAD_BYTES = 10 * 1024 * 1024
MAX_REQUEST_BYTES = 15 * 1024 * 1024
ALLOWED_TYPES = {"application/pdf", "image/jpeg", "image/png"}
DATABASE_LOCK = threading.Lock()


@contextmanager
def connect_database():
    connection = sqlite3.connect(DATABASE, timeout=15)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA secure_delete = ON")
    try:
        yield connection
        connection.commit()
    except Exception:
        connection.rollback()
        raise
    finally:
        connection.close()


def initialize_database():
    DATABASE.parent.mkdir(parents=True, exist_ok=True)
    with connect_database() as connection:
        connection.execute("PRAGMA journal_mode = DELETE")
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS print_files (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                content_type TEXT NOT NULL,
                plain_size INTEGER NOT NULL,
                iv BLOB NOT NULL,
                ciphertext BLOB NOT NULL,
                created_at TEXT NOT NULL
            )
            """
        )


def file_metadata(row):
    return {
        "id": row["id"],
        "name": row["name"],
        "contentType": row["content_type"],
        "size": row["plain_size"],
        "encryptedSize": len(row["ciphertext"]),
        "ciphertextPreview": row["ciphertext"][:12].hex(),
        "createdAt": row["created_at"],
    }


class JawaraHandler(BaseHTTPRequestHandler):
    server_version = "JawaraDemo/1.0"

    def end_headers(self):
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cache-Control", "no-store")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'self'; script-src 'self'; style-src 'self'; "
            "img-src 'self' data: blob:; connect-src 'self'; "
            "frame-src 'self' blob:; object-src 'none'; base-uri 'none'; "
            "frame-ancestors 'none'",
        )
        super().end_headers()

    def log_message(self, format_string, *args):
        print("%s - %s" % (self.address_string(), format_string % args))

    def respond(self, status, payload):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def read_json(self):
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self.respond(400, {"error": "Header ukuran permintaan tidak valid."})
            return None
        if length <= 0 or length > MAX_REQUEST_BYTES:
            self.respond(413, {"error": "Ukuran file maksimal 10 MB."})
            return None
        try:
            return json.loads(self.rfile.read(length))
        except (json.JSONDecodeError, UnicodeDecodeError):
            self.respond(400, {"error": "Isi permintaan bukan JSON yang valid."})
            return None

    def do_GET(self):
        path = unquote(urlparse(self.path).path)

        if path == "/api/files":
            with connect_database() as connection:
                rows = connection.execute(
                    "SELECT id, name, content_type, plain_size, ciphertext, created_at "
                    "FROM print_files ORDER BY created_at DESC"
                ).fetchall()
            return self.respond(200, {"files": [file_metadata(row) for row in rows]})

        if path == "/api/admin/files":
            with connect_database() as connection:
                rows = connection.execute(
                    "SELECT id, name, content_type, plain_size, ciphertext, created_at "
                    "FROM print_files ORDER BY created_at DESC"
                ).fetchall()
                database_bytes = DATABASE.stat().st_size if DATABASE.exists() else 0
            return self.respond(
                200,
                {
                    "files": [file_metadata(row) for row in rows],
                    "databaseBytes": database_bytes,
                    "encryption": "AES-256-GCM (kunci tidak disimpan di server)",
                },
            )

        iv_match = re.fullmatch(r"/api/api-file-iv/([0-9a-f-]+)", path)
        if iv_match:
            if not self.headers.get("X-Jawara-Client"):
                return self.respond(403, {"error": "Akses klien tidak valid."})
            with connect_database() as connection:
                row = connection.execute(
                    "SELECT iv FROM print_files WHERE id = ?", (iv_match.group(1),)
                ).fetchone()
            if row is None:
                return self.respond(404, {"error": "Nonce tidak ditemukan."})
            return self.respond(
                200, {"iv": base64.b64encode(row["iv"]).decode("ascii")}
            )

        match = re.fullmatch(r"/api/(?:admin/files|files)/([0-9a-f-]+)/(?:ciphertext|encrypted)", path)
        if match:
            file_id = match.group(1)
            is_admin_route = path.startswith("/api/admin/")
            if not is_admin_route and not self.headers.get("X-Jawara-Client"):
                return self.respond(403, {"error": "Akses klien tidak valid."})
            with connect_database() as connection:
                row = connection.execute(
                    "SELECT ciphertext FROM print_files WHERE id = ?", (file_id,)
                ).fetchone()
            if row is None:
                return self.respond(404, {"error": "File tidak ditemukan atau sudah dihapus."})
            body = row["ciphertext"]
            self.send_response(200)
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header(
                "Content-Disposition",
                'attachment; filename="jawara-ciphertext-%s.bin"' % file_id,
            )
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return

        self.serve_static(path)

    def do_POST(self):
        path = unquote(urlparse(self.path).path)
        match = re.fullmatch(r"/api/files/([0-9a-f-]+)", path)
        if not match:
            return self.respond(404, {"error": "Rute tidak ditemukan."})
        if not self.headers.get("X-Jawara-Client"):
            return self.respond(403, {"error": "Permintaan klien tidak valid."})
        try:
            file_id = str(uuid.UUID(match.group(1)))
        except ValueError:
            return self.respond(400, {"error": "ID file tidak valid."})

        payload = self.read_json()
        if payload is None:
            return
        if not isinstance(payload, dict):
            return self.respond(400, {"error": "Data file tidak valid."})

        name = payload.get("name")
        content_type = payload.get("contentType")
        plain_size = payload.get("size")
        try:
            iv = base64.b64decode(payload.get("iv", ""), validate=True)
            ciphertext = base64.b64decode(payload.get("ciphertext", ""), validate=True)
        except (binascii.Error, ValueError, TypeError):
            return self.respond(400, {"error": "Data terenkripsi tidak valid."})

        if not isinstance(name, str) or not name.strip() or len(name) > 180:
            return self.respond(400, {"error": "Nama file tidak valid."})
        if content_type not in ALLOWED_TYPES:
            return self.respond(415, {"error": "Gunakan file PDF, JPG, atau PNG."})
        if not isinstance(plain_size, int) or isinstance(plain_size, bool) or not 1 <= plain_size <= MAX_UPLOAD_BYTES:
            return self.respond(413, {"error": "Ukuran file maksimal 10 MB."})
        if len(iv) != 12 or len(ciphertext) != plain_size + 16:
            return self.respond(400, {"error": "Panjang data terenkripsi tidak sesuai."})

        created_at = datetime.now(timezone.utc).isoformat(timespec="seconds")
        with DATABASE_LOCK, connect_database() as connection:
            try:
                connection.execute(
                    "INSERT INTO print_files "
                    "(id, name, content_type, plain_size, iv, ciphertext, created_at) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?)",
                    (
                        file_id,
                        name.strip(),
                        content_type,
                        plain_size,
                        iv,
                        ciphertext,
                        created_at,
                    ),
                )
            except sqlite3.IntegrityError:
                return self.respond(409, {"error": "ID file sudah digunakan."})
        return self.respond(201, {"id": file_id, "createdAt": created_at})

    def do_DELETE(self):
        match = re.fullmatch(r"/api/files/([0-9a-f-]+)", unquote(urlparse(self.path).path))
        if not match:
            return self.respond(404, {"error": "Rute tidak ditemukan."})
        if not self.headers.get("X-Jawara-Client"):
            return self.respond(403, {"error": "Permintaan klien tidak valid."})

        with DATABASE_LOCK, connect_database() as connection:
            cursor = connection.execute(
                "DELETE FROM print_files WHERE id = ?", (match.group(1),)
            )
            if cursor.rowcount == 0:
                return self.respond(404, {"error": "File tidak ditemukan atau sudah dihapus."})
            connection.commit()
            connection.execute("VACUUM")
            remaining = connection.execute("SELECT COUNT(*) FROM print_files").fetchone()[0]
        return self.respond(
            200,
            {
                "deleted": True,
                "remainingFiles": remaining,
                "databaseCompacted": True,
            },
        )

    def serve_static(self, url_path):
        relative = "index.html" if url_path in ("", "/") else url_path.lstrip("/")
        candidate = (ROOT / relative).resolve()
        try:
            candidate.relative_to(ROOT)
        except ValueError:
            return self.respond(404, {"error": "Halaman tidak ditemukan."})
        if not candidate.is_file() or candidate.parent == DATABASE.parent:
            return self.respond(404, {"error": "Halaman tidak ditemukan."})
        try:
            body = candidate.read_bytes()
        except OSError:
            return self.respond(404, {"error": "Halaman tidak ditemukan."})
        content_type = mimetypes.guess_type(candidate.name)[0] or "application/octet-stream"
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


if __name__ == "__main__":
    initialize_database()
    host = "127.0.0.1"
    port = 8000
    print("Jawara demo tersedia di http://%s:%s" % (host, port))
    print("Database SQLite: %s" % DATABASE)
    try:
        ThreadingHTTPServer((host, port), JawaraHandler).serve_forever()
    except KeyboardInterrupt:
        print("\nServer dihentikan.")
