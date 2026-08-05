from django.contrib import admin

from .models import StemJob, Track

admin.site.register(Track)
admin.site.register(StemJob)
