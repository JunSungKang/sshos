import { basename } from "node:path";
import type { Profile, ProfileView } from "../../shared/models";

// The same projection is used for the library and the live sidebar.
export function profileView(profile: Profile): ProfileView {
  const { keyPath, secretId, ...publicProfile } = profile;
  return {
    ...publicProfile,
    keyFilename: keyPath ? basename(keyPath) : null,
    hasSavedSecret: secretId !== undefined,
  };
}
