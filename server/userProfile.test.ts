import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AVATAR_COLOR_PALETTE,
  clearCachedUserProfile,
  countDisplayNameChars,
  DEFAULT_DISPLAY_NAME,
  fnv1aHash32,
  getAvatarBgColor,
  getAvatarInitial,
  getEmailPrefix,
  loadCachedUserProfile,
  resolveAvatarUrl,
  resolveDisplayName,
  saveCachedUserProfile,
} from '../src/lib/userProfile.ts';

test('resolveDisplayName follows priority: display_name -> email prefix -> default learner', () => {
  assert.equal(
    resolveDisplayName({ display_name: '  考研冲刺生  ' }, 'alice@example.com'),
    '考研冲刺生'
  );
  assert.equal(
    resolveDisplayName({ display_name: '' }, 'alice.wang@example.com'),
    'alice.wang'
  );
  assert.equal(
    resolveDisplayName({ display_name: '   ' }, 'bob@tsinghua.edu.cn'),
    'bob'
  );
  assert.equal(resolveDisplayName(null, 'charlie@test.org'), 'charlie');
  assert.equal(resolveDisplayName(null, '@invalid.com'), DEFAULT_DISPLAY_NAME);
  assert.equal(resolveDisplayName(null, ''), DEFAULT_DISPLAY_NAME);
  assert.equal(resolveDisplayName(undefined, undefined), DEFAULT_DISPLAY_NAME);
  assert.equal(getEmailPrefix('  user123@domain.com  '), 'user123');
});

test('getAvatarInitial extracts first Unicode character and uppercases ASCII letters', () => {
  assert.equal(getAvatarInitial('alice'), 'A');
  assert.equal(getAvatarInitial('  bob'), 'B');
  assert.equal(getAvatarInitial('Zoe'), 'Z');
  assert.equal(getAvatarInitial('林同学'), '林');
  assert.equal(getAvatarInitial('408战神'), '4');
  // Surrogate-pair emoji must not be split into broken UTF-16 code units
  assert.equal(getAvatarInitial('🎓考研人'), '🎓');
  assert.equal(getAvatarInitial('🚀rocket'), '🚀');
  assert.equal(getAvatarInitial(''), '学');
  assert.equal(getAvatarInitial('   '), '学');
  assert.equal(countDisplayNameChars('🎓考研人'), 4);
});

test('getAvatarBgColor is deterministic via FNV-1a and always maps into the 8-color palette', () => {
  const paletteSet = new Set<string>(AVATAR_COLOR_PALETTE);
  assert.equal(AVATAR_COLOR_PALETTE.length, 8);

  const uidA = '11111111-1111-4111-8111-111111111111';
  const uidB = '22222222-2222-4222-8222-222222222222';

  const colorA1 = getAvatarBgColor(uidA);
  const colorA2 = getAvatarBgColor(uidA);
  assert.equal(colorA1, colorA2);
  assert.equal(paletteSet.has(colorA1), true);
  assert.equal(paletteSet.has(getAvatarBgColor(uidB)), true);
  assert.equal(paletteSet.has(getAvatarBgColor('')), true);

  // Verify FNV-1a produces well-distributed palette selections across sample UUIDs
  const seen = new Set<string>();
  for (let i = 0; i < 64; i += 1) {
    const id = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
    const c = getAvatarBgColor(id);
    assert.equal(paletteSet.has(c), true);
    seen.add(c);
  }
  assert.ok(seen.size >= 5, `expected palette distribution, got ${seen.size} distinct colors`);
  assert.equal(fnv1aHash32('hello'), fnv1aHash32('hello'));
});

test('resolveAvatarUrl builds versioned proxy asset URL or returns null when absent', () => {
  const uid = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  assert.equal(
    resolveAvatarUrl(uid, {
      avatar_path: `${uid}/avatar/avatar.webp`,
      avatar_version: 3,
    }),
    `/api/profile/avatar-asset/${uid}?v=3`
  );
  assert.equal(
    resolveAvatarUrl(uid, {
      avatar_path: `${uid}/avatar/avatar.webp`,
      avatar_version: 0,
    }),
    `/api/profile/avatar-asset/${uid}?v=0`
  );
  assert.equal(
    resolveAvatarUrl(uid, {
      avatar_path: null,
      avatar_version: 5,
    }),
    null
  );
  assert.equal(
    resolveAvatarUrl(uid, {
      avatar_path: '',
      avatar_version: 2,
    }),
    null
  );
  assert.equal(resolveAvatarUrl('', { avatar_path: 'x/avatar/avatar.webp', avatar_version: 1 }), null);
  assert.equal(resolveAvatarUrl(uid, null), null);
});

test('localStorage profile cache isolates by userId and clears cleanly on sign-out', () => {
  const store = new Map<string, string>();
  const mockStorage = {
    get length() {
      return store.size;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
    removeItem(key: string) {
      store.delete(key);
    },
    clear() {
      store.clear();
    },
  };

  const original = (globalThis as { localStorage?: unknown }).localStorage;
  (globalThis as { localStorage?: unknown }).localStorage = mockStorage;
  try {
    const user1 = 'user-1';
    const user2 = 'user-2';
    saveCachedUserProfile(user1, {
      display_name: '甲同学',
      avatar_path: 'user-1/avatar/avatar.webp',
      avatar_version: 2,
    });
    saveCachedUserProfile(user2, {
      display_name: '乙同学',
      avatar_path: null,
      avatar_version: 0,
    });

    assert.deepEqual(loadCachedUserProfile(user1), {
      display_name: '甲同学',
      avatar_path: 'user-1/avatar/avatar.webp',
      avatar_version: 2,
      updated_at: undefined,
    });
    assert.deepEqual(loadCachedUserProfile(user2), {
      display_name: '乙同学',
      avatar_path: null,
      avatar_version: 0,
      updated_at: undefined,
    });

    clearCachedUserProfile(user1);
    assert.equal(loadCachedUserProfile(user1), null);
    assert.equal(loadCachedUserProfile(user2)?.display_name, '乙同学');

    // Unscoped clear removes all cached profile entries without touching unrelated keys
    mockStorage.setItem('other_app_key', 'keep');
    clearCachedUserProfile();
    assert.equal(loadCachedUserProfile(user2), null);
    assert.equal(mockStorage.getItem('other_app_key'), 'keep');
  } finally {
    if (original === undefined) {
      delete (globalThis as { localStorage?: unknown }).localStorage;
    } else {
      (globalThis as { localStorage?: unknown }).localStorage = original;
    }
  }
});
