"""Regressões de studio layout."""

from django.contrib.auth import get_user_model
from django.test import TestCase
from rooms.models import PlaybackState, Room, RoomMembership

from .helpers import css_bundle, js_da_sala

User = get_user_model()


class StudioPainelAtualizadoTests(TestCase):
    """O painel depois da rodada de ajustes: equalizador por camada, aba
    de Ajustes, gravação que se vê, e o que saiu de cena."""

    def setUp(self):
        self.host = User.objects.create_user('anderson', password='segredo123')
        self.room = Room.objects.create(name='Estúdio', host=self.host)
        RoomMembership.objects.create(room=self.room, user=self.host, is_host=True)
        PlaybackState.objects.create(room=self.room)
        self.client.force_login(self.host)

    def _html(self):
        return self.client.get(f'/rooms/{self.room.id}/').content.decode()

    # --- equalizador ----------------------------------------------------

    def test_o_equalizador_da_camada_e_o_painel_sem_knobs(self):
        """A bolinha é o controle nos DOIS lados. Era a última diferença
        entre os dois painéis: "Personalizar" tinha bolinha e knob porque o
        knob veio antes, e ter os dois era o mesmo ajuste em dois lugares."""
        html = self._html()
        self.assertIn('id="studioEq"', html)
        self.assertIn('data-studio-fx="eq"', html)
        self.assertNotIn('eq-knob', html)

    def test_a_curva_do_studio_sai_dos_filtros_da_camada(self):
        js = js_da_sala()
        self.assertIn('canal.eq[banda.id].getFrequencyResponse', js)

    def test_o_eq_e_da_camada_e_vai_pro_arquivo(self):
        from rooms.services.studio import sanitize_eq

        self.assertEqual(sanitize_eq({'low': 99, 'mid': -99, 'high': 3}),
                         {'low': 15.0, 'mid': -15.0, 'high': 3.0})
        js = js_da_sala()
        escreve = js.split('function studioEqEscreve(altera)', 1)[1].split('\n}', 1)[0]
        self.assertIn('altera(clip.settings)', escreve)
        self.assertIn('studioAplicaCanal(clip)', escreve)

    # --- ajustes --------------------------------------------------------

    def test_velocidade_e_tom_ficam_junto_da_onda(self):
        """Speed/Pitch/Varispeed valem pra música inteira: saíram das abas
        de efeito (que são da camada) e a aba "Ajustes" deixou de existir."""
        html = self._html()
        for id_ in ('studioSpeed', 'studioPitch', 'studioVarispeed'):
            self.assertIn(f'id="{id_}"', html)
        self.assertNotIn('>Ajustes<', html)
        mistura = html.split('class="studio-mistura"', 1)[1].split('</section>', 1)[0]
        self.assertIn('id="studioSpeed"', mistura)

    def test_volume_fica_na_linha_da_camada(self):
        """O volume é de CADA camada: saiu de Ajustes (que é da música
        inteira) e foi pra linha dela em Camadas."""
        self.assertNotIn('id="studioGain"', self._html())
        js = js_da_sala()
        pinta = js.split('function studioPintaCamadas()', 1)[1].split('\n}', 1)[0]
        self.assertIn('data-studio-vol=', pinta)
        self.assertIn('clip.settings.gain = porcento / 100', pinta)

    def test_velocidade_nova_nao_para_a_musica(self):
        """Muda o `playbackRate` do que já está soando e reagenda só o que
        ainda não começou — esse estava marcado numa hora do relógio
        calculada com a velocidade velha."""
        js = js_da_sala()
        trecho = js.split('function studioMudaVelocidade(nova)', 1)[1].split('\n}', 1)[0]
        self.assertIn('item.fonte.playbackRate.value = nova', trecho)
        self.assertIn('item.inicioCtx > ctx.currentTime', trecho)

    def test_varispeed_no_studio_liga_tom_e_velocidade(self):
        js = js_da_sala()
        trecho = js.split("document.getElementById('studioPitch')?.addEventListener", 1)[1]
        trecho = trecho.split('});', 1)[0]
        self.assertIn('studio.settings.varispeed', trecho)
        self.assertIn('studioMudaVelocidade', trecho)

    # --- gravação -------------------------------------------------------

    def test_a_onda_da_gravacao_aparece_enquanto_se_grava(self):
        """O take só vira áudio decodificável quando o encoder fecha o
        arquivo; até lá, quem desenha a onda é o analisador do microfone."""
        js = js_da_sala()
        self.assertIn('createMediaStreamSource(stream)', js)
        self.assertIn('function studioColhePico()', js)
        self.assertIn('function studioDesenhaGravacao(ctx)', js)

    def test_parar_de_gravar_nao_para_a_musica(self):
        js = js_da_sala()
        trecho = js.split('recorder.onstop = async () =>', 1)[1].split('const blob', 1)[0]
        self.assertNotIn('studioPausar()', trecho)

    def test_sem_gravacao_a_base_ocupa_a_onda_inteira(self):
        """Reservar metade do quadro pra uma pista vazia era um retângulo
        vermelho prometendo algo que não existe.

        "Inteira" passou a querer dizer a ÁREA ÚTIL — o palco menos o
        respiro de cima e de baixo. A onda colada na moldura lia como onda
        cortada, e num editor "cortado" quer dizer uma coisa bem
        específica. A régua de tempo não mudou: quem recua é o desenho.
        """
        js = js_da_sala()
        banda = js.split('function studioBanda(clip)', 1)[1].split('\n}', 1)[0]
        self.assertIn('if (!pistas) return { topo: util.topo, altura: util.altura }', banda)

        area = js.split('function studioAreaUtil()', 1)[1].split('\n}', 1)[0]
        self.assertIn('studioAlturaCanvas - STUDIO_RESPIRO * 2', area)

    def test_o_palco_da_onda_e_242424_com_respiro(self):
        """A cor e o espaçamento pedidos pro retângulo da onda. O respiro é
        `padding` do palco, e não uma margem no desenho: o canvas mede a si
        mesmo, então ele já entra em todas as contas de pixel por segundo
        sem uma segunda margem escondida no JavaScript."""
        css = css_bundle('room')
        regra = css.split('\n.studio-stage {', 1)[1].split('}', 1)[0]
        self.assertIn('background: #242424', regra)
        self.assertIn('padding:', regra)

    # --- o que saiu -----------------------------------------------------

    def test_a_legenda_da_selecao_saiu(self):
        self.assertNotIn('id="studioHint"', self._html())

    def test_apagar_camada_e_uma_lixeira(self):
        js = js_da_sala()
        self.assertIn('STUDIO_ICONE_LIXEIRA', js)
        self.assertIn('data-studio-del="${escapeHtml(clip.id)}"\n                aria-label="Apagar camada">${STUDIO_ICONE_LIXEIRA}', js)



class StudioCabecalhoETransporteTests(TestCase):
    """O que mudou na moldura do Studio: tamanho, rótulos e metrônomo."""

    def setUp(self):
        self.host = User.objects.create_user('anderson', password='segredo123')
        self.room = Room.objects.create(name='Estúdio', host=self.host)
        RoomMembership.objects.create(room=self.room, user=self.host, is_host=True)
        PlaybackState.objects.create(room=self.room)
        self.client.login(username='anderson', password='segredo123')

    def _html(self):
        return self.client.get(f'/rooms/{self.room.id}/').content.decode()

    def test_salvar_mostra_o_estado_e_restaura_o_rotulo(self):
        self.assertIn('id="studioSaveBtn">Salvar</button>', self._html())
        js = js_da_sala()
        self.assertIn("STUDIO_ROTULO_SALVAR = 'Salvar'", js)
        self.assertIn("studioSaveBtn.textContent = 'Salvando...'", js)
        # e é pra ele que o botão volta depois do "Salvando..."
        self.assertIn('studioSaveBtn.textContent = STUDIO_ROTULO_SALVAR', js)

    def test_o_painel_tem_um_tamanho_so(self):
        """Sem maximizar nem minimizar: o mesmo retângulo em toda abertura.
        Um modal que muda de altura embaixo do cursor faz o próximo clique
        cair em outro lugar."""
        self.assertNotIn('id="studioSizeBtn"', self._html())
        js = js_da_sala()
        for sumiu in ('studioCompacto', 'studioAplicaTamanho', 'is-compact'):
            self.assertNotIn(sumiu, js, sumiu)

        css = css_bundle('room')
        self.assertNotIn('.studio-size-btn', css)
        self.assertNotIn('.is-compact', css)

    def test_trocar_de_aba_nao_muda_a_altura_do_painel(self):
        """Equalizador tem um canvas, Ajustes tem quatro linhas e Delay tem
        duas: sem um piso comum, cada aba redesenhava o modal num tamanho
        diferente e o botão que se ia clicar escapava do cursor."""
        html = self._html()
        self.assertIn('class="studio-fx-panels"', html)

        css = css_bundle('room')
        regra = css.split('.studio-fx-panels {', 1)[1].split('}', 1)[0]
        # altura FIXA, e não mínima: mínima impedia as abas curtas de
        # encolher o modal, mas uma aba que crescesse voltava a esticá-lo.
        # O número em si é de ajuste fino (ele muda quando o equalizador
        # cresce) — o que não pode mudar é ser fixo.
        self.assertRegex(regra, r'\n\s*height: \d+px;')
        self.assertNotIn('min-height', regra)
        corpo = css.split('.studio-fx-body.active {', 1)[1].split('}', 1)[0]
        self.assertIn('overflow-y: auto', corpo)

    def test_o_metronomo_fica_a_esquerda_do_gravar(self):
        html = self._html()
        # Stems has a nested group; the first closing div is no longer the
        # end of the transport. Compare the controls in their rendered order.
        transporte = html.split('class="studio-transport"', 1)[1]
        self.assertLess(transporte.index('id="stemsBtn"'),
                        transporte.index('id="studioMetroBtn"'))
        self.assertLess(transporte.index('id="studioMetroBtn"'),
                        transporte.index('id="studioRecBtn"'))

    def test_o_metronomo_so_anda_com_a_faixa_andando(self):
        """Um pulso contando sozinho com o transporte parado não marca o
        tempo de nada — e nada garante que, ao apertar play, ele e a faixa
        estejam juntos. Pausar desliga o metrônomo em vez de deixá-lo
        batendo no vazio."""
        js = js_da_sala()
        toca = js.split('function studioTocaMetronomo()', 1)[1].split('\n}', 1)[0]
        self.assertIn('if (!studio.playing)', toca)

        pinta = js.split('function studioPintaMetronomo()', 1)[1].split('\n}', 1)[0]
        self.assertIn('studioBpmDaFaixa() && studio.playing', pinta)
        self.assertIn('if (!disponivel && studioMetroLigado) studioParaMetronomo()', pinta)

        # e quem repinta é o transporte: parar no fim da faixa também conta
        transporte = js.split('function studioPintaTransporte()', 1)[1].split('\n}\n', 1)[0]
        self.assertIn('studioPintaMetronomo()', transporte)

    def test_o_metronomo_nao_tem_tooltip(self):
        """A caixinha aparecia bem em cima da onda, e o ícone já diz o que
        o botão é."""
        html = self._html()
        botao = html.split('id="studioMetroBtn"', 1)[1].split('>', 1)[0]
        self.assertNotIn('title=', botao)
        self.assertNotIn('studioMetroBtn.title', js_da_sala())

    def test_o_metronomo_segue_o_bpm_da_faixa_e_a_velocidade(self):
        """Um pulso que discorda da música não serve pra gravar por cima
        dela: o andamento é o BPM detectado, e a velocidade do transporte
        entra na conta."""
        js = js_da_sala()
        intervalo = js.split('function studioIntervaloDoMetro()', 1)[1].split('\n}', 1)[0]
        self.assertIn('studioBpmDaFaixa()', intervalo)
        self.assertIn('studioVelocidade()', intervalo)

        bpm = js.split('function studioBpmDaFaixa()', 1)[1].split('\n}', 1)[0]
        self.assertIn('analiseEmCache(studio.trackId)', bpm)

    def test_o_clique_do_metronomo_nao_entra_na_mistura(self):
        """Ele é uma referência pra quem grava, não material da faixa: sai
        direto no destino, longe do master que o "Salvar" renderiza."""
        js = js_da_sala()
        clique = js.split('function studioClique(quando, forte)', 1)[1].split('\n}', 1)[0]
        self.assertIn('ganho.connect(ctx.destination)', clique)
        self.assertNotIn('studioMaster()', clique)

    def test_sem_bpm_o_botao_fica_desabilitado(self):
        """Sem andamento detectado não há pulso a seguir — e apagar o botão
        conta isso melhor que inventar um BPM qualquer."""
        js = js_da_sala()
        pinta = js.split('function studioPintaMetronomo()', 1)[1].split('\n}', 1)[0]
        self.assertIn('!!studioBpmDaFaixa()', pinta)
        self.assertIn('studioMetroBtn.disabled = !disponivel', pinta)

    def test_o_relogio_mantem_os_algarismos_tabulares_do_player(self):
        css = css_bundle('room')
        sarau = css_bundle('base')
        flutuante = sarau.split('.floating-time {', 1)[1].split('}', 1)[0]
        relogio = css.split('.studio-clock {', 1)[1].split('}', 1)[0]
        for linha in ('color: #ffffff', 'font-variant-numeric: tabular-nums'):
            self.assertIn(linha, flutuante, linha)
            self.assertIn(linha, relogio, linha)

    def test_a_legenda_traz_o_nome_do_projeto(self):
        """"projeto · quem subiu" — e o projeto é a sala, que é o
        que um Studio aberto sempre está dentro."""
        js = js_da_sala()
        legenda = js.split('function studioLegendaDaFaixa(item)', 1)[1].split('\n}', 1)[0]
        self.assertIn('studioNomeDoProjeto()', legenda)
        self.assertIn('item.added_by_username', legenda)

        projeto = js.split('function studioNomeDoProjeto()', 1)[1].split('\n}', 1)[0]
        self.assertIn("getElementById('roomNameEditable')", projeto)
        # renomear a sala repinta a legenda
        self.assertIn('if (typeof studioAberto !== \'undefined\' && studioAberto) studioPinta();', js)



class StudioOndaAparenciaTests(TestCase):
    """A cara da onda: a cor da faixa e a grade de fundo."""

    def test_a_onda_da_faixa_e_cinza_claro(self):
        """Branco puro vibrava no fundo #242424 e virava a coisa mais forte
        da tela — mais forte que o cursor amarelo, que é o que precisa
        saltar."""
        js = js_da_sala()
        self.assertIn("STUDIO_COR_ONDA = '#afafaf'", js)
        desenha = js.split('function studioDesenha()', 1)[1].split('\n}', 1)[0]
        self.assertIn('STUDIO_COR_ONDA', desenha)
        self.assertNotIn("'#ffffff',", desenha)

    def test_a_grade_fica_atras_da_onda(self):
        """Ela é fundo: uma linha por cima da onda pareceria um corte."""
        js = js_da_sala()
        desenha = js.split('function studioDesenha()', 1)[1].split('\n}', 1)[0]
        self.assertLess(desenha.index('studioDesenhaGrade(ctx)'),
                        desenha.index('studioDesenhaClip(ctx, base'))

        grade = js.split('function studioDesenhaGrade(ctx)', 1)[1].split('\n}', 1)[0]
        # espaçamento alvo, não contagem fixa: num painel estreito um número
        # fixo de divisões amontoaria os traços
        self.assertIn('STUDIO_GRADE_PASSO', grade)
        self.assertIn('studioVistaSegundos', grade)
        self.assertIn('rgba(255, 255, 255, 0.10)', grade)



class StudioCamadasRolamSozinhasTests(TestCase):
    """A lista de camadas rola dentro dela mesma.

    Sem teto, cada gravação empurrava o painel até o modal inteiro ganhar
    uma barra — e aí rolar pra ver a terceira camada levava junto a onda e
    o transporte, que são o que se está olhando.
    """

    def test_a_lista_tem_teto_e_rolagem_propria(self):
        css = css_bundle('room')
        regra = css.split('.studio-layers {', 1)[1].split('}', 1)[0]
        # duas linhas de 48px mais o vão de 8 entre elas
        # duas linhas e o vão entre elas: a terceira fica meio à mostra, que
        # é o que conta que a lista rola. O número acompanha a altura da
        # linha — o que importa é existir um teto e a rolagem ser daqui.
        self.assertRegex(regra, r'max-height: \d+px;')
        self.assertIn('overflow-y: auto', regra)



class StudioCabeNaJanelaBaixaTests(TestCase):
    """Numa janela baixa o painel encolhe em vez de ganhar barra.

    Rolar o modal inteiro é o pior resultado possível aqui: leva embora a
    onda e o transporte — que são o que se está olhando — pra mostrar um
    slider.
    """

    def _css(self):
        return css_bundle('room')

    def test_o_painel_usa_toda_a_altura_do_overlay(self):
        regra = self._css().split('.modal-card.studio-card {', 1)[1].split('}', 1)[0]
        self.assertIn('max-height: calc(100vh - 40px)', regra)

    def test_a_onda_e_os_efeitos_cedem_altura_na_tela_baixa(self):
        css = self._css()
        for consulta in ('@media (max-height: 780px)', '@media (max-height: 660px)'):
            self.assertIn(consulta, css, consulta)
        bloco = css.split('@media (max-height: 780px) {', 1)[1].split('\n}', 1)[0]
        self.assertIn('.studio-wave', bloco)
        self.assertIn('.studio-fx-panels', bloco)



