from django.db import migrations, models


class Migration(migrations.Migration):
    """Qual versão do analisador produziu o BPM e a tonalidade da faixa.

    `default=0` de propósito: tudo que já está no banco foi medido pelo
    detector antigo, e é exatamente isso que o zero quer dizer. A próxima
    pessoa que abrir cada faixa recalcula uma vez e regrava — ver
    ANALYSIS_VERSION em tracks/views.py.
    """

    dependencies = [
        ('tracks', '0004_track_bit_depth_track_bpm_track_channels_and_more'),
    ]

    operations = [
        migrations.AddField(
            model_name='track',
            name='analysis_version',
            field=models.PositiveSmallIntegerField(default=0),
        ),
    ]
