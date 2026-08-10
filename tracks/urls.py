from rest_framework.routers import DefaultRouter

from .views import StemJobViewSet, TrackViewSet

router = DefaultRouter()
router.register(r'tracks', TrackViewSet, basename='track')
router.register(r'stem-jobs', StemJobViewSet, basename='stem-job')

urlpatterns = router.urls
