FROM python:3.12-slim

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    libgomp1 \
    libglib2.0-0 \
    libgl1 \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY app ./app
COPY scripts ./scripts
COPY THIRD_PARTY_LICENSES.md .

ENV ORDEXA_OCR_HOST=0.0.0.0
ENV ORDEXA_OCR_PORT=8091
ENV ORDEXA_OCR_MODEL_DIR=/app/models

EXPOSE 8091

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8091"]
