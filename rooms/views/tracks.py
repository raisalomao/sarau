"""Substituição, renomeação e exportação de faixas da sala."""
import uuid

from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.response import Response

from rooms.models import RoomTrack
from rooms.services.queue import serialize_queue
from rooms.services.events import _broadcast


class RoomTrackActions:
    @action(detail=True, methods=['post'], url_path='replace-track')
    def replace_track(self, request, pk=None):
        """Uma faixa da sala passa a ser outra: arrastar A por cima de B.

        B fica com o arquivo, o nome e a ficha de A, e A sai da sala. É
        "esta é a versão nova daquela": a linha continua onde estava, com a
        posição e o histórico dela, e o conteúdo é o do arquivo que acabou
        de chegar.

        Deixar as duas na lista seria o contrário do pedido — duas linhas
        com o mesmo áudio e o mesmo nome, e ninguém saberia qual é a boa.

        O arquivo de A é COPIADO para um caminho novo, e não movido: A e B
        são duas linhas do banco que podem estar em outras salas, e mexer
        no arquivo de A apagaria a faixa de alguém em outro lugar. O nome
        novo é o mesmo truque do "Salvar" do Studio — com a URL igual, o
        <audio> de quem está na sala continuaria tocando o que tem em
        cache, e a troca só apareceria no próximo F5.
        """
        import os

        from django.core.files.base import ContentFile

        room = self.get_object()
        alvo = self._studio_track(room, request.data.get('target'))
        origem = self._studio_track(room, request.data.get('source'))
        if alvo.id == origem.id:
            raise ValidationError({'source': 'Uma faixa não substitui a si mesma.'})
        self._require_replace(room, alvo)

        if not origem.file:
            raise ValidationError({'source': 'Essa faixa está sem arquivo.'})
        try:
            origem.file.open('rb')
            conteudo = origem.file.read()
        except (OSError, ValueError):
            raise ValidationError({'source': 'Não consegui ler o arquivo dessa faixa.'})
        finally:
            try:
                origem.file.close()
            except Exception:
                pass

        extensao = os.path.splitext(origem.file.name or '')[1].lower() or '.wav'
        antigo = alvo.file.name if alvo.file else None
        alvo.file.save(f'{uuid.uuid4().hex}{extensao}', ContentFile(conteudo), save=False)
        if antigo and antigo != alvo.file.name:
            alvo.file.storage.delete(antigo)

        # a ficha inteira vem junto: são do arquivo, não da linha. Deixar a
        # onda ou o BPM antigos faria a faixa mostrar a análise de um áudio
        # que não existe mais ali.
        alvo.title = origem.title
        alvo.artist = origem.artist
        alvo.duration_ms = origem.duration_ms
        alvo.waveform_json = origem.waveform_json
        alvo.bpm = origem.bpm
        alvo.musical_key = origem.musical_key
        alvo.beat_offset_ms = origem.beat_offset_ms
        alvo.analysis_version = origem.analysis_version
        alvo.sample_rate = origem.sample_rate
        alvo.bit_depth = origem.bit_depth
        alvo.channels = origem.channels
        alvo.file_size = origem.file_size
        alvo.status = origem.status
        alvo.save(update_fields=[
            'file', 'title', 'artist', 'genre', 'duration_ms', 'waveform_json', 'bpm',
            'musical_key', 'beat_offset_ms', 'analysis_version', 'sample_rate',
            'bit_depth', 'channels', 'file_size', 'status'])

        # a receita de Studio do ALVO era do áudio anterior: aplicá-la por
        # cima do novo repetiria cortes em trechos que não existem mais
        from rooms.services.studio import discard_sessions
        discard_sessions(room.id, [alvo.id, origem.id])

        # e A sai da sala — ela virou a versão nova de B
        RoomTrack.objects.filter(room=room, track=origem).delete()

        fila = serialize_queue(room.id)
        _broadcast(room.id, {'type': 'queue.update', 'queue': fila})
        _broadcast(room.id, {
            'type': 'track.replaced',
            'track_id': alvo.id,
            'file_url': alvo.file.url,
            'duration_ms': alvo.duration_ms,
            'by': request.user.id,
        })
        return Response({
            'track_id': alvo.id,
            'removed_track_id': origem.id,
            'title': alvo.title,
            'file_url': alvo.file.url,
            'duration_ms': alvo.duration_ms,
            'queue': fila,
        })

    @action(detail=True, methods=['post'], url_path='replace-track-file')
    def replace_track_file(self, request, pk=None):
        """Nova versão de uma faixa: um ARQUIVO solto em cima dela.

        É o irmão de `replace_track`. A diferença é de onde vem o áudio: lá
        de outra faixa que já está na sala, aqui de um arquivo do
        dispositivo — e por isso aqui não há ninguém pra sair da lista.

        A linha continua a MESMA: posição, quem a pôs na sala e o título
        ficam onde estão. O que muda é o arquivo, e com ele a ficha que sai
        do arquivo (duração, taxa, bits, tamanho). Onda, BPM, tonalidade e
        âncora de batida são ZERADOS: eram medidos no áudio anterior, e um
        número desses sobrando é pior que não ter número — o navegador
        recalcula e devolve, como numa faixa recém-enviada.

        A permissão é a MESMA do arraste de faixa (`_require_replace`): os
        dois gestos fazem a mesma coisa com o mesmo peso, e teriam que ser
        recusados pelos mesmos motivos.
        """
        import os

        from tracks.tasks import extract_basic_metadata, process_track
        from tracks.views import ALLOWED_AUDIO_EXTENSIONS, MAX_UPLOAD_BYTES

        room = self.get_object()
        alvo = self._studio_track(room, request.data.get('track'))
        self._require_replace(room, alvo)

        arquivo = request.FILES.get('file')
        if arquivo is None:
            raise ValidationError({'file': 'Envie um arquivo de áudio.'})

        # as MESMAS regras do upload comum (tracks.views): um arquivo que
        # não entraria na fila também não pode entrar por cima de uma faixa
        extensao = os.path.splitext(arquivo.name or '')[1].lower()
        if extensao not in ALLOWED_AUDIO_EXTENSIONS:
            raise ValidationError({
                'file': f'Formato não suportado ({extensao or "sem extensão"}). '
                        f'Aceitos: {", ".join(sorted(ALLOWED_AUDIO_EXTENSIONS))}.'
            })
        if arquivo.size and arquivo.size > MAX_UPLOAD_BYTES:
            limite = MAX_UPLOAD_BYTES // (1024 * 1024)
            raise ValidationError({'file': f'Arquivo maior que o limite de {limite} MB.'})

        # nome novo no disco de propósito: com a URL igual, o <audio> de
        # quem está na sala continuaria tocando o que tem em cache e a
        # troca só apareceria no próximo F5 (o mesmo motivo do "Salvar" do
        # Studio e do arraste de faixa)
        antigo = alvo.file.name if alvo.file else None
        alvo.file.save(f'{uuid.uuid4().hex}{extensao}', arquivo, save=False)
        if antigo and antigo != alvo.file.name:
            alvo.file.storage.delete(antigo)

        alvo.waveform_json = None
        alvo.bpm = None
        alvo.musical_key = ''
        alvo.beat_offset_ms = None
        # a duração e a ficha técnica saem do cabeçalho do arquivo novo
        # (mutagen, leitura barata). `extract_basic_metadata` só preenche
        # título/artista que estiverem vazios, então o nome da faixa fica.
        alvo.duration_ms = None
        extract_basic_metadata(alvo, original_filename=arquivo.name)
        alvo.save(update_fields=[
            'file', 'title', 'artist', 'duration_ms', 'waveform_json', 'bpm',
            'musical_key', 'beat_offset_ms', 'status',
            'sample_rate', 'bit_depth', 'channels', 'file_size'])

        try:
            process_track.apply_async((alvo.id,), retry=False)   # a onda, pesada
        except Exception:
            pass    # broker fora do ar: a faixa toca, só fica sem waveform

        # a receita de Studio era do áudio anterior: aplicá-la por cima do
        # novo repetiria cortes em trechos que não existem mais
        from rooms.services.studio import discard_sessions
        discard_sessions(room.id, [alvo.id])

        fila = serialize_queue(room.id)
        _broadcast(room.id, {'type': 'queue.update', 'queue': fila})
        _broadcast(room.id, {
            'type': 'track.replaced',
            'track_id': alvo.id,
            'file_url': alvo.file.url,
            'duration_ms': alvo.duration_ms,
            'by': request.user.id,
        })
        return Response({
            'track_id': alvo.id,
            'title': alvo.title,
            'file_url': alvo.file.url,
            'duration_ms': alvo.duration_ms,
            'queue': fila,
        })

    def _require_replace(self, room, alvo):
        """Quem pode trocar o arquivo de uma faixa por arraste.

        O host sempre; quem subiu a faixa que está sendo coberta ou quem a
        pôs nesta sala também (é o arquivo dela que some); e qualquer
        pessoa da sala com "Permitir substituir faixas" ligado.

        Os dois donos contam pelo mesmo motivo que contam em "Remover da
        fila": a mesma faixa pode ter sido enviada por uma pessoa e trazida
        pra cá por outra, e nenhuma das duas precisa de licença pra mexer
        no que é dela.

        É uma permissão própria, e não a da colaboração de studio, porque
        são gestos de peso diferente: no Studio se entra, se ouve, se edita
        e se confirma num botão; aqui meio segundo de arraste descarta a
        gravação de outra pessoa.
        """
        self._require_membership(room)
        eu = self.request.user.id
        if room.host_id == eu:
            return
        if alvo.uploader_id == eu:
            return
        if RoomTrack.objects.filter(room=room, track=alvo, added_by_id=eu).exists():
            return
        if not room.guests_can_replace_tracks:
            raise PermissionDenied('esta sala não permite substituir faixas de outras pessoas.')

    def _require_track_permission(self, room, campo, o_que):
        """Host sempre; convidado só com a permissão da sala ligada."""
        self._require_membership(room)
        if room.host_id == self.request.user.id:
            return
        if not getattr(room, campo):
            raise PermissionDenied(f'esta sala não permite {o_que}.')

    @action(detail=True, methods=['post'], url_path='rename-track')
    def rename_track(self, request, pk=None):
        """Muda o TÍTULO da faixa na sala (o arquivo não é tocado)."""
        room = self.get_object()
        self._require_track_permission(room, 'guests_can_rename_tracks', 'renomear faixas')
        track = self._studio_track(room, request.data.get('track'))

        titulo = str(request.data.get('title') or '').strip()
        if not titulo:
            raise ValidationError({'title': 'Escreva um nome pra faixa.'})
        if len(titulo) > 200:
            raise ValidationError({'title': 'O nome tem no máximo 200 caracteres.'})

        track.title = titulo
        track.save(update_fields=['title'])

        # a lista de faixas, a fila e o tocador de todo mundo mostram o
        # nome novo na hora — é o mesmo caminho de quando uma faixa entra
        fila = serialize_queue(room.id)
        _broadcast(room.id, {'type': 'queue.update', 'queue': fila})
        return Response({'track_id': track.id, 'title': track.title, 'queue': fila})

    @action(detail=True, methods=['get'], url_path='export-track')
    def export_track(self, request, pk=None):
        """Entrega o arquivo da faixa pra download.

        Podia devolver só a URL da mídia — ela já está na fila — mas aí o
        arquivo baixaria com o nome que tem no DISCO (`a1b2c3.wav`), e o
        `download` do `<a>` não adianta: o `Content-Disposition` do
        servidor de mídia ganha dele. Entregando aqui, a faixa cai na pasta
        de quem baixou com o nome que ela tem na sala — e a permissão vale
        pros bytes, não só pro item do menu.
        """
        import os

        from django.http import FileResponse

        room = self.get_object()
        self._require_track_permission(room, 'guests_can_export_tracks', 'exportar faixas')
        track = self._studio_track(room, request.query_params.get('track'))

        if not track.file:
            raise ValidationError({'track': 'Esta faixa está sem arquivo.'})

        extensao = os.path.splitext(track.file.name)[1].lower() or '.audio'
        # nome limpo: título da faixa, sem o que atrapalha num sistema de
        # arquivos, e com a extensão do arquivo de verdade
        limpo = ''.join(
            c for c in (track.title or 'faixa') if c.isalnum() or c in ' -_()[]'
        ).strip() or 'faixa'

        try:
            arquivo = track.file.open('rb')
        except (FileNotFoundError, ValueError):
            raise ValidationError({'track': 'O arquivo desta faixa não está no servidor.'})
        return FileResponse(arquivo, as_attachment=True, filename=f'{limpo[:80]}{extensao}')

    @action(detail=True, methods=['get'], url_path='export')
    def export_room(self, request, pk=None):
        """Download all room tracks without retaining the archive in memory."""
        from rooms.services.exports import room_archive

        room = self.get_object()
        self._require_track_permission(room, 'guests_can_export_tracks', 'exportar faixas')
        return room_archive(room)

