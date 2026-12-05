import { usePreferences } from "./preferences";
import { ThemeSettings } from "./ThemeSettings";
import { errorCodeOf } from "../../../shared/errors";
import { ErrorPanel } from "../../ErrorPanel";
import { LicenseDialog } from "./LicenseDialog";
import { useEffect, useRef, useState } from "react";
import type { DiagnosticPreview } from "../../../shared/diagnostics";
import type { SettingsView } from "../../../shared/settings";

function DesktopScaleControl({ value, disabled, save }: {
  value: number;
  disabled: boolean;
  save(value: number): Promise<void>;
}) {
  const input = useRef<HTMLInputElement>(null);
  const saveLatest = useRef(save);
  saveLatest.current = save;
  const pending = useRef<number | null>(null);
  const writing = useRef(false);
  const [draft, setDraft] = useState<number | null>(null);
  useEffect(() => {
    const slider = input.current;
    if (!slider) return;
    // A native range change commits on release (or a keyboard step).
    // Pointer input updates the displayed percentage without writing on every move.
    const commit = async () => {
      pending.current = slider.valueAsNumber;
      if (writing.current) return;
      writing.current = true;
      try {
        while (pending.current !== null) {
          const next = pending.current;
          pending.current = null;
          await saveLatest.current(next);
        }
      } finally {
        writing.current = false;
        setDraft(null);
      }
    };
    slider.addEventListener("change", commit);
    return () => slider.removeEventListener("change", commit);
  }, []);
  const shown = draft ?? value;
  return (
    <label className="desktop-scale-setting">
      <span>Desktop 표시 배율 <output>{shown}%</output></span>
      <span className="desktop-scale-range">
        <small aria-hidden="true">70%</small>
        <input ref={input} aria-label="Desktop 표시 배율" aria-valuetext={`${shown}%`}
          type="range" min={70} max={150} step={5} disabled={disabled} value={shown}
          onChange={(event) => setDraft(event.currentTarget.valueAsNumber)} />
        <small aria-hidden="true">150%</small>
      </span>
    </label>
  );
}

export function SettingsPane({
  version,
  visible = true,
}: {
  version: string;
  visible?: boolean;
}) {
  const preferences = usePreferences();
  const [licensesOpen, setLicensesOpen] = useState(false);
  const [preview, setPreview] = useState<DiagnosticPreview | null>(null),
    [diagnosticNotice, setDiagnosticNotice] = useState("");
  const diagnosticDialog = useRef<HTMLDialogElement>(null),
    previewRef = useRef<DiagnosticPreview | null>(null);
  previewRef.current = preview;
  useEffect(() => {
    if (preview) diagnosticDialog.current?.showModal();
  }, [preview]);
  useEffect(
    () => () => {
      if (previewRef.current)
        void window.sshOS.settings
          .releaseDiagnostics(previewRef.current.token)
          .catch(() => {});
    },
    [],
  );
  const closePreview = () => {
    if (preview)
      void window.sshOS.settings
        .releaseDiagnostics(preview.token)
        .catch(() => {});
    setPreview(null);
  };
  const [data, setData] = useState<SettingsView | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const read = () => window.sshOS.settings.get().then(setData);
  useEffect(() => {
    setData(preferences);
  }, [preferences]);
  useEffect(() => {
    if (!visible) return;
    let alive = true;
    void window.sshOS.settings.get().then(
      (value) => {
        if (alive) setData(value);
      },
      (failure) => {
        if (alive) setError(errorCodeOf(failure));
      },
    );
    return () => {
      alive = false;
    };
  }, [visible]);
  const change = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await action();
      await read();
    } catch (failure) {
      setError(errorCodeOf(failure));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="app-content settings-pane">
      <div className="settings-intro">
        <div>
          <h2>sshOS(시오스)</h2>
          <p>버전 {version} · 프로젝트 라이선스 AGPL-3.0-only</p>
        </div>
        <button onClick={() => setLicensesOpen(true)}>오픈소스 라이선스</button>
      </div>
      {licensesOpen && <LicenseDialog close={() => setLicensesOpen(false)} />}
      {error && <ErrorPanel error={error} phase={null} target={"로컬 설정"} />}
      <ThemeSettings
        value={preferences?.theme ?? "chocolate"}
        disabled={busy || !preferences}
        change={change}
      />
      <section className="settings-section">
        <div className="settings-section-heading">
          <h3>화면과 파일</h3>
          <p>파일 목록의 표시 방식을 정합니다.</p>
        </div>
        <DesktopScaleControl
          value={preferences?.desktopScale ?? 90}
          disabled={busy || !preferences}
          save={async (value) => {
            try {
              setError("");
              await window.sshOS.settings.setDesktopScale(value);
            } catch (failure) {
              setError(errorCodeOf(failure));
            }
          }}
        />
        <label className="settings-toggle">
          <input
            type="checkbox"
            checked={preferences?.showHiddenFiles ?? false}
            disabled={busy || !preferences}
            onChange={(event) => {
              const checked = event.target.checked;
              void change(() => window.sshOS.settings.setHidden(checked));
            }}
          />
          <span>
            <strong>숨김파일 보기</strong>
            <small>
              Desktop과 모든 탐색기에 적용하며 다음 실행에도 유지합니다.
            </small>
          </span>
        </label>
      </section>
      <section className="settings-section">
        <div className="settings-section-heading">
          <h3>저장 호스트 지문</h3>
          <p>
            삭제를 승인하면 해당 endpoint의 모든 연결과 대기 작업을 종료합니다.
            다음 연결에는 지문을 다시 승인해야 합니다.
          </p>
        </div>
        {data?.hostTrust.length === 0 && <p>저장한 지문 없음</p>}
        {data?.hostTrust.map((row) => (
          <article key={row.endpoint} className="settings-record">
            <div>
              <strong>{row.endpoint}</strong>
              <code>{row.fingerprint}</code>
              <p>
                {row.trusted ? "사용자 승인됨" : "복구본 · 재승인 필요"} ·{" "}
                {row.approvedAt}
              </p>
            </div>
            <button
              disabled={busy}
              onClick={() => {
                void change(() =>
                  window.sshOS.settings.removeTrust(row.endpoint),
                );
              }}
            >
              연결 해제 후 지문 삭제
            </button>
          </article>
        ))}
      </section>
      <section className="settings-section">
        <div className="settings-section-heading">
          <h3>저장 인증정보</h3>
          <p>
            비밀번호와 키 passphrase 원문은 표시하지 않습니다. 삭제는 해당
            프로필의 작업과 연결을 종료한 뒤 로컬 암호문을 지웁니다.
          </p>
        </div>
        {data?.savedSecrets.length === 0 && <p>저장한 인증정보 없음</p>}
        {data?.savedSecrets.map((row) => (
          <article key={row.profileId} className="settings-record">
            <div>
              <strong>{row.name}</strong>
              <p>
                {row.username}@{row.endpoint} ·{" "}
                {row.authentication === "password"
                  ? "비밀번호"
                  : "키 passphrase"}
              </p>
            </div>
            <button
              disabled={busy}
              onClick={() => {
                void change(() =>
                  window.sshOS.settings.removeSecret(row.profileId),
                );
              }}
            >
              연결 해제 후 저장 인증정보 삭제
            </button>
          </article>
        ))}
      </section>
      <section className="settings-section">
        <div className="settings-section-heading">
          <h3>진단과 개인정보</h3>
          <p>
            기본 로그는 고정 오류 코드·작업 ID·상태·시간·버전만 기록합니다.
            서버·경로가 남는 작업 기록은 별도로 로컬에 저장됩니다. 진단에는 서버
            주소·사용자명·경로·인증정보·파일·명령·터미널 본문을 넣지 않습니다.
          </p>
        </div>
        <button
          disabled={busy}
          onClick={() => {
            void change(async () => {
              setDiagnosticNotice("");
              setPreview(await window.sshOS.settings.previewDiagnostics());
            });
          }}
        >
          진단 미리보기
        </button>
        {diagnosticNotice && <p role="status">{diagnosticNotice}</p>}
        {preview && (
          <dialog
            ref={diagnosticDialog}
            className="diagnostics-dialog"
            onCancel={(event) => {
              event.preventDefault();
              closePreview();
            }}
          >
            <h3>내보낼 진단 내용</h3>
            <p>
              아래 JSON만 저장합니다. 기존 파일은 덮어쓰지 않습니다.
              미리보기는60초 후 만료합니다.
            </p>
            <pre tabIndex={0}>{preview.json}</pre>
            <div className="dialog-actions">
              <button
                disabled={busy}
                onClick={() => {
                  void change(async () => {
                    const result =
                      await window.sshOS.settings.exportRedactedDiagnostics(
                        preview.token,
                      );
                    setPreview(null);
                    setDiagnosticNotice(
                      result.saved
                        ? "진단 파일을 저장했습니다."
                        : "저장을 취소했습니다.",
                    );
                  });
                }}
              >
                저장 위치 선택
              </button>
              <button disabled={busy} onClick={closePreview}>
                닫기
              </button>
            </div>
          </dialog>
        )}
      </section>
      <section className="settings-section">
        <div className="settings-section-heading">
          <h3>인증정보 저장</h3>
          <p>
            연결할 때마다 저장 여부를 직접 선택합니다. 초기 기본값은 저장 안
            함입니다.
          </p>
        </div>
      </section>
    </section>
  );
}
