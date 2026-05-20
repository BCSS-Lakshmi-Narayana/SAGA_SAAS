FROM python:3.10-slim

WORKDIR /app

# Install build deps (for torch/sentencepiece)
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential && \
    rm -rf /var/lib/apt/lists/*

COPY requirements.txt /app/
RUN pip install --no-cache-dir -r requirements.txt

COPY . /app

EXPOSE 8002

ENV MODULE_NAME="app.main"
ENV VARIABLE_NAME="app"
ENV PORT="8002"

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8002"]
