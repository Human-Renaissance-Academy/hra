/**
 * 로컬에 내려받은 Google Play 후보 AAB를 업로드 전에 읽기 전용으로 검사합니다(#578).
 *
 * 사용: node scripts/verify-aab.mjs <파일.aab> --api-origin https://... [--min-target-sdk 36] [--previous-version-code N]
 *
 * - Expo/Play 계정·서명키·네트워크·Android SDK 없이 동작하며 AAB를 수정하지 않습니다.
 * - 서명은 "서명 파일이 있고 공개 debug 인증서가 아님"만 확인합니다. 서명 무결성·업로드 키 일치는
 *   `jarsigner -verify`와 Play Console에서 따로 확인해야 합니다.
 * - 실패는 고정 코드만 출력합니다.
 */
import { readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateRawSync } from "node:zlib";
import { APPROVED_APPLICATION_ID } from "./check-eas-config.mjs";

const ANDROID_NS = "http://schemas.android.com/apk/res/android";
// 현재 Expo SDK 빌드 설정의 값입니다. Play 정책은 제출 시점에 확인해 --min-target-sdk로 올립니다.
const DEFAULT_MIN_TARGET_SDK = 36;
// release 병합 매니페스트에서 허용하는 권한입니다. 새 권한은 정책·Data safety 검토 후 추가합니다.
const ALLOWED_PERMISSIONS = ["android.permission.INTERNET", "android.permission.VIBRATE"];

/** ZIP 중앙 디렉터리를 읽어 항목 이름별 지연 해제 함수를 돌려줍니다(ZIP64는 지원하지 않음). */
export function readZip(buffer) {
  let end = buffer.length - 22;
  while (end >= 0 && buffer.readUInt32LE(end) !== 0x06054b50) end -= 1;
  if (end < 0) throw new Error("not a zip");
  const count = buffer.readUInt16LE(end + 10);
  let offset = buffer.readUInt32LE(end + 16);
  const entries = new Map();
  for (let index = 0; index < count; index += 1) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) throw new Error("broken directory");
    const method = buffer.readUInt16LE(offset + 10);
    const size = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const skip = buffer.readUInt16LE(offset + 30) + buffer.readUInt16LE(offset + 32);
    const local = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString("utf8", offset + 46, offset + 46 + nameLength);
    // 중복 이름은 검사한 항목과 설치되는 항목이 달라질 수 있으므로 거부합니다.
    if (entries.has(name)) throw new Error("duplicate entry");
    entries.set(name, () => {
      const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
      const data = buffer.subarray(start, start + size);
      if (method === 0) return data;
      if (method === 8) return inflateRawSync(data);
      throw new Error("unsupported compression");
    });
    offset += 46 + nameLength + skip;
  }
  return entries;
}

/** protobuf 메시지를 [필드 번호, 값] 목록으로 풉니다. AAB의 XML은 aapt2 `Resources.proto` 형식입니다. */
function fields(buffer) {
  let position = 0;
  const varint = () => {
    let value = 0n;
    for (let shift = 0n; ; shift += 7n) {
      if (position >= buffer.length || shift > 63n) throw new Error("broken protobuf");
      const byte = buffer[position++];
      value |= BigInt(byte & 0x7f) << shift;
      if (byte < 0x80) return Number(value);
    }
  };
  const take = (length) => {
    if (position + length > buffer.length) throw new Error("broken protobuf");
    position += length;
    return buffer.subarray(position - length, position);
  };
  const result = [];
  while (position < buffer.length) {
    const key = varint();
    const wire = key & 7;
    let value;
    if (wire === 0) value = varint();
    else if (wire === 2) value = take(varint());
    else if (wire === 5) value = take(4);
    else if (wire === 1) value = take(8);
    else throw new Error("broken protobuf");
    result.push([Math.floor(key / 8), value]);
  }
  return result;
}
const all = (message, number) => message.filter(([key]) => key === number).map(([, value]) => value);
const first = (message, number) => all(message, number)[0];
const text = (message, number) => first(message, number)?.toString("utf8") ?? "";

/** 문자열 값이 비어 있으면 compiled_item(Item)의 참조 이름·불리언·정수를 문자열로 읽습니다. */
function compiledValue(item) {
  if (!item) return "";
  const message = fields(item);
  const reference = first(message, 1);
  if (reference) return "@" + text(fields(reference), 3);
  const string = first(message, 2);
  if (string) return text(fields(string), 1);
  const primitive = first(message, 7);
  if (!primitive) return "";
  const [number, value] = fields(primitive)[0] ?? [];
  if (number === 8) return value ? "true" : "false";
  return number === 6 || number === 7 ? String(value) : "";
}

/** XmlNode를 { name, attributes, children } 트리로 변환합니다. 텍스트 노드는 null입니다. */
export function parseProtoXml(buffer) {
  const element = first(fields(buffer), 1);
  if (!element) return null;
  const message = fields(element);
  const attributes = {};
  for (const raw of all(message, 4)) {
    const attribute = fields(raw);
    const prefix = text(attribute, 1) === ANDROID_NS ? "android:" : "";
    attributes[prefix + text(attribute, 2)] =
      text(attribute, 3) || compiledValue(first(attribute, 6));
  }
  const children = all(message, 5).map(parseProtoXml).filter(Boolean);
  return { name: text(message, 3), attributes, children };
}
const descendants = (node) => [node, ...node.children.flatMap(descendants)];

export function verifyAab(buffer, options) {
  const { apiOrigin, minTargetSdk = DEFAULT_MIN_TARGET_SDK, previousVersionCode } = options;
  const entries = readZip(buffer);
  const names = [...entries.keys()];
  const manifestEntry = entries.get("base/manifest/AndroidManifest.xml");
  if (!entries.has("BundleConfig.pb") || !manifestEntry) return { errors: ["AAB_FORMAT_INVALID"] };

  const errors = [];
  const fail = (condition, code) => {
    if (condition && !errors.includes(code)) errors.push(code);
  };
  // 추가 모듈의 매니페스트는 검사 범위 밖에서 권한을 더할 수 있으므로 거부합니다.
  fail(
    names.some((name) => /^(?!base\/)[^/]+\/manifest\/AndroidManifest\.xml$/.test(name)),
    "AAB_UNEXPECTED_MODULE",
  );

  const manifest = parseProtoXml(manifestEntry());
  const nodes = manifest ? descendants(manifest) : [];
  // 설치에 적용되는 것은 manifest 직계 자식뿐이므로 하위 깊은 노드는 보지 않습니다.
  const application = manifest?.children.find((node) => node.name === "application");
  if (manifest?.name !== "manifest" || !application) return { errors: ["AAB_MANIFEST_INVALID"] };

  const packageName = manifest.attributes.package;
  fail(packageName !== APPROVED_APPLICATION_ID, "AAB_PACKAGE_MISMATCH");

  const versionCode = Number(manifest.attributes["android:versionCode"]);
  fail(!Number.isInteger(versionCode) || versionCode < 1, "AAB_VERSION_CODE_INVALID");
  fail(
    previousVersionCode !== undefined && !(versionCode > previousVersionCode),
    "AAB_VERSION_CODE_NOT_INCREASED",
  );

  const targetSdk = Number(
    manifest.children.find((node) => node.name === "uses-sdk")?.attributes["android:targetSdkVersion"],
  );
  fail(!(targetSdk >= minTargetSdk), "AAB_TARGET_SDK_TOO_LOW");

  const app = application.attributes;
  // 속성이 있으면 정확히 "false"만 허용합니다("TRUE", 리소스 참조 등은 거부).
  const enabled = (value) => value !== undefined && value !== "false";
  fail(enabled(app["android:debuggable"]), "AAB_DEBUGGABLE");
  fail(enabled(app["android:testOnly"]), "AAB_TEST_ONLY");
  fail(app["android:usesCleartextTraffic"] !== "false", "AAB_CLEARTEXT_ALLOWED");
  fail(
    !String(app["android:networkSecurityConfig"]).endsWith("xml/network_security_config"),
    "AAB_NETWORK_SECURITY_CONFIG_MISSING",
  );
  const policies = names.filter((name) =>
    /^base\/res\/xml[^/]*\/network_security_config\.xml$/.test(name),
  );
  fail(policies.length === 0, "AAB_NETWORK_SECURITY_CONFIG_MISSING");
  for (const name of policies) {
    const policy = parseProtoXml(entries.get(name)());
    const rules = policy ? descendants(policy) : [];
    fail(
      !rules.some(
        (node) =>
          node.name === "base-config" && node.attributes.cleartextTrafficPermitted === "false",
      ) || rules.some((node) => enabled(node.attributes.cleartextTrafficPermitted)),
      "AAB_CLEARTEXT_ALLOWED",
    );
  }

  const permissions = nodes
    .filter((node) => /^uses-permission(-sdk-\d+)?$/.test(node.name))
    .map((node) => node.attributes["android:name"]);
  // androidx가 병합하는 앱 자체 서명 권한은 패키지 이름을 접두어로 가집니다.
  const allowed = [
    ...ALLOWED_PERMISSIONS,
    `${packageName}.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION`,
  ];
  fail(!permissions.includes("android.permission.INTERNET"), "AAB_INTERNET_PERMISSION_MISSING");
  fail(
    permissions.some((permission) => !allowed.includes(permission)),
    "AAB_UNEXPECTED_PERMISSION",
  );

  let origin;
  try {
    origin = new URL(apiOrigin);
  } catch {
    /* 아래에서 고정 코드로 거부합니다. */
  }
  const bundle = entries.get("base/assets/index.android.bundle");
  if (origin?.protocol !== "https:" || origin.origin !== apiOrigin) {
    fail(true, "AAB_API_ORIGIN_ARGUMENT_INVALID");
  } else {
    fail(!bundle || !bundle().includes(apiOrigin), "AAB_API_ORIGIN_MISSING");
  }

  const signatures = names.filter((name) => /^META-INF\/[^/]+\.(RSA|DSA|EC)$/.test(name));
  fail(signatures.length === 0, "AAB_UNSIGNED");
  // Android 공개 debug keystore 인증서의 주체 이름(CN=Android Debug)입니다.
  fail(
    signatures.some((name) => entries.get(name)().includes("Android Debug")),
    "AAB_DEBUG_SIGNED",
  );

  return { errors, versionCode, targetSdk, permissions };
}

/** 명령줄 인자를 검사합니다. 알 수 없는 인자나 잘못된 숫자는 검사를 생략하지 않고 거부합니다. */
export function parseArguments(args) {
  const [file, ...rest] = args;
  const names = {
    "--api-origin": "apiOrigin",
    "--min-target-sdk": "minTargetSdk",
    "--previous-version-code": "previousVersionCode",
  };
  if (!file || file.startsWith("--") || rest.length % 2 !== 0) return null;
  const options = {};
  for (let index = 0; index < rest.length; index += 2) {
    const key = names[rest[index]];
    const value = rest[index + 1];
    if (!key || key in options) return null;
    if (key !== "apiOrigin" && !/^[1-9]\d*$/.test(value)) return null;
    // 최소 targetSdk는 올릴 수만 있습니다.
    if (key === "minTargetSdk" && Number(value) < DEFAULT_MIN_TARGET_SDK) return null;
    options[key] = key === "apiOrigin" ? value : Number(value);
  }
  return options.apiOrigin ? { file, options } : null;
}

if (process.argv[1] && realpathSync(resolve(process.argv[1])) === fileURLToPath(import.meta.url)) {
  try {
    const parsed = parseArguments(process.argv.slice(2));
    const result = parsed
      ? verifyAab(readFileSync(parsed.file), parsed.options)
      : { errors: ["AAB_ARGUMENTS_INVALID"] };
    if (result.errors.length) {
      for (const error of result.errors) console.error(error);
      process.exitCode = 1;
    } else {
      console.log(
        `AAB_CHECKS_PASSED versionCode=${result.versionCode} targetSdk=${result.targetSdk} permissions=${result.permissions.join(",")}`,
      );
    }
  } catch {
    console.error("AAB_UNREADABLE");
    process.exitCode = 1;
  }
}
