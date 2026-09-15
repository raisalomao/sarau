from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [('rooms', '0017_roommembership_last_listened_at')]

    operations = [
        migrations.AddField(
            model_name='playbackstate', name='varispeed',
            field=models.BooleanField(default=False),
        ),
    ]
