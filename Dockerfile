# Public demo of the web app's Yahoo version (MARKET=multi_asset, render.yaml): one container, the API
# and the built frontend on one port. The crypto version is not deployed.
# No credentials go in the image: prices come from Yahoo Finance and the ETF/ Excel files are read from
# the public repository. Without GITHUB_TOKEN, 'Update Files' cannot push anything to GitHub.

# 1. The frontend, built to call the API on its own origin (/api/v1)
FROM node:24-slim AS frontend
WORKDIR /build/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
ENV VITE_API_URL=/
RUN npm run build

# 2. The API, serving that build (FRONTEND_DIST, app/core/frontend.py)
FROM python:3.13-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app
COPY backend/requirements.txt backend/requirements.txt
RUN pip install --no-cache-dir -r backend/requirements.txt
# Same layout as the repository, so the backend imports the shared src/ package from one folder up
COPY src/ src/
COPY backend/app/ backend/app/
COPY --from=frontend /build/frontend/dist frontend/dist
# Not root; a home folder for yfinance's cache, and backend/logs for app.log (app/core/logging_config.py),
# which the app creates at start-up and could not create in a folder owned by root
RUN useradd --create-home app && mkdir -p /app/backend/logs && chown app /app/backend/logs
USER app
ENV MARKET=multi_asset FRONTEND_DIST=/app/frontend/dist
WORKDIR /app/backend
# The host gives the port in $PORT (Render: 10000)
CMD ["sh", "-c", "exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000}"]
