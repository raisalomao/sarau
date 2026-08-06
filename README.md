# Sarau

Escuta compartilhada em salas, com reprodução sincronizada, biblioteca, fila,
ajustes de som e Studio de gravação e edição no navegador.

## Organização

O [guia de arquitetura](docs/architecture.md) mostra a árvore de pastas, onde
alterar cada recurso, a ordem de carregamento e os contratos de manutenção.

- `accounts/`: perfil e autenticação.
- `rooms/`: salas, API por recurso, serviços, WebSocket, templates e testes.
- `tracks/`: upload, armazenamento, metadados e processamento de áudio.
- `static/js/`: código compartilhado, páginas, modais, áudio e módulos da sala.
- `static/css/`: estilos por componente e responsabilidade.
- `tests/`: testes JavaScript, testes de navegador e fixtures isoladas.

## Executar localmente

```powershell
python -m venv .venv
.venv\Scripts\Activate.ps1
pip install -r requirements.txt
python manage.py migrate
python manage.py createsuperuser
python manage.py runserver
```

No Linux/macOS, ative o ambiente com `source .venv/bin/activate`.

Sem variáveis externas, o desenvolvimento usa SQLite e Channels em memória.
As configurações ficam em `sarau_project/settings.py` e aceitam .env ou variáveis
de ambiente. Para PostgreSQL e Redis, configure DATABASE_URL e REDIS_URL;
`docker compose up -d` inicia os serviços de docker-compose.yml.

Com Redis configurado, execute o worker para as tarefas assíncronas:

```powershell
celery -A sarau_project worker -l info
```

Para separar stems com o modelo já carregado, use `python manage.py stems_worker`.
Configuração de GPU, fila dedicada e medição: [separação de stems](docs/stems.md).

## Testes

```powershell
python manage.py check
python manage.py test
node --test --test-isolation=none tests/unit/*.test.cjs
```

Os [testes de navegador](docs/architecture.md#testes) usam banco e mídia
temporários e verificam também reprodução contínua, Studio e responsividade.

## Serviços e reprodução

Django e DRF atendem páginas e API; Channels sincroniza a sala por WebSocket.
Celery processa arquivos em segundo plano. O navegador reproduz e aplica
pitch, velocidade e equalização via Web Audio e AudioWorklet.

Principais entradas:

- POST /api/rooms/: criar sala.
- POST /api/rooms/{id}/join/: entrar na sala.
- POST /api/rooms/{id}/listened/: registrar escuta do usuário.
- POST /api/tracks/: enviar áudio.
- /ws/rooms/{room_id}/: sincronização em tempo real.

PlaybackState mantém o estado de reprodução. Ao conectar, o cliente recebe
estado, fila e membros e calcula a posição atual usando o horário do servidor.
Convidados tentam iniciar o áudio automaticamente e não veem o botão de
sincronização. Se a política de autoplay bloquear o som, o primeiro clique,
toque ou uso do teclado na página libera o áudio na posição atual da sala.
Varispeed também faz parte do estado compartilhado; EQ e volume continuam locais.
Detalhes de sincronização e diagnóstico estão em [docs/synchronization.md](docs/synchronization.md).

A biblioteca (RoomTrack) e a fila seguinte (QueuedTrack) são independentes.
A fila seguinte tem prioridade sobre a ordem automática, inclusive no aleatório.
A navegação entre sala e lista preserva a sessão de áudio.

Waveform, tonalidade e BPM também podem ser calculados no navegador e enviados
para a API. Os gêneros vêm das tags dos arquivos e de nomes que indiquem um
estilo; não há classificação automática pelo som. Para preencher registros
existentes, use `python manage.py backfill_genres`.

## Produção

Configure DJANGO_DEBUG=0, DJANGO_SECRET_KEY, DJANGO_ALLOWED_HOSTS,
DATABASE_URL e REDIS_URL. Conforme a origem do front-end, configure também
DJANGO_CSRF_TRUSTED_ORIGINS e CORS_ALLOWED_ORIGINS.

Com vários processos web, defina SARAU_SKIP_CONNECTION_RESET=1 e execute
`python manage.py reset_room_connections` no início do deploy.

```powershell
python manage.py migrate
python manage.py collectstatic
daphne -b 0.0.0.0 -p 8000 sarau_project.asgi:application
```

Em produção, sirva /media/ por um serviço com suporte a HTTP Range, necessário
para buscar posições do áudio. O Django fornece mídia apenas em desenvolvimento.

## Diagnóstico do banco

`python manage.py checar_banco` verifica a integridade do SQLite. Antes de uma
recuperação, preserve uma cópia do banco. O comando
`python manage.py recuperar_banco --origem caminho/do/banco.sqlite3` recupera
registros legíveis; `--anexar-em ID_DA_SALA` recupera vínculos de faixas quando
necessário. Consulte --help dos comandos para os detalhes.

Áudios e capas ficam em media/. Evite manter um SQLite ativo em uma pasta
sincronizada, pois a cópia parcial de arquivos de banco pode causar corrupção.
