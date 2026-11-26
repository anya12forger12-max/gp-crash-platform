# syntax=docker/dockerfile:1
# Flask APK download page. The signed APK is mounted at /app/release.apk at
# runtime; the server degrades to a warning when it is absent so health checks
# still pass while the distribution artifact is being provisioned.
FROM python:3.12-alpine
WORKDIR /app

COPY apps/landing/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY apps/landing/server.py apps/landing/release.py ./
COPY apps/landing/templates ./templates
COPY apps/landing/static ./static

ENV PYTHONUNBUFFERED=1
EXPOSE 8090
HEALTHCHECK CMD wget -qO- http://127.0.0.1:8090/healthz || exit 1
CMD ["python", "server.py", "serve", "--host", "0.0.0.0", "--port", "8090", "--apk", "/app/release.apk"]
