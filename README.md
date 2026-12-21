# [sarau].

Salas para ouvir música junto, cada pessoa no próprio dispositivo, no mesmo
ponto da faixa. Além da reprodução sincronizada, cada sala tem biblioteca,
fila "a seguir", ajustes compartilhados de velocidade e tom e um Studio para
gravar camadas, cortar trechos e aplicar efeitos no navegador.

**Aplicação em produção:** <https://sarau.app.br>

Trabalho de Conclusão de Curso de Análise e Desenvolvimento de Sistemas (IFBA,
Campus Salvador): *Sincronização de Reprodução Musical entre Múltiplos Clientes
Web: Uma Arquitetura com Separação entre Plano de Controle e Plano de Dados*.

## Como funciona

A comunicação é dividida em três vias que não se misturam:

| Via | Protocolo | O que transporta |
|---|---|---|
| Controle | WebSocket (`/ws/rooms/<id>/`) | Comandos de reprodução, fila, presença, avisos e a calibração do relógio |
| Dados | HTTP com `Range` (`/media/...`) | Os arquivos de áudio, baixados em trechos pelo próprio navegador |
| Gerenciamento | API REST (`/api/...`) | Salas, faixas, capas, análises, Studio e stems |

O servidor guarda, por sala, um `PlaybackState`: a posição de referência e o
instante em que ela foi registrada. Cada navegador calcula sozinho onde a
música deve estar, usando um relógio calibrado com o servidor pelo algoritmo
de Cristian (cinco medições ao entrar e uma nova a cada 20 s). Um comando só
reposiciona o áudio se o desvio passar de 60 ms; fora dos comandos, um monitor
corrige sozinho desvios de 250 ms ou mais.

## Estrutura do projeto

```text
sarau/
├── accounts/                 Contas, login e foto de perfil
├── rooms/                    Salas: o núcleo do sistema
│   ├── consumers.py          WebSocket da sala (via de controle)
│   ├── models.py             Room, PlaybackState, RoomTrack, QueuedTrack, Studio...
│   ├── services/             Regras usadas pela API e pelo WebSocket
│   │                         (eventos, fila, capas, exportação, membros, Studio)
│   ├── views/                Páginas e API REST (salas, faixas, capas, Studio)
│   ├── templates/            Páginas, modais, menus e partes da sala
│   ├── management/commands/  checar_banco, recuperar_banco, reset_room_connections
│   └── tests/                Testes do servidor, incluindo o teste de carga
├── tracks/                   Envio de faixas, metadados, forma de onda e stems
│   ├── tasks.py              Tarefas do Celery (processamento e separação)
│   ├── stem_engine.py        Separação de instrumentos com o Demucs
│   └── management/commands/  backfill_genres, stems_worker
├── sarau_project/            Configurações do Django, ASGI, Celery e rotas
├── static/
│   ├── css/                  Estilos por componente (base, sala, player, Studio...)
│   ├── js/audio/             Player (sincronização) e efeitos com Web Audio
│   ├── js/room/              Módulos da sala: player, faixas, som, Studio, menus
│   ├── js/pages/             Páginas de login e lista de salas
│   └── js/shared/            Navegação, tema e utilitários
├── templates/                Layout base e trechos comuns (favicon, metatags)
├── tests/
│   ├── unit/                 Testes do JavaScript (executor do Node.js)
│   ├── browser/              Testes de navegador (Playwright com Chrome)
│   ├── rede/                 Sincronização sob redes simuladas (Toxiproxy)
│   └── fixtures/             Servidor isolado com banco e áudio temporários
├── scripts/                  Cenário completo do WebSocket para diagnóstico
├── docker-compose.yml        Redis e PostgreSQL para o desenvolvimento
├── requirements.txt          Dependências Python
└── package.json              Dependência dos testes de navegador (Playwright)
```

## Rodar em desenvolvimento

Requisitos: Python 3.12 ou mais novo. Para os testes de JavaScript e de
navegador, também Node.js e o Google Chrome.

```powershell
python -m venv .venv
.venv\Scripts\Activate.ps1
pip install -r requirements.txt
python manage.py migrate
python manage.py createsuperuser
python manage.py runserver
```

Abra <http://127.0.0.1:8000>. No Linux ou macOS, ative o ambiente com
`source .venv/bin/activate`.

O `requirements.txt` inclui o Demucs, que instala o PyTorch e ocupa alguns
gigabytes. Se você não for usar a separação de stems, comente a linha
`demucs` antes de instalar.

Sem nenhuma configuração extra, o desenvolvimento usa SQLite e o canal do
WebSocket em memória, o que basta para usar e testar o sistema.

### Opcional: PostgreSQL, Redis e tarefas em segundo plano

Para rodar como em produção, com PostgreSQL, Redis e o Celery:

```powershell
docker compose up -d
```

Depois, crie um arquivo `.env` na raiz:

```env
DATABASE_URL=postgres://sarau:sarau@localhost:5432/sarau
REDIS_URL=redis://localhost:6379/0
```

Rode as migrações de novo (`python manage.py migrate`) e, em outro terminal,
o worker do Celery, que calcula a forma de onda das faixas enviadas:

```powershell
celery -A sarau_project worker -l info
```

Para a separação de stems com o modelo já carregado na memória:

```powershell
python manage.py stems_worker
```

Sem o worker, o envio de faixas continua funcionando: o próprio navegador
calcula a forma de onda, o BPM e a tonalidade.

### Variáveis de ambiente úteis

| Variável | Padrão | Para que serve |
|---|---|---|
| `DJANGO_DEBUG` | `1` | Modo de desenvolvimento |
| `DATABASE_URL` | SQLite local | Banco PostgreSQL |
| `REDIS_URL` | canal em memória | Redis para o WebSocket, o cache e o Celery |
| `SARAU_MAX_UPLOAD_MB` | `200` | Tamanho máximo de um arquivo de áudio |
| `DJANGO_TIME_ZONE` | `America/Sao_Paulo` | Fuso horário |

Elas podem ficar no `.env` ou no ambiente do terminal.

## Testes

```powershell
python manage.py check
python manage.py test
node --test --test-isolation=none tests/unit/*.test.cjs
```

### Testes de navegador

Instale o Playwright uma vez (no PowerShell, use `npm.cmd` se o `npm` for
bloqueado pela política de execução):

```powershell
npm install
```

Em um terminal, suba o servidor de testes, que usa banco e áudio temporários
e não mexe nos seus dados:

```powershell
python tests\fixtures\browser_server.py
```

Em outro:

```powershell
node --test --test-concurrency=1 "tests/browser/*.test.cjs"
```

### Teste de carga

Mede quanto tempo um comando leva para chegar a todos em salas de 10 a 200
convidados. Fica fora da suíte normal porque leva alguns minutos:

```powershell
$env:CARGA=1; python manage.py test rooms.tests.test_carga -v 2
```

O resultado fica em `test-results/carga_sala.json`.

### Sincronização sob redes simuladas

Mede a sincronização com o convidado em redes como 4G, 3G e satélite. Precisa
do servidor de testes e do [Toxiproxy](https://github.com/Shopify/toxiproxy)
rodando, cada um em um terminal:

```powershell
python tests\fixtures\browser_server.py
toxiproxy-server
node --test tests\rede\sincronizacao_rede.test.cjs
```

Para repetir cada perfil, use `$env:RODADAS=3`; para rodar só alguns,
`$env:PERFIS="3g,assimetrico"`. O resultado fica em
`artifacts/test-results/rede.json`.

## Manutenção do banco local

`python manage.py checar_banco` verifica a integridade do SQLite. Antes de uma
recuperação, guarde uma cópia do banco. O comando
`python manage.py recuperar_banco --origem caminho/do/banco.sqlite3` recupera
os registros legíveis; `--anexar-em ID_DA_SALA` refaz os vínculos de faixas
quando necessário. Veja `--help` de cada comando para os detalhes.

Áudios e capas ficam em `media/`. Evite manter o projeto com um SQLite ativo
em uma pasta sincronizada (como o OneDrive), porque a cópia parcial dos
arquivos do banco pode corrompê-lo.

## Tecnologias

Python, Django, Django REST Framework, Django Channels e Daphne no servidor;
Redis, Celery e PostgreSQL; Mutagen, librosa e Demucs para o áudio no
servidor; HTML, CSS e JavaScript com Web Audio API e AudioWorklet no
navegador; Playwright e Toxiproxy nos testes.
## Histórico do Git

O histórico até 16/10/2026 foi reorganizado em 21/12/2026: o código já
existia, mas estava num único commit. Cada commit desse trecho leva a data em
que a funcionalidade foi desenvolvida; o conteúdo é o do estado de 16/10, e a
mensagem de cada um registra a reorganização. A partir de novembro, os commits
seguem as datas reais de modificação dos arquivos.

## Licença

Distribuído sob a licença MIT. Veja o arquivo `LICENSE`.
