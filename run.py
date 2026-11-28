"""Запуск одной командой: python run.py  (откроет браузер автоматически)."""
from __future__ import annotations

import argparse
import socket
import sys
import threading
import time
import webbrowser
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))


def free_port(start: int) -> int:
    for port in range(start, start + 50):
        with socket.socket() as s:
            if s.connect_ex(("127.0.0.1", port)) != 0:
                return port
    raise RuntimeError("Не найден свободный порт")


def main() -> None:
    ap = argparse.ArgumentParser(description="Трекер подписок и скрытых трат")
    ap.add_argument("--port", type=int, default=8000)
    ap.add_argument("--no-browser", action="store_true", help="не открывать браузер")
    args = ap.parse_args()

    try:
        import uvicorn
    except ImportError:
        sys.exit("Не установлены зависимости. Выполните: pip install -r requirements.txt")

    port = free_port(args.port)
    url = f"http://127.0.0.1:{port}"
    print(f"\n  Трекер подписок запущен: {url}\n  Данные не покидают этот компьютер. Остановить: Ctrl+C\n")
    if not args.no_browser:
        threading.Thread(target=lambda: (time.sleep(1.2), webbrowser.open(url)), daemon=True).start()
    # Слушаем только localhost — приложение недоступно из сети.
    uvicorn.run("backend.main:app", host="127.0.0.1", port=port, log_level="warning")


if __name__ == "__main__":
    main()
