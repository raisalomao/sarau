from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [('tracks', '0007_alter_track_file')]
    operations = [migrations.AddField(
        model_name='track', name='genre',
        field=models.CharField(max_length=200, blank=True),
    )]
