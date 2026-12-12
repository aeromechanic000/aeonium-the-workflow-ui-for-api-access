from pathlib import Path

from flask import Flask

from .library import Library
from .registry import Registry
from .routes import bp

ROOT = Path(__file__).resolve().parent.parent


def create_app(bind_host: str = "127.0.0.1", nodes_dir: Path | None = None,
               workflows_dir: Path | None = None) -> Flask:
    app = Flask(__name__)
    app.config.update(
        MAX_CONTENT_LENGTH=32 * 1024 * 1024,
        BIND_HOST=bind_host,
        WORKFLOWS_DIR=Path(workflows_dir or ROOT / "workflows"),
    )
    app.extensions["registry"] = Registry(Path(nodes_dir or ROOT / "nodes"))
    app.extensions["library"] = Library(app.config["WORKFLOWS_DIR"])
    app.register_blueprint(bp)
    return app
