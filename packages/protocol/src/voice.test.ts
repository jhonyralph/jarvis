import test from "node:test";
import assert from "node:assert/strict";
import { isVoiceDeviceKind, isVoiceLeaseState, isVoiceOwnershipErrorCode } from "./voice.js";

test("voice protocol accepts only closed device and lease enums", () => {
  assert.equal(isVoiceDeviceKind("hub"), true);
  assert.equal(isVoiceDeviceKind("phone"), false);
  assert.equal(isVoiceLeaseState("active"), true);
  assert.equal(isVoiceLeaseState("open"), false);
});

test("voice protocol exposes only known ownership errors", () => {
  assert.equal(isVoiceOwnershipErrorCode("voice_device_not_capable"), true);
  assert.equal(isVoiceOwnershipErrorCode("voice_persistence_failed"), true);
  assert.equal(isVoiceOwnershipErrorCode("voice_device_not_found"), true);
  assert.equal(isVoiceOwnershipErrorCode("runner_offline"), false);
});
