from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [('rooms', '0018_playbackstate_varispeed')]

    operations = [
        migrations.AddField(
            model_name='room', name='guests_can_adjust_sync',
            field=models.BooleanField(default=False),
        ),
    ]
