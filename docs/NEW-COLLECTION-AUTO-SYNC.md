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

설정 JSON(저장소 밖, 0600): `rootDir`, `discountWorkbook`, `approvedCarnetFile`, `reviewedBrandsFile`, `brandListFile`, `brandAliasesFile`. `rootDir/backups`는 최초 적용과 같은 폴더여야 한다(최초 검증 기록과 실행별 백업·시도 기록이 여기에 있다).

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
