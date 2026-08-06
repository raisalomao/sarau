"""
Settings do sarau_project.

Tudo que muda entre a sua máquina e um servidor de verdade sai do
ambiente (.env / variáveis de ambiente). Sem nenhuma variável definida, o
projeto continua subindo em modo dev exatamente como antes:
sqlite + channel layer em memória + DEBUG ligado.

Variáveis relevantes:
    DJANGO_SECRET_KEY, DJANGO_DEBUG, DJANGO_ALLOWED_HOSTS,
    DJANGO_CSRF_TRUSTED_ORIGINS, CORS_ALLOWED_ORIGINS,
    DATABASE_URL (postgres://...), REDIS_URL,
    SARAU_MAX_UPLOAD_MB
"""
import os
from pathlib import Path
from urllib.parse import urlparse

from dotenv import load_dotenv

load_dotenv()

BASE_DIR = Path(__file__).resolve().parent.parent


def env_bool(name, default=False):
    raw = os.environ.get(name)
    if raw is None:
        return default
    return raw.strip().lower() in ('1', 'true', 'yes', 'on')


def env_list(name, default=None):
    raw = os.environ.get(name, '')
    values = [item.strip() for item in raw.split(',') if item.strip()]
    return values or (default or [])


DEBUG = env_bool('DJANGO_DEBUG', True)

# Em produção a chave TEM que vir do ambiente. O fallback existe só pro
# dev local não precisar de setup nenhum.
SECRET_KEY = os.environ.get(
    'DJANGO_SECRET_KEY',
    'django-insecure-=9z1&1)17q#m#p3%pe#_m#bduu7-=(jspd#)d^67*x#-fxq1eq',
)
if not DEBUG and SECRET_KEY.startswith('django-insecure-'):
    raise RuntimeError('Defina DJANGO_SECRET_KEY antes de rodar com DJANGO_DEBUG=0.')

# Em dev libera qualquer host (útil pra abrir do celular na mesma rede).
ALLOWED_HOSTS = ['*'] if DEBUG else env_list('DJANGO_ALLOWED_HOSTS')
CSRF_TRUSTED_ORIGINS = env_list('DJANGO_CSRF_TRUSTED_ORIGINS')


INSTALLED_APPS = [
    'daphne',  # antes de staticfiles p/ o runserver usar ASGI
    'django.contrib.admin',
    'django.contrib.auth',
    'django.contrib.contenttypes',
    'django.contrib.sessions',
    'django.contrib.messages',
    'django.contrib.staticfiles',
    'django.contrib.humanize',
    'django.contrib.sites',

    # third-party
    'rest_framework',
    'channels',
    'corsheaders',

    'allauth',
    'allauth.account',
    'allauth.socialaccount',
    'allauth.socialaccount.providers.google',
    'allauth.socialaccount.providers.apple',

    # apps do Sarau
    'accounts',
    'rooms',
    'tracks',
]

SITE_ID = 1

MIDDLEWARE = [
    'corsheaders.middleware.CorsMiddleware',
    'django.middleware.security.SecurityMiddleware',
    'django.contrib.sessions.middleware.SessionMiddleware',
    'django.middleware.common.CommonMiddleware',
    # GZip que pula mídia: comprimir áudio troca o Content-Length por
    # chunked e quebra o Range — e sem Range o <audio> não busca (a faixa
    # reinicia a cada clique na waveform). Ver sarau_project/middleware.py.
    'sarau_project.middleware.SmartGZipMiddleware',
    'django.middleware.csrf.CsrfViewMiddleware',
    'django.contrib.auth.middleware.AuthenticationMiddleware',
    'allauth.account.middleware.AccountMiddleware',
    'django.contrib.messages.middleware.MessageMiddleware',
    'django.middleware.clickjacking.XFrameOptionsMiddleware',
]

AUTHENTICATION_BACKENDS = [
    'django.contrib.auth.backends.ModelBackend',
    'allauth.account.auth_backends.AuthenticationBackend',
]

# --- login social ---
SOCIALACCOUNT_PROVIDERS = {
    'google': {
        'APP': {
            'client_id': os.environ.get('GOOGLE_CLIENT_ID', ''),
            'secret': os.environ.get('GOOGLE_CLIENT_SECRET', ''),
            'key': '',
        },
        'SCOPE': ['profile', 'email'],
    },
    'apple': {
        'APP': {
            'client_id': os.environ.get('APPLE_CLIENT_ID', ''),
            'secret': os.environ.get('APPLE_CLIENT_SECRET', ''),
            'key': os.environ.get('APPLE_KEY_ID', ''),
            'settings': {
                'certificate_key': os.environ.get('APPLE_PRIVATE_KEY', ''),
            },
        },
    },
}

ACCOUNT_EMAIL_VERIFICATION = 'none'
SOCIALACCOUNT_LOGIN_ON_GET = True
SOCIALACCOUNT_AUTO_SIGNUP = True

# --- ASGI / Channels ---
ASGI_APPLICATION = 'sarau_project.asgi.application'

REDIS_URL = os.environ.get('REDIS_URL')

if REDIS_URL:
    CHANNEL_LAYERS = {
        'default': {
            'BACKEND': 'channels_redis.core.RedisChannelLayer',
            'CONFIG': {
                'hosts': [REDIS_URL],
                'capacity': 2000,       # mensagens em fila por canal
                'expiry': 30,
            },
        },
    }
else:
    # sem Redis: layer em memória. Só funciona com UM processo — é dev.
    CHANNEL_LAYERS = {
        'default': {'BACKEND': 'channels.layers.InMemoryChannelLayer'},
    }

# --- Cache ---
if REDIS_URL:
    CACHES = {
        'default': {
            'BACKEND': 'django.core.cache.backends.redis.RedisCache',
            'LOCATION': REDIS_URL,
        },
    }
else:
    CACHES = {
        'default': {
            'BACKEND': 'django.core.cache.backends.locmem.LocMemCache',
            'LOCATION': 'sarau-local',
        },
    }

# --- Celery ---
CELERY_BROKER_URL = REDIS_URL or 'redis://127.0.0.1:6379/1'
CELERY_RESULT_BACKEND = CELERY_BROKER_URL
CELERY_ACCEPT_CONTENT = ['json']
CELERY_TASK_SERIALIZER = 'json'
CELERY_RESULT_SERIALIZER = 'json'
CELERY_BROKER_CONNECTION_RETRY_ON_STARTUP = True
# upload não pode ficar esperando o broker responder pra sempre
CELERY_BROKER_TRANSPORT_OPTIONS = {'socket_timeout': 2, 'socket_connect_timeout': 2}

# NINGUÉM LÊ O RESULTADO DE UMA TASK aqui: quem chama `process_track` e
# `separate_stems` ignora o retorno e acompanha o progresso pelo banco
# (`Track.status`, `StemJob.status`). Dizer isso ao Celery não é uma
# afinação — é o que impede o upload de travar.
#
# Sem `ignore_result`, todo `.delay()` abre uma conexão com o BACKEND DE
# RESULTADO antes de publicar, e o backend de resultado do Redis não usa os
# tempos-limite do broker ali em cima: ele tem política própria, de 20
# tentativas com 1 segundo entre elas. Com o Redis fora do ar isso segurava
# a requisição de upload por VINTE SEGUNDOS antes de o `except` lá em
# tracks/views.py enfim ver a exceção — e, no fim, deixava a aplicação
# Celery do processo em estado quebrado ("must be restarted"). Era o 500
# intermitente do upload: dois arquivos em paralelo, vinte segundos cada
# um, e o navegador desistia antes do servidor responder.
CELERY_TASK_IGNORE_RESULT = True
# e, se alguma task um dia precisar de resultado, que ela falhe rápido
CELERY_RESULT_BACKEND_TRANSPORT_OPTIONS = {
    'socket_timeout': 2,
    'socket_connect_timeout': 2,
    'retry_policy': {'max_retries': 1},
}

CELERY_TASK_ACKS_LATE = True
CELERY_WORKER_PREFETCH_MULTIPLIER = 1  # tarefas longas (stems) não engasgam a fila

# Stems: pesos residentes e uma passada, priorizando latência. A fila padrão
# mantém compatibilidade; em produção use SARAU_STEMS_QUEUE=stems e worker próprio.
SARAU_STEMS_QUEUE = os.environ.get('SARAU_STEMS_QUEUE', 'celery')
SARAU_STEMS_MODEL = os.environ.get('SARAU_STEMS_MODEL', 'htdemucs')
SARAU_STEMS_DEVICE = os.environ.get('SARAU_STEMS_DEVICE', 'auto')
SARAU_STEMS_CPU_THREADS = int(os.environ.get('SARAU_STEMS_CPU_THREADS', min(4, os.cpu_count() or 1)))
SARAU_STEMS_SHIFTS = int(os.environ.get('SARAU_STEMS_SHIFTS', '0'))
SARAU_STEMS_OVERLAP = float(os.environ.get('SARAU_STEMS_OVERLAP', '0.1'))
SARAU_STEMS_TIMEOUT = int(os.environ.get('SARAU_STEMS_TIMEOUT', '1800'))
SARAU_STEMS_ZIP_LEVEL = int(os.environ.get('SARAU_STEMS_ZIP_LEVEL', '1'))
CELERY_TASK_ROUTES = {'tracks.tasks.separate_stems': {'queue': SARAU_STEMS_QUEUE}}
CELERY_TASK_ANNOTATIONS = {
    'tracks.tasks.separate_stems': {'time_limit': SARAU_STEMS_TIMEOUT + 60},
}

# --- DRF ---
REST_FRAMEWORK = {
    'DEFAULT_AUTHENTICATION_CLASSES': [
        'rest_framework.authentication.SessionAuthentication',
        'rest_framework.authentication.TokenAuthentication',
    ],
    'DEFAULT_PERMISSION_CLASSES': [
        'rest_framework.permissions.IsAuthenticated',
    ],
    'DEFAULT_THROTTLE_RATES': {
        # separação de stems é caríssima (Demucs): segura o gatilho
        'stems': '20/hour',
    },
}

# --- CORS ---
if DEBUG:
    CORS_ALLOW_ALL_ORIGINS = True
else:
    CORS_ALLOW_ALL_ORIGINS = False
    CORS_ALLOWED_ORIGINS = env_list('CORS_ALLOWED_ORIGINS')
CORS_ALLOW_CREDENTIALS = True

# --- upload de faixas ---
SARAU_MAX_TRACK_UPLOAD_BYTES = int(os.environ.get('SARAU_MAX_UPLOAD_MB', '200')) * 1024 * 1024
# acima disso o Django escreve em arquivo temporário em vez de segurar na
# RAM — importante com vários uploads simultâneos
FILE_UPLOAD_MAX_MEMORY_SIZE = 5 * 1024 * 1024
DATA_UPLOAD_MAX_MEMORY_SIZE = SARAU_MAX_TRACK_UPLOAD_BYTES + (5 * 1024 * 1024)

MEDIA_URL = '/media/'
MEDIA_ROOT = BASE_DIR / 'media'

ROOT_URLCONF = 'sarau_project.urls'

TEMPLATES = [
    {
        'BACKEND': 'django.template.backends.django.DjangoTemplates',
        # base.html e outros templates que não pertencem a um app só
        'DIRS': [BASE_DIR / 'templates'],
        'APP_DIRS': True,
        'OPTIONS': {
            'context_processors': [
                'django.template.context_processors.request',
                'django.contrib.auth.context_processors.auth',
                'django.contrib.messages.context_processors.messages',
            ],
        },
    },
]

WSGI_APPLICATION = 'sarau_project.wsgi.application'


# --- banco ---
def database_from_url(url):
    parsed = urlparse(url)
    engines = {
        'postgres': 'django.db.backends.postgresql',
        'postgresql': 'django.db.backends.postgresql',
        'mysql': 'django.db.backends.mysql',
    }
    engine = engines.get(parsed.scheme)
    if not engine:
        raise RuntimeError(f'DATABASE_URL com esquema não suportado: {parsed.scheme}')
    return {
        'ENGINE': engine,
        'NAME': parsed.path.lstrip('/'),
        'USER': parsed.username or '',
        'PASSWORD': parsed.password or '',
        'HOST': parsed.hostname or '',
        'PORT': str(parsed.port or ''),
        'CONN_MAX_AGE': 60,          # reaproveita conexão entre requests
        'CONN_HEALTH_CHECKS': True,
    }


DATABASE_URL = os.environ.get('DATABASE_URL')
if DATABASE_URL:
    DATABASES = {'default': database_from_url(DATABASE_URL)}
else:
    DATABASES = {
        'default': {
            'ENGINE': 'django.db.backends.sqlite3',
            'NAME': BASE_DIR / 'db.sqlite3',
            # WAL + timeout: sem isso, um upload concorrente com o
            # WebSocket dá "database is locked" no sqlite
            'OPTIONS': {'timeout': 20, 'init_command': 'PRAGMA journal_mode=WAL;'},
        }
    }


AUTH_PASSWORD_VALIDATORS = [
    {'NAME': 'django.contrib.auth.password_validation.UserAttributeSimilarityValidator'},
    {'NAME': 'django.contrib.auth.password_validation.MinimumLengthValidator'},
    {'NAME': 'django.contrib.auth.password_validation.CommonPasswordValidator'},
    {'NAME': 'django.contrib.auth.password_validation.NumericPasswordValidator'},
]


# --- i18n ---
LANGUAGE_CODE = 'pt-br'
TIME_ZONE = os.environ.get('DJANGO_TIME_ZONE', 'America/Sao_Paulo')
USE_I18N = True
USE_TZ = True


# --- arquivos estáticos ---
STATIC_URL = 'static/'
STATICFILES_DIRS = [BASE_DIR / 'static']
STATIC_ROOT = BASE_DIR / 'staticfiles'   # destino do collectstatic

STORAGES = {
    'default': {'BACKEND': 'django.core.files.storage.FileSystemStorage'},
    'staticfiles': {
        'BACKEND': (
            'django.contrib.staticfiles.storage.StaticFilesStorage' if DEBUG
            else 'django.contrib.staticfiles.storage.ManifestStaticFilesStorage'
        ),
    },
}

LOGIN_URL = '/login/'
LOGIN_REDIRECT_URL = '/rooms/'

DEFAULT_AUTO_FIELD = 'django.db.models.BigAutoField'

# --- sessão / segurança ---
SESSION_COOKIE_HTTPONLY = True
SESSION_COOKIE_SAMESITE = 'Lax'
CSRF_COOKIE_SAMESITE = 'Lax'
X_FRAME_OPTIONS = 'DENY'

if not DEBUG:
    SECURE_SSL_REDIRECT = env_bool('DJANGO_SECURE_SSL_REDIRECT', True)
    SESSION_COOKIE_SECURE = True
    CSRF_COOKIE_SECURE = True
    SECURE_HSTS_SECONDS = 60 * 60 * 24 * 30
    SECURE_HSTS_INCLUDE_SUBDOMAINS = True
    SECURE_CONTENT_TYPE_NOSNIFF = True
    SECURE_REFERRER_POLICY = 'same-origin'
    SECURE_PROXY_SSL_HEADER = ('HTTP_X_FORWARDED_PROTO', 'https')

LOGGING = {
    'version': 1,
    'disable_existing_loggers': False,
    'formatters': {
        'simple': {'format': '[{asctime}] {levelname} {name}: {message}', 'style': '{'},
    },
    'handlers': {
        'console': {'class': 'logging.StreamHandler', 'formatter': 'simple'},
    },
    'root': {'handlers': ['console'], 'level': 'INFO'},
    'loggers': {
        'django.db.backends': {'level': 'WARNING'},
        'sarau': {'handlers': ['console'], 'level': 'DEBUG' if DEBUG else 'INFO', 'propagate': False},
    },
}
