import asyncio
import importlib.util
import json
import sys
import types
import unittest
from pathlib import Path


class LegacyReadOnlyTest(unittest.TestCase):
    def test_configured_adapter_forwards_only_canonical_domains_and_preserves_unrelated_reads(self):
        called = []

        async def original(scope, receive, send):
            called.append(("legacy", scope["path"]))

        async def canonical(scope, receive, send):
            called.append(("canonical", scope["path"]))

        module = types.ModuleType("app.main")
        module.app = original
        sys.modules["app.main"] = module
        source = Path(__file__).resolve().parents[3] / "docs/warehouse dan purchase/implementation/adapters/legacy_read_only.py"
        spec = importlib.util.spec_from_file_location("legacy_read_only", source)
        wrapper = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(wrapper)
        app = wrapper.LegacyReadOnly(original, canonical)

        async def run():
            for method, path in [("GET", "/sm/pr"), ("POST", "/sm/warehouse"),
                                 ("POST", "/sm/wo/extensions"), ("GET", "/health"),
                                 ("GET", "/sm/vendors"), ("POST", "/sm/vendors"),
                                 ("POST", "/sm/pr-unrelated")]:
                sent = []

                async def send(message):
                    sent.append(message)

                await app({"type": "http", "method": method, "path": path}, None, send)
                if path in {"/sm/vendors", "/sm/pr-unrelated"} and method == "POST":
                    self.assertEqual(sent[0]["status"], 409)

        asyncio.run(run())
        self.assertEqual(called, [("canonical", "/sm/pr"), ("canonical", "/sm/warehouse"),
                                  ("canonical", "/sm/wo/extensions"), ("canonical", "/health"),
                                  ("legacy", "/sm/vendors")])

    def test_reads_pass_through_and_mutations_never_reach_the_old_writer(self):
        called = []

        async def original(scope, receive, send):
            called.append(scope["method"])

        module = types.ModuleType("app.main")
        module.app = original
        sys.modules["app.main"] = module
        source = Path(__file__).resolve().parents[3] / "docs/warehouse dan purchase/implementation/adapters/legacy_read_only.py"
        spec = importlib.util.spec_from_file_location("legacy_read_only", source)
        wrapper = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(wrapper)

        async def run():
            for method in ["GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"]:
                sent = []

                async def send(message):
                    sent.append(message)

                await wrapper.app({"type": "http", "method": method}, None, send)
                if method in {"POST", "PUT", "PATCH", "DELETE"}:
                    self.assertEqual(sent[0]["status"], 409)
                    self.assertEqual(json.loads(sent[1]["body"])["errorCode"], "CANONICAL_CLIENT_REQUIRED")

        asyncio.run(run())
        self.assertEqual(called, ["GET", "HEAD", "OPTIONS"])


if __name__ == "__main__":
    unittest.main()
