# Jam

Escuta compartilhada em salas, com ajuste de pitch e speed em tempo real.

## Arquitetura

- **Django + DRF** — API REST (salas, faixas, auth)
- **Django Channels + Redis** — WebSocket para sincronizar `play/pause/seek/speed/pitch` entre os membros da sala
- **Celery + Redis** — processa upload em background (metadata + waveform)
- **PostgreSQL** — banco relacional
- **Pitch/Speed no client** — cada browser decodifica o áudio original uma vez e aplica os ajustes em tempo real via Web Audio API (ver `static/js/player.js`). O servidor nunca reprocessa o arquivo — só sincroniza os valores de estado.

## Apps

- `accounts` — usuários (pode estender `AbstractUser` se precisar de campos extras)
- `rooms` — salas, membros, `PlaybackState` (a fonte da verdade da reprodução) e o `RoomConsumer` (WebSocket)
- `tracks` — upload de faixas e pipeline de metadata/waveform via Celery

## Setup local

```bash
cp .env.example .env
python -m venv venv && source venv/bin/activate
pip install -r requirements.txt

docker compose up -d      # sobe redis + postgres

python manage.py migrate
python manage.py createsuperuser

# terminal 1 — servidor ASGI (http + websocket)
python manage.py runserver

# terminal 2 — worker Celery (processa uploads)
celery -A jam_project worker -l info
```

## Endpoints principais

- `POST /api/rooms/` — cria sala (você vira host automaticamente)
- `POST /api/rooms/{id}/join/` — entra na sala
- `POST /api/tracks/` — upload de arquivo de áudio (dispara processamento assíncrono)
- `ws://.../ws/rooms/{room_id}/` — canal de sincronização em tempo real

### Protocolo do WebSocket

Cliente envia:
```json
{"action": "play"}
{"action": "pause"}
{"action": "seek", "position_ms": 45000}
{"action": "set_speed", "value": 1.25}
{"action": "set_pitch", "value": -2}
{"action": "ping", "client_send_time": 12345.6}
```

Servidor propaga pra todos da sala:
```json
{"type": "playback.update", "state": {
  "track_id": 3, "position_ms": 45000, "is_playing": true,
  "speed": 1.25, "pitch_semitones": -2, "server_timestamp": 1735939200.123
}}
```

## Próximos passos sugeridos

1. Rodar as migrations e testar o fluxo de criar sala + conectar 2 clients no WS
2. Integrar `soundtouchjs` (ou Rubberband via WASM) no `player.js` pra aplicar pitch/tempo de verdade
3. Adicionar fila de faixas por sala (`RoomQueue`) em vez de troca direta de `track`
4. Regra de permissão: só o host pode dar play/pause/seek, ou modelo "DJ rotativo"
5. Testes de carga na sincronização com latência simulada (múltiplos clients + jitter de rede)
