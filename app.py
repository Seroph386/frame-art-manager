"""Local-only decorative artwork import and gallery."""
import hashlib
import logging
import io
import os
import sqlite3
import tempfile
from contextlib import closing
from pathlib import Path

from fastapi import FastAPI, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.responses import FileResponse, HTMLResponse, RedirectResponse
from starlette.middleware.trustedhost import TrustedHostMiddleware
from PIL import Image, UnidentifiedImageError
import httpx
from met import MetClient, error_message
import webui

MAX_BYTES = 20 * 1024 * 1024
MAX_PIXELS = 40_000_000


def safe_path(path: Path) -> Path:
    path = path.absolute()
    if any(part.casefold() in {"bins", ".."} for part in path.parts):
        raise ValueError("Protected path or parent traversal")
    for part in reversed((path, *path.parents)):
        if part.is_symlink():
            raise ValueError("Symbolic links are not allowed")
    return path


def inspect_image(data: bytes) -> tuple[str, int, int]:
    try:
        with Image.open(io.BytesIO(data)) as img:
            if img.format not in {"PNG", "JPEG"} or img.width * img.height > MAX_PIXELS:
                raise ValueError("Only PNG/JPEG up to 40 megapixels are supported")
            if getattr(img, "n_frames", 1) != 1:
                raise ValueError("Animated images are not supported")
            img.verify()
        with Image.open(io.BytesIO(data)) as img:
            img.load()
            return img.format, img.width, img.height
    except (UnidentifiedImageError, OSError, SyntaxError, Image.DecompressionBombError) as exc:
        raise ValueError("Invalid or damaged image") from exc


class Library:
    def __init__(self, root: Path):
        self.root = safe_path(root)
        self.originals = safe_path(self.root / "originals")
        self.originals.mkdir(parents=True, exist_ok=True)
        with closing(self.connect()) as db, db:
            db.execute("""CREATE TABLE IF NOT EXISTS artwork (
                id TEXT PRIMARY KEY, title TEXT NOT NULL, artist TEXT NOT NULL,
                source TEXT NOT NULL, license TEXT NOT NULL,
                format TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL
            )""")
            db.execute("""CREATE TABLE IF NOT EXISTS met_imports (
                object_id INTEGER PRIMARY KEY, artwork_id TEXT NOT NULL REFERENCES artwork(id),
                source_url TEXT NOT NULL, object_date TEXT NOT NULL
            )""")

    def connect(self):
        db = sqlite3.connect(safe_path(self.root / "catalog.sqlite3"))
        db.row_factory = sqlite3.Row
        return db

    def image_path(self, digest: str, fmt: str) -> Path:
        if len(digest) != 64 or any(c not in "0123456789abcdef" for c in digest):
            raise ValueError("Invalid artwork identifier")
        return safe_path(self.originals / (digest + (".png" if fmt == "PNG" else ".jpg")))

    def add(self, data: bytes, title: str, artist: str, source: str, license: str, met_record: dict | None = None) -> str:
        if not data or len(data) > MAX_BYTES:
            raise ValueError("Image must be between 1 byte and 20 MiB")
        if (source not in {"personal", "generated", "met"} or (source == "met" and met_record is None) or not title.strip()):
            raise ValueError("Title and a supported source are required")
        fmt, width, height = inspect_image(data)
        digest = hashlib.sha256(data).hexdigest()
        path = self.image_path(digest, fmt)
        with closing(self.connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            if not path.exists():
                with tempfile.NamedTemporaryFile(dir=self.originals, delete=False) as tmp:
                    tmp.write(data)
                    temp = Path(tmp.name)
                try:
                    os.replace(temp, path)
                finally:
                    temp.unlink(missing_ok=True)
            elif hashlib.sha256(path.read_bytes()).hexdigest() != digest:
                raise ValueError("Stored original does not match its hash")
            db.execute("INSERT OR IGNORE INTO artwork VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                       (digest, title.strip(), artist.strip(), source, license.strip(), fmt, width, height))
            if met_record is not None:
                db.execute("INSERT OR IGNORE INTO met_imports VALUES (?, ?, ?, ?)",
                           (met_record["object_id"], digest, met_record["source_url"], met_record["date"]))
        return digest

    def met_ids(self):
        with closing(self.connect()) as db:
            return {row[0] for row in db.execute("SELECT object_id FROM met_imports")}

    def list(self):
        with closing(self.connect()) as db:
            return [dict(row) for row in db.execute("SELECT * FROM artwork ORDER BY title, id")]

    def provenance(self):
        with closing(self.connect()) as db:
            return [dict(row) for row in db.execute("SELECT * FROM met_imports ORDER BY object_id")]


def check_origin(request: Request):
    origin = request.headers.get("origin")
    if origin and origin != str(request.base_url).rstrip("/"):
        raise HTTPException(403, "Cross-origin import rejected")


def create_app(root: Path | None = None, met: MetClient | None = None) -> FastAPI:
    lib = Library(root if root is not None else Path(os.environ.get("FRAME_ART_LIBRARY", "data")))
    app = FastAPI(title="Frame Art Manager", version="0.2.2")
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=["localhost", "127.0.0.1", "testserver"])

    museum = met if met is not None else MetClient()

    @app.get("/", response_class=HTMLResponse)
    def gallery(q: str = Query("", max_length=200), source: str = ""):
        return webui.gallery(lib.list(), q, source)

    @app.get("/import", response_class=HTMLResponse)
    def import_page():
        return webui.import_view()

    @app.get("/discover", response_class=HTMLResponse)
    def discover(q: str = Query("", max_length=200), scope: str = "paintings", page: int = Query(0, ge=0, le=832)):
        q = q.strip()
        paintings = scope != "all"
        rows, total, failed, error = [], 0, 0, ""
        if q:
            try:
                rows, total, failed = museum.search(q, page, paintings)
            except (httpx.HTTPError, ValueError, TypeError) as exc:
                logging.getLogger(__name__).warning("Met search: %s: %s", type(exc).__name__, exc)
                error = error_message(exc)
        return webui.discover(q, paintings, page, rows, total, failed, error, lib.met_ids())

    @app.post("/discover/{object_id}/save")
    def save_museum(object_id: int, request: Request):
        check_origin(request)
        if object_id < 1:
            raise HTTPException(400, "Invalid museum object ID")
        if object_id in lib.met_ids():
            return RedirectResponse("/", status_code=303)
        try:
            obj, data = museum.download(object_id)
            lib.add(data, obj["title"], obj["artist"], "met", "CC0", obj)
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        except httpx.HTTPError as exc:
            logging.getLogger(__name__).warning("Met download: %s: %s", type(exc).__name__, exc)
            raise HTTPException(502, error_message(exc)) from exc
        return RedirectResponse("/", status_code=303)

    @app.get("/api/met-provenance")
    def met_provenance():
        return lib.provenance()

    @app.get("/api/artwork")
    def artwork():
        return lib.list()

    @app.get("/art/{digest}")
    def original(digest: str):
        with closing(lib.connect()) as db:
            row = db.execute("SELECT format FROM artwork WHERE id = ?", (digest,)).fetchone()
        if not row:
            raise HTTPException(404, "Artwork not found")
        path = lib.image_path(digest, row["format"])
        if not path.is_file():
            raise HTTPException(404, "Original missing")
        return FileResponse(path, media_type="image/png" if row["format"] == "PNG" else "image/jpeg", headers={"X-Content-Type-Options": "nosniff"})

    @app.post("/import")
    def upload(request: Request, file: UploadFile = File(...), title: str = Form(..., max_length=200), artist: str = Form("", max_length=200), source: str = Form("personal"), license: str = Form("", max_length=200), decorative: str = Form("")):
        check_origin(request)
        name = file.filename or ""
        if decorative != "yes" or not name or "/" in name or "\\" in name or name.casefold() == "bins":
            raise HTTPException(400, "Explicit decorative artwork selection required")
        try:
            lib.add(file.file.read(MAX_BYTES + 1), title, artist, source, license or "unknown")
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        return RedirectResponse("/", status_code=303)

    return app
