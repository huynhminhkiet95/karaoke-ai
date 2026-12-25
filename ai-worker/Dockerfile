FROM python:3.11-slim

ENV PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    WORKER_DATA_DIR=/data \
    TORCH_HOME=/models/torch \
    HF_HOME=/models/huggingface \
    AI_DEVICE=auto \
    CUDA_MIN_FREE_BYTES=2147483648

RUN sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources && \
    if grep -R -E '^URIs:[[:space:]]+http://' /etc/apt/sources.list.d; then \
        echo "APT repositories must use HTTPS." >&2; exit 1; \
    fi && \
    apt-get update && \
    apt-get install -y --no-install-recommends ffmpeg libgomp1 && \
    rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir torch==2.5.1 torchaudio==2.5.1 --index-url https://download.pytorch.org/whl/cu124
RUN apt-get update && \
    apt-get install -y --no-install-recommends libsndfile1 && \
    rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir -r requirements.txt
COPY requirements-vietnamese.txt .
RUN pip install --no-cache-dir -r requirements-vietnamese.txt
COPY app ./app
RUN mkdir -p /data /models && useradd --create-home --uid 10001 worker && \
    chown -R worker:worker /app /data /models

USER worker
EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
