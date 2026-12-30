"""Test existing upstream native auth without importing credentials or connecting services."""

import ast
import asyncio
import json
from pathlib import Path
from typing import Optional
import unittest
import tempfile
import runpy
from unittest.mock import Mock

import bcrypt
from fastapi import Header
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
import pymysql
import redis


SOURCE = Path(__file__).resolve().parents[3] / "be_sms/sm_login/app/main.py"


class GuardedUpstreamLauncherTests(unittest.TestCase):
    def test_launch_config_rejects_real_target_and_unisolated_ports(self):
        launcher = runpy.run_path(str(Path(__file__).with_name("native-upstream-server.py")))
        config = {"project": "smsystem-local", "mysqlPort": 13306, "redisPort": 16379,
                  "serverUuid": "b96413a1-edd0-11f1-b28c-3a033cba0079",
                  "rootPassword": "0" * 48, "sessionSecret": "0" * 64}
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "config.json"
            path.write_text(json.dumps(config))
            self.assertEqual(launcher["load_config"](path), config)
            for patch in [{"mysqlPort": 3306}, {"redisPort": 6379}, {"project": "original"},
                          {"serverUuid": "2db4856e-3269-11f1-9252-eaad70158eb2"}]:
                path.write_text(json.dumps({**config, **patch}))
                with self.assertRaisesRegex(RuntimeError, "SYNTHETIC_NATIVE_CONFIG_REQUIRED"):
                    launcher["load_config"](path)


def upstream_functions():
    wanted = {"LoginRequest", "RefreshRequest", "WebLoginRequest", "login", "login_web",
              "refresh_session", "_check_active_device", "_lock_employee_session",
              "InternalNativeSessionRequest", "_native_session_command"}
    tree = ast.parse(SOURCE.read_text())
    nodes = [node for node in tree.body if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef,
                                                          ast.ClassDef)) and node.name in wanted]
    for node in nodes:
        node.decorator_list = []
    namespace = {"Optional": Optional, "BaseModel": BaseModel, "Field": Field, "Header": Header,
                 "bcrypt": bcrypt, "pymysql": pymysql, "redis": redis, "JSONResponse": JSONResponse,
                 "_safe_encode": lambda value: value}
    exec(compile(ast.Module(body=nodes, type_ignores=[]), str(SOURCE), "exec"), namespace)
    return namespace


class Cursor:
    def __init__(self, device):
        self.device = device
        self.queries = []
        self.row = None

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def execute(self, query, params=()):
        self.queries.append((query, params))
        self.row = ({"acquired": 1} if "GET_LOCK" in query else self.device)

    def fetchone(self):
        return self.row


class NativeUpstreamAuthTests(unittest.IsolatedAsyncioTestCase):
    def test_internal_native_routes_are_registered_once(self):
        paths = []
        for node in ast.parse(SOURCE.read_text()).body:
            for decorator in getattr(node, "decorator_list", []):
                if isinstance(decorator, ast.Call) and decorator.args and isinstance(decorator.args[0], ast.Constant):
                    paths.append(decorator.args[0].value)
        for path in ["/api/v1/auth/internal/sessions/validate", "/api/v1/auth/internal/sessions/invalidate-native"]:
            self.assertEqual(paths.count(path), 1)

    def setUp(self):
        self.ns = upstream_functions()
        self.cursor = Cursor({"device_id": "device-old", "last_active_at": None})
        self.conn = Mock()
        self.conn.cursor.return_value = self.cursor
        self.events = []
        self.ns.update({
            "get_db": Mock(return_value=self.conn),
            "validate_temp_token": Mock(return_value=(True, "device-new", None)),
            "_load_employee_by_employee_id": Mock(return_value={
                "employee_id": "SYNTHETIC-NATIVE", "is_active": True, "role_id": 1,
                "password_hash": bcrypt.hashpw(b"synthetic-only", bcrypt.gensalt(rounds=4)).decode(),
            }),
            "_load_permissions": Mock(return_value=[]),
            "get_role_meta": Mock(return_value=({}, {})),
            "redis_client": Mock(),
            "DB_NAME": "synthetic",
            "_build_and_cache_session": Mock(side_effect=lambda *args: self.events.append("cache") or {}),
            "_issue_refresh_token": Mock(side_effect=lambda *args: self.events.append("issue") or "new-rt"),
            "_revoke_employee_refresh_tokens": Mock(side_effect=lambda *args: self.events.append("revoke")),
            "_revoke_refresh_token": Mock(),
            "_load_refresh_payload": Mock(return_value={"employeeId": "SYNTHETIC-NATIVE", "deviceId": "device-new"}),
            "_internal_session_request_allowed": Mock(return_value=True),
            "success_response": lambda message, data: JSONResponse({"success": True, "data": data}),
            "error_response": lambda message, status, code: JSONResponse({"errorCode": code}, status_code=status),
        })

    async def login(self, **changes):
        body = self.ns["LoginRequest"](employeeId="SYNTHETIC-NATIVE", password="synthetic-only",
                                        **{"deviceId": "device-new", **changes})
        return await self.ns["login"](body, "Bearer synthetic-attestation")

    async def test_device_mismatch_fails_before_password_lookup_or_any_write(self):
        response = await self.login(deviceId="forged-device", force=True)
        self.assertEqual((response.status_code, json.loads(response.body)["errorCode"]), (401, "DEVICE_MISMATCH"))
        self.ns["get_db"].assert_not_called()
        self.assertEqual(self.events, [])

    async def test_invalid_attestation_never_looks_up_credentials(self):
        self.ns["validate_temp_token"].return_value = (False, None, "TOKEN_EXPIRED")
        response = await self.login(force=True)
        self.assertEqual((response.status_code, json.loads(response.body)["errorCode"]), (401, "TOKEN_EXPIRED"))
        self.ns["get_db"].assert_not_called()
        self.assertEqual(self.events, [])

    async def test_missing_attested_subject_fails_closed(self):
        self.ns["validate_temp_token"].return_value = (True, None, None)
        response = await self.login()
        self.assertEqual(response.status_code, 401)
        self.ns["get_db"].assert_not_called()

    async def test_other_device_requires_confirmation_without_mutating_sessions(self):
        response = await self.login()
        self.assertEqual((response.status_code, json.loads(response.body)["errorCode"]), (409, "ACTIVE_SESSION_EXISTS"))
        self.assertEqual(self.events, [])
        self.assertFalse(any(query.lstrip().startswith(("INSERT", "UPDATE", "DELETE")) for query, _ in self.cursor.queries))
        self.conn.close.assert_called_once()

    async def test_explicit_forced_replacement_revokes_old_refresh_before_new_session(self):
        response = await self.login(force=True)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.events, ["revoke", "cache", "issue"])
        self.ns["_issue_refresh_token"].assert_called_once_with("SYNTHETIC-NATIVE", "SYNTHETIC-NATIVE", "device-new")
        self.assertTrue(any("GET_LOCK" in query for query, _ in self.cursor.queries))

    async def test_same_device_does_not_revoke_its_other_tokens(self):
        self.cursor.device = {"device_id": "device-new", "last_active_at": None}
        response = await self.login()
        self.assertEqual(response.status_code, 200)
        self.ns["_revoke_employee_refresh_tokens"].assert_not_called()

    async def test_legacy_client_omitting_device_id_uses_signed_attestation_subject(self):
        self.cursor.device = None
        response = await self.login(deviceId=None)
        self.assertEqual(response.status_code, 200)
        self.ns["_issue_refresh_token"].assert_called_once_with("SYNTHETIC-NATIVE", "SYNTHETIC-NATIVE", "device-new")

    async def test_displaced_device_cannot_refresh_and_reactivate_session(self):
        body = self.ns["RefreshRequest"](refreshToken="old-rt", deviceId="device-new")
        response = await self.ns["refresh_session"](body)
        self.assertEqual((response.status_code, json.loads(response.body)["errorCode"]), (401, "SESSION_REPLACED"))
        self.assertEqual(self.events, [])

    async def test_revoked_refresh_token_is_rechecked_after_serialization_lock(self):
        self.ns["_load_refresh_payload"].side_effect = [
            {"employeeId": "SYNTHETIC-NATIVE", "deviceId": "device-new"}, None]
        body = self.ns["RefreshRequest"](refreshToken="old-rt", deviceId="device-new")
        response = await self.ns["refresh_session"](body)
        self.assertEqual((response.status_code, json.loads(response.body)["errorCode"]), (401, "INVALID_REFRESH_TOKEN"))
        self.assertEqual(self.events, [])

    async def test_web_force_preserves_same_replacement_revocation(self):
        body = self.ns["WebLoginRequest"](employeeId="SYNTHETIC-NATIVE", password="synthetic-only",
                                          deviceId="device-new", force=True)
        response = await self.ns["login_web"](body)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.events, ["revoke", "cache", "issue"])

    async def test_device_database_failure_rolls_back_without_issuing_or_revoking_session(self):
        original_execute = self.cursor.execute

        def fail_insert(query, params=()):
            if query.lstrip().startswith("INSERT"):
                raise pymysql.OperationalError("synthetic failure")
            original_execute(query, params)

        self.cursor.execute = fail_insert
        response = await self.login(force=True)
        self.assertEqual((response.status_code, json.loads(response.body)["errorCode"]),
                         (503, "DEVICE_REGISTRATION_FAILED"))
        self.assertEqual(self.events, [])
        self.conn.rollback.assert_called_once()
        self.conn.close.assert_called_once()

    async def test_native_logout_requires_current_device_and_refresh_before_revoking(self):
        body = self.ns["InternalNativeSessionRequest"](employeeId="SYNTHETIC-NATIVE",
                                                       deviceId="device-new", refreshToken="old-rt")
        response = await self.ns["_native_session_command"](body, "synthetic-internal", True)
        self.assertEqual((response.status_code, json.loads(response.body)["errorCode"]), (401, "SESSION_REPLACED"))
        self.ns["redis_client"].delete.assert_not_called()
        self.ns["_revoke_employee_refresh_tokens"].assert_not_called()
        self.cursor.device = {"device_id": "device-new"}
        response = await self.ns["_native_session_command"](body, "synthetic-internal", False)
        self.assertEqual(response.status_code, 200)
        self.ns["redis_client"].delete.assert_not_called()
        response = await self.ns["_native_session_command"](body, "synthetic-internal", True)
        self.assertEqual(response.status_code, 200)
        self.ns["_revoke_employee_refresh_tokens"].assert_called_once_with("SYNTHETIC-NATIVE")

    async def test_native_session_command_rejects_missing_internal_authority_before_any_connection(self):
        self.ns["_internal_session_request_allowed"].return_value = False
        body = self.ns["InternalNativeSessionRequest"](employeeId="SYNTHETIC-NATIVE",
                                                       deviceId="device-new", refreshToken="old-rt")
        response = await self.ns["_native_session_command"](body, None, True)
        self.assertEqual(response.status_code, 403)
        self.ns["get_db"].assert_not_called()


if __name__ == "__main__":
    unittest.main(verbosity=2)
