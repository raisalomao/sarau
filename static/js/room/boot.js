updateControlUI(player.state);
updatePlayIcon(false);
renumberTracks();

pintaAcessoAoStudio();

pintaPermissoesDaFaixa();

scheduleWarmUp(1500);

window.SarauNavigation.registerRoom({
  roomId: ROOM_ID,
  title: () => `[${lastSavedName} — sarau]`,
  beforeHome: () => fechaStudio(),
  isPlaying: () => !player.audioEl.paused && !player.audioEl.ended,
  nome: () => lastSavedName,
  agora: () => {
    const faixa = QUEUE.find((q) => q.track_id === CURRENT_TRACK_ID);
    if (!faixa) return null;
    return {
      titulo: faixa.title,
      sub: lastSavedName,
      capa: ROOM_COVER_URL,
      tom: ROOM_COVER_HUE,
    };
  },
  confirmar: askConfirm,
  destroy: () => player.destroy(),
});

player.connect();
