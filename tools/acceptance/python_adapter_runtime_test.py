"""Exercise the optional FastAPI adapter without legacy services or real data.

Use an existing local FastAPI virtual environment; no packages are downloaded.
ASGI requests validate the app, and a temporary loopback server validates HTTP.
Only the reviewed adapter artifact is loaded, with an isolated origin configured.
"""

import asyncio
import json
import os
from pathlib import Path
import runpy
import sys
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import patch
import urllib.error
from urllib.parse import urlsplit


sys.dont_write_bytecode = True
ADAPTER = Path(__file__).resolve().parents[2] / (
    "docs/warehouse dan purchase/implementation/adapters/canonical_dev_adapter.py"
)
with patch.dict(os.environ, {
    "SMS_ISOLATED_DEV": "true",
    "SMS_CANONICAL_API_ORIGIN": "http://127.0.0.1:9",
}):
    adapter = runpy.run_path(str(ADAPTER))


async def asgi_request(app, method="GET", path="/health", headers=None, body=b"", chunks=None):
    uri = urlsplit(path)
    parts = list(chunks) if chunks is not None else [body]
    requests = [{"type": "http.request", "body": part, "more_body": i < len(parts) - 1}
                for i, part in enumerate(parts)]
    messages = []

    async def receive():
        return requests.pop(0) if requests else {"type": "http.disconnect"}

    async def send(message):
        messages.append(message)

    await app({
        "type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1",
        "scheme": "http", "method": method, "path": uri.path,
        "raw_path": uri.path.encode(), "root_path": "", "query_string": uri.query.encode(),
        "headers": [(key.lower().encode(), value.encode()) for key, value in (headers or {}).items()],
        "client": ("127.0.0.1", 12345), "server": ("127.0.0.1", 8093),
    }, receive, send)
    response = next(message for message in messages if message["type"] == "http.response.start")
    return response["status"], b"".join(message.get("body", b"") for message in messages
                                        if message["type"] == "http.response.body")


class AdapterRuntimeTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        environment = patch.dict(os.environ, {"SMS_ISOLATED_DEV": "true", "SMS_CANONICAL_ENVIRONMENT": ""})
        environment.start()
        self.addCleanup(environment.stop)
        self.calls = []

        def transport(*args):
            self.calls.append(args)
            return 201, b'{"success":true,"reqId":"SYNTHETIC-PR"}', "application/json"

        self.app = adapter["create_app"]("http://127.0.0.1:9", transport)
        self.headers = {"Authorization": "Bearer v1.synthetic-session.synthetic-signature",
                        "x-sm-device-id": "synthetic-test-device", "Content-Type": "application/json",
                        "Idempotency-Key": "synthetic-operation-001"}

    async def test_health_identifies_bun_without_forwarding(self):
        status, content = await asgi_request(self.app)
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(content), {"status": "ok", "mode": "isolated-development-adapter",
                                               "commandOwner": "bun"})
        self.assertEqual(self.calls, [])

    async def test_missing_authentication_never_forwards(self):
        for headers in ({}, {"Authorization": "Bearer synthetic"},
                        {"x-sm-device-id": "synthetic"},
                        {"Authorization": "Basic synthetic", "x-sm-device-id": "synthetic"}):
            with self.subTest(headers=headers):
                status, content = await asgi_request(self.app, "POST", "/sm/pr", headers)
                self.assertEqual((status, json.loads(content)["errorCode"]), (401, "INVALID_SESSION"))
        self.assertEqual(self.calls, [])

    async def test_unknown_domain_never_forwards(self):
        status, content = await asgi_request(self.app, "POST", "/sm/finance", self.headers)
        self.assertEqual((status, json.loads(content)["errorCode"]), (404, "NOT_FOUND"))
        self.assertEqual(self.calls, [])

    async def test_authenticated_body_and_idempotency_header_reach_canonical_owner(self):
        body = b'{"action":"create","operationKey":"synthetic-operation-001","notes":"synthetic"}'
        status, content = await asgi_request(self.app, "POST", "/sm/pr?divisionId=3", self.headers, body)
        self.assertEqual(status, 201)
        self.assertEqual(json.loads(content)["reqId"], "SYNTHETIC-PR")
        target, method, path, headers, forwarded_body = self.calls[0]
        self.assertEqual((target, method, path), ("http://127.0.0.1:9", "POST", "/sm/pr?divisionId=3"))
        self.assertEqual(headers, self.headers)
        self.assertEqual(forwarded_body, body)

    async def test_retries_preserve_command_identity_and_payload(self):
        body = b'{"action":"submit","reqId":"SYNTHETIC-PR"}'
        for _ in range(2):
            await asgi_request(self.app, "POST", "/sm/pr", self.headers, body)
        self.assertEqual(self.calls[0], self.calls[1])
        self.assertEqual(self.calls[0][3]["Idempotency-Key"], "synthetic-operation-001")

    async def test_only_command_headers_are_forwarded(self):
        headers = {**self.headers, "Cookie": "untrusted-cookie", "X-Forwarded-Host": "remote.invalid"}
        await asgi_request(self.app, "POST", "/sm/warehouse", headers)
        self.assertEqual(self.calls[0][3], self.headers)

    async def test_streamed_oversized_request_is_rejected_before_forwarding(self):
        status, content = await asgi_request(self.app, "POST", "/sm/warehouse", self.headers,
                                           chunks=[b"a" * 524_288, b"b" * 524_289])
        self.assertEqual((status, json.loads(content)["errorCode"]), (413, "REQUEST_TOO_LARGE"))
        self.assertEqual(self.calls, [])

    async def test_upstream_errors_remain_explicit(self):
        for status, code in ((403, "FORBIDDEN"), (409, "NATIVE_ACTION_UNAVAILABLE"),
                             (503, "DEPENDENCY_UNAVAILABLE")):
            with self.subTest(status=status):
                body = json.dumps({"success": False, "errorCode": code}).encode()
                app = adapter["create_app"]("http://127.0.0.1:9", lambda *args: (status, body, "application/json"))
                response = await asgi_request(app, "POST", "/sm/wov", self.headers)
                self.assertEqual(response, (status, body))

    async def test_legacy_bearer_is_never_treated_as_local_authority(self):
        calls = []

        def canonical_authentication(*args):
            calls.append(args)
            return 401, b'{"success":false,"errorCode":"INVALID_SESSION"}', "application/json"

        app = adapter["create_app"]("http://127.0.0.1:9", canonical_authentication)
        status, content = await asgi_request(app, "POST", "/sm/pr", {
            **self.headers, "Authorization": "Bearer session:SYNTHETIC-EMPLOYEE",
        })
        self.assertEqual((status, json.loads(content)["errorCode"]), (401, "INVALID_SESSION"))
        self.assertEqual(len(calls), 1)

    async def test_timeout_and_connection_failure_return_502(self):
        for error in (TimeoutError("synthetic timeout"), urllib.error.URLError("synthetic refusal")):
            with self.subTest(error=type(error).__name__):
                def unavailable(*args):
                    raise error

                app = adapter["create_app"]("http://127.0.0.1:9", unavailable)
                status, content = await asgi_request(app, "POST", "/sm/pr", self.headers)
                payload = json.loads(content)
                self.assertEqual((status, payload["errorCode"]), (502, "CANONICAL_API_UNAVAILABLE"))
                self.assertFalse(payload["success"])
                self.assertTrue(payload["message"])
                self.assertNotIn("data", payload)


class AdapterOriginTests(unittest.TestCase):
    def test_only_explicit_isolated_local_origins_are_accepted(self):
        for target in ("http://127.0.0.1:3203", "http://localhost:3203", "http://sms-api:3203"):
            with self.subTest(target=target), patch.dict(os.environ, {
                "SMS_ISOLATED_DEV": "true", "SMS_CANONICAL_API_ORIGIN": target,
            }):
                self.assertEqual(adapter["canonical_origin"](), target)

    def test_remote_or_malformed_origins_fail_before_app_creation(self):
        targets = ("https://127.0.0.1:3203", "http://remote.invalid:3203", "http://127.0.0.1",
                   "http://user:password@127.0.0.1:3203", "http://127.0.0.1:3203/api",
                   "http://127.0.0.1:3203?target=remote", "http://127.0.0.1:3203#fragment", "")
        for target in targets:
            with self.subTest(target=target), patch.dict(os.environ, {
                "SMS_ISOLATED_DEV": "true", "SMS_CANONICAL_API_ORIGIN": target,
            }):
                with self.assertRaisesRegex(RuntimeError, "REQUIRES_ISOLATED_LOCAL_ORIGIN"):
                    adapter["create_app"]()

    def test_missing_isolation_flag_fails_closed(self):
        with patch.dict(os.environ, {"SMS_ISOLATED_DEV": "false",
                                    "SMS_CANONICAL_API_ORIGIN": "http://127.0.0.1:3203"}):
            with self.assertRaisesRegex(RuntimeError, "REQUIRES_ISOLATED_LOCAL_ORIGIN"):
                adapter["create_app"]()

    def test_authorized_vps_gateway_requires_the_separate_development_guard(self):
        target = "https://system.stanleymarthin.com"
        with patch.dict(os.environ, {"SMS_CANONICAL_API_ORIGIN": target, "SMS_ISOLATED_DEV": "false",
                                    "SMS_CANONICAL_ENVIRONMENT": "development"}):
            self.assertEqual(adapter["canonical_origin"](), target)
            adapter["create_app"]()
        for environment in ("", "production", "testing", "Development"):
            with self.subTest(environment=environment), patch.dict(os.environ, {
                "SMS_CANONICAL_API_ORIGIN": target, "SMS_CANONICAL_ENVIRONMENT": environment,
                "SMS_ISOLATED_DEV": "true",
            }):
                with self.assertRaises(RuntimeError):
                    adapter["create_app"]()

    def test_development_guard_does_not_authorize_other_remote_targets(self):
        targets = ("https://remote.invalid", "http://system.stanleymarthin.com",
                   "https://system.stanleymarthin.com.remote.invalid", "https://remote.invalid@system.stanleymarthin.com",
                   "https://user:password@system.stanleymarthin.com", "https://@system.stanleymarthin.com",
                   "https://system.stanleymarthin.com:8443", "https://system.stanleymarthin.com/api",
                   "https://system.stanleymarthin.com?target=remote", "https://system.stanleymarthin.com#fragment",
                   "https://system.stanleymarthin.com:invalid", "https://system.stanleymarthin.com\n")
        for target in targets:
            with self.subTest(target=target), patch.dict(os.environ, {
                "SMS_CANONICAL_API_ORIGIN": target, "SMS_CANONICAL_ENVIRONMENT": "development",
                "SMS_ISOLATED_DEV": "true",
            }):
                with self.assertRaises(RuntimeError):
                    adapter["create_app"]()

    def test_explicit_constructor_origin_cannot_bypass_the_remote_guard(self):
        with patch.dict(os.environ, {"SMS_CANONICAL_ENVIRONMENT": "", "SMS_ISOLATED_DEV": "true"}):
            for target in ("https://system.stanleymarthin.com", "https://remote.invalid", "http://127.0.0.1:9/api"):
                with self.subTest(target=target), self.assertRaises(RuntimeError):
                    adapter["create_app"](target)


class VpsGatewayAdapterTests(unittest.IsolatedAsyncioTestCase):
    async def test_health_identifies_nonproduction_vps_and_commands_remain_transport_only(self):
        calls = []

        def transport(*args):
            calls.append(args)
            return 403, b'{"success":false,"errorCode":"FORBIDDEN"}', "application/json"

        with patch.dict(os.environ, {"SMS_CANONICAL_ENVIRONMENT": "development", "SMS_ISOLATED_DEV": "false"}):
            app = adapter["create_app"]("https://system.stanleymarthin.com", transport)
        status, content = await asgi_request(app)
        self.assertEqual((status, json.loads(content)), (200, {"status": "ok",
            "mode": "nonproduction-vps-development-adapter", "commandOwner": "bun"}))
        self.assertEqual(calls, [])
        headers = {"Authorization": "Bearer v1.synthetic-session.synthetic-signature",
                   "x-sm-device-id": "synthetic-vps-device", "Content-Type": "application/json",
                   "Idempotency-Key": "synthetic-vps-operation"}
        body = b'{"action":"submit","operationKey":"synthetic-vps-operation"}'
        status, content = await asgi_request(app, "POST", "/sm/pr", headers, body)
        self.assertEqual((status, json.loads(content)["errorCode"]), (403, "FORBIDDEN"))
        self.assertEqual(calls, [("https://system.stanleymarthin.com", "POST", "/sm/pr", headers, body)])


class LoopbackForwardingTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        environment = patch.dict(os.environ, {"SMS_ISOLATED_DEV": "true", "SMS_CANONICAL_ENVIRONMENT": ""})
        environment.start()
        self.addCleanup(environment.stop)

    async def test_real_http_forwarding_preserves_success_error_body_and_redirect_boundary(self):
        received = []

        class SyntheticOwner(BaseHTTPRequestHandler):
            def do_POST(self):
                body = self.rfile.read(int(self.headers.get("Content-Length", "0")))
                received.append((self.path, self.headers, body))
                code = 302 if self.path == "/sm/pr/redirect" else 409 if self.path == "/sm/pr/conflict" else 201
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                if code == 302:
                    self.send_header("Location", "http://remote.invalid/forbidden")
                self.end_headers()
                self.wfile.write(b'{"success":false,"errorCode":"SYNTHETIC_CONFLICT"}' if code == 409
                                 else b'{"success":true,"synthetic":true}')

            def log_message(self, *args):
                pass

        server = ThreadingHTTPServer(("127.0.0.1", 0), SyntheticOwner)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            app = adapter["create_app"](f"http://127.0.0.1:{server.server_port}")
            headers = {"Authorization": "Bearer synthetic-session", "x-sm-device-id": "synthetic-device",
                       "Idempotency-Key": "synthetic-loopback-retry", "Content-Type": "application/json"}
            body = b'{"action":"create","operationKey":"synthetic-loopback-retry"}'
            status, content = await asgi_request(app, "POST", "/sm/pr?synthetic=true", headers, body)
            self.assertEqual((status, json.loads(content)["synthetic"]), (201, True))
            self.assertEqual(received[0][0], "/sm/pr?synthetic=true")
            self.assertEqual(received[0][2], body)
            for name in ("Authorization", "x-sm-device-id", "Idempotency-Key"):
                self.assertEqual(received[0][1][name], headers[name])
            status, content = await asgi_request(app, "POST", "/sm/pr/conflict", headers, body)
            self.assertEqual((status, json.loads(content)["errorCode"]), (409, "SYNTHETIC_CONFLICT"))
            status, _ = await asgi_request(app, "POST", "/sm/pr/redirect", headers, body)
            self.assertEqual(status, 302)
            self.assertEqual(len(received), 3)
        finally:
            await asyncio.to_thread(server.shutdown)
            server.server_close()
            thread.join(timeout=2)

    async def test_forward_transport_has_bounded_timeout(self):
        class TimeoutOpener:
            def open(self, request, timeout):
                self.timeout = timeout
                raise TimeoutError("synthetic transport timeout")

        opener = TimeoutOpener()
        with patch("urllib.request.build_opener", return_value=opener):
            app = adapter["create_app"]("http://127.0.0.1:9")
            status, content = await asgi_request(app, "POST", "/sm/pr", {
                "Authorization": "Bearer synthetic-session", "x-sm-device-id": "synthetic-device",
            })
        self.assertEqual(opener.timeout, 10)
        self.assertEqual((status, json.loads(content)["errorCode"]), (502, "CANONICAL_API_UNAVAILABLE"))


if __name__ == "__main__":
    unittest.main(verbosity=2)
