"""Genres from file tags, with explicit genre words as a fallback for untagged tracks."""
import re
import unicodedata


def normalize_search(value):
    return ''.join(c for c in unicodedata.normalize('NFKD', str(value or ''))
                   if not unicodedata.combining(c)).casefold()


GENRES = {
    'trap': 'Trap', 'rap': 'Rap', 'sertanejo': 'Sertanejo', 'forro': 'Forró',
    'funk': 'Funk', 'hip-hop': 'Hip hop', 'pop': 'Pop', 'rock': 'Rock',
    'pagode': 'Pagode', 'samba': 'Samba', 'mpb': 'MPB', 'reggae': 'Reggae',
    'gospel': 'Gospel', 'jazz': 'Jazz', 'blues': 'Blues', 'eletronica': 'Eletrônica',
    'rnb': 'R&B', 'lo-fi': 'Lo-fi', 'piseiro': 'Piseiro', 'bossa-nova': 'Bossa nova',
    'country': 'Country', 'metal': 'Metal', 'classica': 'Clássica',
}
ALIASES = {'hip hop': 'hip-hop', 'hiphop': 'hip-hop', 'r&b': 'rnb',
           'rhythm and blues': 'rnb', 'lo fi': 'lo-fi', 'lofi': 'lo-fi',
           'electronic': 'eletronica', 'electronica': 'eletronica',
           'classical': 'classica', 'bossa nova': 'bossa-nova'}


def track_genres(track):
    if track.genre:
        result = {}
        for raw in re.split(r'[;,/|]', track.genre):
            name = normalize_search(raw).strip()
            slug = ALIASES.get(name, name.replace(' ', '-'))
            slug = re.sub(r'[^a-z0-9-]', '', slug)
            if slug:
                result[slug] = GENRES.get(slug, raw.strip()[:60])
        return result
    # Don't guess from artist, BPM or key: only explicit genre words in the
    # title/filename. Unknown tracks remain searchable without a genre filter.
    words = normalize_search(f'{track.title} {track.file.name.rsplit("/", 1)[-1]}').replace('_', ' ')
    result = {}
    for word, slug in [(key, key) for key in GENRES] + list(ALIASES.items()):
        if re.search(r'(?<!\w)' + re.escape(word) + r'(?!\w)', words):
            result[slug] = GENRES[slug]
    return result


def genre_from_audio(audio):
    """Mutagen easy tags (MP3/FLAC/MP4) and ID3 tags (WAV/AIFF)."""
    if audio is None:
        return ''
    tags = audio.tags
    if not tags:
        return ''
    values = tags.get('genre') or tags.get('TCON') or []
    if hasattr(values, 'text'):
        values = values.text
    if isinstance(values, str):
        values = [values]
    return '; '.join(str(value).strip() for value in values if str(value).strip())[:200]
