"""Local-only decorative artwork import and gallery."""
import hashlib
import html
import io
import os
import sqlite3
import tempfile
from contextlib import closing
from pathlib import Path

from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, HTMLResponse, RedirectResponse
from starlette.middleware.trustedhost import TrustedHostMiddleware
from PIL import Image, UnidentifiedImageError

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

    def connect(self):
        db = sqlite3.connect(safe_path(self.root / "catalog.sqlite3"))
        db.row_factory = sqlite3.Row
        return db

    def image_path(self, digest: str, fmt: str) -> Path:
        if len(digest) != 64 or any(c not in "0123456789abcdef" for c in digest):
            raise ValueError("Invalid artwork identifier")
        return safe_path(self.originals / (digest + (".png" if fmt == "PNG" else ".jpg")))

    def add(self, data: bytes, title: str, artist: str, source: str, license: str) -> str:
        if not data or len(data) > MAX_BYTES:
            raise ValueError("Image must be between 1 byte and 20 MiB")
        if source not in {"personal", "generated"} or not title.strip():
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
        return digest

    def list(self):
        with closing(self.connect()) as db:
            return [dict(row) for row in db.execute("SELECT * FROM artwork ORDER BY title, id")]


def create_app(root: Path | None = None) -> FastAPI:
    lib = Library(root if root is not None else Path(os.environ.get("FRAME_ART_LIBRARY", "data")))
    app = FastAPI(title="Frame Art Manager", version="0.1.0")
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=["localhost", "127.0.0.1", "testserver"])

    @app.get("/", response_class=HTMLResponse)
    def gallery():
        cards = "".join(f'<article><img loading="lazy" src="/art/{a["id"]}"><h2>{html.escape(a["title"])}</h2><p>{html.escape(a["artist"])} · {a["width"]} × {a["height"]} · {html.escape(a["source"])}</p><p>{html.escape(a["license"])}</p></article>' for a in lib.list())
        return '''<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Frame Art Manager</title><style>body{font:16px system-ui;background:#17191c;color:#eee;max-width:1100px;margin:32px auto;padding:0 20px}form,article{background:#25282d;padding:18px;border-radius:10px}form{display:grid;gap:12px;margin-bottom:28px}input,select,button{font:inherit;padding:8px}section{display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:16px}img{width:100%;height:200px;object-fit:contain;background:#101114}h2{font-size:18px}</style><h1>Frame Art Manager</h1><form action="/import" method="post" enctype="multipart/form-data"><label>Artwork <input required type="file" name="file" accept="image/png,image/jpeg"></label><label>Title <input required name="title" maxlength="200"></label><label>Artist <input name="artist" maxlength="200"></label><label>Source <select name="source"><option>personal</option><option>generated</option></select></label><label>Rights / license <input name="license" maxlength="200" placeholder="Unknown if not specified"></label><label><input type="checkbox" name="decorative" value="yes" required> This is decorative artwork, not reminder artwork.</label><button>Import original</button></form><section>''' + (cards or '<p>No artwork imported yet.</p>') + '</section></html>'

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
        origin = request.headers.get("origin")
        if origin and origin != str(request.base_url).rstrip("/"):
            raise HTTPException(403, "Cross-origin import rejected")
        name = file.filename or ""
        if decorative != "yes" or not name or "/" in name or "\\" in name or name.casefold() == "bins":
            raise HTTPException(400, "Explicit decorative artwork selection required")
        try:
            lib.add(file.file.read(MAX_BYTES + 1), title, artist, source, license or "unknown")
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        return RedirectResponse("/", status_code=303)

    return app
