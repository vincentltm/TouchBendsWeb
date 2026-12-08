#!/usr/bin/env python3
"""Simple local HTTPS static server for TouchBendsWeb (enables AudioWorklet + Mic on LAN phones)."""
import http.server, ssl, os, functools

ROOT = os.path.dirname(os.path.abspath(__file__))
WEB_DIR = os.path.join(ROOT, "web")
CERT = os.path.join(ROOT, ".certs", "cert.pem")
KEY = os.path.join(ROOT, ".certs", "key.pem")
PORT = 8443

handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=WEB_DIR)
server = http.server.ThreadingHTTPServer(("0.0.0.0", PORT), handler)

ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
ctx.load_cert_chain(certfile=CERT, keyfile=KEY)
server.socket = ctx.wrap_socket(server.socket, server_side=True)

print(f"Serving TouchBends HTTPS on https://0.0.0.0:{PORT} (dir: {WEB_DIR})", flush=True)
server.serve_forever()
