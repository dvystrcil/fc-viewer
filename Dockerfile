# fc-viewer: the revision store + static server, in a small non-root image.
#
#   docker build -t fc-viewer .
#   docker run -p 8642:8642 -v fc-viewer-data:/data fc-viewer
#
# Two stages. node only fetches the pinned browser libraries that server.py
# serves under /vendor/ (three, occt-import-js, fflate, the fonts); the image
# that runs is Python's stdlib server with those files beside it, no node.
#
# Settings are the FC_VIEWER_* environment variables server.py reads:
#   FC_VIEWER_HOST        address to bind (0.0.0.0 here)
#   FC_VIEWER_PORT        port (8642)
#   FC_VIEWER_DATA        revision store, thumbnails, themes, exports (/data)
#   FC_VIEWER_PUBLIC_URL  the URL browsers use, when a reverse proxy sits in
#                         front (e.g. https://cad.example). Send to slicer's
#                         download link is built from it; unset, the link uses
#                         the request's Host header over plain http.
#   FC_VIEWER_MODE=public the read-only public mode: only the revisions marked
#                         public, no writes (mount /data read-only for it).
#   FC_VIEWER_SEED_EXAMPLES=0  skip copying the two example models into an
#                         empty store on first start.
#   FC_VIEWER_CONVERTER_URL  an fc-convert service (e.g. http://fc-convert:8645):
#                         turns on Make solid for STL revisions (#44).
#
# The root filesystem can be read-only: nothing writes outside /data
# (PYTHONDONTWRITEBYTECODE keeps Python from writing .pyc files).

# node:24-alpine
FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS vendor
WORKDIR /src
COPY package.json package-lock.json ./
# Only the runtime libraries; no package needs an install script.
RUN npm ci --ignore-scripts --omit=dev --no-audit --no-fund

# python:3.14-alpine
FROM python:3.15-alpine@sha256:13776e2caf0d34b5e76aedb7cec8682d4912b694e2cfda15ec7391124c1d211b
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    FC_VIEWER_HOST=0.0.0.0 \
    FC_VIEWER_PORT=8642 \
    FC_VIEWER_DATA=/data
WORKDIR /app
COPY --from=vendor /src/node_modules ./node_modules
# package.json: the server reads its version from it
COPY server.py docker-entrypoint.sh package.json ./
COPY web ./web
COPY tools/seed.py ./tools/seed.py
COPY examples ./examples
# A fixed numeric uid/gid, so a Kubernetes runAsUser/fsGroup can match it.
RUN addgroup -S -g 10001 fcviewer \
    && adduser -S -D -H -u 10001 -G fcviewer fcviewer \
    && mkdir -p /data && chown 10001:10001 /data
USER 10001:10001
VOLUME ["/data"]
EXPOSE 8642
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD ["python3", "-c", "import os, urllib.request; urllib.request.urlopen('http://127.0.0.1:%s/healthz' % os.environ.get('FC_VIEWER_PORT', '8642'), timeout=4)"]
ENTRYPOINT ["/app/docker-entrypoint.sh"]
