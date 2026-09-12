"""Regressões de studio session."""
from pathlib import Path

from django.conf import settings
from django.contrib.auth import get_user_model
from django.test import TestCase
from rooms.models import PlaybackState, Room, RoomMembership

from .helpers import js_da_sala

User = get_user_model()


class StudioAbreLimpoTests(TestCase):
    """Abrir uma faixa no Studio não pode mudar como ela soa.

    Os efeitos nascem em bypass e com a mistura em zero: o que se ouve ao
    abrir é o áudio que já existia, e nada além. Quem traz o efeito pra
    dentro é o slider de mistura.
    """

    def setUp(self):
        self.host = User.objects.create_user('anderson', password='segredo123')
        self.room = Room.objects.create(name='Estúdio', host=self.host)
        RoomMembership.objects.create(room=self.room, user=self.host, is_host=True)
        PlaybackState.objects.create(room=self.room)
        self.client.force_login(self.host)

    def test_delay_e_reverb_nascem_desligados_e_zerados(self):
        from rooms.services.studio import sanitize_clip

        fx = sanitize_clip({})['fx']
        for efeito in ('delay', 'reverb'):
            self.assertFalse(fx[efeito]['enabled'], efeito)
            self.assertEqual(fx[efeito]['mix'], 0.0, efeito)

    def test_o_navegador_usa_o_mesmo_padrao_do_servidor(self):
        """Dois padrões diferentes fariam a camada gravada aqui soar
        diferente da mesma camada recarregada do servidor."""
        js = js_da_sala()
        padrao = js.split('function studioAjustesPadrao()', 1)[1].split('\n}', 1)[0]
        self.assertIn('delay: { enabled: false, time_ms: 320, feedback: 25, mix: 0 }', padrao)
        self.assertIn('reverb: { enabled: false, size: 45, damping: 50, mix: 0 }', padrao)

    def test_mistura_em_zero_nao_manda_sinal_pro_efeito(self):
        """Bypass não é um `if` na hora de tocar: é o envio em zero. O sinal
        simplesmente não chega ao delay nem ao convolver."""
        js = js_da_sala()
        escreve = js.split('function studioEscreveCanal(canal, ajustes, ctx, rampa)', 1)[1]
        escreve = escreve.split('\n}', 1)[0]
        self.assertIn("escreve(canal.delaySend.gain, delay.enabled ? (delay.mix || 0) / 100 : 0)", escreve)
        self.assertIn("escreve(canal.reverbSend.gain, reverb.enabled ? (reverb.mix || 0) / 100 : 0)", escreve)

    def test_o_caracter_do_efeito_nao_nasce_no_minimo(self):
        """Um delay de 10 ms com a mistura subindo é um filtro de pente —
        aquele som metálico. O que zera é a MISTURA; tempo e tamanho
        começam num valor que soa como delay e como sala."""
        from rooms.services.studio import FX_DEFAULTS

        self.assertEqual(FX_DEFAULTS['delay']['time_ms'], 320.0)
        self.assertEqual(FX_DEFAULTS['reverb']['size'], 45.0)

    def test_abrir_o_studio_ja_toca_do_inicio(self):
        js = js_da_sala()
        abre = js.split('async function abreStudio(trackId)', 1)[1].split('\n}', 1)[0]
        self.assertIn('studioTocar(0)', abre)
        # só depois do decode: `studioCarrega` é quem traz o buffer
        self.assertLess(abre.index('await studioCarrega(trackId)'), abre.index('studioTocar(0)'))



class StudioAbreCarregadoTests(TestCase):
    """Studio pronto ao abrir; controles disponíveis também no toque."""

    def setUp(self):
        self.host = User.objects.create_user('anderson', password='segredo123')
        self.room = Room.objects.create(name='Estúdio', host=self.host)
        RoomMembership.objects.create(room=self.room, user=self.host, is_host=True)
        PlaybackState.objects.create(room=self.room)

    def test_studio_tem_stems_e_corte_acessiveis_sem_teclado(self):
        self.client.force_login(self.host)
        response = self.client.get(f'/rooms/{self.room.id}/')
        self.assertContains(response, 'id="stemsBtn"')
        self.assertNotContains(response, 'id="stemsDownload"')
        self.assertContains(response, 'id="studioCutBtn"')
        self.assertNotContains(response, 'Descobrir stems da faixa atual')

    def test_a_ficha_sai_do_cache_compartilhado(self):
        js = js_da_sala()
        ficha = js.split('async function studioPintaFicha()', 1)[1].split('\n}', 1)[0]
        self.assertIn('const emCache = analiseEmCache(faixa)', ficha)
        self.assertIn('studioEscreveFicha(emCache)', ficha)

    def test_o_aquecimento_busca_a_ficha_de_todas_as_faixas(self):
        js = js_da_sala()
        warm = js.split('async function warmWaveforms()', 1)[1].split('\n}', 1)[0]
        self.assertIn('ids.map((trackId) => analiseDaFaixa(trackId))', warm)

    def test_uma_requisicao_de_analise_por_faixa(self):
        """Três lugares querem a mesma ficha (fundo ambiente, chips do
        Studio e metrônomo). Sem cache, eram três requisições por faixa e
        três respostas chegando em momentos diferentes."""
        js = js_da_sala()
        self.assertIn('const analiseCache = new Map()', js)
        self.assertIn('if (analisePedidos.has(trackId)) return analisePedidos.get(trackId)', js)
        # e o fundo ambiente passou a ler dali em vez de buscar por conta
        ambiente = js.split('async function atualizaAmbiente(trackId)', 1)[1].split('\n}', 1)[0]
        self.assertIn('analiseEmCache(trackId)', ambiente)

    def test_a_analise_pesada_roda_em_fatias(self):
        """A conta leva mais de um segundo numa faixa longa, e ela nasce de
        alguém ABRINDO o painel — travar a interface bem aí seria o pior
        momento possível."""
        js = js_da_sala()
        self.assertIn('analisarEmFatias', js)
        analise = (Path(settings.BASE_DIR) / 'static/js/audio/analysis.js') \
            .read_text(encoding='utf-8')
        self.assertIn('function analisarEmFatias(audioBuffer)', analise)
        self.assertIn('QUADROS_POR_FATIA', analise)



class StudioCancelarEcoTests(TestCase):
    """O cancelamento de eco virou escolha, e nasce desligado.

    Os dois lados são reais: ligado, o navegador tira a faixa de dentro do
    take (salva quem grava no alto-falante) mas aplica um processamento de
    chamada de voz, que deixa instrumento surdo. Desligado, o microfone
    entrega o que ouviu. Ninguém consegue adivinhar se há um fone na cabeça
    de alguém — por isso é um interruptor.
    """

    def setUp(self):
        self.host = User.objects.create_user('anderson', password='segredo123')
        self.room = Room.objects.create(name='Estúdio', host=self.host)
        RoomMembership.objects.create(room=self.room, user=self.host, is_host=True)
        PlaybackState.objects.create(room=self.room)
        self.client.login(username='anderson', password='segredo123')

    def test_o_painel_aceita_a_ausencia_do_interruptor_opcional(self):
        js = js_da_sala()
        self.assertIn("getElementById('studioCancelaEco')?.addEventListener", js)

    def test_nasce_desligado_e_a_escolha_e_do_aparelho(self):
        js = js_da_sala()
        ler = js.split('function studioCancelaEco()', 1)[1].split('\n}', 1)[0]
        # localStorage, não servidor: a pergunta é "você está de fone?"
        self.assertIn('localStorage.getItem(STUDIO_ECO_CHAVE)', ler)
        self.assertIn("=== '1'", ler)
        self.assertIn('return false;', ler)

    def test_o_microfone_segue_a_escolha(self):
        js = js_da_sala()
        abre = js.split('async function studioAbreMicrofone()', 1)[1].split('\n}', 1)[0]
        self.assertIn('const eco = studioCancelaEco()', abre)
        self.assertIn('echoCancellation: eco', abre)
        # o que não é escolha continua fixo
        self.assertIn('autoGainControl: true', abre)
        self.assertIn('echoCancellation: { ideal: eco }', abre)



class EsticadorDeTempoDoStudioTests(TestCase):
    """O Speed do Studio soava metálico porque a correção de tom passava
    pelo phase vocoder. Agora passa por um esticador WSOLA — a mesma
    família de algoritmo que o navegador usa no `preservesPitch`, que é o
    que faz o Speed de "Personalizar" soar limpo.
    """

    def setUp(self):
        self.host = User.objects.create_user('anderson', password='segredo123')
        self.room = Room.objects.create(name='Estúdio', host=self.host)
        RoomMembership.objects.create(room=self.room, user=self.host, is_host=True)
        PlaybackState.objects.create(room=self.room)
        self.client.force_login(self.host)

    def test_o_worklet_existe_e_chega_na_pagina(self):
        arquivo = Path(settings.BASE_DIR) / 'static/js/audio/worklets/time_stretch.js'
        self.assertTrue(arquivo.exists())
        corpo = arquivo.read_text(encoding='utf-8')
        self.assertIn("registerProcessor('sarau-time-stretch'", corpo)
        # janela de Hann com 50% de sobreposição soma 1: é o que faz o
        # esticador não ter erro de ganho (o vocoder errava até 10 dB)
        self.assertIn('0.5 - 0.5 * Math.cos', corpo)

        html = self.client.get(f'/rooms/{self.room.id}/').content.decode()
        self.assertIn('timeStretchWorkletUrl', html)
        self.assertIn('js/audio/worklets/time_stretch.js', html)

    def test_a_previa_do_studio_usa_o_esticador_e_nao_o_vocoder(self):
        js = js_da_sala()
        trecho = js.split('function studioAplicaTom()', 1)[1].split('\n}', 1)[0]
        self.assertIn("'sarau-time-stretch'", trecho)
        self.assertNotIn("'sarau-pitch-shifter'", trecho)

    def test_o_arquivo_salvo_passa_pelo_MESMO_motor_da_previa(self):
        """Se a renderização usasse outro motor, o arquivo salvo soaria
        diferente do que a pessoa ouviu — o erro mais caro que um editor de
        áudio pode cometer."""
        js = js_da_sala()
        trecho = js.split('async function studioRenderiza()', 1)[1].split('\nfunction ', 1)[0]
        self.assertIn("'sarau-time-stretch'", trecho)
        self.assertNotIn("'sarau-pitch-shifter'", trecho)
        # e desconta a latência do esticador, senão a mistura nasceria com
        # ~40 ms de silêncio na frente a cada "Salvar"
        self.assertIn('STUDIO_ESTICADOR_ATRASO', trecho)

    def test_o_metronomo_compensa_a_latencia_da_mistura(self):
        """O clique sai direto na saída; a mistura passa pelo esticador.
        Sem compensar, o metrônomo batia na frente da música justamente
        quando a velocidade não é 1."""
        js = js_da_sala()
        trecho = js.split('function studioAgendaCliques()', 1)[1].split('\n}', 1)[0]
        self.assertIn('studio.esticandoAgora', trecho)
        self.assertIn('atrasoDaMistura', trecho)


