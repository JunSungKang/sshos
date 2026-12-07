import { errorCodeOf, errorMessages, type ErrorCode } from "./errors";
const actions: Partial<Record<ErrorCode, readonly string[]>> = {
  ARCHIVE_INVALID: ["일반 파일과 폴더로 구성된 tar.gz 또는 tgz 압축 파일을 선택하세요."],
  ARCHIVE_LIMIT: ["압축 파일을 더 작은 단위로 나눠 주세요."],
  ARCHIVE_UNAVAILABLE: ["서버에서 /usr/bin/python3와 gzip·tarfile 모듈을 사용할 수 있는지 확인하세요."],
  INPUT_LIMIT: [
    "대기 입력이 처리될 때까지 기다리세요. 거절된 입력은 자동으로 다시 보내지 않습니다.",
  ],
  CLIPBOARD_FAILED: [
    "OS 복사 단축키를 사용하거나 붙여넣기를 직접 다시 선택하세요.",
  ],
  RESTORE_REQUIRED: ["표시 다시 연결을 선택한 뒤 입력 가능 상태를 확인하세요."],
  DISPLAY_LIMIT: [
    "새 표시 시작을 선택하면 기존 표시 history를 지운 뒤 입력과 출력을 재개합니다.",
  ],
  INPUT_INVALID: ["입력한 이름·주소·인수를 확인하세요."],
  HOST_TRUST_REQUIRED: [
    "연결 화면에서 지문을 확인한 뒤 승인하거나 취소하세요.",
  ],
  HOST_KEY_CHANGED: ["연결 설정과 저장 지문을 확인하세요."],
  CONNECT_TIMEOUT: ["주소·포트를 확인한 뒤 새 연결을 요청하세요."],
  CONNECTION_LOST: ["작업 결과를 확인한 뒤 새 연결을 요청하세요."],
  AUTH_FAILED: ["계정·인증 설정을 수정하세요."],
  KEY_INVALID: ["다른 키를 선택하거나 지원 형식을 확인하세요."],
  AUTH_UNSUPPORTED: ["다른 인증 방식이나 지원하는 키를 선택하세요."],
  SECRET_UNAVAILABLE: ["인증정보를 다시 입력하거나 저장을 끄세요."],
  SFTP_UNAVAILABLE: ["연결 정보를 확인하세요."],
  OS_UNSUPPORTED: ["연결 화면의 확인된 OS를 확인하세요."],
  OS_UNKNOWN: [
    "연결 화면에서 Ubuntu24.04 여부를 세션별로 확인하거나 조회만 유지하세요.",
  ],
  PATH_UNSUPPORTED: ["다른 이름을 선택하거나 이 항목을 건너뛰세요."],
  PERMISSION_DENIED: ["대상 경로를 확인하거나 요청을 취소하세요."],
  NAME_CONFLICT: ["다른 이름을 선택하거나 이 항목을 건너뛰거나 취소하세요."],
  LOCAL_DISK_FULL: ["PC의 저장 공간을 확보한 뒤 공간 다시 확인을 선택하세요."],
  LOCAL_SPACE_UNKNOWN: ["PC의 임시 저장 디스크 상태를 확인한 뒤 공간 다시 확인을 선택하세요."],
  LOCAL_QUOTA_EXCEEDED: ["PC 계정의 할당량을 확인한 뒤 다시 시도하세요."],
  REMOTE_DISK_FULL: ["도착 서버의 공간을 확보한 뒤 다시 확인하세요."],
  REMOTE_QUOTA_EXCEEDED: ["도착 서버 계정의 할당량을 확인하세요."],
  REMOTE_WRITE_FAILED: ["도착 폴더의 권한과 저장 공간을 확인하세요."],
  HARDLINK_UNSUPPORTED: ["다른 위치를 선택하세요."],
  TEXT_IDENTITY_UNAVAILABLE: ["편집하려면 ‘다시 읽기’를 누른 뒤 ‘편집’을 선택하세요."],
  SOURCE_CHANGED: ["원본을 다시 선택하세요."],
  VERIFY_READ_DENIED: ["작업 상세에서 결과와 임시 경로를 확인하세요."],
  VERIFY_MISMATCH: ["작업 결과를 확인하세요."],
  IO_TIMEOUT: ["작업 상세에서 마지막 확인 단계를 확인하세요."],
  CANCEL_TOO_LATE: ["최종 파일 생성 결과를 기다리세요."],
  STORAGE_FAILED: ["저장 위치를 확인하고 저장소 다시 확인을 선택하세요."],
  RESULT_UNKNOWN: [
    "작업 상세의 실제 위치를 확인한 뒤 확인 후 기록 닫기를 선택하세요.",
  ],
  PARTIAL_RENAME: ["작업 상세에서 원본과 새 경로를 모두 확인하세요."],
  INPUT_RESULT_UNKNOWN: [
    "터미널 화면과 원격 상태를 직접 확인하세요. 입력을 다시 보내지 않습니다.",
  ],
  EXEC_RESULT_UNKNOWN: [
    "전체 작업에서 실행 관측 상태를 확인하세요. 자동으로 다시 실행하지 않습니다.",
  ],
  EXEC_PERMISSION: ["실행 방식에서 sh 또는 bash를 직접 선택하거나 취소하세요."],
  STOP_UNCONFIRMED: ["실행 출력과 작업 상세에서 종료 관측 여부를 확인하세요."],
};
const downloadMessages: Partial<Record<ErrorCode, string>> = {
  SOURCE_CHANGED: "다운로드가 끝나기 전에 원격 원본의 변경이 확인됐습니다.",
  VERIFY_MISMATCH: "다운로드한 내용과 로컬 임시 파일의 검증 결과가 일치하지 않습니다.",
  NAME_CONFLICT: "로컬 저장 경로에 같은 이름의 항목이 이미 있습니다.",
};
export type ErrorPresentation = {
  code: ErrorCode;
  userMessage: string;
  confirmedPhase: string | null;
  affectedTarget: string | null;
  actions: readonly string[];
  technicalDetails: { code: ErrorCode; rawDebugIncluded: false };
};
export function presentError(
  value: unknown,
  context: {
    confirmedPhase?: string | null;
    affectedTarget?: string | null;
    outcome?: "unknown" | "partial_rename";
    download?: boolean;
  } = {},
): ErrorPresentation {
  const code =
    context.outcome === "unknown"
      ? "RESULT_UNKNOWN"
      : context.outcome === "partial_rename"
        ? "PARTIAL_RENAME"
        : errorCodeOf(value);
  return {
    code,
    userMessage:
      (context.download ? downloadMessages[code] : undefined) ??
      errorMessages[code],
    confirmedPhase: context.confirmedPhase ?? null,
    affectedTarget: context.affectedTarget ?? null,
    actions: actions[code] ?? ["고정 오류 코드와 작업 상태를 확인하세요."],
    technicalDetails: { code, rawDebugIncluded: false },
  };
}
