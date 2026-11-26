"""Studio: valida e limita a "receita" (cortes, ganho, efeitos, camadas) que o navegador aplica sobre a faixa.
O esquema é o contrato com `static/js/room/studio/engine.js`."""

SPEED_MIN, SPEED_MAX = 0.5, 2.0
PITCH_MIN, PITCH_MAX = -12.0, 12.0
GAIN_MAX = 2.0

# Duração máxima de um corte ou camada (8 horas).
MAX_MS = 8 * 60 * 60 * 1000

# Teto de trechos cortados por camada.
MAX_CUTS = 32

# Camada nasce sem efeito (bypass e mixagem em zero); tempo, feedback, tamanho e damping
# já começam em valores que soam como delay e reverb.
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
        'pre_delay_ms': 20.0,  # 0 a 200 — espera antes da cauda começar
        'width': 80.0,         # 0 a 100 — abertura estéreo da cauda (0 = mono)
        'mix': 0.0,
    },
}

# EQ de três bandas por camada, persistido no arquivo salvo (ganho em dB e frequência em Hz).
# Cada banda tem seu limite de frequência para não se sobreporem.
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
    """Efeitos sempre completos; o volume da camada é o `gain` do clip, não um efeito."""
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
        'pre_delay_ms': _number(r.get('pre_delay_ms'), 0, 200, padrao['pre_delay_ms']),
        'width': _number(r.get('width'), 0, 100, padrao['width']),
        'mix': _number(r.get('mix'), 0, 100, padrao['mix']),
    }
    return saida


def sanitize_cuts(bruto):
    """Trechos apagados, ordenados e fundidos; o corte vira silêncio sem deslocar o resto da faixa."""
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
    """Frequência das três bandas em Hz, limitada por banda; sem valor, usa a de fábrica."""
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
    """Sessão inteira: reprodução (speed, pitch, varispeed) e base, como o "Salvar" promete."""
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
    """Remove o Studio das faixas que saíram da sala, para não deixar gravações órfãs no disco."""
    from rooms.models import StudioLayer, StudioSession

    if not track_ids:
        return
    from rooms.models import StudioMessage, StudioTask

    sessoes = StudioSession.objects.filter(room_id=room_id, track_id__in=list(track_ids))
    for camada in StudioLayer.objects.filter(session__in=sessoes):
        if camada.audio:
            camada.audio.delete(save=False)
    sessoes.delete()
    StudioTask.objects.filter(room_id=room_id, track_id__in=list(track_ids)).delete()
    StudioMessage.objects.filter(room_id=room_id, track_id__in=list(track_ids)).delete()


def _pessoa(user):
    from accounts.photos import photo_url
    from rooms.services.queue import _avatar_hue, _initials

    if user is None:
        return None
    return {'id': user.id, 'name': user.username, 'initials': _initials(user.username),
            'hue': _avatar_hue(user.id), 'photo_url': photo_url(user)}


def serialize_annotations(room_id, track_id, can_edit):
    """Anotações do Studio de uma faixa: tarefas ("A fazer") e conversa, na ordem em que foram criadas."""
    from rooms.models import StudioMessage, StudioTask

    tarefas = (StudioTask.objects.filter(room_id=room_id, track_id=track_id)
               .select_related('created_by__profile', 'done_by__profile'))
    mensagens = list(StudioMessage.objects.filter(room_id=room_id, track_id=track_id)
                     .select_related('author__profile')
                     .order_by('-created_at', '-id')[:StudioMessage.MAX_MOSTRADAS])
    mensagens.reverse()
    return {
        'track_id': track_id,
        'can_edit': can_edit,
        'tasks': [{
            'id': t.id, 'text': t.text, 'done': t.done,
            'created_by': _pessoa(t.created_by), 'done_by': _pessoa(t.done_by),
            'created_at': t.created_at.isoformat() if t.created_at else None,
        } for t in tarefas],
        'messages': [{
            'id': m.id, 'text': m.text, 'author': _pessoa(m.author),
            'created_at': m.created_at.isoformat() if m.created_at else None,
        } for m in mensagens],
    }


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
    """Dados para o Studio abrir uma faixa; `can_edit` informa a interface sem recalcular a regra."""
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
