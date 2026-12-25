"""Records one real browser approval into vectors/good/chrome-virtual-es256.json.

Chrome's virtual authenticator (CDP WebAuthn) stands in for the fingerprint sensor.
Run through npm: npm run chrome -w @araxia/core   (it builds the bundle, serves it on 42030, then exits).
"""
import json
import sys
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

from playwright.sync_api import sync_playwright

bundle = Path(sys.argv[1]).read_text()
out = Path(sys.argv[2])
PORT = 42030
ORIGIN = f"http://localhost:{PORT}"

ACTION = {
    "v": 2, "kind": "pay", "for": "gate_local_1", "nonce": "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE",
    "asked": "2026-12-25T10:00:00Z", "until": "2026-12-25T10:05:00Z",
    "payee": "Maple Power", "amount": "42.00", "currency": "USD", "memo": "December electricity",
}


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        body, kind = (bundle, "text/javascript") if self.path == "/araxia.js" else ('<script src="/araxia.js"></script>', "text/html")
        self.send_response(200)
        self.send_header("content-type", kind)
        self.end_headers()
        self.wfile.write(body.encode())

    def log_message(self, *args):
        pass


server = HTTPServer(("127.0.0.1", PORT), Handler)
threading.Thread(target=server.serve_forever, daemon=True).start()

PAGE_JS = """
async (action) => {
  const a = araxia;
  const reg = await navigator.credentials.create({ publicKey: a.creationOptions({
    rpId: 'localhost', rpName: 'Araxia test', challenge: a.randomBytes(32), userId: a.randomBytes(16), userName: 'test key' }) });
  const registration = a.readRegistration(reg);
  // the challenge we asked for is inside the client data the browser built
  const asked = a.fromB64u(registration.clientDataJSON);
  const chal = JSON.parse(new TextDecoder().decode(asked)).challenge;
  const key = await a.pinFromRegistration(registration, { challenge: a.fromB64u(chal), rpIds: ['localhost'], origins: [location.origin] });
  const challenge = await a.challengeFor(action);
  const got = await navigator.credentials.get({ publicKey: a.requestOptions('localhost', challenge, key.credentialId) });
  const r = got.response;
  const response = {
    credentialId: a.toB64u(new Uint8Array(got.rawId)),
    authenticatorData: a.toB64u(new Uint8Array(r.authenticatorData)),
    clientDataJSON: a.toB64u(new Uint8Array(r.clientDataJSON)),
    signature: a.toB64u(new Uint8Array(r.signature)),
  };
  return { key, receipt: a.encodeReceipt({ action, response }), clientData: new TextDecoder().decode(r.clientDataJSON) };
}
"""

with sync_playwright() as p:
    browser = p.chromium.launch(headless=True)
    version = browser.version
    page = browser.new_page()
    cdp = page.context.new_cdp_session(page)
    cdp.send("WebAuthn.enable")
    cdp.send("WebAuthn.addVirtualAuthenticator", {"options": {
        "protocol": "ctap2", "transport": "internal", "hasResidentKey": False,
        "hasUserVerification": True, "isUserVerified": True, "automaticPresenceSimulation": True}})
    page.goto(ORIGIN + "/")
    result = page.evaluate(PAGE_JS, ACTION)
    browser.close()
server.shutdown()

vector = {
    "name": "chrome-virtual-es256-pay",
    "description": f"Made in a real browser (Chromium {version}) with its virtual authenticator, origin {ORIGIN}. Shows that real browser output is accepted.",
    "expect": {"ok": True, "fails": []},
    "receipt": result["receipt"],
    "input": {"expected": ACTION, "keys": [result["key"]], "rpIds": ["localhost"], "origins": [ORIGIN], "now": "2026-12-25T10:00:30Z"},
    "browserClientData": result["clientData"],
}
out.write_text(json.dumps(vector, indent=2) + "\n")
print("wrote", out, "browser", version, "alg", result["key"]["alg"])
