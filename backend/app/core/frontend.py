"""The built frontend served by the API itself, for the public Yahoo demo (Dockerfile, FRONTEND_DIST)

One origin for the page and the API, so the browser needs no CORS and the frontend calls /api/v1 as is.
Locally the frontend keeps its own Vite server and this is not used.
"""
from pathlib import Path

from fastapi import FastAPI
from fastapi.responses import FileResponse, JSONResponse


def mount_frontend(app: FastAPI, dist: Path) -> None:
    """Every path that is not an API route gets a file of the build, or index.html: the router runs in
    the browser (BrowserRouter), so a deep link must load the app. Register it after the API routes,
    which it would otherwise hide."""
    root = dist.resolve()
    index = root / "index.html"
    if not index.is_file():
        raise RuntimeError(f"FRONTEND_DIST has no index.html: {root}")

    @app.get("/{path:path}", include_in_schema=False)
    def frontend(path: str):
        if path == "api" or path.startswith("api/"):
            # An unknown API path stays a JSON 404, not the page
            return JSONResponse({"detail": "Not Found"}, status_code=404)
        file = (root / path).resolve()
        # resolve() then the check, so a path with .. can never reach outside the build
        if file.is_file() and file.is_relative_to(root):
            return FileResponse(file)
        return FileResponse(index)
