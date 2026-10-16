from django.db import migrations, models


class Migration(migrations.Migration):
    """A âncora da grade de batidas, em ms do começo da faixa.

    Nula em tudo que já existe: a próxima pessoa que abrir cada faixa
    recalcula (ANALYSIS_VERSION subiu junto) e preenche.
    """

    dependencies = [
        ('tracks', '0005_track_analysis_version'),
    ]

    operations = [
        migrations.AddField(
            model_name='track',
            name='beat_offset_ms',
            field=models.IntegerField(blank=True, null=True),
        ),
    ]
