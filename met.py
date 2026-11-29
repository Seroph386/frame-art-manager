"""Bounded, public-domain-only access to The Met collection."""
from concurrent.futures import ThreadPoolExecutor
import logging
from urllib.parse import quote, urlencode, urlsplit

import httpx

BASE = "https://collectionapi.metmuseum.org/public/collection"
PAGE_SIZE = 12
USER_AGENT = "FrameArtManager/0.2.2 (+https://github.com/Seroph386/frame-art-manager)"
MAX_BYTES = 20 * 1024 * 1024
log = logging.getLogger(__name__)


def error_message(exc):
    if isinstance(exc, httpx.HTTPStatusError):
        status = exc.response.status_code
        return f"The Met could not be reached successfully (HTTP {status})."
    if isinstance(exc, httpx.TimeoutException):
        return "The Met request timed out. Please retry."
    if isinstance(exc, httpx.ConnectError):
        return "The Met connection failed (DNS, network or TLS). Check the server terminal for details."
    if isinstance(exc, httpx.HTTPError):
        return f"The Met request failed ({type(exc).__name__})."
    return "The Met returned an invalid response. Check the server terminal for details."


def image_url(value):
    if not isinstance(value, str):
        return ""
    try:
        u = urlsplit(value)
        if u.scheme == "https" and u.netloc == "images.metmuseum.org":
            return value
    except ValueError:
        pass
    return ""


class MetClient:
    def __init__(self, transport=None):
        self.transport = transport

    def client(self):
        return httpx.Client(
            timeout=httpx.Timeout(25, connect=10), follow_redirects=False,
            transport=self.transport, trust_env=False,
            headers={"User-Agent": USER_AGENT, "Accept": "application/json"},
        )

    def object(self, client, object_id):
        response = client.get(f"{BASE}/v1/objects/{int(object_id)}")
        if response.status_code == 404:
            return None
        response.raise_for_status()
        obj = response.json()
        if not isinstance(obj, dict):
            raise ValueError("Invalid object response structure")
        if obj.get("objectID") != object_id or obj.get("isPublicDomain") is not True or not image_url(obj.get("primaryImage")):
            return None
        return {"object_id": object_id, "title": str(obj.get("title") or "Untitled"),
                "artist": str(obj.get("artistDisplayName") or "Unknown artist"),
                "date": str(obj.get("objectDate") or ""), "license": "CC0",
                "source_url": f"https://www.metmuseum.org/art/collection/search/{object_id}",
                "image": image_url(obj["primaryImage"]),
                "preview": image_url(obj.get("primaryImageSmall")) or image_url(obj["primaryImage"])}

    def search(self, query, page=0, paintings=True):
        offset = page * PAGE_SIZE
        params = {"q": query, "hasImages": "true"}
        if paintings:
            params["departmentId"] = 11
        params.update(offset=offset, limit=PAGE_SIZE)
        url = f"{BASE}/v1.1/search?{urlencode(params, quote_via=quote)}"
        with self.client() as client:
            response = client.get(url)
            response.raise_for_status()
            result = response.json()
            if not isinstance(result, dict) or type(result.get("total")) is not int or (result.get("objectIDs") is not None and not isinstance(result.get("objectIDs"), list)):
                raise ValueError("Invalid search response structure")
            ids = [i for i in (result.get("objectIDs") or [])[:PAGE_SIZE] if type(i) is int and i > 0]
            def fetch(i):
                try:
                    return self.object(client, i), False
                except (httpx.HTTPError, ValueError) as exc:
                    log.warning("Met object %s: %s: %s", i, type(exc).__name__, exc)
                    return None, True
            with ThreadPoolExecutor(max_workers=4) as pool:
                records = list(pool.map(fetch, ids))
        return [obj for obj, _ in records if obj], int(result.get("total", 0)), sum(failed for _, failed in records)

    def download(self, object_id):
        with self.client() as client:
            obj = self.object(client, object_id)
            if obj is None:
                raise ValueError("This object has no verified public-domain image.")
            with client.stream("GET", obj["image"], headers={"Accept": "image/*"}) as response:
                response.raise_for_status()
                data = bytearray()
                for chunk in response.iter_bytes():
                    data.extend(chunk)
                    if len(data) > MAX_BYTES:
                        raise ValueError("Museum image exceeds the 20 MiB import limit.")
            return obj, bytes(data)
