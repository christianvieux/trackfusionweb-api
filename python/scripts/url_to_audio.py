"""Convert a URL for the legacy worker and report the result file on stdout."""

import sys
import yt_dlp
import traceback
import os
import json
import urllib.parse

def sanitize_filename(filename):
    return urllib.parse.quote(filename)


def converted_file_path(download_path, output_format):
    base, _ = os.path.splitext(download_path)
    expected_path = f"{base}.{output_format}"
    if os.path.isfile(expected_path):
        return expected_path

    # Preserve the legacy fallback when the downloader leaves an M4A file.
    original_path = f"{base}.m4a"
    if not os.path.isfile(original_path):
        raise FileNotFoundError(f"File not found: {expected_path}")
    os.rename(original_path, expected_path)
    return expected_path


def download_audio(url, format, output_dir):
    proxy_url = os.getenv('YT_DLP_PROXY_URL')

    def progress_hook(progress):
        if progress['status'] == 'downloading':
            # The worker reads percentages and the RESULT_FILE marker from stdout.
            print(
                f"Downloading: {progress['_percent_str']} "
                f"at {progress['_speed_str']} ETA {progress['_eta_str']}",
                flush=True,
            )

    ydl_opts = {
        'format': 'bestaudio',
        'postprocessors': [{
            'key': 'FFmpegExtractAudio',
            'preferredcodec': format,
            'preferredquality': '192',
        }],
        'outtmpl': os.path.join(output_dir, '%(title)s.%(ext)s'),
        'noplaylist': True,
        'cachedir': False,
        'progress_hooks': [progress_hook],
    }

    try:
        if proxy_url:
            encoded_proxy_url = urllib.parse.quote(proxy_url, safe=":/@?")
            ydl_opts['proxy'] = encoded_proxy_url

        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            info = ydl.extract_info(url, download=True)
            expected_file_path = converted_file_path(ydl.prepare_filename(info), format)
            sanitized_filename = sanitize_filename(os.path.basename(expected_file_path))
            sanitized_file_path = os.path.join(output_dir, sanitized_filename)
            os.rename(expected_file_path, sanitized_file_path)

            result_file = os.path.join(output_dir, "result.json")
            result = {
                "title": info.get("title"),
                "file_path": sanitized_file_path,
                "file_name": sanitized_filename
            }

            with open(result_file, 'w') as f:
                json.dump(result, f)

            print(f"RESULT_FILE:{result_file}", flush=True)

    except yt_dlp.utils.DownloadError as e:
        print(f"ERROR:{str(e)}", file=sys.stderr, flush=True)
        sys.exit(1)
    except Exception as e:
        traceback.print_exc(file=sys.stderr)
        print(f"ERROR:{str(e)}", file=sys.stderr, flush=True)
        sys.exit(1)


if __name__ == "__main__":
    url = sys.argv[1]
    format = sys.argv[2]
    download_audio(url, format, sys.argv[3])
