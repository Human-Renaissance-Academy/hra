# iOS 호환성 점검표

iOS 출시는 보류 상태입니다([Android 출시 재개 결정](../decisions/2026-11-20-android-play-release-resume.md)). 이 문서는 출시를 결정했을 때 쓸 점검 항목과 코드 정적 검토 결과이며, **시뮬레이터와 실기기에서 실행한 항목은 없습니다.** Apple 계정 등록, 인증서 생성, macOS runner 도입은 별도 승인 없이 하지 않습니다. 현재 CI가 확인하는 것은 `export:ios`의 JavaScript 번들 생성뿐입니다.

## 플랫폼 분기 정적 검토

`apps/mobile/src`를 읽어 확인한 내용입니다.

| 위치 | iOS 동작 | 확인할 위험 |
| --- | --- | --- |
| `auth/token-store.ts` | Keychain, `WHEN_UNLOCKED_THIS_DEVICE_ONLY`, 생체 인증 없음 | iOS Keychain 항목은 앱을 삭제해도 남을 수 있고, 첫 실행 때 지우는 코드가 없습니다. 재설치 뒤 자동 로그인될 수 있습니다(Android 표 12번과 다른 결과). 출시 전에 정책과 수정 여부를 정해야 합니다. |
| `features/submission/secure-resume-store.ts` | 계정별 Keychain 키에 재개 JSON 저장 | 위와 같은 이유로 재설치 뒤 이전 계정의 재개 기록이 남을 수 있습니다. |
| `features/files/open-file.ts` | `File.preview`(Quick Look), 예외일 때만 공유 시트 | HWP·HWPX는 Quick Look이 내용을 표시하지 못하면서 예외도 내지 않으면 공유 시트로 넘어가지 않을 수 있습니다. |
| `features/files/expo-file-system-port.ts` | 앱 캐시의 `hra-protected` 디렉터리 | `contentUri`는 Android 분기에서만 씁니다. 로그아웃 뒤 캐시 삭제를 확인합니다. |
| `ui/screen.tsx` | 키보드 회피 `padding` | 작은 화면에서 로그인 버튼이 가려지지 않는지 확인합니다. |
| `ui/confirm-action.ts` | 네이티브 Alert. 바깥 눌러 닫기 옵션은 Android 전용 | 취소 버튼으로만 닫힙니다. |
| `features/markdown/markdown-styles.ts` | `Platform.select` 고정폭 글꼴 | 코드 블록 표시를 확인합니다. |
| `app.config.ts` | iPad 지원(`supportsTablet: true`), 전송 보안 예외 없음 | iPad 레이아웃이 점검 대상에 들어갑니다. release는 HTTPS만 허용합니다. |

## 시뮬레이터 점검(macOS와 Xcode 필요, 계정·서명 불필요)

격리 백엔드와 합성 계정만 사용합니다. 결과는 `통과`, `실패`, `미실행` 중 하나로 적습니다.

| 번호 | 항목 | 결과 |
| --- | --- | --- |
| S1 | 로그인, 틀린 비밀번호, `PENDING`, 로그아웃 | 미실행 |
| S2 | 다섯 탭, 공지 상세, 과제 목록·상세 | 미실행 |
| S3 | 파일 선택기로 PDF 선택과 제출, 제출 파일 미리보기 | 미실행 |
| S4 | 수업일지 PDF·HWP·HWPX 열기와 공유 시트 | 미실행 |
| S5 | 백그라운드 복귀, 프로세스 재시작, 계정 전환 뒤 캐시·재개 기록 | 미실행 |
| S6 | 앱 삭제·재설치 뒤 로그인 상태 | 미실행 |
| S7 | 작은 iPhone과 iPad의 레이아웃, 글자 크기 확대 | 미실행 |

## 실기기 점검(Apple 계정·서명 승인 뒤)

| 번호 | 항목 | 결과 |
| --- | --- | --- |
| D1 | 기기 잠금 중 백그라운드 복귀 시 Keychain 접근 실패 처리 | 미실행 |
| D2 | 업로드 중 앱 전환·잠금·네트워크 전환 뒤 재개, 중복 제출 없음 | 미실행 |
| D3 | 다른 앱(파일, 한글 뷰어)에서 열기와 저장 | 미실행 |
| D4 | VoiceOver 읽기 순서 | 미실행 |
| D5 | 기기 백업 복원 뒤 토큰이 옮겨지지 않음 | 미실행 |
