/**
 * 아카이브 전용 서비스 계정의 접근 토큰 발급(JWT bearer). 로그인용 OAuth 자격증명과 공유하지 않습니다.
 * 키 발급·보관은 운영자 결정 사항이며 이 모듈은 환경변수를 읽지 않고 값을 주입받습니다.
 */
import "server-only";
import { createSign } from "node:crypto";
import { z } from "zod/v4";
import { ArchiveError } from "./contracts";
import { googleJson, type AccessTokenProvider, type GoogleHttpOptions } from "./google-http";

export const ARCHIVE_GOOGLE_SCOPE = "https://www.googleapis.com/auth/drive.readonly";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const tokenResponse = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().positive(),
});

export function createServiceAccountTokenProvider(
  credentials: { clientEmail: string; privateKey: string },
  http: Omit<GoogleHttpOptions, "tokens"> = {},
  now: () => number = Date.now,
): AccessTokenProvider {
  let cached: { token: string; expiresAt: number } | undefined;
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return {
    invalidate() {
      cached = undefined;
    },
    async getAccessToken(signal) {
      if (cached && cached.expiresAt - 60_000 > now()) return cached.token;
      const issuedAt = Math.floor(now() / 1000);
      const unsigned = `${encode({ alg: "RS256", typ: "JWT" })}.${encode({
        iss: credentials.clientEmail,
        scope: ARCHIVE_GOOGLE_SCOPE,
        aud: TOKEN_URL,
        iat: issuedAt,
        exp: issuedAt + 3600,
      })}`;
      let signature: string;
      try {
        signature = createSign("RSA-SHA256")
          .update(unsigned)
          .sign(credentials.privateKey, "base64url");
      } catch {
        throw new ArchiveError("AUTH_FAILED");
      }
      let response: unknown;
      try {
        response = await googleJson({ ...http, tokens: this }, TOKEN_URL, {
          method: "POST",
          anonymous: true,
          signal,
          body: new URLSearchParams({
            grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
            assertion: `${unsigned}.${signature}`,
          }).toString(),
        });
      } catch (error) {
        // 토큰 끝점의 400(invalid_grant 등)은 인증 실패입니다.
        if (error instanceof ArchiveError && error.code === "INVALID_RESPONSE")
          throw new ArchiveError("AUTH_FAILED");
        throw error;
      }
      const parsed = tokenResponse.safeParse(response);
      if (!parsed.success) throw new ArchiveError("AUTH_FAILED");
      cached = {
        token: parsed.data.access_token,
        expiresAt: now() + parsed.data.expires_in * 1000,
      };
      return cached.token;
    },
  };
}
