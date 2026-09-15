from django.db import migrations, models


def liga_varispeed(apps, schema_editor):
    """As salas que já existem passam a ter o varispeed ligado, como as
    novas. É configuração de sessão (volta ao padrão quando a sala
    esvazia), então não se perde nenhuma escolha duradoura."""
    PlaybackState = apps.get_model('rooms', 'PlaybackState')
    PlaybackState.objects.filter(varispeed=False).update(varispeed=True)


class Migration(migrations.Migration):
    dependencies = [('rooms', '0019_room_guests_can_adjust_sync')]

    operations = [
        migrations.AlterField(
            model_name='playbackstate', name='varispeed',
            field=models.BooleanField(default=True),
        ),
        migrations.RunPython(liga_varispeed, migrations.RunPython.noop),
    ]
