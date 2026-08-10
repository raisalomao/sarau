# Organização do código

O projeto usa Django para páginas e API, Channels para sincronização e Web Audio
para reprodução. As pastas seguem a responsabilidade de cada parte. Os templates
carregam os arquivos diretamente; não há compilação do front-end.

## Mapa do projeto

```text
accounts/                     Perfil e autenticação
  photos.py                   Validação e normalização das fotos de perfil
sarau_project/                  Configuração, rotas, ASGI, Celery e mídia HTTP
rooms/
  models.py                   Salas, membros, reprodução e sessões de Studio
  serializers.py              Contratos da API
  consumers.py                Protocolo WebSocket e sincronização
  views/                      Entradas HTTP, separadas por recurso
    pages.py                  Lista de salas, página da sala e QR code
    rooms.py                  CRUD, entrada, saída e última escuta
    covers.py                 Ações da API de capas
    studio.py                 Ações da API de sessões, camadas e renderização
    tracks.py                 Substituição, nome e exportação de faixas
  services/                   Regras compartilhadas entre HTTP e WebSocket
    events.py                 Publicação de eventos da sala
    membership.py             Capacidade e entrada na sala
    queue.py                  Serialização de fila, membros, capas e sala
    covers.py                 Validação e preparação de imagens
    studio.py                 Validação da receita e gestão das sessões
    exports.py                Criação de downloads
  templates/rooms/partials/
    home/                     Componentes exclusivos da lista de salas
    room/                     Layout, player, contexto e scripts da sala
    menus/                    Menus de ações e popovers
    modals/                   Perfil, capa, configurações, Studio e confirmações
  tests/                      Testes do servidor e regressões por assunto
  management/commands/        Operações administrativas
  migrations/                Histórico do banco
tracks/                       Upload, armazenamento, metadados e tarefas de áudio
templates/
  base.html                   Estrutura comum das páginas
  assets/                     Listas ordenadas de folhas de estilo
static/
  js/
    shared/                   Interface comum, navegação e tema
    pages/                    Lista de salas e login
    modals/                   Perfil e seletor de capa
    audio/                    Player, análise e síntese de efeitos
      worklets/               Processadores de pitch e tempo
    room/
      context.js              Estado e referências da sala
      identity.js             Nome e atualizações recebidas da sala
      notifications.js        Presença e notificações
      player/                 Reprodução, volume, waveform, seek e mobile
      sound/                  Equalizador e ajustes de som
      tracks/                 Biblioteca, upload, arraste, ordem e exportação
      menus/                  Ações da sala, faixas e compartilhamento
      modals/                 Configurações, renomeação e fila
      studio/                 Motor, sessão, timeline, mixer, EQ, metrônomo e stems
      boot.js                 Inicialização após carregar os demais módulos
  css/
    base/                     Variáveis, fundamentos e tema
    shared/                   Animações, notificações, tooltips e toque
    home/                     Cards e salas fixadas
    pages/                    Login
    room/                     Layout, biblioteca, menus, upload e responsividade
    player/                   Player flutuante, fila, volume e mobile
    sound/                    Controles e efeitos
    modals/                   Aparência dos modais
    studio/                   Layout, camadas, efeitos e responsividade
tests/
  unit/                       Testes rápidos do JavaScript, sem navegador
  browser/                    Fluxos completos no Chrome via Playwright
  fixtures/                   Servidor com banco e áudio temporários
scripts/                      Cenários manuais de diagnóstico
artifacts/test-results/        Logs e capturas gerados; ignorados pelo Git
```

Os arquivos convencionais do Django (`models.py`, `admin.py`, `apps.py`, `urls.py`,
migrations e tarefas Celery) mantêm seus pontos de entrada. A API de salas usa
uma classe `RoomViewSet` composta pelas ações de capas, Studio e faixas. Cada
método tem uma única implementação. `views/__init__.py` expõe as entradas das rotas.

## Onde alterar cada recurso

| Recurso | Interface | Servidor |
| --- | --- | --- |
| Lista, busca e últimas salas ouvidas | `static/js/pages/home.js`, partials `home/` | `rooms/views/pages.py`, `rooms/views/rooms.py` |
| Perfil, foto e claro/escuro | `static/js/modals/profile.js`, `static/js/shared/avatar.js`, `static/js/shared/theme.js` | `accounts/views.py`, `accounts/photos.py`, `accounts/models.py` |
| Configurações e permissões | `static/js/room/modals/settings.js`, partial `_room_settings.html` | `rooms/serializers.py`, `rooms/models.py` |
| Capas | `static/js/modals/cover.js`, partial `_cover.html` | `rooms/views/covers.py`, `rooms/services/covers.py` |
| Reprodução e player mobile | `static/js/audio/player.js`, `static/js/room/player/` | `rooms/consumers.py`, `PlaybackState` |
| Biblioteca e fila seguinte | `static/js/room/tracks/`, `static/js/room/modals/queue.js` | `rooms/consumers.py`, `rooms/services/queue.py` |
| Upload e substituição | `static/js/room/tracks/uploads.js` | `tracks/views.py`, `rooms/views/tracks.py` |
| Studio | `static/js/room/studio/`, partial `_studio.html`, `static/css/studio/` | `rooms/views/studio.py`, `rooms/services/studio.py` |
| Metadados, waveform e stems | `static/js/audio/analysis.js`, `static/js/room/studio/stems.js` | `tracks/views.py`, `tracks/tasks.py` |

## Carregamento e dependências

- `templates/base.html` carrega o tema no início, os estilos base, os estilos da
  página e, por último, as cores do tema. O login segue a mesma ordem de estilos.
- `templates/assets/_base_styles.html` e `_room_styles.html` definem a sequência
  dos blocos CSS. Essa sequência preserva a cascata, inclusive os ajustes mobile.
  Altere a folha responsável pelo componente; ao criar uma folha nova, inclua-a
  no manifest apropriado.
- `rooms/templates/rooms/partials/room/_scripts.html` é a lista ordenada dos
  módulos JavaScript da sala. São scripts clássicos que compartilham escopo:
  `context.js` vem primeiro e `boot.js`, por último. Alterar essa ordem ou usar
  `async`/`type="module"` exige revisar as dependências entre os arquivos.
- Os motores de áudio vêm antes dos controladores da sala. Os worklets recebem
  suas URLs em `room/_context.html`; não são scripts executados na página.
- `static_v` versiona cada arquivo para invalidar o cache após alterações. Os
  manifests não duplicam os estilos nem geram bundles adicionais.
- Cada partial declara os `{% load %}` que utiliza. Comentários Django com várias
  linhas usam `{% comment %}`, evitando texto inválido no contexto JavaScript.

## Contratos de funcionamento

- IDs dos elementos, nomes públicos dos scripts, URLs, campos da API e mensagens
  WebSocket fazem parte dos contratos entre os módulos.
- `RoomTrack` representa a biblioteca; `QueuedTrack` representa a fila seguinte.
  Enfileirar não reordena a biblioteca.
- A navegação sala → lista → sala mantém o mesmo player, AudioContext e WebSocket.
  Entrar em outra sala ou sair explicitamente encerra a sessão anterior.
- As salas fixadas vêm primeiro; cada grupo usa a última escuta do usuário.
  Abrir uma página sem reproduzir não registra uma escuta.
- As permissões são validadas no servidor, mesmo quando o botão fica oculto.
- O tema fica salvo no navegador. Volume e EQ são locais à sessão.
- A foto de perfil é opcional: sem foto, o avatar mantém as iniciais. O envio
  aceita JPG, PNG e WebP de até 5 MB, normaliza a orientação e salva uma imagem
  quadrada de 512 px sem os metadados originais. Troca e remoção limpam a foto
  anterior após a confirmação no banco. Os arquivos ficam em `media/profiles/`.
- Modelos, armazenamento, migrations e nomes das tarefas Celery mantêm seus
  contratos durante uma reorganização de interface.

## Testes

Execute a partir da raiz do projeto:

```powershell
python manage.py check
python manage.py test
node --test --test-isolation=none tests/unit/*.test.cjs
```

Para testar uma responsabilidade:

```powershell
python manage.py test rooms.tests.test_studio_api
python manage.py test rooms.tests.test_home_recent
```

Os testes de navegador precisam de Playwright para Node e Chrome instalado. Em
dois terminais, execute:

```powershell
# Terminal 1: banco, usuário e áudio sintético temporários.
python tests/fixtures/browser_server.py

# Terminal 2: usa o servidor do terminal 1.
node --test --test-isolation=none --test-concurrency=1 tests/browser/*.test.cjs
```

Eles cobrem reprodução contínua, fila, gravação com microfone simulado, modais,
permissões, salas recentes/fixadas, ícones, tema e telas mobile. O servidor de
fixtures não usa o banco nem a mídia do projeto. Capturas e logs ficam em
`artifacts/test-results/`.

`scripts/ws_full_scenario.py` é um cenário manual que cria dados no banco
configurado. Não faz parte da suíte isolada; use apenas com banco descartável.

## Regras de manutenção

1. Cada implementação deve ter um lugar único. Mova o arquivo e atualize seus
   consumidores, sem manter uma cópia antiga como alternativa.
2. Separe por responsabilidade, não pelo tamanho arbitrário de um arquivo.
3. Um modal tem HTML em `partials/modals/`, comportamento na pasta JavaScript
   correspondente e estilos em `css/modals/` ou `css/studio/`.
4. Regras usadas por HTTP e WebSocket pertencem a `rooms/services/`; validações de
   entrada HTTP e respostas ficam nas views e nos serializers.
5. Adicione regressões ao arquivo de testes do assunto. A suíte de estrutura
   verifica inclusão de módulos, ordem, referências e arquivos sem uso.
