"""Inicializador local do Faixa para Windows."""
import ctypes
import json
import os
from pathlib import Path
import shutil
import subprocess
import time
import urllib.request
import webbrowser

root = Path(__file__).resolve().parent
http = urllib.request.build_opener(urllib.request.ProxyHandler({}))

def available(url):
    try:
        with http.open(url + "/health", timeout=0.6) as reply:
            if json.load(reply).get("service") != "spotify-lyrics-api":
                return False
        with http.open(url, timeout=1) as reply:
            return b'/studio.js' in reply.read()
    except (OSError, ValueError):
        return False

def main():
    for port in (3001, 3000, 3002):
        url = f"http://127.0.0.1:{port}"
        if available(url):
            webbrowser.open(url)
            return
    import socket
    with socket.socket() as probe:
        port = 3002 if probe.connect_ex(("127.0.0.1",3001)) == 0 else 3001
    url = f"http://127.0.0.1:{port}"
    node = shutil.which("node") or r"C:\Program Files\nodejs\node.exe"
    process = subprocess.Popen([node, "src/server.js"], cwd=root,
        env=dict(os.environ, HOST="127.0.0.1", PORT=str(port)),
        creationflags=subprocess.CREATE_NO_WINDOW,
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(40):
        time.sleep(.25)
        if available(url):
            webbrowser.open(url)
            return
        if process.poll() is not None:
            break
    raise RuntimeError()

if __name__ == "__main__":
    try:
        main()
    except Exception:
        ctypes.windll.user32.MessageBoxW(None, "Confira o Node.js e as portas locais 3001 e 3002.", "Faixa", 16)
