from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [('tracks', '0008_track_genre')]
    operations = [
        migrations.AddField(
            model_name='stemjob', name='source_file',
            field=models.CharField(max_length=255, blank=True, default=''),
        ),
        migrations.AddConstraint(
            model_name='stemjob',
            constraint=models.UniqueConstraint(
                fields=['track', 'source_file'],
                condition=(models.Q(status__in=['queued', 'processing', 'ready'])
                           & ~models.Q(source_file='')),
                name='unique_stems_per_source',
            ),
        ),
    ]
