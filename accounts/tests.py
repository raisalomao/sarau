"""O usuário renomeando a si mesmo.

O nome aparece na sala inteira (avatar, "adicionada por", notificações), e
até agora só dava pra mudar pelo admin.
"""
from django.contrib.auth import get_user_model
from django.test import TestCase
from rest_framework.test import APIClient

User = get_user_model()


class PerfilTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user('anderson', password='x')
        self.outro = User.objects.create_user('raisalomao', password='x')
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def _patch(self, nome):
        return self.client.patch('/api/profile/', {'username': nome}, format='json')

    def test_troca_o_proprio_nome(self):
        resp = self._patch('andersonjam')
        self.assertEqual(resp.status_code, 200, resp.data)
        self.assertEqual(resp.data['username'], 'andersonjam')

        self.user.refresh_from_db()
        self.assertEqual(self.user.username, 'andersonjam')

    def test_a_cor_do_avatar_nao_muda_junto(self):
        """A cor vem do id, não do nome: quem reconhecia a pessoa pela cor
        na fila continua reconhecendo depois da troca."""
        from rooms.services.queue import _avatar_hue

        antes = _avatar_hue(self.user.id)
        resp = self._patch('outro.nome')
        self.assertEqual(resp.data['hue'], antes)

    def test_as_iniciais_acompanham_o_nome_novo(self):
        resp = self._patch('maria.silva')
        self.assertEqual(resp.data['initials'], 'MS')

    def test_nome_ja_usado_e_recusado(self):
        resp = self._patch('raisalomao')
        self.assertEqual(resp.status_code, 400)
        self.assertIn('já está em uso', resp.data['detail'])

    def test_a_comparacao_ignora_maiusculas(self):
        """"Anderson" e "anderson" seriam indistinguíveis na tela, e a
        confusão cairia em quem lê."""
        resp = self._patch('RaiSalomao')
        self.assertEqual(resp.status_code, 400)

    def test_manter_o_proprio_nome_nao_e_conflito(self):
        resp = self._patch('anderson')
        self.assertEqual(resp.status_code, 200)

    def test_nomes_invalidos_sao_recusados(self):
        for nome in ('', '  ', 'ab', 'x' * 31, 'com espaço', 'aspa"', 'a<b>'):
            resp = self._patch(nome)
            self.assertEqual(resp.status_code, 400, f'aceitou {nome!r}')

        self.user.refresh_from_db()
        self.assertEqual(self.user.username, 'anderson')

    def test_espacos_nas_pontas_sao_aparados(self):
        resp = self._patch('  anderson.dj  ')
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.data['username'], 'anderson.dj')

    def test_precisa_estar_logado(self):
        anonimo = APIClient()
        self.assertIn(anonimo.patch('/api/profile/', {'username': 'x'}, format='json').status_code,
                      (401, 403))
