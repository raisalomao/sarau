"""Regressões de equalizer."""
from pathlib import Path

from django.conf import settings
from django.contrib.auth import get_user_model
from django.test import TestCase
from rooms.models import PlaybackState, Room, RoomMembership

from .helpers import css_bundle, js_da_sala

User = get_user_model()


class EfeitosEEqualizadorTests(TestCase):
    """Aba de efeitos, Bypass reposicionado e visualizer ocupando o palco."""

    def setUp(self):
        self.host = User.objects.create_user('anderson', password='segredo123')
        self.room = Room.objects.create(name='Estúdio', host=self.host)
        RoomMembership.objects.create(room=self.room, user=self.host, is_host=True)
        PlaybackState.objects.create(room=self.room)
        self.client.force_login(self.host)

    def _html(self):
        return self.client.get(f'/rooms/{self.room.id}/').content.decode()

    def _asset(self, caminho):
        return (Path(settings.BASE_DIR) / 'static' / caminho).read_text(encoding='utf-8')

    # --- efeitos -------------------------------------------------------

    def test_a_aba_de_efeitos_existe(self):
        html = self._html()
        # o painel "Sons" continua no sistema, mas o botão da aba saiu do
        # modal de Personalizar (fica só Equalizar e Efeitos)
        self.assertNotIn('data-tab="efeitos"', html)
        self.assertIn('id="tab-efeitos"', html)
        self.assertIn('id="fxGrid"', html)
        self.assertIn('js/audio/effects.js', html)

    def test_os_efeitos_sao_sintetizados_e_nao_arquivos(self):
        """Efeito baixado da internet vem com licença; sintetizado não tem
        arquivo pra hospedar nem direito a respeitar."""
        js = self._asset('js/audio/effects.js')
        self.assertIn('createOscillator', js)
        self.assertIn('createBuffer', js)
        # nada de <audio src> nem fetch de mp3/wav
        self.assertNotIn('.mp3', js)
        self.assertNotIn('.wav', js)

    def test_o_efeito_nao_passa_pelo_grafo_da_musica(self):
        """Ligado direto no destino: o equalizador e o volume da faixa não
        o alcançam, e nada precisa abaixar pra ele ser ouvido."""
        js = self._asset('js/audio/effects.js')
        self.assertIn('ctx.destination', js)

    def test_a_grade_de_efeitos_e_montada_a_partir_da_lista_unica(self):
        js = js_da_sala()
        self.assertIn('SarauSoundEffects.EFEITOS', js)

    # --- equalizador ---------------------------------------------------

    def test_bypass_fica_no_canto_inferior_esquerdo_do_palco(self):
        css = css_bundle('base')
        regra = css.split('.eq-bypass-btn {', 1)[1].split('}', 1)[0]
        self.assertIn('position: absolute', regra)
        self.assertIn('left:', regra)
        self.assertIn('bottom:', regra)

    def test_o_espectro_cobre_a_largura_inteira(self):
        """Uma amostra por PIXEL, não por raia: as raias são igualmente
        espaçadas em Hz e o eixo é logarítmico."""
        js = js_da_sala()
        trecho = js.split('function desenhaEspectro(analisador, dados)', 1)[1] \
                   .split('\n  function ', 1)[0]
        self.assertIn('for (let x = 0; x < largura; x++)', trecho)
        self.assertIn('fill()', trecho)

    def test_o_espectro_e_desenhado_suave(self):
        """Média por fração de oitava, inércia no tempo e traço em curvas:
        sem isso o agudo virava um serrilhado de picos finos."""
        js = js_da_sala()
        trecho = js.split('function desenhaEspectro(analisador, dados)', 1)[1] \
                   .split('\n  function ', 1)[0]
        self.assertIn('somaRaias[ate] - somaRaias[de]', trecho)
        self.assertIn('quadraticCurveTo', trecho)

    def test_o_analisador_tem_resolucao_pro_grave(self):
        """Com fftSize 256 a primeira raia caía em 187 Hz e um terço do
        painel ficava sem dado nenhum."""
        player_js = self._asset('js/audio/player.js')
        self.assertIn('fftSize = 2048', player_js)

    def test_os_knobs_sairam_e_o_ganho_ganhou_casa_propria(self):
        """O knob não era só um controle: ele GUARDAVA o dB da banda, e o
        painel lia de volta dele. Tirando o knob, o número precisa de um
        lugar — sem isso a bolinha subia e voltava pro zero."""
        self.assertNotIn('.eq-knob', css_bundle('base'))

        js = js_da_sala()
        self.assertIn('const eqGanhoPorBanda = {}', js)
        # o painel lê e escreve NO OBJETO, e não num controle da tela
        trecho = js.split('ganho: (id) =>', 1)[1].split('\n', 2)[0]
        self.assertIn('eqGanhoPorBanda[id]', trecho)
        self.assertIn('defineGanho: eqDefineGanho', js)
        # e sair da sala zera as três bandas (som é de sessão)
        reset = js.split('function resetSoundSettings()', 1)[1].split('\n}', 1)[0]
        self.assertIn('eqZeraGanhos()', reset)

    # --- capa ----------------------------------------------------------

    def test_o_modal_da_capa_tem_o_mesmo_tamanho_com_e_sem_foto(self):
        """A coluna de capas recentes precisa ocupar a largura mesmo vazia:
        senão o palco (quadrado) fica mais largo E mais alto numa sala nova."""
        css = css_bundle('room')
        regra = css.split('.cover-recents {', 1)[1].split('}', 1)[0]
        self.assertIn('flex: 0 0 52px', regra)



class EqualizadorUnicoTests(TestCase):
    """Existe UM equalizador, usado em dois lugares.

    "Personalizar" e o Studio mostram o mesmo painel: as mesmas bandas, os
    mesmos filtros, a mesma ficha, o mesmo Bypass e o mesmo arraste — e o
    mesmo código, em static/js/room/sound/eq_panel.js. Eram duas implementações
    quase iguais, e "quase" era o problema: o arraste livre existia num e
    não no outro, a ficha só num, o Bypass só no outro, e toda correção
    precisava ser feita em dois lugares — o que na prática quer dizer que
    era feita em um.

    O que NÃO é compartilhado é o VALOR. O de "Personalizar" é o par de
    fones de quem mexe: não é salvo e não muda o que os outros ouvem. O do
    Studio é da camada e entra dentro do arquivo quando alguém salva. Juntar
    os dois faria o ajuste do fone ser gravado na faixa no "Salvar".
    """

    def setUp(self):
        self.host = User.objects.create_user('anderson', password='segredo123')
        self.room = Room.objects.create(name='Estúdio', host=self.host)
        RoomMembership.objects.create(room=self.room, user=self.host, is_host=True)
        PlaybackState.objects.create(room=self.room)
        self.client.login(username='anderson', password='segredo123')

    def _html(self):
        return self.client.get(f'/rooms/{self.room.id}/').content.decode()

    def test_o_painel_e_um_arquivo_so_e_os_dois_lados_o_chamam(self):
        js = js_da_sala()
        painel = (Path(settings.BASE_DIR) / 'static/js/room/sound/eq_panel.js').read_text(encoding='utf-8')
        self.assertIn('function criaPainelEq(', painel)
        # e ninguém desenha por conta própria: os dois lados só passam a
        # `fonte`, que diz de onde vêm os números e pra onde eles vão
        self.assertEqual(js.count('function criaPainelEq('), 1)
        self.assertEqual(js.count("= criaPainelEq({"), 2)

    def test_a_lista_de_bandas_e_uma_so(self):
        """Duas listas eram duas verdades: mudar uma banda num lugar deixava
        a curva do outro querendo dizer outra coisa."""
        player_js = (Path(settings.BASE_DIR) / 'static/js/audio/player.js').read_text(encoding='utf-8')
        self.assertIn('const SARAU_EQ_BANDAS = [', player_js)

        js = js_da_sala()
        self.assertEqual(js.count('const SARAU_EQ_BANDAS = ['), 0)   # mora no player
        self.assertNotIn('const STUDIO_EQ_BANDAS', js)
        self.assertNotIn('const EQ_BANDAS = [', js)

        # e os dois lados montam os filtros a partir dela
        self.assertIn('SARAU_EQ_BANDAS.forEach', player_js)
        self.assertIn('SARAU_EQ_BANDAS.forEach', js)

    def test_as_bandas_dizem_que_filtro_sao(self):
        """"Prateleira" e "pico" são coisas diferentes e soam diferente —
        quem está olhando a curva precisa saber qual arrastou."""
        player_js = (Path(settings.BASE_DIR) / 'static/js/audio/player.js').read_text(encoding='utf-8')
        bandas = player_js.split('const SARAU_EQ_BANDAS = [', 1)[1].split('];', 1)[0]
        self.assertIn("rotulo: 'Prateleira grave'", bandas)
        self.assertIn("rotulo: 'Pico médio'", bandas)
        self.assertIn("rotulo: 'Prateleira aguda'", bandas)

    def test_a_bolinha_passeia_pelos_dois_eixos(self):
        """Presa na vertical ela era um slider desenhado num gráfico: dava
        pra dizer "quanto", nunca "onde" — e "onde" é metade de equalizar."""
        player_js = (Path(settings.BASE_DIR) / 'static/js/audio/player.js').read_text(encoding='utf-8')
        bandas = player_js.split('const SARAU_EQ_BANDAS = [', 1)[1].split('];', 1)[0]
        for limite in ('min: 40', 'max: 900', 'min: 200', 'max: 6000',
                       'min: 1500', 'max: 16000'):
            self.assertIn(limite, bandas)

        painel = (Path(settings.BASE_DIR) / 'static/js/room/sound/eq_panel.js').read_text(encoding='utf-8')
        escreve = painel.split('function escreve(id, x, y)', 1)[1].split('\n}', 1)[0]
        self.assertIn('fonte.defineGanho(', escreve)     # a vertical
        self.assertIn('fonte.defineFreq(', escreve)      # e a horizontal
        # cada banda dentro da faixa dela: soltas, as três se empilhavam no
        # mesmo ponto e viravam um filtro só com três nomes
        self.assertIn('Math.max(banda.min, Math.min(banda.max', escreve)

    def test_os_dois_lados_tem_bypass(self):
        html = self._html()
        self.assertIn('id="eqBypassBtn"', html)
        self.assertIn('id="studioEqBypass"', html)
        # e é o mesmo botão, com a mesma regra de CSS
        palco = html.split('class="studio-eq-stage"', 1)[1].split('</div>', 1)[0]
        self.assertIn('class="eq-bypass-btn"', palco)

    def test_os_dois_lados_tem_a_mesma_ficha(self):
        html = self._html()
        for id_ in ('eqBanda', 'eqHz', 'eqDb', 'eqQ',
                    'studioEqBanda', 'studioEqHz', 'studioEqDb', 'studioEqQ'):
            self.assertIn(f'id="{id_}"', html)
        self.assertEqual(html.count('class="sarau-eq-ficha"'), 2)

    def test_nenhum_dos_dois_lados_tem_knob(self):
        """Os dois painéis são o mesmo gesto: arrastar a bolinha. O knob
        de "Personalizar" (que existia porque veio antes da bolinha) saiu."""
        html = self._html()
        self.assertNotIn('eq-knob', html)
        for knob in ('eqKnobLow', 'eqKnobMid', 'eqKnobHigh'):
            self.assertNotIn(f'id="{knob}"', html)

    def test_os_valores_continuam_sendo_de_cada_um(self):
        """O mesmo painel, dois estados. Um estado só faria o ajuste do fone
        de quem mexe ser gravado dentro da faixa no "Salvar"."""
        js = js_da_sala()
        # Personalizar escreve nos filtros do tocador da sala...
        self.assertIn('defineFreq: (id, hz) => player.setEqFreq(id, hz)', js)
        # ...e o Studio, nos ajustes da camada, que vão pro servidor
        self.assertIn("ajustes.eq_hz[id] =", js)

    def test_a_frequencia_e_o_bypass_vao_pro_servidor(self):
        """Agora que a bolinha passeia pelo eixo, a frequência é ajuste: sem
        guardá-la, reabrir a faixa devolvia a banda pro lugar de fábrica e a
        camada soava diferente do que soava."""
        from rooms.services.studio import sanitize_clip

        limpo = sanitize_clip({})
        self.assertEqual(limpo['eq_hz'], {'low': 320.0, 'mid': 1000.0, 'high': 3200.0})
        self.assertFalse(limpo['eq_bypass'])

        # cada banda dentro da faixa dela, mesmo se o cliente mandar lixo
        apertado = sanitize_clip({'eq_hz': {'low': 99999, 'mid': 0, 'high': 'oi'},
                                  'eq_bypass': True})
        self.assertEqual(apertado['eq_hz'], {'low': 900.0, 'mid': 200.0, 'high': 3200.0})
        self.assertTrue(apertado['eq_bypass'])

    def test_dois_cliques_devolvem_a_banda_ao_lugar_de_fabrica(self):
        """Nos DOIS eixos: zerar só o ganho deixaria a bolinha "zerada"
        parada numa frequência que ninguém escolheu."""
        painel = (Path(settings.BASE_DIR) / 'static/js/room/sound/eq_panel.js').read_text(encoding='utf-8')
        duplo = painel.split("canvas.addEventListener('dblclick'", 1)[1].split('\n  });', 1)[0]
        self.assertIn('fonte.defineGanho(alvo.id, 0)', duplo)
        self.assertIn('fonte.defineFreq(alvo.id, banda.hz)', duplo)

    def test_o_bypass_da_camada_tambem_vale_na_renderizacao(self):
        """Salvar com o bypass ligado precisa gravar o que se estava
        ouvindo: sem isso o arquivo saía equalizado e a tela dizia que
        não."""
        js = js_da_sala()
        self.assertIn('ajustes.eq_bypass ? 0 :', js)



class AjustesDoModalDeSomTests(TestCase):
    """Três ajustes pedidos no modal de som, aba Efeitos: os sliders
    alinhados, a legenda do Varispeed fora e um fio acima do "Fechar"."""

    def setUp(self):
        self.host = User.objects.create_user('anderson', password='segredo123')
        self.room = Room.objects.create(name='Estúdio', host=self.host)
        RoomMembership.objects.create(room=self.room, user=self.host, is_host=True)
        PlaybackState.objects.create(room=self.room)
        self.client.force_login(self.host)

    def _css(self):
        return css_bundle('room')

    def test_rotulo_e_valor_nao_encolhem(self):
        """Só com `width`, o flex encolhia o rótulo até o texto: "Volume" é
        mais largo que "Speed", e o slider dele começava mais à direita."""
        css = self._css()
        rotulo = css.split('.control-group label {', 1)[1].split('}', 1)[0]
        self.assertIn('flex: 0 0 50px', rotulo)
        valor = css.split('.control-group span {', 1)[1].split('}', 1)[0]
        self.assertIn('flex: 0 0 60px', valor)

    def test_a_legenda_do_varispeed_saiu(self):
        html = self.client.get(f'/rooms/{self.room.id}/').content.decode()
        self.assertNotIn('pitchNote', html)
        self.assertNotIn('refreshPitchNote', js_da_sala())
        self.assertNotIn('Varispeed ligado: tom e velocidade', js_da_sala())

    def test_um_fio_separa_o_fechar_do_conteudo(self):
        html = self.client.get(f'/rooms/{self.room.id}/').content.decode()
        modal = html.split('id="soundSettingsModal"', 1)[1]
        self.assertIn('class="modal-actions sound-settings-actions"', modal)
        regra = self._css().split('.sound-settings-actions {', 1)[1].split('}', 1)[0]
        self.assertIn('border-top: 1px solid var(--border)', regra)



