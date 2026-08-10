/* =========================================================================
 * Boot da sala: o que acontece assim que tudo carregou.
 *
 * Fica por ÚLTIMO na lista de scripts porque só faz chamadas — tudo que ele
 * usa foi declarado nos arquivos anteriores. É o único arquivo da pasta que
 * executa em vez de declarar.
 *
 * Parte da sala (static/js/room/). Os arquivos compartilham escopo e são
 * carregados na ordem definida em rooms/partials/room/_scripts.html — a
 * ordem importa: cada um usa o que os anteriores declararam.
 * ====================================================================== */

updateControlUI(player.state);
updatePlayIcon(false);
renumberTracks();

// o "Studio" no menu da faixa existe pro host sempre, e pro convidado só
// com a colaboração ligada nas Configurações da sala
pintaAcessoAoStudio();

// renomear e exportar faixa seguem a mesma regra: host sempre, convidado
// só com a permissão da sala ligada
pintaPermissoesDaFaixa();

// deixa as waveforms da fila prontas em segundo plano, pra que clicar numa
// faixa já mostre a onda desenhada em vez de uma barra vazia
scheduleWarmUp(1500);

window.SarauNavigation.registerRoom({
  roomId: ROOM_ID,
  title: () => `[${lastSavedName} — sarau]`,
  beforeHome: () => fechaStudio(),
  isPlaying: () => !player.audioEl.paused && !player.audioEl.ended,
  destroy: () => player.destroy(),
});

player.connect();
