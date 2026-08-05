from django.core.files.storage import FileSystemStorage


class OverwriteStorage(FileSystemStorage):
    """Se já existe um arquivo com esse nome, apaga o antigo e usa o mesmo
    nome — em vez do comportamento padrão do Django, que gera um nome novo
    tipo "arquivo_XFkHCih.wav" pra não colidir."""

    def get_available_name(self, name, max_length=None):
        if self.exists(name):
            self.delete(name)
        return name
