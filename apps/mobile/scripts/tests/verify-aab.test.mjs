/**
 * AAB 사전 검사 회귀입니다. 실제 산출물·서명키 없이 ZIP과 aapt2 proto XML을 합성해 거부 경로를 확인합니다.
 */
import test from "node:test";
import { Buffer } from "node:buffer";
import assert from "node:assert/strict";
import { deflateRawSync } from "node:zlib";
import { parseArguments, verifyAab } from "../verify-aab.mjs";

const NS = "http://schemas.android.com/apk/res/android";
const ORIGIN = "https://api.testing.invalid";

const varint = (value) => {
  const bytes = [];
  for (; value > 0x7f; value = Math.floor(value / 128)) bytes.push((value % 128) | 0x80);
  return Buffer.from([...bytes, value]);
};
const bytes = (number, value) => {
  const data = Buffer.from(value);
  return Buffer.concat([varint(number * 8 + 2), varint(data.length), data]);
};
const number = (field, value) => Buffer.concat([varint(field * 8), varint(value)]);

/** XmlNode 인코딩. 속성 값이 { compiled } 이면 문자열 없이 compiled_item만 넣습니다. */
function node(name, attributes = {}, children = []) {
  const encoded = Object.entries(attributes).map(([key, value]) => {
    const android = key.startsWith("android:");
    return bytes(
      4,
      Buffer.concat([
        ...(android ? [bytes(1, NS)] : []),
        bytes(2, android ? key.slice(8) : key),
        typeof value === "string" ? bytes(3, value) : bytes(6, value.compiled),
      ]),
    );
  });
  return bytes(
    1,
    Buffer.concat([bytes(3, name), ...encoded, ...children.map((child) => bytes(5, child))]),
  );
}

/** 최소 ZIP(중앙 디렉터리 + 항목). CRC는 검사기가 사용하지 않아 0으로 둡니다. */
function zip(entries) {
  const locals = [];
  const directory = [];
  let offset = 0;
  for (const [name, content] of Object.entries(entries)) {
    const data = deflateRawSync(Buffer.from(content));
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, Buffer.from(name), data);
    directory.push(central, Buffer.from(name));
    offset += 30 + name.length + data.length;
  }
  const size = Buffer.concat(directory).length;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(size, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...directory, end]);
}

function bundle({
  packageName = "com.hra.mobile",
  versionCode = "7",
  targetSdk = "36",
  application = {},
  permissions = ["android.permission.INTERNET", "android.permission.VIBRATE"],
  cleartext = "false",
  script = `var base="${ORIGIN}";`,
  certificate = "CN=Synthetic Upload",
  extra = {},
} = {}) {
  const manifest = node("manifest", { package: packageName, "android:versionCode": versionCode }, [
    node("uses-sdk", { "android:targetSdkVersion": targetSdk }),
    ...permissions.map((name) => node("uses-permission", { "android:name": name })),
    node("application", {
      "android:usesCleartextTraffic": "false",
      "android:networkSecurityConfig": "@xml/network_security_config",
      ...application,
    }),
  ]);
  return zip({
    "BundleConfig.pb": "",
    "base/manifest/AndroidManifest.xml": manifest,
    "base/res/xml/network_security_config.xml": node("network-security-config", {}, [
      node("base-config", { cleartextTrafficPermitted: cleartext }),
    ]),
    "base/assets/index.android.bundle": script,
    ...(certificate ? { "META-INF/UPLOAD.RSA": certificate } : {}),
    ...extra,
  });
}
const errorsFor = (overrides, options = {}) =>
  verifyAab(bundle(overrides), { apiOrigin: ORIGIN, ...options }).errors;

test("정상 release 형태의 AAB는 통과하고 버전 정보를 돌려준다", () => {
  const result = verifyAab(bundle(), { apiOrigin: ORIGIN, previousVersionCode: 6 });
  assert.deepEqual(result.errors, []);
  assert.equal(result.versionCode, 7);
  assert.equal(result.targetSdk, 36);
});

test("문자열 값 없이 compiled_item만 있는 속성도 읽는다", () => {
  const debuggable = { compiled: bytes(7, number(8, 1)) };
  assert.deepEqual(errorsFor({ application: { "android:debuggable": debuggable } }), [
    "AAB_DEBUGGABLE",
  ]);
});

test("패키지·버전·SDK·권한·평문·API 주소·서명 위반을 각각 거부한다", () => {
  const cases = [
    [{ packageName: "com.example.app" }, "AAB_PACKAGE_MISMATCH"],
    [{ versionCode: "0" }, "AAB_VERSION_CODE_INVALID"],
    [{ targetSdk: "35" }, "AAB_TARGET_SDK_TOO_LOW"],
    [{ application: { "android:testOnly": "true" } }, "AAB_TEST_ONLY"],
    [{ application: { "android:usesCleartextTraffic": "true" } }, "AAB_CLEARTEXT_ALLOWED"],
    [{ cleartext: "true" }, "AAB_CLEARTEXT_ALLOWED"],
    [
      { permissions: ["android.permission.INTERNET", "android.permission.SYSTEM_ALERT_WINDOW"] },
      "AAB_UNEXPECTED_PERMISSION",
    ],
    [{ permissions: [] }, "AAB_INTERNET_PERMISSION_MISSING"],
    [{ script: 'var base="https://other.invalid";' }, "AAB_API_ORIGIN_MISSING"],
    [{ certificate: null }, "AAB_UNSIGNED"],
    [{ certificate: "CN=Android Debug" }, "AAB_DEBUG_SIGNED"],
    [{ extra: { "feature/manifest/AndroidManifest.xml": "" } }, "AAB_UNEXPECTED_MODULE"],
  ];
  for (const [overrides, code] of cases) assert.deepEqual(errorsFor(overrides), [code], code);
});

test("불리언 속성은 정확히 false가 아니면 거부한다", () => {
  for (const value of ["TRUE", "@bool/x"]) {
    assert.deepEqual(errorsFor({ application: { "android:debuggable": value } }), [
      "AAB_DEBUGGABLE",
    ]);
    assert.deepEqual(errorsFor({ application: { "android:testOnly": value } }), ["AAB_TEST_ONLY"]);
  }
  const domain = node("network-security-config", {}, [
    node("base-config", { cleartextTrafficPermitted: "false" }),
    node("domain-config", { cleartextTrafficPermitted: "TRUE" }),
  ]);
  assert.deepEqual(errorsFor({ extra: { "base/res/xml/network_security_config.xml": domain } }), [
    "AAB_CLEARTEXT_ALLOWED",
  ]);
});

test("직전 Play 버전코드보다 크지 않으면 거부한다", () => {
  assert.deepEqual(errorsFor({}, { previousVersionCode: 7 }), ["AAB_VERSION_CODE_NOT_INCREASED"]);
});

test("APK처럼 bundle 구조가 아닌 파일은 거부한다", () => {
  const apk = zip({ "AndroidManifest.xml": "" });
  assert.deepEqual(verifyAab(apk, { apiOrigin: ORIGIN }).errors, ["AAB_FORMAT_INVALID"]);
  assert.throws(() => verifyAab(Buffer.from("not a zip at all, just text"), {}));
});

test("API 주소 인자 누락·오타·알 수 없는 인자는 검사 생략 없이 거부한다", () => {
  assert.equal(parseArguments(["app.aab"]), null);
  assert.equal(parseArguments(["app.aab", "--api-origin", ORIGIN, "--previous-version", "1"]), null);
  assert.equal(
    parseArguments(["app.aab", "--api-origin", ORIGIN, "--previous-version-code", "x"]),
    null,
  );
  assert.equal(
    parseArguments(["app.aab", "--api-origin", ORIGIN, "--min-target-sdk", "1"]),
    null,
  );
  assert.deepEqual(errorsFor({}, { apiOrigin: "http://api.testing.invalid" }), [
    "AAB_API_ORIGIN_ARGUMENT_INVALID",
  ]);
});
