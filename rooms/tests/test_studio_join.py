from django.test import SimpleTestCase

from rooms.services.studio import sanitize_clip, sanitize_session


class JoinedCutsTests(SimpleTestCase):
    def test_joined_intervals_must_be_deleted_and_are_merged(self):
        result = sanitize_clip({
            'cuts': [[1000, 2000], [4000, 6000]],
            'joined_cuts': [[0, 1500], [1400, 5000], [4900, 9000]],
        })
        self.assertEqual(result['joined_cuts'], result['cuts'])

    def test_old_sessions_keep_the_silent_gaps(self):
        self.assertEqual(sanitize_clip({'cuts': [[1000, 2000]]})['joined_cuts'], [])

    def test_partial_join_survives_round_trip_and_new_cuts_remain_unjoined(self):
        settings = {'base': {'cuts': [[1000, 2000], [3000, 4000]],
                             'joined_cuts': [[1000, 2000]]}}
        first = sanitize_session(settings)
        self.assertEqual(sanitize_session(first), first)
        self.assertEqual(first['base']['joined_cuts'], [{'start_ms': 1000, 'end_ms': 2000}])

    def test_invalid_join_cannot_remove_uncut_audio(self):
        for value in (None, True, 'all', [{'start_ms': 0, 'end_ms': 9000000}]):
            self.assertEqual(sanitize_clip({'joined_cuts': value})['joined_cuts'], [])
