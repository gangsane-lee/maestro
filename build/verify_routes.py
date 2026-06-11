import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1] / "src"))

from maestro.web.main import app

for r in app.routes:
    if r.path.startswith("/api/missions"):
        methods = sorted(r.methods)[0] if getattr(r, "methods", None) else "WS"
        print(f"{methods} {r.path}")
