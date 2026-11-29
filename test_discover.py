import httpx
from fastapi.testclient import TestClient
from app import create_app
from met import MetClient, image_url
from test_app import sample


def fake_met(request):
    path = request.url.path
    if path.endswith('/v1.1/search'):
        assert request.url.params['limit'] == '12'
        return httpx.Response(200, json={'total': 25, 'objectIDs': [1, 2, 3]})
    if '/v1/objects/' in path:
        ident = int(path.split('/')[-1])
        return httpx.Response(200, json={'objectID': ident, 'isPublicDomain': ident != 2,
            'title': f'Painting {ident}', 'artistDisplayName': 'Test Artist', 'objectDate': '1880',
            'primaryImage': 'https://images.metmuseum.org/art.jpg' if ident != 3 else 'https://evil.test/art.jpg'})
    if request.url.host == 'images.metmuseum.org':
        return httpx.Response(200, content=sample())
    raise AssertionError(request.url)


def client(tmp_path, handler=fake_met):
    return TestClient(create_app(tmp_path / 'library', MetClient(httpx.MockTransport(handler))))


def test_navigation_and_empty_gallery(tmp_path):
    c = client(tmp_path)
    assert 'Explore The Met' in c.get('/').text
    assert 'enctype="multipart/form-data"' not in c.get('/').text
    assert 'enctype="multipart/form-data"' in c.get('/import').text
    assert 'Explore a theme' in c.get('/discover').text


def test_discovery_filters_and_pagination(tmp_path):
    c = client(tmp_path)
    result = c.get('/discover?q=Monet').text
    assert 'Painting 1' in result and 'Painting 2' not in result and 'Painting 3' not in result
    assert 'page=1' in result and 'Save to library' in result


def test_save_and_provenance(tmp_path):
    c = client(tmp_path)
    assert c.post('/discover/1/save', follow_redirects=False).status_code == 303
    assert c.post('/discover/1/save', follow_redirects=False).status_code == 303
    a = c.get('/api/artwork').json()
    assert len(a) == 1 and a[0]['source'] == 'met' and a[0]['license'] == 'CC0'
    assert c.get('/art/' + a[0]['id']).content == sample()
    assert c.get('/api/met-provenance').json()[0]['object_id'] == 1
    assert 'In library' in c.get('/discover?q=Monet').text
    assert 'Painting 1' not in c.get('/?source=personal').text
    assert c.post('/discover/2/save').status_code == 400
    assert c.post('/discover/3/save').status_code == 400


def test_download_cross_origin(tmp_path):
    assert client(tmp_path).post('/discover/1/save', headers={'Origin': 'https://evil.test'}).status_code == 403


def test_service_failure(tmp_path):
    c = client(tmp_path, lambda req: httpx.Response(503))
    assert 'could not be reached' in c.get('/discover?q=Monet').text
    assert c.post('/discover/1/save').status_code == 502


def test_image_url_allowlist():
    assert not image_url('https://images.metmuseum.org.evil.test/a')
    assert not image_url('https://images.metmuseum.org@evil.test/a')
    assert not image_url('http://images.metmuseum.org/a')


def test_diagnostic_http_status(tmp_path):
    c = client(tmp_path, lambda req: httpx.Response(403))
    assert 'HTTP 403' in c.get('/discover?q=Monet').text


def test_diagnostic_timeout(tmp_path):
    def timeout(req):
        raise httpx.ReadTimeout('test timeout', request=req)
    assert 'timed out' in client(tmp_path, timeout).get('/discover?q=Monet').text


def test_diagnostic_connection(tmp_path):
    def fail(req):
        raise httpx.ConnectError('test DNS failure', request=req)
    assert 'DNS, network or TLS' in client(tmp_path, fail).get('/discover?q=Monet').text


def test_diagnostic_invalid_json(tmp_path):
    c = client(tmp_path, lambda req: httpx.Response(200, json=[]))
    assert 'invalid response' in c.get('/discover?q=Monet').text


def test_met_request_format():
    from met import USER_AGENT

    seen = []

    def capture(req):
        seen.append(str(req.url))
        assert req.headers["User-Agent"] == USER_AGENT
        assert req.headers["Accept"] == "application/json"
        return httpx.Response(200, json={"total": 0, "objectIDs": None})

    museum = MetClient(httpx.MockTransport(capture))
    museum.search("Monet")
    museum.search("Claude Monet", page=1)
    museum.search("flowers", paintings=False)
    assert seen[0].endswith("?q=Monet&hasImages=true&departmentId=11&offset=0&limit=12")
    assert seen[1].endswith("?q=Claude%20Monet&hasImages=true&departmentId=11&offset=12&limit=12")
    assert seen[2].endswith("?q=flowers&hasImages=true&offset=0&limit=12")
