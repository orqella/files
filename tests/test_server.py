from __future__ import annotations

import importlib.util
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path


def load_server(home: str):
    os.environ["ORQELLA_HOST_HOME"] = home
    os.environ.setdefault("ORQELLA_MODULE_TOKEN", "test-token")
    path = Path(__file__).resolve().parent.parent / "backend" / "server.py"
    spec = importlib.util.spec_from_file_location("orqella_files_server", path)
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


class FilesServerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.home = Path(self.temp.name)
        (self.home / "Documents").mkdir()
        (self.home / "Documents" / "note.txt").write_text("hello")
        (self.home / "empty").mkdir()
        self.server = load_server(str(self.home))

    def tearDown(self):
        self.temp.cleanup()

    def test_rejects_traversal(self):
        with self.assertRaises(self.server.ApiError):
            self.server.resolve_path(str(self.home), "/../etc/passwd")
        with self.assertRaises(self.server.ApiError):
            self.server.resolve_path(str(self.home), "/Documents/../../etc")

    def test_lists_only_the_selected_root(self):
        listing = self.server.list_directory(str(self.home), "/", False)
        names = [entry["name"] for entry in listing["entries"]]
        self.assertIn("Documents", names)
        self.assertTrue(listing["entries"][0]["is_dir"])
        documents = self.server.list_directory(str(self.home), "/Documents", False)
        self.assertEqual(documents["entries"][0]["path"], "/Documents/note.txt")
        self.assertEqual(documents["entries"][0]["size"], 5)
        self.assertEqual(documents["entries"][0]["mime"], "text/plain")
        self.assertEqual(documents["parent"], "/")

    def test_large_directory_stops_at_entry_limit(self):
        big = self.home / "big"
        big.mkdir()
        for index in range(20):
            (big / f"file-{index:02d}.txt").write_text("x")
        self.server.MAX_ENTRIES = 3
        listing = self.server.list_directory(str(self.home), "/big", False)
        self.assertTrue(listing["truncated"])
        self.assertEqual(len(listing["entries"]), 3)

    def test_hides_dotfiles_by_default(self):
        (self.home / ".hidden").write_text("x")
        names = [entry["name"] for entry in self.server.list_directory(str(self.home), "/", False)["entries"]]
        self.assertNotIn(".hidden", names)
        names = [entry["name"] for entry in self.server.list_directory(str(self.home), "/", True)["entries"]]
        self.assertIn(".hidden", names)

    def test_hides_protected_paths_even_when_hidden_is_on(self):
        (self.home / ".ssh").mkdir()
        (self.home / ".ssh" / "id_ed25519").write_text("secret")
        names = [entry["name"] for entry in self.server.list_directory(str(self.home), "/", True)["entries"]]
        self.assertNotIn(".ssh", names)
        with self.assertRaises(self.server.ApiError):
            self.server.resolve_path(str(self.home), "/.ssh/id_ed25519")

    def test_archive_collects_directories_and_files(self):
        entries, total = self.server.collect_archive(
            str(self.home), ["/Documents", "/empty"]
        )
        names = [name for _, name, _ in entries]
        self.assertIn("Documents", names)
        self.assertIn("Documents/note.txt", names)
        self.assertEqual(total, 5)

    def test_range_parser(self):
        self.assertEqual(self.server.parse_range("bytes=0-4", 10), (0, 4, True))
        self.assertEqual(self.server.parse_range("bytes=5-", 10), (5, 9, True))
        self.assertEqual(self.server.parse_range("bytes=-3", 10), (7, 9, True))
        with self.assertRaises(self.server.ApiError):
            self.server.parse_range("bytes=20-30", 10)

    def test_previews_text_and_images(self):
        text = self.server.preview_payload(str(self.home), "/Documents/note.txt")
        self.assertEqual(text["kind"], "text")
        self.assertEqual(text["text"], "hello")
        image = self.home / "pixel.png"
        image.write_bytes(
            bytes.fromhex(
                "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4"
                "890000000d49444154789c6360000002000154a24f5f0000000049454e44ae42"
                "6082"
            )
        )
        result = self.server.preview_payload(str(self.home), "/pixel.png")
        self.assertEqual(result["kind"], "image")
        self.assertEqual(result["content_type"], "image/png")
        self.assertTrue(result["data"])

    def test_previews_unknown_files_as_text_and_rejects_binary(self):
        (self.home / "NOTES").write_text("no extension, still text\n")
        text = self.server.preview_payload(str(self.home), "/NOTES")
        self.assertEqual(text["kind"], "text")
        self.assertEqual(text["text"], "no extension, still text\n")
        self.assertEqual(text["content_type"], "text/plain")

        (self.home / "empty-file").write_text("")
        empty = self.server.preview_payload(str(self.home), "/empty-file")
        self.assertEqual(empty["kind"], "text")
        self.assertEqual(empty["text"], "")

        (self.home / "utf16.txt").write_bytes("hello".encode("utf-16"))
        utf16 = self.server.preview_payload(str(self.home), "/utf16.txt")
        self.assertEqual(utf16["kind"], "text")
        self.assertEqual(utf16["text"], "hello")

        (self.home / "blob.bin").write_bytes(b"hello\x00world")
        binary = self.server.preview_payload(str(self.home), "/blob.bin")
        self.assertEqual(binary["kind"], "none")
        self.assertEqual(binary["reason"], "binary")

        (self.home / "actually-text.bin").write_text("plain text in a .bin\n")
        text_bin = self.server.preview_payload(str(self.home), "/actually-text.bin")
        self.assertEqual(text_bin["kind"], "text")
        self.assertEqual(text_bin["text"], "plain text in a .bin\n")

        (self.home / "fake.txt").write_bytes(b"\x00\x01\x02")
        fake_text = self.server.preview_payload(str(self.home), "/fake.txt")
        self.assertEqual(fake_text["kind"], "none")
        self.assertEqual(fake_text["reason"], "binary")

        (self.home / "document.pdf").write_bytes(b"%PDF-1.7\n%\xe2\xe3\xcf\xd3\n")
        pdf = self.server.preview_payload(str(self.home), "/document.pdf")
        self.assertEqual(pdf["kind"], "none")
        self.assertEqual(pdf["reason"], "binary")

        (self.home / "control.dat").write_bytes(b"text\x01\x02\x03\x04")
        control = self.server.preview_payload(str(self.home), "/control.dat")
        self.assertEqual(control["kind"], "none")
        self.assertEqual(control["reason"], "binary")

    def test_thumbnail_cache_is_bounded(self):
        self.server.THUMB_DIR = self.home / "thumbs"
        self.server.THUMB_DIR.mkdir()
        self.server.THUMB_MAX_FILES = 3
        for index in range(6):
            path = self.server.THUMB_DIR / f"thumb{index}.jpg"
            path.write_bytes(b"x")
            os.utime(path, (1000 + index, 1000 + index))
        self.server._thumb_cleanup(now=2000)
        remaining = sorted(path.name for path in self.server.THUMB_DIR.iterdir())
        self.assertEqual(remaining, ["thumb3.jpg", "thumb4.jpg", "thumb5.jpg"])

    def test_thumbnail_falls_back_to_web_image_without_ffmpeg(self):
        self.server.THUMB_DIR = self.home / "thumbs"
        self.server.FFMPEG = None
        image = self.home / "pixel.png"
        image.write_bytes(
            bytes.fromhex(
                "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4"
                "890000000d49444154789c6360000002000154a24f5f0000000049454e44ae42"
                "6082"
            )
        )
        data, content_type = self.server.thumbnail_payload(str(self.home), "/pixel.png")
        self.assertEqual(content_type, "image/png")
        self.assertTrue(data.startswith(b"\x89PNG"))
        with self.assertRaises(self.server.ApiError):
            self.server.thumbnail_payload(str(self.home), "/Documents/note.txt")

    @unittest.skipUnless(shutil.which("ffmpeg"), "ffmpeg is not installed")
    def test_generates_and_caches_image_and_video_thumbnails(self):
        self.server.THUMB_DIR = self.home / "thumbs"
        image = self.home / "photo.jpg"
        subprocess.run(
            [
                shutil.which("ffmpeg"),
                "-hide_banner",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "testsrc=size=640x480:rate=1",
                "-frames:v",
                "1",
                "-y",
                str(image),
            ],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        data, content_type = self.server.thumbnail_payload(str(self.home), "/photo.jpg")
        self.assertEqual(content_type, "image/jpeg")
        self.assertTrue(data.startswith(b"\xff\xd8\xff"))
        cached = list(self.server.THUMB_DIR.glob("*.jpg"))
        self.assertEqual(len(cached), 1)
        again, _ = self.server.thumbnail_payload(str(self.home), "/photo.jpg")
        self.assertEqual(again, data)

        video = self.home / "clip.mp4"
        subprocess.run(
            [
                shutil.which("ffmpeg"),
                "-hide_banner",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "testsrc=size=320x240:rate=10",
                "-t",
                "2",
                "-c:v",
                "libx264",
                "-pix_fmt",
                "yuv420p",
                "-y",
                str(video),
            ],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        frame, frame_type = self.server.thumbnail_payload(str(self.home), "/clip.mp4")
        self.assertEqual(frame_type, "image/jpeg")
        self.assertTrue(frame.startswith(b"\xff\xd8\xff"))

        with self.assertRaises(self.server.ApiError):
            self.server.thumbnail_payload(str(self.home), "/Documents/note.txt")

    @unittest.skipUnless(
        shutil.which("ffmpeg") and shutil.which("ffprobe"),
        "ffmpeg and ffprobe are not installed",
    )
    def test_hls_playlist_and_on_demand_segment(self):
        video = self.home / "clip.mp4"
        subprocess.run(
            [
                shutil.which("ffmpeg"),
                "-hide_banner",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "testsrc=size=160x120:rate=10",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440",
                "-t",
                "1",
                "-c:v",
                "libx264",
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                "-y",
                str(video),
            ],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        self.server.HLS_DIR = Path(self.temp.name) / "hls"
        self.server.HLS_SESSIONS.clear()
        info = self.server._ensure_hls(str(self.home), "/clip.mp4")
        self.assertTrue(info["playlist"].endswith("/index.m3u8"))
        session = self.server.HLS_SESSIONS[info["sid"]]
        playlist = self.server._vod_playlist(session)
        self.assertIn("#EXTM3U", playlist)
        self.assertIn("seg00000.ts", playlist)
        self.assertTrue(self.server._generate_segment(session, 0))
        segment = session["dir"] / "seg00000.ts"
        self.assertGreater(segment.stat().st_size, 200)


if __name__ == "__main__":
    unittest.main()
