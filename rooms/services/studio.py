"""
Studio: a "receita" que o navegador aplica por cima de uma faixa.

O servidor NÃO processa áudio aqui (mesma escolha do resto do Sarau): ele
guarda o que foi decidido — os trechos cortados, ganho, mudo, delay,
reverb, mais as camadas gravadas — e o navegador remonta o grafo de Web
Audio a partir disso.

Como é JSON vindo do cliente, nada é gravado sem passar por aqui: chave
que não está no esquema é descartada e todo número é limitado. Sem isso,
um payload torto viraria um JSON gigante no banco (ou um `delayTime` de
mil segundos no ouvido de quem abrir a faixa depois).

O esquema é o contrato com `static/js/room/studio/engine.js` — mudou de um lado,
muda do outro.
"""

SPEED_MIN, SPEED_MAX = 0.5, 2.0
PITCH_MIN, PITCH_MAX = -12.0, 12.0
GAIN_MAX = 2.0

# Duração máxima que um corte ou uma camada pode declarar (8 horas). Não é
# sobre gosto musical: é o teto que impede um número absurdo de virar uma
# linha do tempo impossível de desenhar.
MAX_MS = 8 * 60 * 60 * 1000

# Quantos trechos cortados uma camada pode ter. Um teto existe porque a
# lista vem do navegador e é desenhada e agendada trecho a trecho — não
# porque 32 cortes numa faixa seja pouco.
MAX_CUTS = 32

# Uma camada nasce SEM efeito nenhum: bypass ligado e mistura em zero. É o
# que "abrir uma faixa" tem de significar — o áudio que já existia, e nada
# além. Quem traz o efeito pra dentro é o slider de mistura.
#
# `time_ms`, `feedback`, `size` e `damping` NÃO nascem no mínimo, e isso é
# de propósito: eles são o caráter do efeito, não o quanto dele se ouve.
# Com um delay de 10 ms, subir a mistura daria um filtro de pente — aquele
# som metálico — em vez de uma repetição. Zerar o que se ouve é a mistura;
# o resto começa num valor que soa como delay e como sala.
FX_DEFAULTS = {
    'delay': {
        'enabled': False,
        'time_ms': 320.0,      # 10 a 1500
        'feedback': 25.0,      # 0 a 90 (%)
        'mix': 0.0,
    },
    'reverb': {
        'enabled': False,
        'size': 45.0,          # 0 a 100 — tamanho da sala (cauda)
        'damping': 50.0,       # 0 a 100 — quanto o agudo morre antes
        'mix': 0.0,
    },
}

# Equalizador de três bandas por camada. É o MESMO equalizador de
# "Personalizar" — mesmas bandas, mesmos filtros, mesmo painel —, com uma
# diferença que muda tudo: aquele é o par de fones de quem mexe e não é
# persistido; este é da CAMADA e entra dentro do arquivo quando alguém
# salva. Por isso ele aparece aqui e o outro não.
#
# De cada banda se guarda o ganho (em dB) e a frequência (em Hz), porque a
# bolinha passeia pelos dois eixos. Os limites de frequência são por banda:
# soltas, as três podiam se empilhar no mesmo ponto e virar um filtro só
# com três nomes.
EQ_DB_LIMITE = 15.0

EQ_BANDAS = {
    'low': {'hz': 320.0, 'min': 40.0, 'max': 900.0},
    'mid': {'hz': 1000.0, 'min': 200.0, 'max': 6000.0},
    'high': {'hz': 3200.0, 'min': 1500.0, 'max': 16000.0},
}


def _number(valor, minimo, maximo, padrao):
    """Número dentro dos limites. `True` não conta como 1: bool é outra
    coisa, e aceitar viraria `threshold_db = 1` sem ninguém pedir."""
    if isinstance(valor, bool) or not isinstance(valor, (int, float)):
        return padrao
    if valor != valor or valor in (float('inf'), float('-inf')):   # NaN/inf
        return padrao
    return float(min(maximo, max(minimo, valor)))


def _flag(valor, padrao):
    return bool(valor) if isinstance(valor, bool) else padrao


def _ms(valor, padrao=0):
    return int(_number(valor, 0, MAX_MS, padrao))


def sanitize_fx(bruto):
    """Os efeitos, sempre completos: o navegador recebe o mesmo formato
    tenha ele mandado tudo, parte ou nada.

    O volume da camada NÃO está aqui — ele é `gain`, do próprio clip. Não é
    um efeito que se liga e desliga: toda camada tem um volume, sempre.
    """
    bruto = bruto if isinstance(bruto, dict) else {}
    saida = {}

    d = bruto.get('delay') if isinstance(bruto.get('delay'), dict) else {}
    padrao = FX_DEFAULTS['delay']
    saida['delay'] = {
        'enabled': _flag(d.get('enabled'), padrao['enabled']),
        'time_ms': _number(d.get('time_ms'), 10, 1500, padrao['time_ms']),
        'feedback': _number(d.get('feedback'), 0, 90, padrao['feedback']),
        'mix': _number(d.get('mix'), 0, 100, padrao['mix']),
    }

    r = bruto.get('reverb') if isinstance(bruto.get('reverb'), dict) else {}
    padrao = FX_DEFAULTS['reverb']
    saida['reverb'] = {
        'enabled': _flag(r.get('enabled'), padrao['enabled']),
        'size': _number(r.get('size'), 0, 100, padrao['size']),
        'damping': _number(r.get('damping'), 0, 100, padrao['damping']),
        'mix': _number(r.get('mix'), 0, 100, padrao['mix']),
    }
    return saida


def sanitize_cuts(bruto):
    """Os trechos APAGADOS de uma camada, em ordem e sem sobreposição.

    O corte é feito com o mouse em cima da onda e a tecla Delete, então
    chega aqui como uma lista de pedaços quaisquer — repetidos, invertidos,
    encavalados. Ordenar e fundir o que se toca é o que mantém uma verdade
    simples do outro lado: o que sobra são os intervalos ENTRE os cortes, e
    é isso que o navegador agenda.

    O tempo não anda pra trás quando se apaga um pedaço do meio: o trecho
    cortado vira silêncio e o resto fica onde estava. Encurtar a faixa
    empurraria tudo que veio depois — e as outras camadas, gravadas contra
    aquele instante, sairiam do lugar.
    """
    if not isinstance(bruto, list):
        return []

    intervalos = []
    for item in bruto[:MAX_CUTS * 4]:
        if isinstance(item, dict):
            de, ate = item.get('start_ms'), item.get('end_ms')
        elif isinstance(item, (list, tuple)) and len(item) == 2:
            de, ate = item
        else:
            continue
        de, ate = _ms(de, 0), _ms(ate, 0)
        if ate - de < 10:       # menos de 10 ms não é um corte, é um clique
            continue
        intervalos.append((de, ate))

    intervalos.sort()
    fundidos = []
    for de, ate in intervalos:
        if fundidos and de <= fundidos[-1][1]:
            fundidos[-1][1] = max(fundidos[-1][1], ate)
        else:
            fundidos.append([de, ate])

    return [{'start_ms': de, 'end_ms': ate} for de, ate in fundidos[:MAX_CUTS]]


def sanitize_eq(bruto):
    """O ganho das três bandas, em dB. Diferente do equalizador da sala, que
    é do par de fones de quem mexe, este é da CAMADA — vai junto com ela."""
    bruto = bruto if isinstance(bruto, dict) else {}
    return {
        banda: _number(bruto.get(banda), -EQ_DB_LIMITE, EQ_DB_LIMITE, 0.0)
        for banda in EQ_BANDAS
    }


def sanitize_eq_hz(bruto):
    """A frequência das três bandas, em Hz.

    Cada uma com o seu limite: o painel deixa a bolinha passear pelo eixo,
    mas dentro da faixa da banda. Sem valor (uma camada salva antes do
    arraste horizontal existir), vale a frequência de fábrica — é o que
    mantém essa camada soando igual ao que soava.
    """
    bruto = bruto if isinstance(bruto, dict) else {}
    return {
        banda: _number(bruto.get(banda), limites['min'], limites['max'], limites['hz'])
        for banda, limites in EQ_BANDAS.items()
    }


def sanitize_clip(bruto):
    """Os ajustes de UMA faixa dentro do Studio: a base ou uma camada."""
    bruto = bruto if isinstance(bruto, dict) else {}
    cortes = sanitize_cuts(bruto.get('cuts'))
    # Só trechos já apagados podem ser retirados da linha do tempo.
    unidos = sanitize_cuts([
        {'start_ms': max(j['start_ms'], c['start_ms']),
         'end_ms': min(j['end_ms'], c['end_ms'])}
        for j in sanitize_cuts(bruto.get('joined_cuts')) for c in cortes
        if min(j['end_ms'], c['end_ms']) > max(j['start_ms'], c['start_ms'])
    ])

    return {
        'gain': _number(bruto.get('gain'), 0, GAIN_MAX, 1.0),
        'muted': _flag(bruto.get('muted'), False),
        'cuts': cortes,
        'joined_cuts': unidos,
        'eq': sanitize_eq(bruto.get('eq')),
        'eq_hz': sanitize_eq_hz(bruto.get('eq_hz')),
        # o bypass é da camada como o resto: salvar com ele ligado grava o
        # arquivo sem o equalizador, que é o que se estava ouvindo
        'eq_bypass': _flag(bruto.get('eq_bypass'), False),
        'fx': sanitize_fx(bruto.get('fx')),
    }


def sanitize_session(bruto):
    """A sessão inteira: reprodução (o que o "Salvar" leva junto) + a base.

    Speed, pitch e varispeed ficam aqui porque é exatamente o que o botão
    "Salvar" promete guardar — "as mudanças que o usuário fez na track,
    inclusive se mexeu no Speed/Pitch com varispeed ou não".
    """
    bruto = bruto if isinstance(bruto, dict) else {}
    return {
        'speed': _number(bruto.get('speed'), SPEED_MIN, SPEED_MAX, 1.0),
        'pitch_semitones': _number(bruto.get('pitch_semitones'), PITCH_MIN, PITCH_MAX, 0.0),
        # ligado por padrão, igual ao "Personalizar" (PlaybackState)
        'varispeed': _flag(bruto.get('varispeed'), True),
        'base': sanitize_clip(bruto.get('base')),
    }


def default_session_settings():
    return sanitize_session({})


def discard_sessions(room_id, track_ids):
    """Joga fora o Studio das faixas que saíram da sala.

    A receita só faz sentido enquanto a faixa está na sala; a linha cairia
    sozinha se a FAIXA fosse apagada, mas remover da fila não apaga o
    arquivo original — e sem isto as gravações ficavam no disco pra sempre,
    presas a uma sessão que ninguém mais consegue abrir.
    """
    from rooms.models import StudioLayer, StudioSession

    if not track_ids:
        return
    sessoes = StudioSession.objects.filter(room_id=room_id, track_id__in=list(track_ids))
    for camada in StudioLayer.objects.filter(session__in=sessoes):
        if camada.audio:
            camada.audio.delete(save=False)
    sessoes.delete()


def serialize_layer(layer):
    return {
        'id': layer.id,
        'name': layer.name or 'Camada',
        'audio_url': layer.audio_url,
        'offset_ms': layer.offset_ms,
        'duration_ms': layer.duration_ms,
        'settings': sanitize_clip(layer.settings),
        'created_by_id': layer.created_by_id,
        'created_at': layer.created_at.isoformat() if layer.created_at else None,
    }


def serialize_session(room, track_id, session, can_edit):
    """O que o Studio precisa pra abrir uma faixa.

    `can_edit` vem junto de propósito: quem não pode editar ainda assim
    ouve o que já foi feito, e a interface precisa saber disso sem ter de
    recalcular a regra por conta própria.
    """
    return {
        'track_id': track_id,
        'can_edit': bool(can_edit),
        'collab_enabled': bool(room.studio_collab_enabled),
        'settings': sanitize_session(session.settings if session else None),
        'layers': [serialize_layer(camada) for camada in session.layers.all()] if session else [],
        'updated_at': (session.updated_at.isoformat()
                       if session and session.updated_at else None),
        'updated_by_id': session.updated_by_id if session else None,
    }
