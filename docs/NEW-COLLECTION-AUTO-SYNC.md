# NEW COLLECTION 자동 동기화

대상 카탈로그는 `593883097881439`, 상품 세트는 `648461198260362`다. 현재·직전 시즌의 신규 사입 상품은 추가 분기(`is_any` + `in stock`)에 덧붙인다. 기간 만료로 승인된 상품번호는 기존 분기 전체에 적용하는 그룹 제외로 기록한다. 모든 쓰기 스위치의 기본값은 OFF다.

## 구성

| 파일 | 역할 |
| --- | --- |
| `scripts/prepare-new-collection-sources.mjs` | 운영 추출물(ECOUNT, Cafe24, 개러지, 할인 원본, 브랜드 원장·정책)을 일별 스냅샷 `{at, completeness, rows}`로 변환한다. 브랜드 원장은 입력 파일로 매칭기에 넘긴다. |
| `scripts/collect-new-collection-garage.mjs` | 카테고리 425 매장 목록을 고정 정렬(`sort_method=5`)로 수집하고 표시된 총 건수와 대조한다. |
| `scripts/new-collection-sync.mjs` | 계획 계산. 원천이 당일 COMPLETE가 아니면 중단한다. 보류 사유: ECOUNT 매칭·시즌, Cafe24 매칭, 브랜드 정책, 미검토 브랜드(`BRAND_UNREVIEWED`), ECOUNT 재고 없음(`ECOUNT_STOCK`), Cafe24 상태, 개러지·할인, Meta 재고. |
| `scripts/run-new-collection-sync.mjs` | 실행기. Meta 읽기는 Render `/api/meta/graph-read`, 쓰기는 Render `/api/meta/new-collection/filter`만 사용한다. 로컬 Meta 토큰은 쓰지 않는다. |
| `scripts/new-collection-meta-write.mjs` | Render 쓰기 경로의 검증·백업·재조회·롤백. |

## 최초 적용

최초 적용은 운영자가 승인한 상품번호 목록(`approved-initial.json`)과 계산 결과가 정확히 같아야 한다. 하나라도 다르면 `LIST_MISMATCH`로 쓰기 없이 끝난다.

```sh
node scripts/run-new-collection-sync.mjs initial "$snapshot_dir" "$backup_dir" --preview
NEW_COLLECTION_INITIAL=on node scripts/run-new-collection-sync.mjs initial "$snapshot_dir" "$backup_dir" --apply <승인 SHA-256>
```

`--preview`는 쓰기 없이 계획, 승인 SHA-256, Meta가 평가한 신규 추가 분기와 현재 세트에 승인 예정 제외를 적용한 예상 구성원과 제거·누락·예상 밖 옵션 수, Render ECOUNT 운영 스냅샷의 신선도를 보여 준다. 실행기는 `.env`에 Render 내부 인증이 있는 작업 폴더에서 실행한다.

승인 SHA-256은 모드, KST 실행일, 현재 필터, 새 필터, 예상 옵션 ID 전체, 승인 목록 SHA-256, 원천 SHA-256을 묶는다. 실행기는 잠금 아래 원천을 다시 읽어 같은 SHA가 나올 때만 진행한다. 일일 적용(`daily`)은 최초 검증 기록과 `NEW_COLLECTION_AUTOSYNC=on`이 있어야 하며, 일일 추가·기간 제외에는 수량 제한과 수동 해시 입력이 없다. 실행기가 생성한 해시를 서버가 재계산한다. 최초 적용과 수동 롤백은 별도 승인을 유지한다.

## Render 쓰기 경로

`POST /api/meta/new-collection/filter`는 내부 Basic 인증 요청만 받고, Render 환경변수 `NEW_COLLECTION_META_WRITES=on`일 때만 동작한다. 세트 ID는 코드에 고정돼 있다. Render는 다음을 직접 확인한 뒤에만 Graph `POST /648461198260362`(`filter`)를 보낸다.

- 새 필터 SHA, 현재 라이브 필터 SHA, 새 필터가 현재 필터에 상품번호만 덧붙인 형태인지
- 승인 SHA-256 재계산 일치, 실행일이 오늘(KST)인지
- Render의 ECOUNT product-master가 오늘 수집된 완전한 파일인지(`ECOUNT_STALE`)
- 현재 구성원 전체가 예상 옵션에 포함되는지(`WOULD_REMOVE_MEMBERS`)

동시 요청은 `BUSY`, 이미 적용된 요청의 반복은 `FILTER_CHANGED`로 거절한다. 쓰기 전에 현재 필터와 구성원 ID를 `work/new-collection-backups/`에 저장한다. 쓰기 후 필터와 구성원을 최대 6회(10초 간격) 재조회해 제거·누락·예상 밖 옵션이 모두 0일 때만 `VERIFIED`다. 그렇지 않으면 백업 필터를 다시 POST하고 원래 구성원으로 돌아왔는지 확인한다(`ROLLED_BACK` 또는 `ROLLBACK_FAILED`). 어느 경우도 성공으로 처리하지 않는다.

## 수동 롤백

```sh
node scripts/run-new-collection-sync.mjs rollback "$backup_json"            # 승인 SHA 출력
node scripts/run-new-collection-sync.mjs rollback "$backup_json" <승인 SHA>  # Render 경유 복원
```

원래 분기만 남긴 필터로, 백업된 구성원과 정확히 같아질 때만 성공이다.

## 일일 자동 실행

`scripts/run-new-collection-daily.mjs`가 하루 한 번 원천을 모으고 기존 실행기(`daily` 모드)를 부른다. 새 쓰기 경로는 없다.

1. Render GET만 사용: `/api/pending-brands`(ECOUNT 운영 스냅샷 시각), `/api/inventory/overview`(ECOUNT 상품·재고), `/api/cafe24/products/full-catalog`(전체 페이지), `/api/brand-master`, `/api/intelligence/commercial-policy`. 개러지는 공개 매장 목록.
2. ECOUNT 운영 스냅샷이 오늘(KST)이 아니면 `ECOUNT_STALE`로 즉시 중단한다(Render 쓰기 경로와 같은 조건).
3. `prepareSources`로 `rootDir/runs/<시각>/snapshot`을 만들고 `run-new-collection-sync.mjs daily <snapshot> rootDir/backups [--apply]`를 실행한다. 결과는 같은 폴더 `result.txt`.

```sh
node scripts/run-new-collection-daily.mjs "$config_json"           # 계획만
NEW_COLLECTION_AUTOSYNC=on node scripts/run-new-collection-daily.mjs "$config_json" --apply
```

설정 JSON(저장소 밖, 0600): `rootDir`, `discountWorkbook`, `approvedCarnetFile`, `reviewedBrandsFile`. `rootDir/backups`는 최초 적용과 같은 폴더여야 한다(최초 검증 기록과 실행별 백업·시도 기록이 여기에 있다).

일일 적용 조건은 최초 검증 기록, `NEW_COLLECTION_AUTOSYNC=on`, 일일 실행의 자동 생성 검증 SHA, Render `NEW_COLLECTION_META_WRITES=on`, 동시 실행 잠금, 실행별 백업·시도 기록, 사후 재조회와 자동 롤백이다. 일일 예약과 별도로, 같은 날 다시 실행하면 최신 원천과 Meta 구성을 재조회한다. 변경이 없으면 쓰기 없이 종료한다.

macOS LaunchAgent 예시(설치는 별도 승인):

```xml
<key>ProgramArguments</key><array><string>/usr/local/bin/node</string><string>REPO/scripts/run-new-collection-daily.mjs</string><string>CONFIG_JSON</string><string>--apply</string></array>
<key>EnvironmentVariables</key><dict><key>NEW_COLLECTION_AUTOSYNC</key><string>on</string></dict>
<key>StartCalendarInterval</key><dict><key>Hour</key><integer>12</integer><key>Minute</key><integer>0</integer></dict>
```

## 운영 주의

- 추가 분기의 `in stock`은 Meta 동적 조건이라 품절·재입고에 따라 옵션 포함 여부가 달라진다.
- 세트를 쓰는 광고의 노출 상품 범위가 적용 즉시 넓어진다.
- ECOUNT 04:00 자동 동기화는 `autoApprove: false`로 실행된다. 신규 브랜드는 PENDING으로 기록만 되고 자동 승인되지 않는다. 수동 실행은 `--no-auto-approve`로 같은 동작을 선택한다.

## 6개월 기간과 시즌

- Cafe24 전체 상품 응답의 `created_date`를 KST 날짜로 바꾸고 달력상 6개월을 더한다. 대상 월에 같은 일자가 없으면 그 달 말일을 쓴다. 만료일 당일부터 제외하며 판매·재고 변동은 날짜를 바꾸지 않는다.
- 승인된 시즌 기준은 KST 1월과 7월에 전환하는 상·하반기 규칙으로 계산한다. 코드 끝자리는 상반기 1, 하반기 3이다. 현재·직전 두 시즌은 신규 선별에 쓰고, 기존 구성원은 시즌 전환만으로 제외하지 않는다.
- 중복 상품명·품목 연결, 혼재 시즌, 등록일 결측·미래·이상값, 상품 URL 불일치는 보류한다. 삭제된 상품의 재등록 이력까지 현재 Cafe24 전수 응답에서 재현할 수는 없다.
- ECOUNT 당일 전수 데이터는 식별과 매입유형 확인을 위해 계속 필요하다. 추가 상품의 재고는 Cafe24 판매 상태와 Meta 재고 옵션을 확인하며, 그 재고 옵션은 Meta의 광고 자격 조회 결과와 일치해야 한다.
- 기간 제외는 승인 해시에 상품번호와 기존 옵션 ID를 묶는다. Render 쓰기에서 기존 상품 구성으로 승인된 옵션 집합을 다시 계산하며, 비승인 제거 또는 예상과 다른 구성은 실패로 처리한다. 수동 롤백은 현재 필터와 연결된 서버 백업의 원본 및 구성원과 일치해야 한다.

현재 옵션이 없는 상품은 기존 추가 분기에 등록된 ID 또는 원본 분기에 등록되면서 Cafe24나 Meta에서 품절이 확인된 ID를 대상으로 한다. 신뢰할 수 있는 등록일과 매칭이 있는 경우에만 만료 처리한다. 이 경우 제외 옵션은 0개이며, 상품번호 자체가 필터의 제외 조건에 남아 재입고로 재편입되지 않는다.

## STEP 9-B Render 실행과 STEP 9-C 검증

기준 커밋은 08c5cacce3a3bcf2cb9d2bd3913d3e3540301ad8이다. Render의 기존 서버 타이머에서 일일 수집기와 검증 실행기를 호출한다. ECOUNT 원장은 기존 사무실 경로에서 공급한다. 서버의 기존 인증된 HTTP 경로로 자료를 읽으며 기존 NEW COLLECTION 필터 게이트웨이와 롤백 절차를 사용한다.

### 승인 후 이전 절차

1. 자동 실행과 Meta 쓰기를 OFF로 둔다. 영구 디스크의 `$WORK_DIR/new-collection/` 및 기존 `$WORK_DIR/new-collection-backups/`를 목록화한다. 기존 상태와 실패 잠금 및 백업을 보존한다. 준비 영역에서 SHA-256을 확인한 승인 사본만 게시한다. 디렉터리 권한은 0700, 설정·입력·증빙 권한은 0600으로 설정한다.
2. 할인 워크북, CARNET 예외, 검토 브랜드, 과거 최초 승인 목록을 원본 해시와 함께 준비한다. 변경 시 승인된 새 버전에 대해 해시를 다시 계산하고 설정을 원자적으로 교체한다.
3. Render의 기존 승인 canonical 브랜드 원장과 현재 호환 원장·별칭을 사용한다. 기존 변환기로 두 호환 파일이 canonical 전체와 일치하는지 검증한다. 승인본을 덮어쓰거나 이전 실행 해시를 새 승인 값으로 사용하지 않는다.
4. 기존 최초 VERIFIED 마커와 대응 로컬 백업 원본을 보존하고 해시를 기록한다. 백업을 바이트 그대로 새 루트에 복사하고, 동일 바이트 확인 후 서버용 마커에서 해당 복사본의 절대 경로로 참조만 변경한다. 원본 마커와 서버 경로 파일의 해시를 함께 기록한다. 기존 Render 최초 백업은 제자리에 둔다. 코드가 양쪽의 원본 필터, 원본·적용안·승인 해시, 전체 옵션 ID를 대조한다. 최초 적용 재실행이나 새로운 최초 검증 사건 기록은 필요 없다.
5. `$WORK_DIR/new-collection/config.json`에 아래 필드를 넣는다. 승인 입력과 자격증명은 Git에 포함하지 않는다.

| 필드 | 값 |
| --- | --- |
| `rootDir` | 서버 실행 루트의 절대 경로 |
| `discountWorkbook`, `approvedCarnetFile`, `reviewedBrandsFile`, `approvedInitialFile` | 승인된 파일 4개의 절대 경로 |
| `inputSha256` | 위 파일 키 4개의 바이트 SHA-256 |
| `initialMarkerSha256`, `initialBackupSha256` | 서버 VERIFIED 경로 파일과 원본 그대로 복사한 대응 백업 해시 |
| `renderInitialBackup`, `renderInitialBackupSha256` | 기존 Render 최초 백업 파일명과 바이트 SHA-256 |

### 실행 상태와 복구

- 기본값 OFF다. Render·영구 `WORK_DIR`·내부 인증이 확인되어야 예약 실행이 가능하다. 별도 승인 후 `NEW_COLLECTION_SERVER_SCHEDULER=preview`로 운영 읽기 검증한다. 실제 쓰기는 `NEW_COLLECTION_SERVER_SCHEDULER=apply`, `NEW_COLLECTION_AUTOSYNC=on`, `NEW_COLLECTION_META_WRITES=on` 및 기존 최초 적용 증빙 검증을 모두 요구한다.
- 11:35 KST부터 자정 전까지 1분마다 당일 완전 원장을 확인한다. 후속 수집기는 원장 API 시각·건수를 디스크 원장과 대조하고, 재고 응답의 당일 수집 시각과 완전성을 확인한다. ECOUNT 수량은 선정 조건에 포함되지 않는다.
- 예약은 당일 동일 모드의 완료 이후 멈춘다. 동일 날짜 수동 재실행은 같은 서버 루트의 기존 일일 CLI를 사용한다. 수동 실행 시에도 `--server`를 전달하고 기존 서버 인증 환경에서 내부 포트로 연결한다. 별도 PC의 Meta 쓰기는 비활성 상태를 유지한다. 무변경은 기존 실행기가 POST 없이 종료한다.
- `.scheduler.lock`은 서버 실행 간, `.daily.lock`은 일일 수집 시작부터 결과 저장까지 중복을 막는다. 갑작스런 종료 후 남은 잠금이나 `RUNNING`은 자동 재시작으로 정리되지 않는다. 진행 중 프로세스, 최근 시도, 양쪽 백업과 실제 Meta 구성을 대조한 뒤 기존 실패 잠금·승인 롤백 절차로 복구한다. 최신 상태는 `status.json`, 실행 근거는 타임스탬프별 `runs/…/result.txt`와 기존 백업 및 시도 기록에서 확인한다.
- `GET /api/meta/new-collection/status`는 내부 Basic 인증을 요구하고 캐시를 금지한다. 모드, 결과, 실행·원천 시각, 원천별 완전성, 추가·제외·옵션 검증 건수와 잠금 여부를 제공한다. `sourceComplete`는 스케줄러 ECOUNT 검사이며 나머지 원천은 `sources`에 표시된다. 기존 신상·광고 누락 점검이 추후 이 GET을 조회할 때 모드와 `updatedAt`의 KST 날짜를 확인한다. 11:35 이전 또는 원장 지연 때 이전 결과를 당일 완료로 처리하지 않는다. 기존 ChatGPT 자동화 변경에는 별도 승인이 필요하다.

### 보관 및 Starter 검증 계획

- 최근 30일의 실행 스냅샷을 보관한다. 30일이 지난 완료·무변경 실행에서 재생성 가능한 snapshot 디렉터리만 정리 후보로 삼는다. 최초 VERIFIED, 모든 백업·시도·감사 기록, 실패·진행 중·복구 실행은 보존한다. 자동 삭제는 이번 변경에 포함되지 않는다.
- 기존 스냅샷 약 5.22 MB 기준 하루 한 번이면 월 약 157 MB다. 전체 실행 약 6.28 MB 기준 하루 한 번 약 188 MB, 두 번 약 377 MB다. 운영 검증에서 실행 전후 `df -h`와 `du -sh`, 수집·플래너와 웹 서버가 겹치는 시간의 Render 메모리 최대치, 실행 시간을 기록한다. 평상시 트래픽과 당일 재실행을 함께 측정하고 적용 전 Starter 여유를 검증한다.
- 로컬 재현 명령은 `node --test test/new-collection*.test.mjs`와 `npm run check`다. 스케줄러 검증은 임시 원장과 가짜 실행기를 사용하며 HTTP 인증 검증은 루프백에서 수행한다. 기존 같은 날짜 재실행, 무변경 POST 0회, 상품 정책 및 롤백 회귀 테스트를 함께 실행한다.

### STEP 9-C 수정 검증

- ECOUNT 공급 경로는 기존 재고·진단 묶음과 뒤따르는 상품 마스터 게시를 사용한다. Render 업로드 수신부가 같은 요청에 실린 재고 바이트 SHA-256을 진단에 기록한다. 기존 샘플이나 재고만 업로드한 자료는 이 증거가 없거나 불일치하므로 실행을 차단한다. 서버 코드 배포 후 사무실에서 첫 정상 정기 게시가 끝나야 새 증거를 사용할 수 있다. 운영 파일을 보정하거나 기존 증거를 생성하는 별도 절차는 없다.
- 스케줄러는 상품 마스터와 진단의 수집 세대 및 건수부터 비교한다. 수집기는 기존 최신 재고 원본을 한 번 읽고 SHA-256, 전체 건수와 모든 상품코드를 검증한다. 수집 종료, Meta 읽기 전수 수집 종료 및 실제 필터 쓰기 직전에 같은 바이트인지 재확인한다. 서버 경로는 무거운 inventory overview 요청을 보내지 않는다.
- 원장이 늦거나 게시가 진행 중이면 `WAITING_ECOUNT`로 1분마다 다시 확인한다. HTTP 429/500/502/503/504와 지정한 전송 오류가 쓰기 전에 발생하면 5분 간격으로 최대 2회 재시도한다. 승인 원본 불일치, 실제 쓰기 실패, 결과가 불명확하거나 `VERIFY_FAILED`인 경우 자동 재시도하지 않는다.
- 영구 디스크의 여유를 측정할 수 없거나 128 MiB 미만이면 `BLOCKED_STORAGE`로 보고한다. `node scripts/new-collection-storage.mjs ROOT_DIR`는 30일이 지난 검증 완료 Preview 또는 무변경 스냅샷만 후보로 출력한다. 최초·필터·실패·복구 백업, 실행 결과와 감사 기록은 범위에서 제외하며, 잠금이 있으면 후보를 내지 않는다. 파일을 삭제하는 기능은 없다.
- OAuth의 `samplas.read`에 한해 `get_new_collection_sync_status`를 제공한다. 기존 내부 인증으로 고정된 루프백 GET만 호출한다. `today`와 `runDate`는 KST 기준이며, 이전 날짜 기록은 당일 `NOT_RUN`으로 구분한다. 이전 미종료 실행과 잠금 여부도 표시한다. 기존 ChatGPT 자동화 연결은 별도 승인 범위다.
- Claude 재검증에서는 정기 ECOUNT 게시의 재고 바이트와 진단·마스터 세대를 확인하고, 승인된 Meta 쓰기 OFF Preview를 실행한다. 실행 전후 `df -k`, `du -sk`, 서비스 및 자식 프로세스의 동시 메모리 최고치, 재시작/OOM 여부를 기록한다. 동일 경로의 웹 p95 지연과 5xx를 Preview 전·중·후 같은 길이의 창에서 비교한다. 디스크 보관 dry-run과 OAuth 상태 GET을 확인한 뒤 운영 활성화 가능 여부를 판단한다.

### FINAL FIX 승인 후 Render Preview 및 복구 검증

- 기준 main은 `c1ef79eeb7ac1a50ed84ea3ba9ab5dffd9618bb7`이다. SYSTEM DIRECTOR `system:read`와 NEW COLLECTION `samplas.read`의 도구 노출과 권한 분리를 확인한다.
- 승인된 Preview 검증에서는 Meta 쓰기와 자동 쓰기를 OFF로 유지한다. Render 운영 코드 적용 후 사무실의 정상 정기 게시가 재고 진단에 세대·원본 증거를 남겼는지 확인한다. 기존 파일·승인 목록·VERIFIED 증빙의 해시를 보존한다. 진행 중인 실행이나 미해결 잠금을 우회하지 않는다.
- Mac 일일 실행은 인증된 Render GET에서 같은 ECOUNT 세대와 최신 승인 브랜드 원장을 받는다. 실행별 `source-audit.json`을 보존하고, 플래너용 `snapshot/source-proof.json`의 세대 해시와 ECOUNT 스냅샷 해시를 검증한다. 오래된 스냅샷으로 실제 적용하려면 먼저 최신 수집과 해당 모드의 기존 승인 절차가 필요하다. 운영 쓰기 게이트도 두 원천의 현재 해시를 다시 확인한다. 이전 백업을 사용하는 승인 롤백에는 이 당일 원천 요건을 적용하지 않는다.
- 서버 전체 실행 제한은 25분이다. 마지막 운영 읽기 Preview 약 4분, 요청별 제한 최대 2분, 실제 쓰기·검증 요청 제한 15분을 근거로 설정했다. 수집 워커가 종료된 뒤 검증 프로세스를 시작한다. 서버·자식이 속한 Linux cgroup의 메모리(`memory.current`에서 회수 가능한 `inactive_file`을 뺀 값)를 기준으로 사용량이 50% 이하이며 여유가 256 MiB 이상일 때만 시작하고, 2초 단위 관측에서 88% 도달 또는 계측 실패 시 중단한다. 이는 RSS 상한 보장이 아니다. 128 MiB 디스크 보호도 유지한다.
- 승인된 Render 측정에서 시작 전·수집 중·검증 중·종료 후 cgroup 사용량과 한도, 실행 시간, 디스크 증가분, 웹 p95와 5xx를 기록한다. 정상 웹 읽기 트래픽 전후 같은 시간 창을 비교한다. 실행 시간을 넘기거나 메모리 기준을 밟는 복구 시험은 운영 쓰기 OFF와 격리된 시험 입력으로 진행한다.
- `PRE_WRITE`는 감독 종료까지 쓰기 시작 기록이 확인되지 않은 경우다. Preview 종료 시 자식·손자 프로세스가 남지 않았는지 확인하고, 잔존하는 실행 잠금은 실행 결과 및 보관 증빙을 검토한 운영자가 처리한다. `WRITE_UNKNOWN` 및 `previousRunUnresolved`는 Meta 필터와 옵션, 실행 시도·서버 백업, `receipts/` 증빙을 먼저 대조하고 별도 승인 복구 절차를 따른다. `runningOverdue`는 당일 진행 기록이 시간 제한을 넘겼음을 뜻한다. 실패 잠금·백업·감사 기록은 자동 삭제 대상이 아니다.
