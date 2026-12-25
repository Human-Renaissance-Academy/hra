# Android 출시 검토용 데이터 흐름 조사

[이슈 #580](https://github.com/Human-Renaissance-Academy/hra/issues/580)의 데이터 흐름 초안입니다. 저장소에서 Android 화면이 호출하는 경로를 서버·저장소까지 따라가 확인했습니다. 실제 출시 AAB의 전이 SDK·권한·전송, Play Console 답변, 운영 로그·복구 정책은 출시 검증 단계에서 확인합니다.

## 코드에서 확인한 흐름

| 기능 | 데이터와 이동 | 저장·접근 경계 | 주요 근거 |
| --- | --- | --- | --- |
| 비밀번호 로그인 | 이메일·비밀번호와 OS 구분·앱 버전이 앱에서 HRA `POST /api/v1/auth/login`으로 이동합니다. 서버는 비밀번호 해시와 비교합니다. 서버 계약의 선택 기기 이름은 Android 앱이 보내지 않습니다. | 기존 회원 레코드와 모바일 세션을 사용합니다. 요청 IP, 정규화 이메일 및 조합으로 만든 제한 키를 해시해 DB에 기록합니다. | `apps/mobile/src/auth/{login-screen.tsx,auth-api.ts}`, `src/features/auth/mobile-login/service.ts`, `src/lib/rate-limit.ts` |
| 세션·로그아웃 | 접근 토큰은 HRA API의 Bearer 인증에, 갱신 토큰은 갱신·단일 로그아웃에 사용합니다. 서버는 만료·사용 시각, 세션 버전 및 회전·회수 상태를 관리합니다. 갱신 제한 키에는 IP·세션 ID가 쓰입니다. | 접근 토큰은 메모리, 갱신 토큰·만료 시각·최소 프로필(회원 ID·이름·역할)은 기기 SecureStore에 저장합니다. PostgreSQL에는 토큰 해시와 회전 이력을 저장합니다. 재사용·회수 사건의 서버 로그에는 세션 식별자가 포함될 수 있습니다. | `apps/mobile/src/auth/token-store.ts`, `src/features/auth/mobile-login/{service,repository}.ts`, `src/features/auth/mobile-session/repository.ts` |
| 내 정보·학적 | 인증된 앱은 `GET /api/v1/me`에서 회원 ID·이름·표시용 이메일·역할·기수 ID·프로필 이미지 URL을 수신합니다. 과제 인가에는 서버의 계정·학적 연결 및 과제 대상 정보가 쓰입니다. | 프로필·학적의 정본은 PostgreSQL입니다. 앱의 조회 데이터는 React Query 메모리 캐시에 둡니다. 전체 학생 명부를 내려주는 Android 경로는 조사 범위의 화면에서 발견되지 않았습니다. | 프로필 탭, `apps/mobile/src/query/client.ts`, `src/app/api/v1/me/route.ts`, `src/app/api/v1/assignments/route.ts`, `packages/contracts/src/api-v1.ts` |
| 공지·일정과 본문 | HRA API는 목록·본문·월별 일정에 응답합니다. 본문은 HRA API 호스트·Vercel 공개 Blob의 허용된 HTTPS 이미지를 문서 예산 안에서 자동 로드할 수 있습니다. 그 밖의 허용 HTTPS 이미지는 사용자 조작 뒤 로드합니다. 사용자가 확인한 본문 링크는 OS가 처리합니다. | 원격 이미지는 URL을 네이티브 이미지 컴포넌트에 전달합니다. 이 경로에는 HRA Bearer를 넣지 않습니다. 원격 이미지 요청의 호스트·IP 등은 릴리스 기기에서 확인합니다. | `apps/mobile/src/features/{notices,schedule,markdown}/`, `apps/mobile/src/features/markdown/{image-policy,markdown-inline-view,markdown-view}.tsx` |
| 과제 조회·제출 준비 | 학생은 본인 과제와 제출 상태·파일 메타데이터를 조회합니다. Android 문서 선택기에서 선택한 PDF를 앱 캐시로 복사합니다. 과제 식별자, 파일명·크기·형식은 HRA 업로드 의도 생성 요청에 포함됩니다. | 서버는 과제 접근·제출 권한과 업로드 의도를 확인합니다. 재개용 SecureStore에는 과제 ID·업로드 의도 ID·요청 ID·제출 키·단계만 담습니다. | `apps/mobile/src/features/assignments/submit-runtime.ts`, `apps/mobile/src/features/submission/{submit-flow,resume-store}.ts`, `src/app/api/v1/uploads/intents/route.ts` |
| PDF 업로드·제출 확정 | 앱은 HRA가 발급한 Blob 클라이언트 토큰으로 Vercel Blob에 PDF 바이트와 지정 경로·형식·크기·요청 식별 정보를 HTTPS로 전송합니다. 이어 HRA API의 검증·확정 경로를 호출합니다. | PDF 원본은 Private Blob, 업로드 의도·확정된 제출·파일 메타데이터는 PostgreSQL에 둡니다. 앱은 세션 전환 때 전송을 중단하고 보호 캐시·재개 기록을 정리합니다. 운영의 고아 Blob 삭제·학사 보존은 별도 확인이 필요합니다. | `apps/mobile/src/features/submission/{submission-api,blob-upload,expo-blob-transport}.ts`, `src/app/api/v1/uploads/route.ts`, `src/app/api/v1/submissions/route.ts` |
| 보호 파일 받기·열기 | 가이드북과 권한이 있는 본인 제출 PDF를 인증된 HRA 엔드포인트에서 받아 캐시에 저장합니다. Android는 읽기 권한이 붙은 로컬 콘텐츠 URI로 PDF 뷰어를 열며, 열기 실패 시 공유 시트 경로가 있습니다. | HRA 다운로드 인증과 별도로 OS가 파일을 사용자 선택 앱에 전달할 수 있습니다. 받은 앱이 보관한 사본의 후속 처리는 HRA의 앱 캐시 정리 범위 밖입니다. | `apps/mobile/src/features/files/{protected-request,download-protected-file,open-file,session-cleanup}.ts`, [자료 파일 접근 정책](../resource-file-access-policy.md) |
| 공지 검색 | 공지 탭의 검색어(최대 100자)는 목록 요청의 `q` 쿼리로 HRA API에 전송됩니다. | 앱에는 React Query 메모리 캐시에만 남습니다. 호스팅 접근 로그에 쿼리가 남는지는 저장소에서 확인할 수 없습니다. | `apps/mobile/src/features/notices/{use-notices,notices-core}.ts` |
| 플랫폼·SDK | 네이티브 입력·파일 경로에 Expo SecureStore·문서 선택기·파일 시스템·인텐트·공유 모듈을 사용합니다. Expo·React Native·Expo Router와 React Query·OpenAPI 클라이언트는 직접 의존성 목록에 있습니다. | 직접 의존성·앱 경로에서 광고·분석·충돌 수집 SDK 호출과 푸시 토큰 등록을 발견하지 않았습니다. 전이 의존성·최종 AAB의 네이티브 모듈·백업 규칙·기기 전송은 별도로 확인합니다. | `apps/mobile/package.json`, `apps/mobile/app.config.ts`, [모바일 앱의 개인정보·권한 검토](mobile-app.md) |

## 출시용 증거가 남은 항목

- #578의 출시 AAB와 #579의 합성 계정 실기기 검증에서 연결 호스트·TLS·앱 권한·SDK·백업과 전송 흐름을 확인합니다. 특히 PDF의 Vercel 전송과 시스템 뷰어·공유 경로를 포함합니다. 운영 호스팅·DB·Blob의 로그 범위, 보존·삭제·복구, 처리 담당자는 승인된 운영 정책과 대조합니다. [개인정보 보존 및 파기 이슈 #142](https://github.com/Human-Renaissance-Academy/hra/issues/142)
- 계정 생성 지원 여부와 관계없이 모든 개발자는 Play Console의 데이터 보안 설문에서 데이터 삭제 질문에 답해야 합니다. 앱에서 계정을 만들 수 있거나 앱이 외부 가입 절차로 안내하는 경우, 앱 안과 외부 웹 모두에서 계정과 관련 데이터의 삭제를 요청할 수 있어야 합니다. 현재 앱 화면에는 가입·삭제 요청 경로와 웹 가입 안내가 없습니다. 웹의 `/register`는 `/login`으로 보내며, 계정은 Google·Kakao 로그인 때 생성됩니다. 이 요건의 적용 여부는 소유자가 Console 질문과 대조해 판단합니다. [Google Play 계정 삭제 안내](https://support.google.com/googleplay/android-developer/answer/13327111)
- 프로필의 개인정보 처리방침 버튼은 설정에 유효한 URL이 있을 때만 노출됩니다. 현재 기본값은 빈 문자열입니다. 공개 정책 URL과 앱 내 진입점·담당자·학사 보존 예외는 승인된 내용과 출시 후보에서 확인합니다. `apps/mobile/src/features/profile/{config,model,components}.*`
- Console의 수집·공유·삭제·전송 암호화·콘텐츠 등급·대상 연령·광고 응답은 출시 후보와 제출 시점에 확인합니다. 로그인 보호 화면을 위한 별도 합성 심사 계정과 안내도 실제 경로로 검증합니다. [Google Play 사용자 데이터 정책](https://support.google.com/googleplay/android-developer/answer/10144311) · [데이터 보안 설문 안내](https://support.google.com/googleplay/android-developer/answer/10787469) · [계정 삭제 안내](https://support.google.com/googleplay/android-developer/answer/13327111)

## Data safety 작성 준비표

`main` 코드를 근거로 한 초안이며 **Console 제출 답이 아닙니다.** Play의 "수집"은 데이터가 기기 밖으로 전송되는 것을 뜻합니다. "판단 필요"는 저장소만으로 정할 수 없어 소유자가 Google 안내와 운영 설정을 대조해야 하는 항목입니다. [데이터 보안 설문 안내](https://support.google.com/googleplay/android-developer/answer/10787469)

| Play 데이터 유형(후보) | 앱에서 기기 밖으로 보내는 것 | 목적(코드 기준) | 수집 답 초안 | 근거·남은 확인 |
| --- | --- | --- | --- | --- |
| 개인 정보 · 이메일 주소 | 로그인 요청의 이메일 | 계정 관리(로그인) | 예 | `apps/mobile/src/auth/auth-api.ts` |
| 개인 정보 · 사용자 ID | 토큰, 과제·업로드 식별자 | 앱 기능, 계정 관리 | 판단 필요 | 위 "세션·로그아웃", "과제 조회·제출 준비" 행 |
| 개인 정보 · 이름 | 앱 화면에서 보내지 않음. 서버가 가진 값을 수신해 표시 | 앱 기능 | 판단 필요 | `GET /api/v1/me`. 선택한 PDF의 파일명·본문에는 이름이 있을 수 있음 |
| 비밀번호 | 로그인 요청의 비밀번호 | 인증 | 설문의 해당 유형 판단 필요 | 서버는 저장된 해시와 비교 |
| 파일 및 문서 | 학생이 선택한 과제 PDF와 파일명·크기·형식 | 앱 기능(과제 제출) | 예 | `apps/mobile/src/features/submission/`, Private Blob |
| 앱 활동 · 검색 기록 | 공지 검색어 | 앱 기능 | 판단 필요 | 서버 저장 코드는 확인하지 못함. 호스팅 로그 확인 |
| 앱 정보 및 성능, 기기 ID | OS 구분(`platform`)과 `appVersion`만 전송 | 세션 관리 | 판단 필요 | 기기 식별자·충돌 수집 코드는 발견하지 않음. 최종 AAB의 SDK 확인 |
| IP 주소(요청에 수반) | 모든 HTTPS 요청 | 남용 방지(요청 제한) | 판단 필요 | `src/lib/rate-limit.ts`는 해시한 제한 키를 저장. 호스팅 로그는 별도 |
| 위치·연락처·사진·동영상·오디오·금융·건강·메시지·캘린더 | 앱 코드에서 전송 경로를 발견하지 않음 | 해당 없음 | 아니요 후보 | release 병합 매니페스트 권한은 `INTERNET`, `VIBRATE`([모바일 앱 §11](mobile-app.md)). 최종 AAB에서 다시 확인 |

| 설문 질문 | 확인한 사실 | 상태 |
| --- | --- | --- |
| 전송 중 암호화 | release는 HTTPS가 아닌 API 주소를 거부하고 평문 통신을 막습니다(`apps/mobile/src/config/env.ts`, `apps/mobile/plugins/with-network-security.cjs`). | 코드 확인. 실기기 확인 필요 |
| 제3자 공유 | 호스팅·DB·Blob 공급자(Vercel, Neon)가 처리합니다. 사용자가 조작해 PDF를 외부 뷰어·공유 시트로 넘길 수 있습니다. 본문 원격 이미지는 해당 호스트에 요청합니다. | 서비스 제공업체·사용자 주도 전송 예외 해당 여부 판단 필요 |
| 삭제 요청 방법 | 사용자가 삭제를 요청하는 화면·URL이 앱과 웹에 없습니다. 관리자 회원 삭제만 있으며, 학적·학사 이력이 연결된 회원은 삭제가 거부됩니다(`src/features/users/admin/service.ts`). | **미충족. 정책 승인(#142) 뒤 결정** |
| 보존 기간 | [학사 개인정보 보존·파기 정책](../ACADEMIC-PRIVACY-RETENTION-POLICY.md)은 승인 전 초안입니다. | **미확정(#142)** |
| 개인정보처리방침 URL | 웹(`src/app`)에 공개 처리방침 페이지가 없고 앱의 `privacyPolicyUrl`은 빈 문자열입니다. | **미충족** |

## 출시 전에 막히는 항목

- **일반 회원의 앱 로그인 수단:** 앱 로그인은 이메일·비밀번호만 받고, 서버는 `passwordHash`가 없는 계정을 거부합니다(`src/features/auth/mobile-login/service.ts`). 저장소에서 비밀번호를 설정하는 경로는 관리자 시드(`scripts/seed-admin.mjs`)뿐이며 회원 가입·비밀번호 설정·재설정 화면은 없습니다. 따라서 Google·Kakao로 가입한 회원과 Play 심사용 합성 계정이 어떻게 로그인할지 먼저 정해야 합니다. 합성 계정은 관리자 시드로 만든 뒤 관리자 화면에서 일반 회원·기수로 바꾸는 방법도 있습니다(실행해 확인하지 않았으며, 운영 DB 쓰기이므로 별도 승인이 필요합니다).
- **수업일지(#637):** PR #683·#684가 병합되면 앱이 수업일지 목록·이력을 조회하고 PDF·한글 원본을 내려받아 외부 앱·공유 시트로 넘기며, 웹 상세 주소 공유가 추가됩니다. 병합 뒤 위 표를 다시 대조합니다. 현재 표에는 반영하지 않았습니다.
