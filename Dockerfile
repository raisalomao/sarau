# Imagem de produção do Sarau.
#
# Dois alvos:
#   web    -> Daphne (HTTP + WebSocket) e o worker Celery leve
#             (metadados e waveform). NÃO leva Demucs/PyTorch.
#   stems  -> o mesmo código + PyTorch (CPU) e Demucs, só para o
#             `manage.py stems_worker`. É a imagem pesada (alguns GB).
#
# Ver docs/deploy.md.

FROM python:3.12-slim AS web

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

# FFmpeg: o librosa cai nele para formatos que o libsndfile não abre
# (m4a/aac/wma) e o Demucs depende dele para decodificar qualquer coisa.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# O requirements.txt inclui o Demucs (que puxa o PyTorch inteiro). O
# processo web nunca importa Torch, então ele fica fora deste alvo.
COPY requirements.txt .
RUN grep -viE '^demucs' requirements.txt > /tmp/requirements.web.txt \
    && pip install -r /tmp/requirements.web.txt

COPY . .

EXPOSE 8000
CMD ["daphne", "-b", "0.0.0.0", "-p", "8000", "--proxy-headers", "sarau_project.asgi:application"]


FROM web AS stems

# PyTorch só-CPU, do índice oficial: o pacote padrão do PyPI no Linux traz
# as bibliotecas CUDA (vários GB) que uma VPS sem GPU nunca usa.
# Versões fixadas: o Demucs 4.0.1 grava os WAVs com `torchaudio.save`, e as
# versões mais novas do torchaudio mudaram esse caminho.
RUN pip install --index-url https://download.pytorch.org/whl/cpu \
        torch==2.5.1 torchaudio==2.5.1 \
    && pip install "demucs>=4.0"

CMD ["python", "manage.py", "stems_worker"]
