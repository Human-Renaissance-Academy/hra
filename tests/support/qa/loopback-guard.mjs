/**
 * Node 소켓 연결을 loopback으로 제한합니다. fetch·undici·http·tls·WebSocket은 모두 이 경로를 지납니다.
 * UDP(dgram)·직접 DNS 조회·Node가 아닌 프로세스(브라우저, psql)는 막지 않습니다.
 */
import { Socket } from "node:net";

const loopback = new Set(["127.0.0.1", "localhost", "::1"]);
let allowedPorts;

/** 서버처럼 포트를 제한한 프로세스에 이번 실행의 loopback 저장소 포트를 더합니다. */
export function allowLoopbackPort(port) {
  allowedPorts?.add(Number(port));
}

/** ports를 주면 그 포트만, 생략하면 loopback의 모든 포트를 허용합니다. unix는 유닉스 소켓 허용 여부입니다. */
export function installLoopbackSocketGuard({ ports, unix = true, onBlocked }) {
  allowedPorts = ports && new Set(ports.map(Number));
  const connect = Socket.prototype.connect;
  Socket.prototype.connect = function (...args) {
    const values = Array.isArray(args[0]) ? args[0] : args;
    const first = values[0];
    let options;
    if (first !== null && typeof first === "object") options = first;
    else if (typeof first === "string" && !/^\d+$/.test(first)) options = { path: first };
    else options = { port: first, host: typeof values[1] === "string" ? values[1] : "localhost" };
    let code;
    if (options.path) code = unix ? null : "SOCKET_UNIX";
    else if (!loopback.has(options.host || "localhost")) code = "SOCKET";
    else if (allowedPorts && !allowedPorts.has(Number(options.port))) code = "SOCKET_LOCAL_PORT";
    if (code) {
      onBlocked(code);
      throw new Error("QA_NETWORK_BLOCKED");
    }
    return connect.apply(this, args);
  };
}
