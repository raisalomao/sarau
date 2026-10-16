from django.db import migrations, models


class Migration(migrations.Migration):
    """"Aura Music Sync": o interruptor da auréola de cor atrás da capa.

    `default=True` porque a sala já nasceu com o efeito ligado — as salas
    que já existem continuam exatamente como estavam, e o campo novo só
    existe pra quem quiser desligá-lo.
    """

    dependencies = [
        ('rooms', '0013_permissoes_de_faixa'),
    ]

    operations = [
        migrations.AddField(
            model_name='room',
            name='aura_music_sync',
            field=models.BooleanField(default=True),
        ),
    ]
