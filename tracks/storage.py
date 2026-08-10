from django.core.files.storage import FileSystemStorage


class OverwriteStorage(FileSystemStorage):
    """Grava com o nome pedido, sem inventar sufixo.

    O Django, diante de um nome que já existe, cria "arquivo_XFkHCih.wav".
    Aqui isso não é preciso: cada faixa nasce numa pasta própria (ver
    `track_upload_path`), então dois arquivos nunca disputam o mesmo nome —
    e o nome legível é o que aparece no disco pra quem for procurar.

    ATENÇÃO: esta classe já APAGOU o arquivo antigo quando havia colisão.
    Como o caminho era `tracks/<usuário>/<nome do arquivo>`, subir duas
    vezes uma música com o mesmo nome (o caso mais comum de todos: a mesma
    música de novo, ou duas exportações chamadas "master.wav") apagava o
    áudio da primeira faixa e deixava as duas linhas do banco apontando pro
    mesmo arquivo. Não dava erro em lugar nenhum: a faixa antiga
    simplesmente passava a tocar outra música.

    O conserto de verdade foi o caminho único; sobrescrever ficou só como
    rede de segurança para o caso improvável de o mesmo UUID voltar.
    """

    def get_available_name(self, name, max_length=None):
        if self.exists(name):
            self.delete(name)
        # o `max_length` do campo continua valendo: devolver um nome maior
        # que ele grava no disco um arquivo que o banco não consegue
        # registrar
        if max_length is not None and len(name) > max_length:
            raise ValueError(
                f'caminho de {len(name)} caracteres não cabe no campo '
                f'(máximo {max_length}): {name}'
            )
        return name
