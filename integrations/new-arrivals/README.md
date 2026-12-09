# NEW ARRIVALS API 자동 게시 운영 인수

운영 Render 서비스와 WORK_DIR 영속 디스크를 그대로 사용한다. 별도 서비스는 필요 없다. 새 실행은 NEW_ARRIVALS_API_PUBLISH=on과 기존 NEW ARRIVALS 자동 태그 활성 조건이 모두 충족될 때만 가능하다. Picker 노출도 NEW_ARRIVALS_PICKER_API_PUBLISH=on을 별도로 요구한다. 기본값은 모두 비활성이다.

## 활성화 전

- 기존 Render Graph v25.0 및 SAMPLAS Page 게시 권한으로 실행한다. 캐러셀 최대 20장(GRID 포함)을 강제한다. STEP 3에서 만든 컨테이너를 참조하거나 불러오는 경로는 없다.
- Picker에는 picker.patch, picker-publication-mount.mjs 및 picker-publication.mjs를 적용한다. 화면용 picker-publication-review.mjs와 picker-publication.mjs는 public 경로에도 설치한다. Archive Service에는 archive-runner.patch와 archive-api-handoff.mjs를 적용한다. 두 패치 모두 이번 PR의 별도 운영 설치 대상이다.
- Picker가 읽을 수 있고 Dropbox에 동기화된 READY와 확정 캡션을 검증한다. 인증된 운영자가 해당 회차의 기존 Instagram 예약이 없고 실행 주체가 API 게시기로 단일화됐음을 확인한다. Graph 피드 조회는 이미 게시된 중복을 검사한다. Instagram의 네이티브 예약 달력을 Graph가 조회하지 못하므로 두 예약 경로를 동시에 실행하면 안 된다.
- 테스트 계정 또는 별도로 승인된 대상에서 게시 후 반환 ID와 이미지 순서, 태그 완료 및 Archive Service의 Dropbox 이동을 한 번 종단 간 검증한다. 12/10 회차는 별도 게시 승인과 미래 유효 슬롯이 있어야 한다.

## 운영 상태와 롤백

- 스케줄러는 15초마다 승인 큐를 확인한다. 슬롯 15분 전부터 준비하며, 지정 시각 전에는 게시하지 않는다. 10분 지연 범위를 넘긴 미게시 작업은 신규 게시에서 제외한다.
- 게시 응답 유실은 PUBLISH_OUTCOME_UNKNOWN으로 보류한다. 게시 컨테이너와 그 게시물의 직접 연결을 운영자가 확인하기 전에는 재호출하지 않는다. 프로세스 중단으로 잠금 디렉터리가 남으면 기존 프로세스 종료를 확인하고 영속 원장을 먼저 보존한다. 잠금을 해제해도 이미 게시를 시도한 작업은 다시 POST하지 않는다.
- 롤백은 API 플래그를 먼저 끄고 Picker와 Archive 어댑터를 롤백한다. 영속 요청·게시·태그 원장은 보관한다. 이미 등록된 API 게시 건은 처리 상태를 대조하고 다시 예약하지 않는다. 기존 브랜드 피드, VEIL FOUND와 레거시 Chrome 예약의 플래그는 그대로 둔다.

## PR #118 후속 운영 조건

- API 캐러셀은 GRID 1장을 포함한 총 2~20장을 허용한다. 상품 태그 수는 GRID를 제외한 실제 상품 이미지 수다. 21장 이상은 허용하지 않는다. 2026-12-10 Render Shell에서 Graph v25.0 실제 20장 자식 컨테이너와 부모 컨테이너가 모두 FINISHED됐다(게시 없음).
- API 대기열 승인과 새 Chrome 예약은 Render의 동일한 영속 회차 소유권 파일을 원자적으로 선점한다. 정식 Chrome 단계 업데이트를 먼저 적용하고, 이전 Chrome 실행이 진행 중이거나 이미 예약된 회차는 API에 넣지 않는다. Chrome 예약 결과 미확정인 회차는 자동 재클릭하지 않는다.
- 게시 작업 잠금은 기존 Render flock 구현을 사용한다. 강제 종료 시 OS가 잠금을 해제하고 파일은 남는다. 잠금 파일은 삭제하지 않는다. 재기동 시 영속 게시 상태가 PUBLISHING이면 다시 게시하지 않는다.
- 응답 유실 복구는 운영자만 관리하는 WORK_DIR/new-arrivals-api/recovery/<folder>.json에 실제 보존된 Meta 요청·응답의 증거가 있을 때만 가능하다. 형식은 kind=verified-meta-publish-response, identity=게시 작업 원장의 identity, parentId=같은 원장의 부모 컨테이너 ID, traceId=실제 추적 ID, request.creation_id=부모 컨테이너 ID, response.id=응답의 게시 media ID다. 추정한 게시 ID를 넣지 않는다. 부모 상태 PUBLISHED 및 계정·캡션·시각·개수 일치까지 확인한다.
- 게시 순서는 manifest의 제출 순서에 따라 Meta에 전달한다. 게시 후 계정 피드의 자식 ID 순서와 게시물 children 조회 순서가 일치해야 태그 원장에 고정되며, 태그 실행 때 다시 같은 순서인지 확인한다. 실제 이미지 픽셀과 원본 이미지의 시각 대조는 승인된 실게시 인수 검증으로 별도 확인한다.
- Picker는 최종 검수 데이터에 기록된 선택 회차를 사용한다. READY sidecar의 확정 캡션, READY caption.txt, 해당 회차 schedules/<folder>/caption.txt 순서로 읽고, 모두 없으면 운영 승인된 고정 NEW ARRIVALS 캡션(시즌은 표지 season)을 [기본 캡션]으로 표시한다. 승인 대화상자에서 운영자가 확인한 캡션만 전송한다.

## READY 변경과 재승인 (2026-12-10)

- 상품 교체나 순서 변경 후 READY를 다시 저장하면, 다음 승인 시 Picker가 현재 READY로 태그 제안을 새로 만들고 Render 사전 검사(`mode:preflight`, `reapprove:true`)를 다시 받는다. API가 이미 보유한 회차라면 Render의 `preflightGate`가 사전 검사 증명을 새로 쓰기 전에 이전 승인, 대기열 항목, 미게시 컨테이너 작업 원장을 WORK_DIR/new-arrivals-api/superseded/<folder>-<시각>/으로 옮긴다(삭제 없음). 이어서 새 승인만 대기열에 넣는다. `reapprove` 없는 사전 검사(Chrome 경로)는 기존처럼 `api_publication_claimed`로 거부한다.
- 교체 직후 사전 검사가 실패하면 회차는 대기열에 없는 상태로 남는다(게시 없음). Picker에서 다시 승인하면 된다.
- 스케줄러가 교체 전에 읽은 이전 계획은 작업 잠금 안에서 저장된 승인과 계획 identity를 다시 대조하므로 컨테이너 생성과 게시 모두 거부된다.
- 게시가 시작됐을 수 있는 상태(PUBLISHING, MEDIA_PINNED, REGISTERED, PUBLISH_OUTCOME_UNKNOWN, media ID 보유, 태그 원장 존재)와 Chrome이 소유한 회차는 교체를 거부한다. 같은 회차 게시 작업 잠금을 잡은 상태에서만 교체하며, 거부 시 사전 검사는 `api_publication_locked`로 끝나고 기존 승인과 사전 검사 증명은 그대로 남는다.
- 승인 후 READY가 바뀌었는데 재승인하지 않으면 기존처럼 게시 직전 검사에서 SOURCE_OR_APPROVAL_CHANGED로 멈춘다.
- Picker의 READY 덮어쓰기 저장은 성공 계약을 통과한 경우에만 이전 버전을 ASSETS PICKER/READY_BACKUPS로 옮긴다(picker-ready-backups.patch). 실패하거나 중단된 저장의 백업은 READY에 남아 런처 안전장치가 그대로 차단한다.
