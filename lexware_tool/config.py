import os
from pathlib import Path


def load_env(path: str | Path = ".env") -> None:
    """Liest KEY=VALUE-Zeilen aus .env, ohne bestehende Umgebungsvariablen zu überschreiben."""
    p = Path(path)
    if not p.exists():
        return
    for line in p.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))
