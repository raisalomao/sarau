from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [('rooms', '0016_room_guests_can_change_tracks_and_more')]

    operations = [
        migrations.AddField(
            model_name='roommembership',
            name='last_listened_at',
            field=models.DateTimeField(blank=True, null=True),
        ),
    ]
