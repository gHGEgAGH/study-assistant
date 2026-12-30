export interface UserProfile {
  display_name: string;
  avatar_path: string | null;
  avatar_version: number;
  updated_at?: string;
}

export const DEFAULT_DISPLAY_NAME = '学习者';
export const MAX_DISPLAY_NAME_LENGTH = 32;
export const MAX_AVATAR_RAW_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_AVATAR_COMPRESSED_BYTES = 512 * 1024; // 512 KB
export const AVATAR_OUTPUT_SIZE = 256;

export const AVATAR_COLOR_PALETTE = [
  '#4F46E5',
  '#0D9488',
  '#15803D',
  '#B45309',
  '#BE123C',
  '#7C3AED',
  '#1D4ED8',
  '#334155',
] as const;

const PROFILE_CACHE_PREFIX = 'stepwise_user_profile_v1_';

export function getEmailPrefix(email?: string | null): string {
  if (typeof email !== 'string') return '';
  const trimmed = email.trim();
  if (!trimmed) return '';
  const atIndex = trimmed.indexOf('@');
  const prefix = atIndex >= 0 ? trimmed.slice(0, atIndex) : trimmed;
  return prefix.trim();
}

export function resolveDisplayName(
  profile?: Pick<UserProfile, 'display_name'> | null,
  email?: string | null
): string {
  const customName = typeof profile?.display_name === 'string' ? profile.display_name.trim() : '';
  if (customName) return customName;

  const emailPrefix = getEmailPrefix(email);
  if (emailPrefix) return emailPrefix;

  return DEFAULT_DISPLAY_NAME;
}

export function countDisplayNameChars(raw: string): number {
  return Array.from(raw.trim()).length;
}

export function getAvatarInitial(name?: string | null): string {
  const trimmed = typeof name === 'string' ? name.trim() : '';
  const source = trimmed || DEFAULT_DISPLAY_NAME;
  const firstChar = Array.from(source)[0] || '学';
  if (/^[a-zA-Z]$/.test(firstChar)) {
    return firstChar.toUpperCase();
  }
  return firstChar;
}

export function fnv1aHash32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export function getAvatarBgColor(userId?: string | null): string {
  const key = typeof userId === 'string' ? userId.trim() : '';
  const hash = fnv1aHash32(key);
  return AVATAR_COLOR_PALETTE[hash % AVATAR_COLOR_PALETTE.length];
}

export function resolveAvatarUrl(
  userId?: string | null,
  profile?: Pick<UserProfile, 'avatar_path' | 'avatar_version'> | null
): string | null {
  const cleanUserId = typeof userId === 'string' ? userId.trim() : '';
  if (!cleanUserId) return null;

  const avatarPath = typeof profile?.avatar_path === 'string' ? profile.avatar_path.trim() : '';
  if (!avatarPath) return null;

  const rawVersion = Number(profile?.avatar_version);
  const version = Number.isFinite(rawVersion) && rawVersion >= 0 ? Math.floor(rawVersion) : 0;
  return `/api/profile/avatar-asset/${encodeURIComponent(cleanUserId)}?v=${version}`;
}

function getProfileCacheKey(userId: string): string {
  return `${PROFILE_CACHE_PREFIX}${userId}`;
}

export function loadCachedUserProfile(userId: string): UserProfile | null {
  const cleanUserId = userId.trim();
  if (!cleanUserId || typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(getProfileCacheKey(cleanUserId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<UserProfile> | null;
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      display_name: typeof parsed.display_name === 'string' ? parsed.display_name : '',
      avatar_path:
        typeof parsed.avatar_path === 'string' && parsed.avatar_path ? parsed.avatar_path : null,
      avatar_version:
        Number.isFinite(Number(parsed.avatar_version)) && Number(parsed.avatar_version) >= 0
          ? Math.floor(Number(parsed.avatar_version))
          : 0,
      updated_at: typeof parsed.updated_at === 'string' ? parsed.updated_at : undefined,
    };
  } catch {
    return null;
  }
}

export function saveCachedUserProfile(userId: string, profile: UserProfile): void {
  const cleanUserId = userId.trim();
  if (!cleanUserId || typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(
      getProfileCacheKey(cleanUserId),
      JSON.stringify({
        display_name: profile.display_name || '',
        avatar_path: profile.avatar_path || null,
        avatar_version: Number(profile.avatar_version) || 0,
        updated_at: profile.updated_at,
      })
    );
  } catch {
    // Ignore storage quota errors
  }
}

export function clearCachedUserProfile(userId?: string): void {
  if (typeof localStorage === 'undefined') return;
  try {
    if (userId && userId.trim()) {
      localStorage.removeItem(getProfileCacheKey(userId.trim()));
      return;
    }
    const keysToRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i);
      if (k && k.startsWith(PROFILE_CACHE_PREFIX)) {
        keysToRemove.push(k);
      }
    }
    for (const k of keysToRemove) {
      localStorage.removeItem(k);
    }
  } catch {
    // Ignore storage errors
  }
}
