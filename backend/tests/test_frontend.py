"""The built frontend served by the API for the public Yahoo demo (app/core/frontend.py)"""
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.v1 import v1_router
from app.core.config import API_V1_PREFIX
from app.core.frontend import mount_frontend

INDEX = "<!doctype html><title>app</title>"


@pytest.fixture
def demo(tmp_path):
    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text(INDEX, encoding="utf-8")
    (dist / "assets" / "app.js").write_text("console.log(1)", encoding="utf-8")
    (tmp_path / "secret.txt").write_text("outside the build", encoding="utf-8")
    app = FastAPI()
    app.include_router(v1_router, prefix=API_V1_PREFIX)
    mount_frontend(app, dist)
    return TestClient(app)


def test_page_routes_load_the_app(demo):
    for path in ("/", "/strategy", "/risk-analysis?tab=var"):
        response = demo.get(path)
        assert response.status_code == 200
        assert response.text == INDEX


def test_build_files_are_served(demo):
    response = demo.get("/assets/app.js")
    assert response.status_code == 200
    assert response.text == "console.log(1)"


def test_api_routes_win_over_the_page(demo):
    response = demo.get("/api/v1/health")
    assert response.status_code == 200
    assert "<!doctype" not in response.text


def test_unknown_api_path_is_a_json_404(demo):
    response = demo.get("/api/v1/no-such-route")
    assert response.status_code == 404
    assert response.json() == {"detail": "Not Found"}


def test_no_file_outside_the_build(demo):
    response = demo.get("/%2e%2e/secret.txt")
    assert "outside the build" not in response.text


def test_build_without_index_is_refused(tmp_path):
    with pytest.raises(RuntimeError):
        mount_frontend(FastAPI(), tmp_path)
