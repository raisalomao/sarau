from django.core.files.storage import FileSystemStorage


class OverwriteStorage(FileSystemStorage):
    """Grava com o nome pedido, sem sufixo aleatório; cada faixa já tem pasta UUID própria.
    Sobrescrever é só rede de segurança caso o UUID se repita."""

    def get_available_name(self, name, max_length=None):
        if self.exists(name):
            self.delete(name)
        # Respeita o `max_length` do campo para o banco conseguir registrar o nome.
        if max_length is not None and len(name) > max_length:
            raise ValueError(
                f'caminho de {len(name)} caracteres não cabe no campo '
                f'(máximo {max_length}): {name}'
            )
        return name
