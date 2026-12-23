# One image for the API and the worker: they share all their code and differ only in the command.
FROM python:3.11-slim

# Set to 1 to include the YouTube importer. Read docs/YOUTUBE.md first.
ARG INSTALL_YOUTUBE=0

RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg libglib2.0-0 $( [ "$INSTALL_YOUTUBE" = 1 ] && echo nodejs ) \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements*.txt ./
RUN pip install --no-cache-dir -r requirements-worker.txt \
 && if [ "$INSTALL_YOUTUBE" = 1 ]; then pip install --no-cache-dir -r requirements-youtube.txt; fi

COPY alembic.ini ./
COPY alembic ./alembic
COPY assets ./assets
COPY app ./app

RUN useradd --uid 10001 --create-home app && mkdir /data && chown app:app /data
USER app

# Speech models are downloaded once and kept on the data volume.
ENV PYTHONUNBUFFERED=1 ENVIRONMENT=production DATA_DIR=/data HF_HOME=/data/models
VOLUME /data
EXPOSE 8000

# The API brings the database up to date before it starts. The worker runs: python -m app.worker
CMD ["sh", "-c", "alembic upgrade head && exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000} --proxy-headers"]
