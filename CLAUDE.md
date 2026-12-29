<!-- code-review-graph MCP tools -->
## MCP Tools: code-review-graph

**IMPORTANT: This project has a knowledge graph. ALWAYS use the
code-review-graph MCP tools BEFORE using Grep/Glob/Read to explore
the codebase.** The graph is faster, cheaper (fewer tokens), and gives
you structural context (callers, dependents, test coverage) that file
scanning cannot.

### When to use graph tools FIRST

- **Exploring code**: `semantic_search_nodes_tool` or `query_graph_tool` instead of Grep
- **Understanding impact**: `get_impact_radius_tool` instead of manually tracing imports
- **Code review**: `detect_changes_tool` + `get_review_context_tool` instead of reading entire files
- **Finding relationships**: `query_graph_tool` with callers_of/callees_of/imports_of/tests_for
- **Architecture questions**: `get_architecture_overview_tool` + `list_communities_tool`

Fall back to Grep/Glob/Read **only** when the graph doesn't cover what you need.

### Key Tools

| Tool | Use when |
| ------ | ---------- |
| `detect_changes_tool` | Reviewing code changes — gives risk-scored analysis |
| `get_review_context_tool` | Need source snippets for review — token-efficient |
| `get_impact_radius_tool` | Understanding blast radius of a change |
| `get_affected_flows_tool` | Finding which execution paths are impacted |
| `query_graph_tool` | Tracing callers, callees, imports, tests, dependencies |
| `semantic_search_nodes_tool` | Finding functions/classes by name or keyword |
| `get_architecture_overview_tool` | Understanding high-level codebase structure |
| `refactor_tool` | Planning renames, finding dead code |

### Workflow

1. The graph auto-updates on file changes (via hooks).
2. Use `detect_changes_tool` for code review.
3. Use `get_affected_flows_tool` to understand impact.
4. Use `query_graph_tool` pattern="tests_for" to check coverage.

## SAMPLAS 개발 규칙

전역 승인 원칙에 추가로 적용한다. DIRECTOR의 현재 STEP 지시가 이 문서보다 우선한다.

### STEP 진행
- 시작할 때 기준 SHA(main, PR HEAD, 필요하면 Render LIVE)와 승인 범위를 확인한다. 기준과 다르면 중단한다.
- 보고는 한국어로 하고 판정(GO/NO-GO), 근거, UNVERIFIED, 다음 단일 STEP을 포함한다.
- 쿠폰 발급·회수, 광고 변경, 운영 DB 변경, 수집·Apply 강제 실행, 잠금 해제는 대상을 지정한 별도 승인이 필요하다.
- 금액·쿠폰·운영 데이터·잠금 관련 코드 변경은 Skill 호출 여부와 무관하게 영향 범위 확인과 회귀 검증을 한다.
- `code-review-graph` 도구가 세션에 없으면 설치하거나 재시도하지 않고 Grep/Read를 쓴다.
- 이 저장소의 worktree에 `CLAUDE.md`가 없으면 전역 원칙대로 없다고 보고하고 규칙의 원천을 찾는다. DIRECTOR가 명시적으로 승인한 신규 임시 테스트 저장소의 초기화에만 이 절차를 생략한다. 이 예외는 기존 저장소나 그 복제본, worktree에 적용하지 않으며, 승인되지 않은 작업을 허용하지 않는다.

### 테스트 판정
- 동일 환경의 main baseline 대비 신규 실패 0건이어야 한다. 병렬 실행에서만 나온 실패는 양쪽에서 단독 재실행해 판정한다.
- 기존 실패가 변경 기능의 정상 동작 확인을 가리면 신규 실패가 0건이어도 NO-GO다.
- 합성 테스트 결과와 실제 API 검증 결과를 구분해 보고한다.

### 디버깅과 Superpowers
- 재현 결과로 원인을 확인한 뒤 수정한다. 재현과 수정을 한 명령으로 묶지 않는다. 보고에서 실행한 검증과 추론을 구분한다.
- 다음에 해당하면 수정 전에 `superpowers:systematic-debugging`을 호출한다: 간헐적 실패, 첫 수정으로 해결되지 않은 버그, 금액·운영 데이터·잠금 관련 원인 불명 오류. 단순하고 원인이 확정된 버그에는 강제하지 않는다.
- 나머지 Superpowers Skill은 STEP에서 이름을 지정한 경우에만 호출한다.
- Skill은 DIRECTOR의 승인 범위를 넓히지 않으며 Commit, 설치, 기존 코드 삭제를 승인하지 않는다. Skill의 "전체 테스트 통과" 요구는 위 테스트 판정으로 대체한다.

### 중복 방지
- 같은 Skill은 세션에서 한 번만 불러온다. compact로 내용이 사라졌으면 다시 불러온다.
- 같은 STEP에서 SHA, 작업 파일, 환경이 그대로면 테스트 결과를 재사용하고 그 사실을 밝힌다. Merge·Deploy 직전 확인은 재사용하지 않는다.
