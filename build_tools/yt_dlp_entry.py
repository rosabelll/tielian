import sys

from yt_dlp import main

if __name__ == "__main__":
    # PyInstaller's frozen stdio otherwise falls back to the Windows ANSI code
    # page (cp936 on Chinese systems), which breaks UTF-8 titles and file paths.
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass
    main()
