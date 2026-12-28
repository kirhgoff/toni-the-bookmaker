FROM python:3.12-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg ca-certificates gcc libc6-dev \
    && rm -rf /var/lib/apt/lists/*

RUN pip install --no-cache-dir uv==0.13.5

WORKDIR /app
COPY pyproject.toml uv.lock README.md ./
COPY src ./src
ENV UV_LINK_MODE=copy UV_NO_CACHE=1
ARG EXTRA=omni
RUN uv sync --locked --extra "$EXTRA" \
    && if [ "$EXTRA" = omni ] && [ "$(uname -m)" = x86_64 ]; then \
        .venv/bin/python -c "from tn.english.normalizer import Normalizer"; \
    fi \
    && rm -rf /root/.cache /tmp/*

ENV HF_HOME=/models \
    TONI_LANGUAGE=en \
    TONI_OMNI_DEVICE=cuda \
    TONI_OMNI_COMPILE=0

ENTRYPOINT ["uv", "run", "--no-sync", "python", "-m", "toni.cli"]
CMD ["--help"]
