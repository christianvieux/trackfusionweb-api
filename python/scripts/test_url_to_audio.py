import tempfile
import unittest
from pathlib import Path

from url_to_audio import converted_file_path


class ConvertedFileTest(unittest.TestCase):
    def test_uses_requested_file_before_m4a_fallback(self):
        with tempfile.TemporaryDirectory() as directory:
            original = Path(directory, "demo.m4a")
            converted = original.with_suffix(".mp3")
            original.write_bytes(b"original")
            converted.write_bytes(b"converted")

            result = converted_file_path(str(original), "mp3")

            self.assertEqual(Path(result).read_bytes(), b"converted")
            self.assertTrue(original.exists())

    def test_renames_remaining_m4a_for_legacy_jobs(self):
        for output_format in ("aac", "mp3"):
            with self.subTest(output_format=output_format), tempfile.TemporaryDirectory() as directory:
                original = Path(directory, "demo.m4a")
                original.write_bytes(b"original")

                result = converted_file_path(str(original), output_format)

                self.assertEqual(Path(result), original.with_suffix("." + output_format))
                self.assertEqual(Path(result).read_bytes(), b"original")
                self.assertFalse(original.exists())

    def test_reports_missing_conversion(self):
        with tempfile.TemporaryDirectory() as directory:
            with self.assertRaises(FileNotFoundError):
                converted_file_path(str(Path(directory, "missing.webm")), "mp3")
