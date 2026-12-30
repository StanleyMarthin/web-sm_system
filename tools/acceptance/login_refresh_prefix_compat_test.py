"""Verify legacy refresh-token revocation on the existing Python 3.8 runtime."""

import ast
from pathlib import Path
import unittest


SOURCE = Path(__file__).resolve().parents[3] / "be_sms/sm_login/app/main.py"


class Python38String(str):
    def removeprefix(self, prefix):
        raise AttributeError("'str' object has no attribute 'removeprefix'")


class FakeRedis:
    def __init__(self, indexed=()):
        self.indexed = set(indexed)
        self.deleted = []
        self.scans = 0

    def smembers(self, key):
        return self.indexed

    def scan_iter(self, **options):
        self.scans += 1
        return map(Python38String, ["refresh:employee:OTHER", "refresh:owned",
                                    "refresh:foreign", "refresh:refresh:nested", "refresh:missing"])

    def delete(self, key):
        self.deleted.append(key)
        return 0 if key.startswith("refresh:employee:") else 1


def revoke_function(client):
    tree = ast.parse(SOURCE.read_text())
    node = next(n for n in tree.body if isinstance(n, ast.FunctionDef)
                and n.name == "_revoke_employee_refresh_tokens")
    node.decorator_list = []
    payloads = {"owned": {"employeeId": "syn-owner"}, "foreign": {"employeeId": "OTHER"},
                "refresh:nested": {"employeeId": "SYN-OWNER"}}
    namespace = {"redis_client": client, "_refresh_index_key": lambda e: "refresh:employee:" + e,
                 "_refresh_key": lambda t: "refresh:" + t,
                 "_load_refresh_payload": lambda t: payloads.get(t)}
    exec(compile(ast.Module(body=[node], type_ignores=[]), str(SOURCE), "exec"), namespace)
    return namespace["_revoke_employee_refresh_tokens"]


class RefreshPrefixCompatibilityTests(unittest.TestCase):
    def test_unindexed_refresh_recovery_only_revokes_matching_employee_on_python38(self):
        client = FakeRedis()
        self.assertEqual(revoke_function(client)("SYN-OWNER"), 2)
        self.assertEqual(set(client.deleted), {"refresh:owned", "refresh:refresh:nested",
                                               "refresh:employee:SYN-OWNER"})
        self.assertEqual(client.scans, 1)

    def test_indexed_refresh_does_not_scan_or_touch_other_employees(self):
        client = FakeRedis(["indexed-owned"])
        self.assertEqual(revoke_function(client)("SYN-OWNER"), 1)
        self.assertEqual(client.deleted, ["refresh:indexed-owned", "refresh:employee:SYN-OWNER"])
        self.assertEqual(client.scans, 0)


if __name__ == "__main__":
    unittest.main()
