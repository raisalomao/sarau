from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("rooms", "0015_room_guests_can_replace_tracks"),
    ]

    operations = [
        migrations.AddField(
            model_name="room",
            name="guests_can_change_tracks",
            field=models.BooleanField(default=True),
        ),
        migrations.AddField(
            model_name="room",
            name="show_uploader_avatars",
            field=models.BooleanField(default=True),
        ),
    ]
