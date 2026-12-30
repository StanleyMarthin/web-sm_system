"""Run the existing Python login against a verified synthetic MySQL/Redis target only."""

import json
import os
from pathlib import Path
import re
import sys
import tempfile


def load_config(path):
    config = json.loads(Path(path).read_text())
    if (config.get("project") != "smsystem-local" or config.get("mysqlPort") != 13306
            or config.get("redisPort") != 16379
            or not re.fullmatch(r"[a-f0-9-]{36}", config.get("serverUuid", ""))
            or config["serverUuid"] == "2db4856e-3269-11f1-9252-eaad70158eb2"
            or not re.fullmatch(r"[a-f0-9]{48}", config.get("rootPassword", ""))
            or not re.fullmatch(r"[a-f0-9]{64}", config.get("sessionSecret", ""))):
        raise RuntimeError("SYNTHETIC_NATIVE_CONFIG_REQUIRED")
    return config


def run(config_path, login_source):
    if os.environ.get("SMS_LOCAL_ACCEPTANCE") != "1":
        raise RuntimeError("LOCAL_ACCEPTANCE_OPT_IN_REQUIRED")
    config = load_config(config_path)
    source = Path(login_source).resolve(strict=True)
    if source.name != "main.py" or source.parent.name != "app":
        raise RuntimeError("EXPLICIT_EXISTING_LOGIN_SOURCE_REQUIRED")
    import pymysql
    import redis
    import uvicorn

    connection = pymysql.connect(host="127.0.0.1", port=13306, user="root", password=config["rootPassword"],
                                 database="sms_db", cursorclass=pymysql.cursors.DictCursor)
    try:
        with connection.cursor() as cursor:
            cursor.execute("SELECT @@server_uuid uuid,@@version version,environment,project_name,server_uuid marker FROM sms_local_setup.installation WHERE id=1")
            row = cursor.fetchone()
            if (not row or row["uuid"] != config["serverUuid"] or row["marker"] != config["serverUuid"]
                    or not str(row["version"]).startswith("8.0.45") or row["environment"] != "development"
                    or row["project_name"] != "smsystem-local"):
                raise RuntimeError("LOCAL_DATABASE_IDENTITY_MISMATCH")
    finally:
        connection.close()
    cache = redis.Redis(host="127.0.0.1", port=16379, decode_responses=True)
    try:
        marker = json.loads(cache.get("smsystem:local:installation") or "null")
        if not marker or marker.get("serverUuid") != config["serverUuid"] or marker.get("project") != "smsystem-local":
            raise RuntimeError("LOCAL_REDIS_IDENTITY_MISMATCH")
    finally:
        cache.close()
    os.environ.update(DB_HOST="127.0.0.1", DB_PORT="13306", DB_USER="root", DB_PASS=config["rootPassword"],
                      DB_NAME="sms_db", REDIS_HOST="127.0.0.1", REDIS_PORT="16379", REDIS_DB="0",
                      REDIS_PASSWORD="", SM_LOGIN_INTERNAL_TOKEN=config["sessionSecret"])
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(source.parent.parent))
    previous = Path.cwd()
    with tempfile.TemporaryDirectory(prefix="sms-native-login-") as scratch:
        try:
            os.chdir(scratch)
            Path(".env-dev").write_text("ALLOWED_ORIGINS=http://127.0.0.1:13000\nNOTIFICATION_SERVICE_URL=http://127.0.0.1:9\n")
            from app.main import app
            print("VERIFIED_SYNTHETIC_NATIVE_UPSTREAM_READY", flush=True)
            uvicorn.run(app, host="127.0.0.1", port=13807, log_level="warning")
        finally:
            os.chdir(previous)


if __name__ == "__main__":
    run(*sys.argv[1:])
