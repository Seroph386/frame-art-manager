import hashlib
import io
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app import Library, create_app


def sample():
    buf = io.BytesIO()
    Image.new("RGB", (32, 24), "blue").save(buf, "PNG")
    return buf.getvalue()


def test_import_gallery_persistence(tmp_path):
    root = tmp_path / "library"
    data = sample()
    client = TestClient(create_app(root))
    for _ in range(2):
        response = client.post("/import", files={"file": ("art.png", data)}, data={"title": "<Test>", "decorative": "yes"}, follow_redirects=False)
        assert response.status_code == 303
    rows = TestClient(create_app(root)).get("/api/artwork").json()
    assert len(rows) == 1
    digest = hashlib.sha256(data).hexdigest()
    assert rows[0]["id"] == digest
    assert client.get(f"/art/{digest}").content == data
    assert "&lt;Test&gt;" in client.get("/").text


@pytest.mark.parametrize("data,name,decorative", [(b"not an image", "bad.png", "yes"), (sample()[:45], "bad.png", "yes"), (sample(), "bins/winter.png", "yes"), (sample(), "art.png", "no")])
def test_bad_import(tmp_path, data, name, decorative):
    client = TestClient(create_app(tmp_path / "library"))
    result = client.post("/import", files={"file": (name, data)}, data={"title": "test", "decorative": decorative})
    assert result.status_code == 400
    assert client.get("/api/artwork").json() == []


def test_protected_root(tmp_path):
    with pytest.raises(ValueError):
        Library(tmp_path / "bins" / "winter")
    assert not (tmp_path / "bins").exists()


def test_symlink_root(tmp_path):
    target = tmp_path / "target"
    target.mkdir()
    alias = tmp_path / "alias"
    alias.symlink_to(target, target_is_directory=True)
    with pytest.raises(ValueError):
        Library(alias)
    assert list(target.iterdir()) == []


def test_cross_origin(tmp_path):
    client = TestClient(create_app(tmp_path / "library"))
    response = client.post("/import", headers={"Origin": "https://example.org"}, files={"file": ("art.png", sample())}, data={"title": "test", "decorative": "yes"})
    assert response.status_code == 403


def test_untrusted_host(tmp_path):
    client = TestClient(create_app(tmp_path / "library"))
    assert client.get("/", headers={"Host": "example.org"}).status_code == 400
