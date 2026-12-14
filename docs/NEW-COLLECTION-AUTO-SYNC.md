# NEW COLLECTION 자동 추가

대상 카탈로그는 `593883097881439`, 상품 세트는 `648461198260362`다. 신규 263 시즌 사입 상품의 Cafe24 상품번호를 세트 필터의 추가 분기(`is_any` + `in stock`)에 덧붙인다. 기존 분기와 기존 구성원은 바꾸지 않는다. 모든 쓰기 스위치의 기본값은 OFF다.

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

`--preview`는 쓰기 없이 계획, 승인 SHA-256, Meta가 평가한 예상 구성원(기존 세트 ∪ 추가 분기 조회)과 제거·누락·예상 밖 옵션 수, Render ECOUNT 운영 스냅샷의 신선도를 보여 준다. 실행기는 `.env`에 Render 내부 인증이 있는 작업 폴더에서 실행한다.

승인 SHA-256은 모드, KST 실행일, 현재 필터, 새 필터, 예상 옵션 ID 전체, 승인 목록 SHA-256, 원천 SHA-256을 묶는다. 실행기는 잠금 아래 원천을 다시 읽어 같은 SHA가 나올 때만 진행한다. 일일 적용(`daily`)은 최초 검증 기록과 `NEW_COLLECTION_AUTOSYNC=on`이 있어야 하며, 50개 초과 시 해당 실행의 승인 SHA가 필요하다.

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

설정 JSON(저장소 밖, 0600): `rootDir`, `discountWorkbook`, `approvedCarnetFile`, `reviewedBrandsFile`, `brandListFile`, `brandAliasesFile`. `rootDir/backups`는 최초 적용과 같은 폴더여야 한다(최초 검증 기록과 일일 1회 기록이 여기에 있다).

쓰기 조건은 모두 기존 것 그대로다: 최초 검증 기록, `NEW_COLLECTION_AUTOSYNC=on`, 50개 초과 시 승인 SHA, Render `NEW_COLLECTION_META_WRITES=on`, 하루 1회 기록, 사후 재조회와 자동 롤백.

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
