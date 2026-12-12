FROM python:3.12-slim

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    libgomp1 \
    libglib2.0-0 \
    curl \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --create-home --shell /bin/bash appuser

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY app ./app
COPY scripts ./scripts
COPY THIRD_PARTY_LICENSES.md .

RUN mkdir -p /app/models && chown -R appuser:appuser /app
USER appuser

ENV ORDEXA_AI_HOST=0.0.0.0
ENV ORDEXA_AI_PORT=8092
ENV ORDEXA_AI_MODEL_DIR=/app/models

EXPOSE 8092

HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
    CMD curl -f http://127.0.0.1:8092/health || exit 1

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8092"]
