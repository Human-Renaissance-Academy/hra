/** 에뮬레이터는 10.0.2.2로 runner의 loopback에 접속합니다. 모든 서버는 127.0.0.1에만 수신합니다. */
export const appPort = 3000;
export const uploadPort = 3100;
export const metroPort = 8081;
export const apiOrigin = `http://10.0.2.2:${appPort}`;
export const uploadOrigin = `http://10.0.2.2:${uploadPort}`;
export const applicationId = "com.hra.mobile";
