"""Aeonium launcher:  uv run main.py [--host 127.0.0.1] [--port 10987]"""
import argparse

from aeonium import create_app


def main() -> None:
    parser = argparse.ArgumentParser(description="Aeonium - card-based API workflows")
    parser.add_argument("--host", default="127.0.0.1", help="address to bind (default: %(default)s)")
    parser.add_argument("--port", type=int, default=10987, help="port to listen on (default: %(default)s)")
    parser.add_argument("--debug", action="store_true", help="Flask debug mode (loopback only)")
    args = parser.parse_args()

    loopback = args.host in ("127.0.0.1", "localhost", "::1")
    if args.debug and not loopback:
        parser.error("--debug is only allowed on a loopback address")
    if not loopback:
        print("WARNING: Aeonium has no login. Anyone who can reach this port can run workflows, "
              "including ones that use your API key environment variables.")

    app = create_app(bind_host=args.host)
    app.run(host=args.host, port=args.port, debug=args.debug, threaded=True)


if __name__ == "__main__":
    main()
