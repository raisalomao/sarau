# Sincronização da sala

O servidor distribui o estado pelo WebSocket; cada navegador baixa e reproduz
o arquivo de áudio. Atraso de mensagens, carregamento da mídia e diferença de
posição entre players são medidas diferentes.

## Correções de setembro de 2026

- A posição inicial agora usa o relógio do snapshot antes do primeiro pong.
  Antes, misturava `performance.now()` com timestamp Unix e podia começar em zero.
- Cinco pings consecutivos na conexão escolhem a amostra de menor RTT. O relógio
  considera metade do RTT como estimativa de trânsito e continua sendo atualizado
  periodicamente. Assimetria de rede ainda pode afetar essa estimativa.
- A verificação de deriva passou de 4.000 para 500 ms; a tolerância passou de
  750 para 60 ms. A tolerância ao aplicar um estado passou de 400 para 60 ms.
- O monitor nunca altera `playbackRate`: a taxa permanece exatamente a escolhida
  pelo host. Microcorreções de velocidade foram removidas porque podem pausar o
  decoder do Safari/iOS ([WebKit 163433](https://bugs.webkit.org/show_bug.cgi?id=163433)).
  Pequenas diferenças são toleradas para preservar a continuidade; somente desvios
  de pelo menos 750 ms, persistentes em três medições, podem causar seek
  automático, com intervalo mínimo de 5 segundos e áudio já disponível no destino.
  Os números são parâmetros de correção, não uma garantia de latência fim a fim.
- Após buffering ou seek, o monitor aguarda 1 segundo de estabilização e verifica
  se há pelo menos 500 ms de áudio disponível à frente. `playing` não dispara seek.
  Calibrar o relógio também não reaplica o transporte. Isso evita o ciclo em que
  cada retomada causava uma nova interrupção, observado com seeks de 180 ms.
- Atualizações de som trazem a ação do servidor: mudar speed/pitch não busca de novo
  a posição do convidado. Comandos explícitos de seek continuam imediatos.
- Downloads completos, decodificação de waveforms e análise de tom/BPM em segundo
  plano ficam adiados enquanto a sala toca. Picos já disponíveis no servidor
  continuam aparecendo; pausar libera o aquecimento novamente. O Studio pode
  analisar buffers durante uma edição explícita, fora da reprodução da sala.
- Ao voltar para a aba, o player
  atualiza o relógio e reaplica o estado. O AudioContext pede latência interativa.
- Os sliders enviam no máximo aproximadamente 17 atualizações por segundo
  (intervalo de 60 ms, antes 120 ms). A validação de permissões continua no servidor.
- Conceder controle ou repetir play durante a reprodução preserva a posição antes
  de atualizar o timestamp, evitando saltos para trás.
- Varispeed é salvo no PlaybackState e enviado em atualizações e no snapshot.
  Volta ao padrão quando a sala esvazia. Requer a migração `0018` de rooms.
- Speed, pitch e varispeed ficam ocultos no modal do convidado. Sua reprodução
  continua seguindo os ajustes do host.
- Aceitar/recusar remoção envia uma resposta ao solicitante. O servidor valida
  um token assinado que identifica sala, faixa e pessoas envolvidas, com validade
  de 60 segundos, e verifica quem pode responder.
- A permissão de exclusão aparece no evento de configurações e no snapshot;
  o menu do convidado se atualiza mesmo quando já está aberto.

## Autoplay

O player tenta reproduzir e retomar o AudioContext automaticamente. O convidado
nunca precisa de um botão específico de sincronização. Se o navegador exigir
ativação do usuário, um clique, toque ou tecla na página retoma o áudio na posição
atual da sala. Não é possível garantir som automático em todo navegador sem gesto:
[políticas de autoplay](https://developer.mozilla.org/en-US/docs/Web/Media/Guides/Autoplay).

## Safari, entrada na sala e saída Bluetooth

- O arquivo atual começa a carregar em paralelo à conexão. O snapshot continua
  sendo a autoridade para a posição e o play/pause. O WebSocket só conecta após
  o boot dos módulos, para não chamar handlers com elementos ainda não inicializados.
- O desbloqueio chama `play()` dentro do próprio gesto, sem esperar uma Promise.
  Também considera o elemento pausado quando o AudioContext já está rodando, e
  retoma contextos no estado `interrupted`. Não interfere no Studio desconectado.
- Em iPhone/iPad, som normal e varispeed começam pela saída nativa do `<audio>`,
  sem `MediaElementAudioSourceNode`. Há relatos de atraso nessa ponte no
  [WebKit 221334](https://bugs.webkit.org/show_bug.cgi?id=221334); isso é uma
  hipótese técnica para o dispositivo relatado, não uma medição nele.
  EQ com ganho, volume fracionário ou pitch independente conectam o mesmo elemento
  ao grafo quando necessários. O vínculo é permanente nessa página: voltar os
  ajustes a zero não desfaz a associação. Enquanto a saída é nativa, o analisador
  não recebe o áudio da música; a curva do EQ permanece disponível, mas o espectro
  e a energia da auréola não acompanham o sinal. Não se cria uma segunda reprodução
  nem se decodifica outro arquivo apenas para a animação.
- No servidor de desenvolvimento ASGI/Daphne, a mídia agora usa um iterador
  assíncrono de blocos de 64 KiB, incluindo respostas `206 Range`. Antes o Django
  convertia o iterador síncrono em uma lista inteira antes de enviar o primeiro
  bloco, aumentando espera e memória com arquivos grandes. WSGI mantém seu fluxo
  síncrono. A mudança não altera serviços externos como nginx/S3.
- **Permitir ajuste de sincronização**, em **Configurações da sala → Permissões**,
  começa desabilitado, inclusive nas salas existentes (migração `0019`). Só o host
  pode alterar a permissão. Ao habilitar, o convidado vê **Sincronia do fone** na
  aba **Efeitos** das configurações de som, sem recarregar. Desabilitar esconde
  o controle e zera imediatamente qualquer compensação local, voltando ao alvo
  automático da sala. A permissão persiste; o valor pessoal começa em zero
  em cada sessão e só muda com uma escolha explícita. Positivo antecipa o
  conteúdo neste aparelho; negativo atrasa. O valor compensa uma diferença audível
  relativa ao host, sem mudar o relógio, a taxa ou o estado da sala. É aplicado
  uma vez ao soltar o slider e acompanha a velocidade do host. Uma mudança de
  velocidade reajusta a posição após 300 ms sem novas alterações. Não é salvo
  entre sessões, pois trocar de saída pode exigir outro valor.

Compensar a posição pode alinhar música já disponível, mas não elimina a latência
física do Bluetooth nem antecipa comandos que o host ainda não enviou. Não há
um desconto automático de 2 segundos: o navegador nem sempre expõe a latência
da saída e ela não é igual à latência de rede. Abrir um link/recarregar cria um
documento novo; no Safari isso ainda pode exigir o primeiro toque na página,
conforme a [política de mídia do WebKit](https://webkit.org/blog/6784/new-video-policies-for-ios/).

## Verificação

`tests/unit/player_sync.test.cjs` cobre relógio, snapshot, carregamento tardio,
deriva, varispeed, autoplay e isolamento do Studio. Os testes do consumer cobrem
permissões, respostas de remoção, snapshot e reset da sessão.

`tests/browser/room_sync.test.cjs` usa duas sessões de Chrome e o servidor isolado
de fixtures. Confere notificações, menus, reconexão por reload, reprodução
automática quando permitida e a frequência real do áudio sintético: 220 Hz viram
330 Hz em varispeed a 1,5x. Introduz 900 ms de desvio e mede a recuperação.
As amostras são salvas em `artifacts/test-results/room-sync.json`.

O mesmo teste simula 180 ms para retomar cada seek e observa cinco segundos de
reprodução. Deve haver somente a busca solicitada pelo host, sem novas pausas ou
buscas automáticas nas 100 observações seguintes. O resultado fica em
`artifacts/test-results/room-continuity.json`. Os testes unitários reproduziram
seis buscas consecutivas no handler anterior e agora exigem zero buscas na retomada.

`tests/browser/room_safari.test.cjs` observa o sinal de áudio (RMS) durante
20 segundos em 1x, 10 segundos em varispeed e 10 segundos com pitch. Injeta variação
no relógio e exige zero mudanças automáticas de playbackRate, zero seeks e nenhum
download extra de áudio para análise. O padrão usa Chromium. Para WebKit, execute
com `SARAU_AUDIO_BROWSER=webkit`; builds sem Web Audio pulam o teste explicitamente.
O build Windows disponível não expõe AudioContext, portanto não valida Safari/iOS.
Emulação do viewport/UA do iPhone também não valida seu decoder nativo.
Resultados do teste ficam em `artifacts/test-results/safari-audio.json`.

Na execução local inicial, as 12 amostras após a recuperação tiveram desvio
absoluto inferior a 9 ms, mas essa medição sozinha não detectava cortes durante
a retomada; por isso foi acrescentado o teste de continuidade. Ela mede a posição do elemento de áudio contra a linha
do tempo da sala, não o instante em que o som sai do alto-falante. Não mede internet,
Bluetooth, atraso do dispositivo de saída ou processamento de pitch.

No console da sala, `player.roundTripMs` mostra o RTT da melhor amostra recente;
`player.driftMs` mostra o desvio observado pelo monitor. Para comparar dispositivos,
meça ambos enquanto a mesma faixa toca. Investigue separadamente RTT alto, respostas
de mídia lentas e buffering. Mídia deve responder a HTTP Range; múltiplos processos
web precisam compartilhar Redis. Essas condições não foram medidas na hospedagem
do usuário e não se pode atribuir a elas o atraso sem medir.

`player.getSyncDiagnostics()` informa saída nativa/processada, RTT, erro de posição
em relação ao alvo local, compensação escolhida e espera da Promise de `play()`.
Também informa `baseLatency` e `outputLatency` do AudioContext quando disponíveis;
esses números não medem a saída nativa nem são uma calibração acústica do Bluetooth.

`sarau_project.test_media_serve.MediaAsyncStreamingTests` verifica que o primeiro
bloco sai sem consumir o restante, o probe de dois bytes usado pelo Safari e o
fechamento do arquivo mesmo sem iteração. `room_native_output.test.cjs` verifica
entrada com bloqueio de autoplay simulado, toque fora do player, script carregando
lentamente, compensação mantida após o cooldown e ativação do pitch sem trocar de
elemento. Usa Chromium com UA de iPhone; não comprova reprodução física no iOS.
