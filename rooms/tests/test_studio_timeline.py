"""Regressões de studio timeline."""
from pathlib import Path

from django.conf import settings
from django.contrib.auth import get_user_model
from django.test import TestCase
from rooms.models import PlaybackState, Room, RoomMembership
from tracks.models import Track

from .helpers import css_bundle, js_da_sala

User = get_user_model()


class StudioMetronomoNaGradeTests(TestCase):
    """O metrônomo bate na batida da faixa, não a partir do clique."""

    def test_a_analise_devolve_a_ancora_da_batida(self):
        js = (Path(settings.BASE_DIR) / 'static/js/audio/analysis.js').read_text(encoding='utf-8')
        self.assertIn('beat_offset_ms', js)
        # Instante absoluto, para o erro de BPM não se acumular.
        self.assertIn("beat_offset_ms: Math.round(((inicioSegundos || 0) + tempo.faseSegundos) * 1000)", js)

    def test_o_andamento_passa_por_uma_varredura_fina(self):
        """Refino fino do BPM além do refino parabólico."""
        js = (Path(settings.BASE_DIR) / 'static/js/audio/analysis.js').read_text(encoding='utf-8')
        afina = js.split('function afinaPeriodo(fluxo, periodoBruto)', 1)[1].split('\n  }', 1)[0]
        self.assertIn('periodoBruto * 0.985', afina)
        self.assertIn('forcaDoPulso(fluxo, p, fase)', afina)

    def test_o_clique_sai_da_grade_da_faixa(self):
        js = js_da_sala()
        proxima = js.split('function studioProximaBatida(posicao)', 1)[1].split('\n}', 1)[0]
        self.assertIn('studioAncoraDaFaixa()', proxima)
        self.assertIn('Math.ceil((original - ancora) / periodo', proxima)

        agenda = js.split('function studioAgendaCliques()', 1)[1].split('\n}', 1)[0]
        self.assertIn('studioProximaBatida(', agenda)
        # o tempo forte é o índice da batida NA FAIXA: o "um" cai onde o
        # compasso cai, mesmo ligando o metrônomo no meio de um
        self.assertIn('batida.indice % STUDIO_METRO_POR_COMPASSO', agenda)

    def test_a_grade_usa_o_bpm_exato(self):
        """O chip mostra 128; a grade é montada com 128,02. Arredondar já
        desalinha o clique no fim de uma faixa de três minutos."""
        js = js_da_sala()
        bpm = js.split('function studioBpmDaFaixa()', 1)[1].split('\n}', 1)[0]
        self.assertIn('dados.bpm_exato || dados.bpm', bpm)

    def test_o_servidor_guarda_a_ancora(self):
        from tracks.models import Track

        self.assertTrue(hasattr(Track(), 'beat_offset_ms'))



class StudioFichaDoEqualizadorTests(TestCase):
    """A banda em foco mostra nome, frequência e ganho."""

    def setUp(self):
        self.host = User.objects.create_user('anderson', password='segredo123')
        self.room = Room.objects.create(name='Estúdio', host=self.host)
        RoomMembership.objects.create(room=self.room, user=self.host, is_host=True)
        PlaybackState.objects.create(room=self.room)
        self.client.login(username='anderson', password='segredo123')

    def test_a_ficha_existe_e_tem_os_tres_campos(self):
        html = self.client.get(f'/rooms/{self.room.id}/').content.decode()
        for id_ in ('studioEqBanda', 'studioEqHz', 'studioEqDb', 'studioEqQ'):
            self.assertIn(f'id="{id_}"', html)

    def test_o_ganho_acende_quando_sai_de_zero(self):
        """É o único dos três números que a pessoa mexe."""
        painel = (Path(settings.BASE_DIR) / 'static/js/room/sound/eq_panel.js').read_text(encoding='utf-8')
        self.assertIn("classList.toggle('is-ativo'", painel)
        css = css_bundle('base')
        self.assertIn('.sarau-eq-db.is-ativo {', css)

    def test_a_ficha_diz_a_frequencia_como_a_pessoa_le(self):
        """"3.2 kHz" e não "3200 Hz": acima de mil, quem mistura pensa em
        kHz, e quatro dígitos no meio de um arraste só atrapalham."""
        painel = (Path(settings.BASE_DIR) / 'static/js/room/sound/eq_panel.js').read_text(encoding='utf-8')
        formata = painel.split('function sarauEqFormataHz(hz)', 1)[1].split('\n}', 1)[0]
        self.assertIn("kHz", formata)
        self.assertIn("Hz", formata)

    def test_o_q_so_aparece_no_filtro_de_pico(self):
        """Numa prateleira não há sino pra estreitar: o número estaria ali
        sem querer dizer nada."""
        painel = (Path(settings.BASE_DIR) / 'static/js/room/sound/eq_panel.js').read_text(encoding='utf-8')
        ficha = painel.split('function pinta()', 1)[1].split('\n  }', 1)[0]
        self.assertIn('ficha.q.hidden = !banda.q', ficha)

    def test_a_bolinha_em_foco_e_amarela(self):
        painel = (Path(settings.BASE_DIR) / 'static/js/room/sound/eq_panel.js').read_text(encoding='utf-8')
        self.assertIn("(emFoco ? '#fde047' : '#ffffff')", painel)



class StudioCursorArrastavelTests(TestCase):
    """O cursor amarelo pode ser arrastado."""

    def test_descer_em_cima_do_cursor_arrasta_ele(self):
        js = js_da_sala()
        self.assertIn('function studioEmCimaDoCursor(x)', js)
        desce = js.split("studioWave?.addEventListener('pointerdown'", 1)[1].split('});', 1)[0]
        self.assertIn('studioArrastandoCursor = studioEmCimaDoCursor(x)', desce)

    def test_arrastar_o_cursor_leva_o_audio_junto(self):
        """`studioSeek` reagenda quando está tocando — é ele que faz o som
        saltar junto, e não só o desenho."""
        js = js_da_sala()
        move = js.split("studioWave?.addEventListener('pointermove'", 1)[1].split('});', 1)[0]
        self.assertIn('if (studioArrastandoCursor)', move)
        self.assertIn('studioSeek(studioArrastePosicao + (x - studioArrasteX0) * porPixel)', move)

    def test_a_onda_acompanha_o_arraste_do_cursor(self):
        """A vista não congela enquanto se arrasta o cursor: ele fica no
        meio e a onda desliza por baixo a cada movimento do mouse."""
        js = js_da_sala()
        desenha = js.split('function studioDesenha()', 1)[1].split('\n}', 1)[0]
        self.assertIn('(!studioArrastando || studioArrastandoCursor) && !studio.selection', desenha)

    def test_o_ponteiro_avisa_que_da_pra_pegar(self):
        js = js_da_sala()
        move = js.split("studioWave?.addEventListener('pointermove'", 1)[1].split('});', 1)[0]
        self.assertIn("'ew-resize'", move)

    def test_arrastar_o_cursor_nao_cria_selecao(self):
        """São dois gestos no mesmo canvas: quem desce em cima do cursor
        está movendo o tempo, não escolhendo um trecho pra apagar."""
        js = js_da_sala()
        termina = js.split('function studioTerminaArraste(e)', 1)[1].split('\n}', 1)[0]
        self.assertIn('if (studioArrastandoCursor)', termina)



class AnaliseMusicalTests(TestCase):
    """Tom e BPM da nova versão do analisador: ataques em vez de energia crua,
    e cromagrama que não é dominado pelo baixo."""

    def _js(self):
        return (Path(settings.BASE_DIR) / 'static/js/audio/analysis.js') \
            .read_text(encoding='utf-8')

    def test_o_tempo_vem_do_fluxo_espectral(self):
        js = self._js()
        self.assertIn('Math.log1p(mag[k] * 40) - Math.log1p(magAnterior[k] * 40)', js)

    def test_o_nivel_metrico_e_decidido_pelo_grave(self):
        """O grave decide onde está a batida, não o chimbal."""
        js = self._js()
        self.assertIn('const fluxoGrave = new Float32Array(quadros)', js)
        corrige = js.split('function corrigeNivelMetrico(', 1)[1].split('\n  }', 1)[0]
        self.assertIn('forcaDoPulso(fluxo, dobro, fase)', corrige)
        self.assertIn('forcaDoPulso(fluxo, dobro, fase + periodo)', corrige)

    def test_o_periodo_do_teste_metrico_e_fracionario(self):
        """Arredondar pro quadro mais próximo erra frações que, cem
        batidas adiante, viram batida inteira de desalinho."""
        js = self._js()
        forca = js.split('function forcaDoPulso(fluxo, periodo, fase)', 1)[1].split('\n  }', 1)[0]
        self.assertIn('pos += periodo', forca)
        self.assertIn('Math.round(pos)', forca)

    def test_o_cromagrama_normaliza_cada_quadro(self):
        """Sem isso, o refrão mais alto decide a tonalidade da faixa
        inteira."""
        js = self._js()
        self.assertIn('cromaTotal[i] += croma[i] / totalCroma', js)

    def test_as_harmonicas_sao_descontadas(self):
        """Parte do que aparece em +12, +19 e +24 semitons é o MESMO som:
        sem o desconto, uma faixa em C acusava também G."""
        js = self._js()
        for intervalo in ('nota - 12', 'nota - 19', 'nota - 24'):
            self.assertIn(intervalo, js)

    def test_faixa_sem_som_afinado_nao_ganha_tonalidade(self):
        """A fração de quadros com som afinado separa música de loop de bateria."""
        js = self._js()
        self.assertIn('FRACAO_TONAL_MINIMA', js)
        self.assertIn('if (fracaoTonal != null && fracaoTonal < FRACAO_TONAL_MINIMA) return null', js)

    def test_o_sinal_e_reduzido_antes_de_analisar(self):
        """Análise a meia taxa: nada medido fica acima de 11 kHz."""
        js = self._js()
        self.assertIn('const TAXA_ALVO = 22050', js)
        reduz = js.split('function reduz(amostras, sampleRate)', 1)[1].split('\n  }', 1)[0]
        # filtro antes de jogar amostra fora: sem ele, o agudo dobra pra
        # baixo e reaparece como nota que não existe
        self.assertIn('4 * b + 6 * c + 4 * d', reduz)



