import { describe, expect, it } from "bun:test";
import { getPermissionMeta, permissionCodes } from "../src/index";

describe("countdown permission metadata", () => {
  it("includes actions used by the web task and monitoring routes in both platforms", () => {
    for (const code of [permissionCodes.taskSubmit, permissionCodes.taskCheckpoint, permissionCodes.taskBreak, permissionCodes.taskPending]) {
      expect(getPermissionMeta(code)).toEqual({ platforms: ["WEB", "MOBILE"], audience: "SHARED" });
    }
  });

  it("exposes approval and revision actions to web and mobile sessions", () => {
    expect(getPermissionMeta(permissionCodes.countdownSubmitApproval)).toEqual({
      platforms: ["WEB", "MOBILE"],
      audience: "SHARED",
    });
    expect(getPermissionMeta(permissionCodes.countdownRequestRevision)).toEqual({
      platforms: ["WEB", "MOBILE"],
      audience: "SHARED",
    });
  });
});
