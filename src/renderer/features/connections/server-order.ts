import type { ProfileView } from "../../../shared/models";

// Profiles are appended in registration order. Stable sorting after reversal
// puts the newest unused profiles first without inventing connection dates.
export function sidebarProfiles(profiles: ProfileView[], query: string) {
  const term = query.trim().toLowerCase();
  return profiles.filter((p) => !p.hiddenFromSidebar &&
      [p.name, p.username, p.host, p.username + "@" + p.host + ":" + p.port]
        .some((field) => field.toLowerCase().includes(term)))
    .reverse()
    .sort((a, b) => (b.lastConnectedAt ?? 0) - (a.lastConnectedAt ?? 0));
}
