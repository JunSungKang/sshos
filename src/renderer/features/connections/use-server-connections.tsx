import { useCallback, useEffect, useRef, useState } from "react";
import { ConnectionPrompt, HostTrustPrompt } from "../../ConnectionPrompt";
import { errorCodeOf, userMessage } from "../../../shared/errors";
import { profileViewSchema, type ProfileView } from "../../../shared/models";
import {
  hostChallengeSchema,
  sessionViewSchema,
  type HostChallenge,
  type SessionCredentials,
  type SessionView,
} from "../../../shared/session-contracts";
import { hasLiveConnection } from "./connection-status";

type Login = {
  profile: ProfileView;
  onError(error: unknown): void;
};

export type PowerTarget = Pick<SessionView, "serverId" | "host" | "port" | "username" | "status">;

// The sidebar and Servers share the same session snapshot and dialogs. The
// profile library need not be visible (or mounted) to verify a fingerprint.
export function useServerConnections(notify: (message: string) => void) {
  const [loaded, setLoaded] = useState(false);
  const [profiles, setProfiles] = useState<ProfileView[]>([]);
  const [sessions, setSessions] = useState<SessionView[]>([]);
  const [challenge, setChallenge] = useState<HostChallenge>();
  const [login, setLogin] = useState<Login>();
  const [verifying, setVerifying] = useState(false);
  const [starting, setStarting] = useState<ReadonlySet<string>>(new Set());
  const requests = useRef(new Set<string>());
  const read = useRef(0);
  const refresh = useCallback(async () => {
    const sequence = ++read.current;
    const result = await window.sshOS.session.list();
    const rows = result.sessions.map((item) => sessionViewSchema.parse(item));
    if (read.current === sequence) {
      setProfiles(result.profiles.map((profile) => profileViewSchema.parse(profile)));
      setSessions(rows);
      setLoaded(true);
      setChallenge(result.challenges[0] ? hostChallengeSchema.parse(result.challenges[0]) : undefined);
    }
    return rows;
  }, []);

  useEffect(() => {
    const poll = () => void refresh().catch(() => {});
    poll();
    const timer = setInterval(poll, 500);
    return () => {
      clearInterval(timer);
      read.current++;
    };
  }, [refresh]);

  const report = (error: unknown) => notify(userMessage(errorCodeOf(error)));
  const connect = async (request: Login, credentials: SessionCredentials) => {
    const id = request.profile.id;
    if (requests.current.has(id)) return;
    requests.current.add(id);
    setStarting(new Set(requests.current));
    try {
      await window.sshOS.session.connect(id, credentials);
    } catch (error) {
      request.onError(error);
    } finally {
      await refresh().catch(report);
      requests.current.delete(id);
      setStarting(new Set(requests.current));
    }
  };

  const power = async (row: PowerTarget) => {
    notify("");
    try {
      if (hasLiveConnection(row.status)) {
        await window.sshOS.session.disconnect(row.serverId);
        await refresh();
        return;
      }
      // A saved credential may have been removed or the profile edited since
      // disconnect. Never cache login input or use the selected server as ID.
      const profiles = await window.sshOS.profile.list();
      const current = profiles.find((p) => p.id === row.serverId);
      if (!current) {
        await refresh();
        notify("This saved profile is no longer available.");
        return;
      }
      const profile = profileViewSchema.parse(current);
      if (profile.host !== row.host || profile.port !== row.port || profile.username !== row.username) {
        await refresh();
        notify("The server details changed. Check the updated address before reconnecting.");
        return;
      }
      const request = { profile, onError: report };
      if (profile.hasSavedSecret && row.status !== "failed")
        void connect(request, { saveSecret: false });
      else setLogin(request);
    } catch (error) {
      report(error);
    }
  };

  const trust = async (approve: boolean) => {
    if (!challenge || verifying) return;
    setVerifying(true);
    try {
      if (approve) await window.sshOS.trust.approve(challenge.challengeId);
      else await window.sshOS.trust.reject(challenge.challengeId);
    } catch (error) {
      report(error);
    } finally {
      await refresh().catch(report);
      setVerifying(false);
    }
  };

  const dialogs = (
    <>
      {login && (
        <ConnectionPrompt
          key={login.profile.id}
          profile={login.profile}
          close={() => setLogin(undefined)}
          submit={(credentials) => void connect(login, credentials)}
        />
      )}
      {challenge && (
        <HostTrustPrompt
          key={challenge.challengeId}
          challenge={challenge}
          busy={verifying}
          approve={() => void trust(true)}
          reject={() => void trust(false)}
        />
      )}
    </>
  );
  return { loaded, profiles, sessions, refresh, dialogs, power, prompt: setLogin, starting, verifying };
}
