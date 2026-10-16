"""Regressões de track replacement."""

from django.contrib.auth import get_user_model
from django.test import TestCase
from rooms.models import PlaybackState, Room, RoomMembership, RoomTrack
from tracks.models import Track

from .helpers import css_bundle, js_da_sala

User = get_user_model()


class SubstituirFaixaPorArrasteTests(TestCase):
    """Arrastar A por cima de B: B passa a ser A, e A sai da sala.

    É "esta é a versão nova daquela". A linha fica onde estava, com a
    posição e o histórico dela; o conteúdo é o do arquivo novo. Deixar as
    duas na lista seria o contrário do pedido: duas linhas com o mesmo áudio
    e o mesmo nome, e ninguém sabendo qual é a boa.
    """

    def setUp(self):
        self.host = User.objects.create_user('anderson', password='segredo123')
        self.convidado = User.objects.create_user('bia', password='segredo123')
        self.room = Room.objects.create(name='Estúdio', host=self.host)
        RoomMembership.objects.create(room=self.room, user=self.host, is_host=True)
        RoomMembership.objects.create(room=self.room, user=self.convidado)
        PlaybackState.objects.create(room=self.room)

    def _faixa(self, titulo, conteudo, dono=None, bpm=None):
        from django.core.files.base import ContentFile

        dono = dono or self.host
        track = Track.objects.create(uploader=dono, title=titulo, duration_ms=1000,
                                     status=Track.Status.READY, bpm=bpm)
        track.file.save(f'{titulo}.wav', ContentFile(conteudo), save=True)
        rt = RoomTrack.objects.create(room=self.room, track=track, added_by=dono,
                                      position=RoomTrack.objects.filter(room=self.room).count())
        return track, rt

    def _substitui(self, alvo, origem, como=None):
        self.client.force_login(como or self.host)
        return self.client.post(
            f'/api/rooms/{self.room.id}/replace-track/',
            {'target': alvo.id, 'source': origem.id},
            content_type='application/json')

    def test_o_alvo_fica_com_o_arquivo_e_o_nome_da_origem(self):
        alvo, rt_alvo = self._faixa('Versão antiga', b'ANTIGO', bpm=90)
        origem, _ = self._faixa('mix final v2', b'NOVO', bpm=128)

        resp = self._substitui(alvo, origem)
        self.assertEqual(resp.status_code, 200, resp.content)

        alvo.refresh_from_db()
        self.assertEqual(alvo.title, 'mix final v2')
        self.assertEqual(alvo.file.read(), b'NOVO')
        # a ficha vem junto: ela é do ARQUIVO, não da linha
        self.assertEqual(alvo.bpm, 128)

    def test_a_origem_sai_da_sala_e_o_alvo_fica_onde_estava(self):
        alvo, rt_alvo = self._faixa('Alvo', b'A')
        meio, _ = self._faixa('Meio', b'M')
        origem, _ = self._faixa('Origem', b'O')
        posicao = rt_alvo.position

        self._substitui(alvo, origem)

        self.assertFalse(RoomTrack.objects.filter(room=self.room, track=origem).exists())
        rt_alvo.refresh_from_db()
        self.assertEqual(rt_alvo.position, posicao)
        self.assertEqual(RoomTrack.objects.filter(room=self.room).count(), 2)

    def test_o_arquivo_ganha_nome_novo(self):
        """Com a URL igual, o <audio> de quem está na sala continuaria
        tocando o que tem em cache e a troca só apareceria no próximo F5 —
        o mesmo motivo do "Salvar" do Studio."""
        alvo, _ = self._faixa('Alvo', b'A')
        origem, _ = self._faixa('Origem', b'O')
        antes = alvo.file.name

        self._substitui(alvo, origem)
        alvo.refresh_from_db()
        self.assertNotEqual(alvo.file.name, antes)

    def test_o_arquivo_da_origem_continua_de_pe(self):
        """A origem sai DESTA sala, mas a faixa pode estar em outra: mover o
        arquivo dela apagaria a música de alguém em outro lugar."""
        alvo, _ = self._faixa('Alvo', b'A')
        origem, _ = self._faixa('Origem', b'O')
        caminho = origem.file.name

        self._substitui(alvo, origem)
        origem.refresh_from_db()
        self.assertEqual(origem.file.name, caminho)
        self.assertEqual(origem.file.read(), b'O')

    def test_uma_faixa_nao_substitui_a_si_mesma(self):
        alvo, _ = self._faixa('Alvo', b'A')
        resp = self._substitui(alvo, alvo)
        self.assertEqual(resp.status_code, 400)

    def test_faixa_de_outra_sala_nao_serve(self):
        outra = Room.objects.create(name='Outra', host=self.host)
        RoomMembership.objects.create(room=outra, user=self.host, is_host=True)
        alvo, _ = self._faixa('Alvo', b'A')
        de_fora = Track.objects.create(uploader=self.host, title='De fora',
                                       duration_ms=1000, status=Track.Status.READY)
        RoomTrack.objects.create(room=outra, track=de_fora, added_by=self.host, position=0)

        resp = self._substitui(alvo, de_fora)
        self.assertEqual(resp.status_code, 400)

    # --- permissão ----------------------------------------------------

    def test_convidado_nao_cobre_faixa_alheia_por_padrao(self):
        alvo, _ = self._faixa('Do host', b'A', dono=self.host)
        origem, _ = self._faixa('Da bia', b'O', dono=self.convidado)

        resp = self._substitui(alvo, origem, como=self.convidado)
        self.assertEqual(resp.status_code, 403)
        alvo.refresh_from_db()
        self.assertEqual(alvo.title, 'Do host')

    def test_convidado_cobre_a_propria_faixa(self):
        """É o arquivo dela que some: não precisa de licença pra mexer no
        que é seu."""
        alvo, _ = self._faixa('Minha antiga', b'A', dono=self.convidado)
        origem, _ = self._faixa('Minha nova', b'O', dono=self.convidado)

        resp = self._substitui(alvo, origem, como=self.convidado)
        self.assertEqual(resp.status_code, 200, resp.content)

    def test_com_a_permissao_ligada_o_convidado_cobre_qualquer_uma(self):
        self.room.guests_can_replace_tracks = True
        self.room.save(update_fields=['guests_can_replace_tracks'])
        alvo, _ = self._faixa('Do host', b'A', dono=self.host)
        origem, _ = self._faixa('Da bia', b'O', dono=self.convidado)

        resp = self._substitui(alvo, origem, como=self.convidado)
        self.assertEqual(resp.status_code, 200, resp.content)

    def test_a_permissao_e_separada_da_colaboracao_de_studio(self):
        """Gestos de peso diferente: no Studio se entra, se ouve, se edita e
        se confirma num botão; aqui meio segundo de arraste descarta a
        gravação de outra pessoa."""
        self.room.studio_collab_enabled = True
        self.room.save(update_fields=['studio_collab_enabled'])
        alvo, _ = self._faixa('Do host', b'A', dono=self.host)
        origem, _ = self._faixa('Da bia', b'O', dono=self.convidado)

        resp = self._substitui(alvo, origem, como=self.convidado)
        self.assertEqual(resp.status_code, 403)

    def test_a_permissao_nova_aparece_no_modal_e_viaja_ao_vivo(self):
        from rooms.services.queue import serialize_room

        self.client.force_login(self.host)
        html = self.client.get(f'/rooms/{self.room.id}/').content.decode()
        self.assertIn('id="settingsGuestReplace"', html)
        self.assertIn('guestsCanReplaceTracks:', html)
        self.assertIn('guests_can_replace_tracks', serialize_room(self.room))

    def test_o_front_confirma_antes_de_substituir(self):
        """É destrutivo e o gesto é rápido: meio segundo de arraste apaga o
        áudio de uma faixa e tira outra da sala."""
        js = js_da_sala()
        trecho = js.split('async function substituiFaixa(', 1)[1].split('\n}', 1)[0]
        self.assertIn('askConfirm(', trecho)
        self.assertIn('replace-track/', trecho)



class NovaVersaoPorArquivoSoltoTests(TestCase):
    """Soltar um ARQUIVO em cima de uma faixa: aquela linha passa a tocar o
    áudio novo.

    É o irmão do arraste de faixa sobre faixa (`replace-track`). A
    diferença é de onde vem o áudio — lá de outra faixa da sala, aqui de um
    arquivo do dispositivo — e por isso aqui não há ninguém pra sair da
    lista. A linha continua a mesma: posição, quem a pôs na sala e o TÍTULO
    ficam onde estão.
    """

    def setUp(self):
        self.host = User.objects.create_user('anderson', password='segredo123')
        self.convidado = User.objects.create_user('bia', password='segredo123')
        self.room = Room.objects.create(name='Estúdio', host=self.host)
        RoomMembership.objects.create(room=self.room, user=self.host, is_host=True)
        RoomMembership.objects.create(room=self.room, user=self.convidado)
        PlaybackState.objects.create(room=self.room)

    def _faixa(self, titulo, dono=None, bpm=None):
        from django.core.files.base import ContentFile

        dono = dono or self.host
        track = Track.objects.create(uploader=dono, title=titulo, duration_ms=1000,
                                     status=Track.Status.READY, bpm=bpm,
                                     waveform_json=[0.1, 0.2], musical_key='C Maj',
                                     beat_offset_ms=120)
        track.file.save(f'{titulo}.wav', ContentFile(b'ANTIGO'), save=True)
        rt = RoomTrack.objects.create(room=self.room, track=track, added_by=dono,
                                      position=RoomTrack.objects.filter(room=self.room).count())
        return track, rt

    def _solta(self, faixa, nome='nova versao.wav', conteudo=b'NOVO', como=None):
        from django.core.files.uploadedfile import SimpleUploadedFile

        self.client.force_login(como or self.host)
        return self.client.post(
            f'/api/rooms/{self.room.id}/replace-track-file/',
            {'track': faixa.id,
             'file': SimpleUploadedFile(nome, conteudo, content_type='audio/wav')})

    def test_a_faixa_fica_com_o_arquivo_novo_e_o_nome_antigo(self):
        faixa, rt = self._faixa('Beat do Anderson')
        resp = self._solta(faixa)
        self.assertEqual(resp.status_code, 200, resp.content)

        faixa.refresh_from_db()
        self.assertEqual(faixa.file.read(), b'NOVO')
        # o nome é da LINHA, não do arquivo: "nova versão desta faixa" não
        # é "outra faixa"
        self.assertEqual(faixa.title, 'Beat do Anderson')
        self.assertEqual(RoomTrack.objects.filter(room=self.room).count(), 1)
        self.assertEqual(RoomTrack.objects.get(pk=rt.pk).position, rt.position)

    def test_a_analise_do_audio_anterior_e_jogada_fora(self):
        """Onda, BPM, tonalidade e âncora de batida eram medidos no áudio
        que não existe mais ali. Um número desses sobrando é pior que não
        ter número: o navegador recalcula e devolve."""
        faixa, _ = self._faixa('Faixa', bpm=128)
        self._solta(faixa)

        faixa.refresh_from_db()
        self.assertIsNone(faixa.waveform_json)
        self.assertIsNone(faixa.bpm)
        self.assertEqual(faixa.musical_key, '')
        self.assertIsNone(faixa.beat_offset_ms)

    def test_a_url_do_arquivo_muda(self):
        """Com a URL igual, o <audio> de quem está na sala continuaria
        tocando o que tem em cache."""
        faixa, _ = self._faixa('Faixa')
        antes = faixa.file.name
        self._solta(faixa)
        faixa.refresh_from_db()
        self.assertNotEqual(faixa.file.name, antes)

    def test_formato_que_nao_entra_na_fila_tambem_nao_entra_aqui(self):
        faixa, _ = self._faixa('Faixa')
        resp = self._solta(faixa, nome='documento.pdf')
        self.assertEqual(resp.status_code, 400)
        faixa.refresh_from_db()
        self.assertEqual(faixa.file.read(), b'ANTIGO')

    def test_a_permissao_e_a_mesma_do_arraste_de_faixa(self):
        """Os dois gestos fazem a mesma coisa com o mesmo peso, então são
        recusados pelos mesmos motivos (`_require_replace`)."""
        faixa, _ = self._faixa('Do host', dono=self.host)

        resp = self._solta(faixa, como=self.convidado)
        self.assertEqual(resp.status_code, 403)

        self.room.guests_can_replace_tracks = True
        self.room.save(update_fields=['guests_can_replace_tracks'])
        resp = self._solta(faixa, como=self.convidado)
        self.assertEqual(resp.status_code, 200, resp.content)

    def test_faixa_de_outra_sala_nao_serve(self):
        outra = Room.objects.create(name='Outra', host=self.host)
        from django.core.files.base import ContentFile
        track = Track.objects.create(uploader=self.host, title='De fora',
                                     status=Track.Status.READY)
        track.file.save('fora.wav', ContentFile(b'X'), save=True)
        RoomTrack.objects.create(room=outra, track=track, added_by=self.host, position=0)

        resp = self._solta(track)
        self.assertEqual(resp.status_code, 400)

    def test_o_front_pergunta_onde_vai_cair_e_confirma_antes(self):
        """A dica de arraste não é mais um cartaz no meio da tela: é uma
        moldura no ALVO (a sala ou a faixa sob o cursor) e uma pílula
        dizendo o que acontece ao soltar."""
        js = js_da_sala()

        alvo = js.split('function faixaSobOCursor(e)', 1)[1].split('\n}', 1)[0]
        # sem permissão a faixa não acende: o arquivo cai na sala
        self.assertIn('podeSubstituirFaixa(alvo)', alvo)

        pinta = js.split('function pintaAlvoDeDrop(item)', 1)[1].split('\n}', 1)[0]
        self.assertIn("classList.add('is-drop-target')", pinta)
        self.assertIn('nova versão', pinta)

        nova = js.split('async function soltaNovaVersao(item, arquivos)', 1)[1].split('\n}', 1)[0]
        self.assertIn('askConfirm(', nova)
        self.assertIn('replace-track-file/', nova)

    def test_a_moldura_do_alvo_existe_no_css(self):
        css = css_bundle('room')
        # tracejada: a linha cheia já quer dizer outra coisa nesta lista
        # (arrastar uma FAIXA por cima de outra)
        regra = css.split('.track-item.is-drop-target {', 1)[1].split('}', 1)[0]
        self.assertIn('dashed', regra)
        self.assertIn('.room-layout.is-drop-target', css)



