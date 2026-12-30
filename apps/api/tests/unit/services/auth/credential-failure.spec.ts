import { describe, expect, test } from "bun:test";
import { isCredentialFailure } from "@/services/auth/login-attempts";
import { SmLoginAdapterError } from "@/services/auth/sm-login.adapter";

describe("credential failure classification", () => {
  test("counts only verified credential rejection", () => {
    expect(isCredentialFailure(new SmLoginAdapterError("Password salah.", 401, "INVALID_CREDENTIALS", {}))).toBe(true);
  });

  test("does not lock accounts for failed device verification or session errors", () => {
    for (const code of ["MISSING_TOKEN", "EMPTY_TOKEN", "INVALID_TOKEN", "TOKEN_EXPIRED", "INVALID_SCOPE", "PUBKEY_NOT_FOUND", "DEVICE_MISMATCH", "INVALID_SESSION", "INVALID_REFRESH_TOKEN"]) {
      expect(isCredentialFailure(new SmLoginAdapterError("Verifikasi tidak valid.", 401, code, {}))).toBe(false);
    }
    expect(isCredentialFailure({ status: 401 })).toBe(false);
    expect(isCredentialFailure(new Error("Unavailable"))).toBe(false);
  });
});
