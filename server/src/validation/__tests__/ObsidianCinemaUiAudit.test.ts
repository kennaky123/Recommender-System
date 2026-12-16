// server/src/validation/__tests__/ObsidianCinemaUiAudit.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const CLIENT_ROOT = path.resolve(__dirname, '../../../../client');
const CLIENT_SRC = path.join(CLIENT_ROOT, 'src');

test('Stage 0 (Task 1.1): index.html and index.css enforce Obsidian Cinema tokens and fonts without #0F1429 or D-DIN', () => {
  const html = fs.readFileSync(path.join(CLIENT_ROOT, 'index.html'), 'utf-8');
  const css = fs.readFileSync(path.join(CLIENT_SRC, 'index.css'), 'utf-8');

  assert.match(html, /Plus\+Jakarta\+Sans:wght@600;700;800/);
  assert.match(html, /Inter:wght@400;500;600/);
  assert.match(html, /<title>Space-X VOD — Rạp chiếu phim tuyển chọn<\/title>/);
  assert.match(html, /bg-\[#070709\]/);
  assert.match(html, /text-\[#F4F1EA\]/);
  assert.doesNotMatch(html, /d-din|Barlow|#0F1429|#F0EA75|AI Recommendations/i);

  const requiredTokens = [
    /--bg-canvas:\s*#070709/i,
    /--bg-elevated:\s*#0D0E12/i,
    /--bg-surface:\s*#14151B/i,
    /--bg-frosted:\s*rgba\(7,\s*7,\s*9,\s*0\.78\)/i,
    /--border-hairline:\s*rgba\(255,\s*255,\s*255,\s*0\.08\)/i,
    /--border-hover:\s*rgba\(255,\s*255,\s*255,\s*0\.22\)/i,
    /--border-focus:\s*#F4F1EA/i,
    /--text-primary:\s*#F4F1EA/i,
    /--text-secondary:\s*#A3A6B1/i,
    /--text-muted:\s*#6A6D78/i,
    /--accent-ivory:\s*#F4F1EA/i,
    /--accent-gold:\s*#E5C158/i,
    /--accent-danger:\s*#E5484D/i,
    /--progress-track:\s*rgba\(255,\s*255,\s*255,\s*0\.18\)/i,
    /--progress-fill:\s*#F4F1EA/i,
    /--font-display:\s*'Plus Jakarta Sans'/i,
    /--font-sans:\s*'Inter'/i,
    /\.font-display\b/,
    /\.cinema-focus-ring\b/,
  ];
  for (const pattern of requiredTokens) {
    assert.match(css, pattern, `Missing expected token or utility matching ${pattern}`);
  }

  assert.doesNotMatch(
    css,
    /#0F1429|#101831|#131A35|#0B1023|#F0EA75|spacex-backlit-btn|spacex-card-focused|mobile-tab-glow|D-DIN|Barlow/i
  );
});

test('Stage 0 (Task 1.2): cinemaFormat formats natural metadata, short device labels, and single-shot image fallback', async () => {
  const modUrl = pathToFileURL(path.join(CLIENT_SRC, 'lib/cinemaFormat.ts')).href;
  const fmt = (await import(modUrl)) as {
    CINEMA_FALLBACK_IMAGE: string;
    MOOD_VI_LABELS: Record<string, string>;
    DEVICE_SHORT_LABELS: Record<string, string>;
    resolveCinemaImage: (url?: string | null, fallbackSrc?: string) => string;
    formatMovieMetaParts: (m: {
      year: number;
      runtimeMinutes: number;
      genres: string[];
      resolution: string;
      communityRating: number;
      ratingCount: number;
    }) => string[];
    formatCompactMeta: (m: { year: number; runtimeMinutes: number; genres: string[] }) => string;
    applyImageFallbackOnce: (
      img: { src: string; dataset: Record<string, string | undefined> },
      fallbackSrc?: string
    ) => void;
  };

  assert.equal(fmt.CINEMA_FALLBACK_IMAGE, '/backdrops/interstellar.jpg');

  assert.deepEqual(fmt.MOOD_VI_LABELS, {
    all: 'Tất cả',
    intense: 'Căng thẳng',
    dramatic: 'Chiều sâu',
    'mind-bending': 'Xoắn não',
    epic: 'Hoành tráng',
    fun: 'Vui tươi',
    calm: 'Thư giãn',
  });

  assert.deepEqual(fmt.DEVICE_SHORT_LABELS, {
    'CABIN DISPLAY 8K': '8K Cabin',
    'CREW TABLET': 'Tablet',
    'SPACE-X VR HEADSET': 'VR',
  });

  assert.deepEqual(
    fmt.formatMovieMetaParts({
      year: 2024,
      runtimeMinutes: 166,
      genres: ['Sci-Fi', 'Adventure', 'Drama'],
      resolution: '8K',
      communityRating: 4.72,
      ratingCount: 120,
    }),
    ['2024', '166 phút', 'Sci-Fi, Adventure', '8K', '★ 4.7']
  );

  // Review Focus #2: omit missing/zero metadata cleanly
  assert.deepEqual(
    fmt.formatMovieMetaParts({
      year: 0,
      runtimeMinutes: 0,
      genres: [],
      resolution: '',
      communityRating: 0,
      ratingCount: 0,
    }),
    []
  );
  assert.deepEqual(
    fmt.formatMovieMetaParts({
      year: 2021,
      runtimeMinutes: 104,
      genres: ['Drama'],
      resolution: '4K',
      communityRating: 4.5,
      ratingCount: 0,
    }),
    ['2021', '104 phút', 'Drama', '4K']
  );

  assert.equal(
    fmt.formatCompactMeta({ year: 2023, runtimeMinutes: 112, genres: ['Sci-Fi'] }),
    '2023 · 112m'
  );
  assert.equal(
    fmt.formatCompactMeta({ year: 2023, runtimeMinutes: 0, genres: [] }),
    '2023'
  );
  assert.equal(
    fmt.formatCompactMeta({ year: 0, runtimeMinutes: 95, genres: [] }),
    '95m'
  );
  assert.equal(
    fmt.formatCompactMeta({ year: 0, runtimeMinutes: 0, genres: [] }),
    ''
  );

  // Review Focus #1: resolveCinemaImage & single-shot applyImageFallbackOnce
  assert.equal(fmt.resolveCinemaImage('   '), '/backdrops/interstellar.jpg');
  assert.equal(fmt.resolveCinemaImage(null), '/backdrops/interstellar.jpg');
  assert.equal(
    fmt.resolveCinemaImage('https://img.test/poster.jpg'),
    'https://img.test/poster.jpg'
  );

  const img = {
    src: 'https://broken.test/404.jpg',
    dataset: {} as Record<string, string | undefined>,
  };
  fmt.applyImageFallbackOnce(img);
  assert.equal(img.src, '/backdrops/interstellar.jpg');
  assert.equal(img.dataset.fallbackApplied, '1');
  img.src = 'https://other.test/still-broken.jpg';
  fmt.applyImageFallbackOnce(img);
  assert.equal(img.src, 'https://other.test/still-broken.jpg');
});

test('Stage 0 (Task 1.3): all 9 ui primitives use Obsidian Cinema tokens and zero variant="backlit" remains in client/src', () => {
  const uiDir = path.join(CLIENT_SRC, 'components/ui');
  const uiFiles = fs
    .readdirSync(uiDir)
    .filter((name) => name.endsWith('.tsx'))
    .sort();

  assert.deepEqual(uiFiles, [
    'badge.tsx',
    'button.tsx',
    'card.tsx',
    'dialog.tsx',
    'dropdown-menu.tsx',
    'input.tsx',
    'skeleton.tsx',
    'slider.tsx',
    'tabs.tsx',
  ]);

  const forbiddenLegacy =
    /#0F1429|#101831|#131A35|#0B1023|#060914|#04060D|#373B47|#87899D|#F0EA75|spacex-backlit-btn|\bbacklit\b/i;

  for (const name of uiFiles) {
    const content = fs.readFileSync(path.join(uiDir, name), 'utf-8');
    assert.doesNotMatch(
      content,
      forbiddenLegacy,
      `Legacy token or backlit variant leaked in components/ui/${name}`
    );
  }

  const buttonSrc = fs.readFileSync(path.join(uiDir, 'button.tsx'), 'utf-8');
  assert.match(buttonSrc, /rounded-full/);
  assert.match(buttonSrc, /\bfrosted:/);
  assert.match(buttonSrc, /\bdestructive:/);
  assert.match(buttonSrc, /#F4F1EA/);
  assert.match(buttonSrc, /#E5C158/);
  assert.match(buttonSrc, /#E5484D/);

  const sliderSrc = fs.readFileSync(path.join(uiDir, 'slider.tsx'), 'utf-8');
  assert.match(sliderSrc, /rounded-full/);
  assert.match(sliderSrc, /#F4F1EA/);

  // Review Focus #3: verify no remaining variant="backlit" call sites anywhere in client/src
  const walk = (dir: string): string[] => {
    const out: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...walk(full));
      else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
    }
    return out;
  };
  for (const file of walk(CLIENT_SRC)) {
    const src = fs.readFileSync(file, 'utf-8');
    assert.doesNotMatch(
      src,
      /variant\s*=\s*["']backlit["']/,
      `Found legacy variant="backlit" in ${path.relative(CLIENT_SRC, file)}`
    );
  }
});


test('Stage 0 (Task 2.1): keyboardShortcuts guards editable targets/modifiers and useDpadNavigation clamps ArrowLeft at col 0', async () => {
  const modUrl = pathToFileURL(path.join(CLIENT_SRC, 'lib/keyboardShortcuts.ts')).href;
  const ks = (await import(modUrl)) as {
    isEditableTarget: (target: unknown) => boolean;
    isSearchShortcutEvent: (event: {
      key: string;
      metaKey?: boolean;
      ctrlKey?: boolean;
      altKey?: boolean;
      shiftKey?: boolean;
      target: unknown;
    }) => boolean;
    computeNextDpadFocusIndex: (
      rowLengths: number[],
      currentRow: number,
      currentCol: number,
      dir: 'up' | 'down' | 'left' | 'right'
    ) => { row: number; col: number } | null;
  };

  // Review Focus #1: editable targets & modifier safety
  assert.equal(ks.isEditableTarget(null), false);
  assert.equal(ks.isEditableTarget({ tagName: 'DIV', isContentEditable: false }), false);
  assert.equal(ks.isEditableTarget({ tagName: 'INPUT' }), true);
  assert.equal(ks.isEditableTarget({ tagName: 'TEXTAREA' }), true);
  assert.equal(ks.isEditableTarget({ tagName: 'SELECT' }), true);
  assert.equal(ks.isEditableTarget({ tagName: 'DIV', isContentEditable: true }), true);
  assert.equal(
    ks.isEditableTarget({
      tagName: 'SPAN',
      isContentEditable: false,
      closest: (sel: string) => (sel.includes('contenteditable') ? {} : null),
    }),
    true
  );

  assert.equal(ks.isSearchShortcutEvent({ key: 'k', metaKey: true, target: { tagName: 'BODY' } }), true);
  assert.equal(ks.isSearchShortcutEvent({ key: 'K', ctrlKey: true, target: { tagName: 'DIV' } }), true);
  assert.equal(ks.isSearchShortcutEvent({ key: '/', target: { tagName: 'BODY' } }), true);
  assert.equal(ks.isSearchShortcutEvent({ key: '/', target: { tagName: 'INPUT' } }), false);
  assert.equal(ks.isSearchShortcutEvent({ key: 'k', metaKey: true, target: { tagName: 'TEXTAREA' } }), false);
  assert.equal(
    ks.isSearchShortcutEvent({ key: '/', target: { tagName: 'DIV', isContentEditable: true } }),
    false
  );
  assert.equal(ks.isSearchShortcutEvent({ key: 'k', altKey: true, target: { tagName: 'BODY' } }), false);
  assert.equal(ks.isSearchShortcutEvent({ key: '/', ctrlKey: true, target: { tagName: 'BODY' } }), false);
  assert.equal(ks.isSearchShortcutEvent({ key: '/', metaKey: true, target: { tagName: 'BODY' } }), false);
  assert.equal(ks.isSearchShortcutEvent({ key: 'Escape', target: { tagName: 'BODY' } }), false);

  // Review Focus #2: D-pad grid clamping (ArrowLeft at col 0 stays at col 0)
  assert.equal(ks.computeNextDpadFocusIndex([], 0, 0, 'left'), null);
  assert.deepEqual(ks.computeNextDpadFocusIndex([4, 2, 5], 1, 0, 'left'), { row: 1, col: 0 });
  assert.deepEqual(ks.computeNextDpadFocusIndex([4, 2, 5], 1, 1, 'left'), { row: 1, col: 0 });
  assert.deepEqual(ks.computeNextDpadFocusIndex([4, 2, 5], 1, 1, 'right'), { row: 1, col: 1 });
  assert.deepEqual(ks.computeNextDpadFocusIndex([4, 2, 5], 0, 3, 'down'), { row: 1, col: 1 });
  assert.deepEqual(ks.computeNextDpadFocusIndex([4, 2, 5], 2, 4, 'up'), { row: 1, col: 1 });

  const dpadSrc = fs.readFileSync(path.join(CLIENT_SRC, 'hooks/useDpadNavigation.ts'), 'utf-8');
  assert.match(dpadSrc, /isEditableTarget|shouldIgnoreDpadKeyEvent/);
  assert.match(dpadSrc, /computeNextDpadFocusIndex/);
  assert.doesNotMatch(dpadSrc, /onExpandSidebar\s*\(\s*true\s*\)/);
  assert.doesNotMatch(dpadSrc, /else\s+if\s*\(\s*sidebarExpanded\s*\)/);

  const shellCtxSrc = fs.readFileSync(path.join(CLIENT_SRC, 'context/VodShellContext.tsx'), 'utf-8');
  assert.doesNotMatch(shellCtxSrc, /useDpadNavigation\s*\(\{[\s\S]*?onExpandSidebar/);
});


test('Stage 0 (Task 2.2): SpaceXWordmark, CinemaTopNav, and MobileTabBar follow Obsidian Cinema spec and Guest safety', () => {
  const wordmarkSrc = fs.readFileSync(path.join(CLIENT_SRC, 'components/SpaceXWordmark.tsx'), 'utf-8');
  const topNavSrc = fs.readFileSync(path.join(CLIENT_SRC, 'components/CinemaTopNav.tsx'), 'utf-8');
  const mobileBarSrc = fs.readFileSync(path.join(CLIENT_SRC, 'components/MobileTabBar.tsx'), 'utf-8');

  const forbiddenLegacy =
    /#0F1429|#101831|#131A35|#060914|#373B47|#87899D|#F0EA75|CLAUDE PATTERSON|claude-patterson\.jpg|DB:\s*POSTGRES|PGSQL|ACTIVE PHASE|ARRIVAL TIME|DEMO PROFILE|MOOD AI/i;

  for (const [name, src] of [
    ['SpaceXWordmark.tsx', wordmarkSrc],
    ['CinemaTopNav.tsx', topNavSrc],
    ['MobileTabBar.tsx', mobileBarSrc],
  ] as const) {
    assert.doesNotMatch(src, forbiddenLegacy, `Legacy shell token or leak in ${name}`);
  }

  assert.match(wordmarkSrc, /viewBox="0 0 220 28"/);
  assert.match(wordmarkSrc, /#F4F1EA/);
  assert.match(wordmarkSrc, /showCinemaTag/);
  assert.match(wordmarkSrc, /CINEMA/);

  assert.match(topNavSrc, /scrollY\s*>=\s*24/);
  assert.match(topNavSrc, /backdrop-blur-\[18px\]/);
  assert.match(topNavSrc, /Trang chủ/);
  assert.match(topNavSrc, /Khám phá/);
  assert.match(topNavSrc, /Phim lẻ/);
  assert.match(topNavSrc, /Phim bộ/);
  assert.match(topNavSrc, /Danh sách/);
  assert.match(topNavSrc, /Tìm phim/);
  assert.match(topNavSrc, /⌘K/);
  assert.match(topNavSrc, /isSearchShortcutEvent/);
  assert.match(topNavSrc, /shortcutsDisabled/);
  assert.match(topNavSrc, /DEVICE_SHORT_LABELS/);
  assert.match(topNavSrc, /CABIN DISPLAY 8K/);
  assert.match(topNavSrc, /CREW TABLET/);
  assert.match(topNavSrc, /SPACE-X VR HEADSET/);
  assert.match(topNavSrc, /Cài đặt phát & Hồ sơ/);
  assert.match(topNavSrc, /Danh sách của tôi/);
  assert.match(topNavSrc, /Đăng xuất/);
  assert.match(topNavSrc, /Khách/);
  assert.match(topNavSrc, /Đăng nhập/);

  // Review Focus #4: MobileTabBar covers both films and shows under 'Phim' tab
  assert.match(mobileBarSrc, /md:hidden/);
  assert.match(mobileBarSrc, /h-\[60px\]/);
  assert.match(mobileBarSrc, /env\(safe-area-inset-bottom\)/);
  assert.match(mobileBarSrc, /Trang chủ/);
  assert.match(mobileBarSrc, /Khám phá/);
  assert.match(mobileBarSrc, /Phim/);
  assert.match(mobileBarSrc, /Tìm kiếm/);
  assert.match(mobileBarSrc, /Của tôi/);
  assert.match(mobileBarSrc, /activeCategory\s*===\s*'films'\s*\|\|\s*activeCategory\s*===\s*'shows'/);
});


test('Stage 0 (Task 2.3): router mounts CinemaTopNav & MobileTabBar on #070709 canvas and preserves all 11 routes', () => {
  const routerSrc = fs.readFileSync(path.join(CLIENT_SRC, 'router.tsx'), 'utf-8');

  assert.match(routerSrc, /CinemaTopNav/);
  assert.match(routerSrc, /MobileTabBar/);
  assert.match(routerSrc, /onSelectDevice=\{setSelectedDevice\}/);
  assert.match(routerSrc, /shortcutsDisabled=\{Boolean\(playerState\)\s*\|\|\s*showOnboarding\}/);
  assert.match(routerSrc, /bg-\[#070709\]/);
  assert.match(routerSrc, /text-\[#F4F1EA\]/);
  assert.match(routerSrc, /pb-20 md:pb-12/);
  assert.match(routerSrc, /bottom-20 md:bottom-6/);
  assert.match(routerSrc, /OnboardingModal/);
  assert.match(routerSrc, /VidLinkPlayerModal/);

  assert.doesNotMatch(
    routerSrc,
    /LeftSidebar|TelemetryHeader|#0F1429|#101831|#131A35|#060914|#F0EA75|CLAUDE PATTERSON|claude-patterson\.jpg/i
  );

  for (const routePath of [
    "'/'",
    "'/discover'",
    "'/my-list'",
    "'/movie/$movieId'",
    "'/films'",
    "'/shows'",
    "'/series/$movieId'",
    "'/search'",
    "'/settings'",
    "'/login'",
    "'/register'",
  ]) {
    assert.ok(routerSrc.includes(routePath), `Missing route ${routePath} in router.tsx`);
  }
});


test('Stage 0 (Final Fix Pass): shouldIgnoreDpadKeyEvent prevents menu/dialog collisions and CinemaTopNav Guest header fits 360-390px mobile', async () => {
  const modUrl = pathToFileURL(path.join(CLIENT_SRC, 'lib/keyboardShortcuts.ts')).href;
  const ks = (await import(modUrl)) as {
    shouldIgnoreDpadKeyEvent?: (event: {
      key: string;
      defaultPrevented?: boolean;
      metaKey?: boolean;
      ctrlKey?: boolean;
      altKey?: boolean;
      target: unknown;
      activeElement?: unknown;
      hasOpenMenu?: boolean;
      hasOpenDialog?: boolean;
      isPlayerOpen?: boolean;
    }) => boolean;
  };

  assert.equal(typeof ks.shouldIgnoreDpadKeyEvent, 'function');
  const ignore = ks.shouldIgnoreDpadKeyEvent!;

  assert.equal(ignore({ key: 'Escape', defaultPrevented: true, target: { tagName: 'BODY' } }), true);
  assert.equal(ignore({ key: 'Escape', hasOpenMenu: true, target: { tagName: 'BODY' } }), true);
  assert.equal(ignore({ key: 'ArrowDown', hasOpenMenu: true, target: { tagName: 'BODY' } }), true);
  assert.equal(ignore({ key: 'Escape', hasOpenDialog: true, isPlayerOpen: false, target: { tagName: 'BODY' } }), true);
  assert.equal(ignore({ key: 'ArrowDown', hasOpenDialog: true, isPlayerOpen: false, target: { tagName: 'BODY' } }), true);
  assert.equal(ignore({ key: 'ArrowLeft', isPlayerOpen: true, target: { tagName: 'BODY' } }), true);
  assert.equal(ignore({ key: 'Escape', isPlayerOpen: true, target: { tagName: 'BODY' } }), false);
  assert.equal(ignore({ key: 'ArrowLeft', altKey: true, target: { tagName: 'BODY' } }), true);
  assert.equal(ignore({ key: 'ArrowLeft', target: { tagName: 'BODY' } }), false);
  assert.equal(ignore({ key: 'Escape', target: { tagName: 'BODY' } }), false);

  const dpadSrc = fs.readFileSync(path.join(CLIENT_SRC, 'hooks/useDpadNavigation.ts'), 'utf-8');
  assert.match(dpadSrc, /shouldIgnoreDpadKeyEvent/);
  assert.match(dpadSrc, /\[role="menu"\]\[data-state="open"\]/);
  assert.match(dpadSrc, /\[role="dialog"\]\[data-state="open"\]/);

  const wordmarkSrc = fs.readFileSync(path.join(CLIENT_SRC, 'components/SpaceXWordmark.tsx'), 'utf-8');
  assert.match(wordmarkSrc, /h-\[11px\] sm:h-\[13px\] md:h-\[15px\]/);

  const topNavSrc = fs.readFileSync(path.join(CLIENT_SRC, 'components/CinemaTopNav.tsx'), 'utf-8');
  assert.match(topNavSrc, /px-4 sm:px-\[clamp\(20px,4vw,56px\)\]/);
  assert.match(topNavSrc, /hidden sm:inline text-\[#6A6D78\]/);
});


test('Stage 1 (Task 3.1): homeFeedRows builds exact 6-row Obsidian Cinema cadence and useVodFeed uses natural Vietnamese toasts', async () => {
  const modUrl = pathToFileURL(path.join(CLIENT_SRC, 'lib/homeFeedRows.ts')).href;
  const rowsMod = (await import(modUrl)) as {
    buildHomeFeedRows: (feed: Record<string, unknown> | null) => Array<{
      key: string;
      title: string;
      subtitle?: string;
      items: Array<{ id: number }>;
      cardVariant: 'poster' | 'backdrop';
      showProgress?: boolean;
      badgeText?: string;
      allowViewAll?: boolean;
    }>;
    formatSeriesEpisodeBadge: (m: {
      mediaType: 'movie' | 'tv';
      lastSeason?: number;
      lastEpisode?: number;
    }) => string | null;
    clampWatchProgress: (percent?: number) => number | null;
  };

  assert.deepEqual(rowsMod.buildHomeFeedRows(null), []);

  const makeItems = (start: number, count: number) =>
    Array.from({ length: count }, (_, idx) => ({ id: start + idx }));

  const fullRows = rowsMod.buildHomeFeedRows({
    continueWatching: makeItems(1, 10),
    newForYou: makeItems(20, 10),
    becauseYouWatched: { anchorTitle: 'Interstellar', items: makeItems(40, 10) },
    hiddenGems: makeItems(60, 10),
    popularSuggestions: makeItems(80, 10),
    myList: makeItems(100, 10),
  });

  assert.deepEqual(
    fullRows.map((r) => ({
      key: r.key,
      title: r.title,
      cardVariant: r.cardVariant,
      count: r.items.length,
      showProgress: Boolean(r.showProgress),
      allowViewAll: Boolean(r.allowViewAll),
      badgeText: r.badgeText ?? null,
    })),
    [
      {
        key: 'continue',
        title: 'Tiếp tục xem',
        cardVariant: 'backdrop',
        count: 8,
        showProgress: true,
        allowViewAll: false,
        badgeText: null,
      },
      {
        key: 'for_you',
        title: 'Dành riêng cho bạn',
        cardVariant: 'poster',
        count: 8,
        showProgress: false,
        allowViewAll: true,
        badgeText: null,
      },
      {
        key: 'because_watched',
        title: 'Vì bạn đã xem Interstellar',
        cardVariant: 'poster',
        count: 8,
        showProgress: false,
        allowViewAll: false,
        badgeText: null,
      },
      {
        key: 'hidden_gems',
        title: 'Khám phá mới',
        cardVariant: 'backdrop',
        count: 8,
        showProgress: false,
        allowViewAll: false,
        badgeText: 'Hidden Gem',
      },
      {
        key: 'popular',
        title: 'Phổ biến',
        cardVariant: 'poster',
        count: 8,
        showProgress: false,
        allowViewAll: false,
        badgeText: null,
      },
      {
        key: 'my_list',
        title: 'Danh sách của tôi',
        cardVariant: 'poster',
        count: 8,
        showProgress: false,
        allowViewAll: false,
        badgeText: null,
      },
    ]
  );

  assert.equal(
    fullRows[3].subtitle,
    'Những tác phẩm ít người biết nhưng được đánh giá cao'
  );

  // Review Focus #4: empty rows are omitted cleanly
  const sparseRows = rowsMod.buildHomeFeedRows({
    continueWatching: [],
    newForYou: makeItems(1, 3),
    becauseYouWatched: null,
    hiddenGems: [],
    popularSuggestions: makeItems(10, 2),
    myList: [],
  });
  assert.deepEqual(
    sparseRows.map((r) => r.key),
    ['for_you', 'popular']
  );

  // Series episode badge & watch progress clamping
  assert.equal(
    rowsMod.formatSeriesEpisodeBadge({ mediaType: 'tv', lastSeason: 2, lastEpisode: 5 }),
    'Mùa 2 · Tập 5'
  );
  assert.equal(
    rowsMod.formatSeriesEpisodeBadge({ mediaType: 'tv', lastEpisode: 3 }),
    'Mùa 1 · Tập 3'
  );
  assert.equal(
    rowsMod.formatSeriesEpisodeBadge({ mediaType: 'movie', lastSeason: 1, lastEpisode: 2 }),
    null
  );
  assert.equal(rowsMod.formatSeriesEpisodeBadge({ mediaType: 'tv' }), null);

  assert.equal(rowsMod.clampWatchProgress(undefined), null);
  assert.equal(rowsMod.clampWatchProgress(0), null);
  assert.equal(rowsMod.clampWatchProgress(-10), null);
  assert.equal(rowsMod.clampWatchProgress(Number.NaN), null);
  assert.equal(rowsMod.clampWatchProgress(1.5), 4);
  assert.equal(rowsMod.clampWatchProgress(48.6), 49);
  assert.equal(rowsMod.clampWatchProgress(120), 100);

  const feedSrc = fs.readFileSync(path.join(CLIENT_SRC, 'hooks/useVodFeed.ts'), 'utf-8');
  assert.match(feedSrc, /buildHomeFeedRows/);
  assert.match(feedSrc, /Đã thêm vào Danh sách/);
  assert.match(feedSrc, /Đã xóa khỏi Danh sách/);
  assert.match(feedSrc, /Đã lưu đánh giá/);
  assert.doesNotMatch(feedSrc, /RE-RANKED|NEW FOR YOU|POPULAR SUGGESTIONS FOR YOU|HIDDEN GEMS •/i);
});


test('Stage 1 (Task 3.2): CinemaMovieCard and ContentRow implement 2:3/16:9 framing, single-shot fallback, sibling action buttons, and hover scroll arrows without transition-all', () => {
  const cardSrc = fs.readFileSync(path.join(CLIENT_SRC, 'components/CinemaMovieCard.tsx'), 'utf-8');
  const rowSrc = fs.readFileSync(path.join(CLIENT_SRC, 'components/ContentRow.tsx'), 'utf-8');

  const forbidden =
    /#0F1429|#101831|#131A35|#0B1023|#373B47|#87899D|#F0EA75|spacex-card-focused|transition-all|ProviderLogo/i;

  assert.doesNotMatch(cardSrc, forbidden, 'Legacy token, ProviderLogo, or transition-all leaked in CinemaMovieCard.tsx');
  assert.doesNotMatch(rowSrc, forbidden, 'Legacy token, ProviderLogo, or transition-all leaked in ContentRow.tsx');

  // Review Focus #1: framing & single-shot image fallback
  assert.match(cardSrc, /aspect-\[2\/3\]/);
  assert.match(cardSrc, /aspect-video/);
  assert.match(cardSrc, /object-\[50%_20%\]/);
  assert.match(cardSrc, /resolveCinemaImage/);
  assert.match(cardSrc, /applyImageFallbackOnce/);
  assert.match(cardSrc, /formatCompactMeta/);
  assert.match(cardSrc, /formatSeriesEpisodeBadge/);
  assert.match(cardSrc, /clampWatchProgress/);
  assert.match(cardSrc, /#E5C158/);
  assert.match(cardSrc, /#F4F1EA/);
  assert.match(cardSrc, /duration-\[280ms\]/);
  assert.match(cardSrc, /stopPropagation/);

  // Review Focus #2: primary button must not wrap sibling quick-play/remove buttons
  assert.match(cardSrc, /onQuickPlay/);
  assert.match(cardSrc, /onRemove/);
  assert.doesNotMatch(
    cardSrc,
    /<button\b(?:(?!<\/button>)[\s\S])*?<button\b/,
    'CinemaMovieCard must not nest <button> inside <button>'
  );

  // ContentRow uses CinemaMovieCard, responsive 2:3 + 16:9 widths, and scroll controls
  assert.match(rowSrc, /CinemaMovieCard/);
  assert.match(rowSrc, /cardVariant\s*=\s*'poster'/);
  assert.match(rowSrc, /w-\[152px\]/);
  assert.match(rowSrc, /w-\[260px\]/);
  assert.match(rowSrc, /scrollContainerRef/);
  assert.match(rowSrc, /scrollBy/);
  assert.match(rowSrc, /canScrollLeft/);
  assert.match(rowSrc, /canScrollRight/);
  assert.match(rowSrc, /Xem tất cả/);
  assert.doesNotMatch(rowSrc, /\bpl-20\b|\bpl-24\b|BROWSE ALL/);
});


test('Stage 1 (Task 3.3): HeroPreview, MoodFilterBar, and HomePage enforce Obsidian Cinema Hero-First, zero MOOD AI/% MATCH, stable hero, and Silent Telemetry', () => {
  const heroSrc = fs.readFileSync(path.join(CLIENT_SRC, 'components/HeroPreview.tsx'), 'utf-8');
  const moodSrc = fs.readFileSync(path.join(CLIENT_SRC, 'components/MoodFilterBar.tsx'), 'utf-8');
  const homeSrc = fs.readFileSync(path.join(CLIENT_SRC, 'pages/HomePage.tsx'), 'utf-8');

  const forbidden =
    /#0F1429|#101831|#131A35|#0B1023|#373B47|#87899D|#F0EA75|spacex-backlit-btn|transition-all|% MATCH|MOOD AI|TELEMETRY LINK ERROR|BROWSE FULL CATALOG/i;

  for (const [name, src] of [
    ['HeroPreview.tsx', heroSrc],
    ['MoodFilterBar.tsx', moodSrc],
    ['HomePage.tsx', homeSrc],
  ] as const) {
    assert.doesNotMatch(src, forbidden, `Legacy token, transition-all, or banned label leaked in ${name}`);
  }

  // HeroPreview atmospheric scrim, grain, typography, metadata & inline rating
  assert.match(heroSrc, /min-h-\[78vh\]/);
  assert.match(heroSrc, /max-h-\[860px\]/);
  assert.match(heroSrc, /rgba\(7,7,9,0\.28\)/);
  assert.match(heroSrc, /rgba\(7,7,9,0\.92\)/);
  assert.match(heroSrc, /feTurbulence/);
  assert.match(heroSrc, /opacity-\[0\.025\]/);
  assert.match(heroSrc, /resolveCinemaImage/);
  assert.match(heroSrc, /applyImageFallbackOnce/);
  assert.match(heroSrc, /object-\[50%_20%\]/);
  assert.match(heroSrc, /formatMovieMetaParts/);
  assert.match(heroSrc, /font-display/);
  assert.match(heroSrc, /Xem ngay/);
  assert.match(heroSrc, /Trailer/);
  assert.match(heroSrc, /Danh sách/);
  assert.match(heroSrc, /Đánh giá/);
  assert.match(heroSrc, /#E5C158/);
  assert.doesNotMatch(heroSrc, /ProviderLogo|uppercase[^>]*>\s*\{movie\.title\}/);

  // MoodFilterBar Vietnamese pills without MOOD AI
  assert.match(moodSrc, /MOOD_VI_LABELS/);
  assert.match(moodSrc, /rounded-full/);
  assert.match(moodSrc, /aria-pressed/);
  assert.doesNotMatch(moodSrc, /\bpl-20\b|\bpl-24\b/);

  // Review Focus #3: HomePage anchors Hero on feed.heroFeatured and preserves hover_focus + quick-play click telemetry
  assert.match(homeSrc, /feed\?\.heroFeatured\s*\?\?\s*focusedMovie/);
  assert.match(homeSrc, /hover_focus/);
  assert.match(homeSrc, /eventType:\s*'click'/);
  assert.match(homeSrc, /sessionId:\s*movie\.sessionId/);
  assert.match(homeSrc, /impressionId:\s*movie\.impressionId/);
  assert.match(homeSrc, /cardVariant=\{row\.cardVariant\}/);
  assert.match(homeSrc, /onQuickPlay=\{handleQuickPlayCard\}/);
  assert.match(homeSrc, /Không thể tải danh sách phim lúc này/);
  assert.doesNotMatch(homeSrc, /\bpl-20\b|\bpl-24\b/);
});


test('Stage 1 (Final Fix Pass): Hero onWatch resumes TV series episode, CinemaMovieCard guards hidden buttons with pointer-events-none, and Guest watchlist/rating prompts login', async () => {
  // 1. Runtime check for TV episode resume resolution
  const modUrl = pathToFileURL(path.join(CLIENT_SRC, 'lib/homeFeedRows.ts')).href;
  const rowsMod = (await import(modUrl)) as {
    resolvePlaybackTarget?: (
      movie: { lastSeason?: number; lastEpisode?: number },
      season?: number,
      episode?: number
    ) => { season: number; episode: number };
  };
  assert.equal(typeof rowsMod.resolvePlaybackTarget, 'function');
  assert.deepEqual(
    rowsMod.resolvePlaybackTarget!({ lastSeason: 2, lastEpisode: 5 }),
    { season: 2, episode: 5 }
  );
  assert.deepEqual(
    rowsMod.resolvePlaybackTarget!({ lastSeason: 2, lastEpisode: 5 }, 3, 1),
    { season: 3, episode: 1 }
  );
  assert.deepEqual(rowsMod.resolvePlaybackTarget!({}), { season: 1, episode: 1 });

  const shellCtxSrc = fs.readFileSync(path.join(CLIENT_SRC, 'context/VodShellContext.tsx'), 'utf-8');
  const homeSrc = fs.readFileSync(path.join(CLIENT_SRC, 'pages/HomePage.tsx'), 'utf-8');
  assert.match(shellCtxSrc, /resolvePlaybackTarget/);
  assert.doesNotMatch(
    shellCtxSrc,
    /season\s*=\s*1,\s*episode\s*=\s*1/,
    'launchPlayer must not hard-default season=1, episode=1 before checking movie.lastSeason/lastEpisode'
  );
  assert.match(
    homeSrc,
    /onWatch=\{\(m\)\s*=>\s*launchPlayer\(m,\s*'watch',\s*m\.lastSeason,\s*m\.lastEpisode\)\}/
  );

  // 2. CinemaMovieCard invisible sibling buttons must not intercept mobile touch taps
  const cardSrc = fs.readFileSync(path.join(CLIENT_SRC, 'components/CinemaMovieCard.tsx'), 'utf-8');
  const pointerGuards = cardSrc.match(
    /pointer-events-none\s+group-hover:pointer-events-auto\s+focus-visible:pointer-events-auto/g
  );
  assert.equal(
    pointerGuards?.length ?? 0,
    2,
    'Both onRemove and onQuickPlay buttons must gate pointer events until hovered or focus-visible'
  );

  // 3. Guest watchlist/rating actions prompt login instead of triggering 401 failure toast
  const feedSrc = fs.readFileSync(path.join(CLIENT_SRC, 'hooks/useVodFeed.ts'), 'utf-8');
  assert.match(shellCtxSrc, /isAuthenticated/);
  assert.match(shellCtxSrc, /useVodFeed\([\s\S]*?isAuthenticated/);
  assert.match(feedSrc, /isAuthenticated/);
  assert.match(feedSrc, /Vui lòng đăng nhập/);
  assert.match(feedSrc, /onRequireAuth/);
});


test('Stage 2 (Task 4.1): critiqueCopy and catalogFormat handle relaxation dedup, active counts, genre casing, and page clamping', async () => {
  const critiqueUrl = pathToFileURL(path.join(CLIENT_SRC, 'lib/critiqueCopy.ts')).href;
  const critiqueMod = (await import(critiqueUrl)) as {
    formatRelaxedMessage: (constraints: string[]) => string;
    hasActiveCritiqueFilters?: (c: Record<string, unknown>) => boolean;
    countActiveCritiqueFilters?: (c: Record<string, unknown>) => number;
  };

  assert.equal(critiqueMod.formatRelaxedMessage([]), '');
  assert.equal(
    critiqueMod.formatRelaxedMessage([
      '  Đã mở rộng thời lượng lên <= 120 phút để có thêm lựa chọn phù hợp  ',
      'Đã mở rộng   thời lượng lên <= 120 phút để có thêm lựa chọn phù hợp',
    ]),
    'Đã mở rộng thời lượng lên <= 120 phút để có thêm lựa chọn phù hợp'
  );
  assert.equal(
    critiqueMod.formatRelaxedMessage(['preferHiddenGem', 'minYear', 'maxRuntime']),
    'Đã nới lỏng nhẹ ưu tiên phim ít phổ biến, mốc năm phát hành, giới hạn thời lượng để giữ đủ lựa chọn phù hợp cho bạn.'
  );
  assert.doesNotMatch(
    critiqueMod.formatRelaxedMessage(['Đã mở rộng năm phát hành từ 2013 trở lại đây', 'secondary']),
    /Đã nới lỏng nhẹ Đã/
  );

  assert.equal(typeof critiqueMod.hasActiveCritiqueFilters, 'function');
  assert.equal(typeof critiqueMod.countActiveCritiqueFilters, 'function');
  assert.equal(critiqueMod.hasActiveCritiqueFilters!({}), false);
  assert.equal(critiqueMod.hasActiveCritiqueFilters!({ mood: 'all' }), false);
  assert.equal(critiqueMod.countActiveCritiqueFilters!({ mood: 'all', genre: 'ALL' }), 0);
  assert.equal(
    critiqueMod.hasActiveCritiqueFilters!({
      maxRuntimeMinutes: 95,
      minYear: 2018,
      preferHiddenGem: true,
      genre: 'Sci-Fi',
      mood: 'mind-bending',
    }),
    true
  );
  assert.equal(
    critiqueMod.countActiveCritiqueFilters!({
      maxRuntimeMinutes: 95,
      minYear: 2018,
      preferHiddenGem: true,
      genre: 'Sci-Fi',
      mood: 'mind-bending',
    }),
    5
  );

  const catalogUrl = pathToFileURL(path.join(CLIENT_SRC, 'lib/catalogFormat.ts')).href;
  const catMod = (await import(catalogUrl)) as {
    CATALOG_GENRES: Array<{ value: string; label: string }>;
    CATALOG_CATEGORY_TITLES: Record<'all' | 'films' | 'shows', string>;
    CATALOG_SORT_LABELS: Record<'popular' | 'newest' | 'title', string>;
    CATALOG_SOURCE_LABELS: Record<'auto' | 'tmdb', string>;
    normalizeCatalogGenre: (raw?: string | null) => string;
    getCatalogGenreLabel: (raw?: string | null) => string;
    clampCatalogPage: (page: number, totalPages: number) => number;
    formatPaginationSummary: (page: number, totalPages: number) => string;
  };

  assert.equal(catMod.CATALOG_CATEGORY_TITLES.films, 'Phim lẻ');
  assert.equal(catMod.CATALOG_CATEGORY_TITLES.shows, 'Phim bộ');
  assert.equal(catMod.CATALOG_CATEGORY_TITLES.all, 'Danh mục phim');
  assert.deepEqual(catMod.CATALOG_SORT_LABELS, {
    popular: 'Phổ biến',
    newest: 'Mới nhất',
    title: 'A–Z',
  });
  assert.deepEqual(catMod.CATALOG_SOURCE_LABELS, {
    auto: 'Kho tuyển chọn',
    tmdb: 'TMDB',
  });
  assert.equal(catMod.CATALOG_GENRES[0]?.label, 'Tất cả');
  assert.equal(catMod.normalizeCatalogGenre('Sci-Fi'), 'SCI-FI');
  assert.equal(catMod.normalizeCatalogGenre('  drama  '), 'DRAMA');
  assert.equal(catMod.normalizeCatalogGenre(''), 'ALL');
  assert.equal(catMod.normalizeCatalogGenre('UnknownGenre'), 'ALL');
  assert.equal(catMod.getCatalogGenreLabel('SCI-FI'), 'Sci-Fi');
  assert.equal(catMod.getCatalogGenreLabel('all'), 'Tất cả');
  assert.equal(catMod.clampCatalogPage(0, 5), 1);
  assert.equal(catMod.clampCatalogPage(99, 5), 5);
  assert.equal(catMod.clampCatalogPage(Number.NaN, 0), 1);
  assert.equal(catMod.formatPaginationSummary(2, 12), 'Trang 2 / 12');
  assert.equal(catMod.formatPaginationSummary(9, 4), 'Trang 4 / 4');
});


test('Stage 2 (Task 4.2): CritiqueBar and DiscoverPage implement Obsidian Cinema Critique Dock, 2:3 CinemaMovieCard grid, stale-request guard, and Silent Telemetry', () => {
  const critiqueSrc = fs.readFileSync(path.join(CLIENT_SRC, 'components/CritiqueBar.tsx'), 'utf-8');
  const discoverSrc = fs.readFileSync(path.join(CLIENT_SRC, 'pages/DiscoverPage.tsx'), 'utf-8');

  const forbidden =
    /#0F1429|#101831|#131A35|#0B1023|#060914|#373B47|#87899D|#F0EA75|transition-all|ProviderLogo|% MATCH|TINH CHỈNH NHU CẦU XEM NHANH|DISCOVER BY GENRE|CABIN MOOD PRESETS|TOP COMMUNITY RATED|OPEN FULL SEARCH|VIEW FULL CATALOG|\bpl-20\b|\bpl-24\b/i;

  assert.doesNotMatch(critiqueSrc, forbidden, 'Legacy token, transition-all, or banned copy leaked in CritiqueBar.tsx');
  assert.doesNotMatch(discoverSrc, forbidden, 'Legacy token, transition-all, or banned copy leaked in DiscoverPage.tsx');

  // CritiqueBar: Obsidian Cinema Dock, mobile collapse, Vietnamese chips & amber relaxation banner
  assert.match(critiqueSrc, /bg-\[#0D0E12\]/);
  assert.match(critiqueSrc, /rounded-\[12px\]/);
  assert.match(critiqueSrc, /Tìm phim đúng ý lúc này/);
  assert.match(critiqueSrc, /Dưới 95 phút/);
  assert.match(critiqueSrc, /Dưới 120 phút/);
  assert.match(critiqueSrc, /Từ 2018 trở lại/);
  assert.match(critiqueSrc, /Từ 2010 trở lại/);
  assert.match(critiqueSrc, /Ít người biết/);
  assert.match(critiqueSrc, /MOOD_VI_LABELS/);
  assert.match(critiqueSrc, /countActiveCritiqueFilters/);
  assert.match(critiqueSrc, /hasActiveCritiqueFilters/);
  assert.match(critiqueSrc, /aria-expanded/);
  assert.match(critiqueSrc, /aria-pressed/);
  assert.match(critiqueSrc, /bg-\[#E5C158\]\/10/);
  assert.match(critiqueSrc, /border-\[#E5C158\]\/25/);
  assert.match(critiqueSrc, /formatRelaxedMessage/);

  // DiscoverPage: 2:3 CinemaMovieCard grid, stale-request guard, error retry & Silent Telemetry
  assert.match(discoverSrc, /CinemaMovieCard/);
  assert.match(discoverSrc, /variant="poster"/);
  assert.match(discoverSrc, /grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6/);
  assert.match(discoverSrc, /aspect-\[2\/3\]/);
  assert.match(discoverSrc, /requestSeqRef/);
  assert.match(discoverSrc, /hover_focus/);
  assert.match(discoverSrc, /eventType:\s*'click'/);
  assert.match(discoverSrc, /sessionId:\s*movie\.sessionId/);
  assert.match(discoverSrc, /impressionId:\s*movie\.impressionId/);
  assert.match(discoverSrc, /MOOD_VI_LABELS/);
  assert.match(discoverSrc, /Thử lại/);
  assert.match(discoverSrc, /Được yêu thích nhất/);
});


test('Stage 2 (Task 4.3): CatalogPage removes HeroPreview and FullCatalogGrid renders 2:3 CinemaMovieCard, single-row filter bar, and Vietnamese pagination', () => {
  const gridSrc = fs.readFileSync(path.join(CLIENT_SRC, 'components/FullCatalogGrid.tsx'), 'utf-8');
  const catalogSrc = fs.readFileSync(path.join(CLIENT_SRC, 'pages/CatalogPage.tsx'), 'utf-8');

  const forbidden =
    /#0F1429|#101831|#131A35|#0B1023|#060914|#373B47|#87899D|#F0EA75|transition-all|ProviderLogo|spacex-card-focused|PGSQL MOVIELENS|FULL API CATALOG|TMDB LIVE|NO TITLES IN THIS FILTER|\bpl-20\b|\bpl-24\b/i;

  assert.doesNotMatch(gridSrc, forbidden, 'Legacy token, transition-all, or banned label leaked in FullCatalogGrid.tsx');
  assert.doesNotMatch(catalogSrc, forbidden, 'Legacy token or banned pattern leaked in CatalogPage.tsx');

  // CatalogPage drops HeroPreview & MoodFilterBar, normalizes genre & wires quick-play telemetry
  assert.doesNotMatch(catalogSrc, /HeroPreview|MoodFilterBar/);
  assert.match(catalogSrc, /FullCatalogGrid/);
  assert.match(catalogSrc, /normalizeCatalogGenre/);
  assert.match(catalogSrc, /onChangeMood/);
  assert.match(catalogSrc, /onResetAllFilters/);
  assert.match(catalogSrc, /onQuickPlay/);
  assert.match(catalogSrc, /eventType:\s*'click'/);

  // FullCatalogGrid: compact header, single-row filter bar, 2:3 grid, resettable empty state, pagination
  assert.match(gridSrc, /CATALOG_CATEGORY_TITLES/);
  assert.match(gridSrc, /CATALOG_GENRES/);
  assert.match(gridSrc, /CATALOG_SORT_LABELS/);
  assert.match(gridSrc, /CATALOG_SOURCE_LABELS/);
  assert.match(gridSrc, /MOOD_VI_LABELS/);
  assert.match(gridSrc, /normalizeCatalogGenre/);
  assert.match(gridSrc, /clampCatalogPage/);
  assert.match(gridSrc, /formatPaginationSummary/);
  assert.match(gridSrc, /CinemaMovieCard/);
  assert.match(gridSrc, /variant="poster"/);
  assert.match(gridSrc, /grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6/);
  assert.match(gridSrc, /aspect-\[2\/3\]/);
  assert.match(gridSrc, /Đặt lại bộ lọc/);
  assert.match(gridSrc, /Không thể tải danh mục lúc này/);
  assert.match(gridSrc, /Trước/);
  assert.match(gridSrc, /Sau/);
});


test('Stage 2 (Final Fix Pass): DiscoverPage clears stale critiqueResult on filter switch, CritiqueBar allows mid-flight reset, and FullCatalogGrid clamps out-of-range page', async () => {
  // 1. CritiqueBar must NOT disable Đặt lại while isLoading so mid-flight reset works
  const critiqueSrc = fs.readFileSync(path.join(CLIENT_SRC, 'components/CritiqueBar.tsx'), 'utf-8');
  assert.doesNotMatch(
    critiqueSrc,
    /disabled=\{isLoading\}/,
    'CritiqueBar Đặt lại button must stay enabled during in-flight requests'
  );

  // 2. DiscoverPage must clear previous critiqueResult on new non-empty critique and must not gate critiqueError on critiqueItems.length === 0
  const discoverSrc = fs.readFileSync(path.join(CLIENT_SRC, 'pages/DiscoverPage.tsx'), 'utf-8');
  assert.match(
    discoverSrc,
    /const handleApplyCritique[\s\S]*?setCritiqueError\(null\);\s*setCritiqueResult\(null\);/,
    'handleApplyCritique must clear previous critiqueResult before starting a new filter request'
  );
  assert.doesNotMatch(
    discoverSrc,
    /critiqueError\s*&&\s*critiqueItems\.length\s*===\s*0/,
    'critiqueError must not be suppressed when stale critiqueItems exist'
  );

  // 3. catalogFormat + FullCatalogGrid out-of-range page clamping (?page=999)
  const catalogUrl = pathToFileURL(path.join(CLIENT_SRC, 'lib/catalogFormat.ts')).href;
  const catMod = (await import(catalogUrl)) as {
    sanitizeRequestedCatalogPage?: (rawPage?: number | null) => number;
    isOutOfRangeCatalogPage?: (requestedPage: number, totalPages: number, total: number) => boolean;
  };
  assert.equal(typeof catMod.sanitizeRequestedCatalogPage, 'function');
  assert.equal(typeof catMod.isOutOfRangeCatalogPage, 'function');
  assert.equal(catMod.sanitizeRequestedCatalogPage!(0), 1);
  assert.equal(catMod.sanitizeRequestedCatalogPage!(-5), 1);
  assert.equal(catMod.sanitizeRequestedCatalogPage!(Number.NaN), 1);
  assert.equal(catMod.sanitizeRequestedCatalogPage!(999), 999);
  assert.equal(catMod.isOutOfRangeCatalogPage!(999, 5, 100), true);
  assert.equal(catMod.isOutOfRangeCatalogPage!(5, 5, 100), false);
  assert.equal(catMod.isOutOfRangeCatalogPage!(999, 1, 0), false);

  const gridSrc = fs.readFileSync(path.join(CLIENT_SRC, 'components/FullCatalogGrid.tsx'), 'utf-8');
  assert.match(gridSrc, /sanitizeRequestedCatalogPage/);
  assert.match(gridSrc, /isOutOfRangeCatalogPage/);
  assert.match(gridSrc, /isPlaceholderData/);
  assert.match(gridSrc, /Đến trang cuối/);
});


test('Stage 3 (Task 5.1): detailPlayerFormat handles TMDB leak sanitization, safe detail merge, season/episode resume, VidLink URLs, and strict origin postMessage parsing', async () => {
  const apiSrc = fs.readFileSync(path.join(CLIENT_SRC, 'api.ts'), 'utf-8');
  assert.doesNotMatch(
    apiSrc,
    /matchReason:\s*data\.movie\.matchReason\s*\?\?\s*`TMDB #/,
    'fetchMovieById must not fabricate TMDB #id as user-facing matchReason'
  );

  const modUrl = pathToFileURL(path.join(CLIENT_SRC, 'lib/detailPlayerFormat.ts')).href;
  const dp = (await import(modUrl)) as {
    VIDLINK_ORIGIN: string;
    PLAYER_HUD_IDLE_MS: number;
    PLAYER_PROGRESS_SAVED_NOTICE: string;
    sanitizeMatchReason: (reason?: string | null) => string;
    mergeDetailMovie: (
      cached: Record<string, unknown> | undefined,
      fetched: Record<string, unknown> | undefined,
      inMyListFromFeed?: boolean
    ) => Record<string, unknown> | null;
    formatDetailMetaParts: (movie: {
      year: number;
      runtimeMinutes: number;
      ageRating: string;
      resolution: string;
      communityRating: number;
      ratingCount: number;
      mediaType: 'movie' | 'tv';
      seasonsCount?: number;
    }) => string[];
    resolveActiveSeason: (
      requestedSeason: number | undefined,
      seasonsCount?: number,
      episodes?: Array<{ season: number }>
    ) => number;
    resolveInitialSeriesEpisode: (
      episodes: Array<{
        season: number;
        episode: number;
        title: string;
        runtimeMinutes: number;
        synopsis: string;
        backdropUrl: string;
      }> | undefined,
      activeSeason: number,
      lastSeason?: number,
      lastEpisode?: number
    ) => { season: number; episode: number; title: string } | null;
    buildVidLinkEmbedUrl: (
      movie: { mediaType: 'movie' | 'tv'; tmdbId: number },
      season?: number,
      episode?: number
    ) => string;
    buildTrailerEmbedUrl: (
      movie: { mediaType: 'movie' | 'tv'; tmdbId: number; trailerYoutubeId?: string | null },
      season?: number,
      episode?: number
    ) => string;
    parseVidLinkProgressMessage: (
      origin: string,
      data: unknown,
      fallbackDurationSec: number,
      fallbackSeason: number,
      fallbackEpisode: number
    ) => { watchedSeconds: number; durationSeconds: number; season: number; episode: number } | null;
    computeSimulatedProgress: (
      currentPercent: number | undefined,
      runtimeMinutes: number
    ) => { nextPercent: number; watchedSeconds: number; durationSeconds: number };
  };

  assert.equal(dp.VIDLINK_ORIGIN, 'https://vidlink.pro');
  assert.equal(dp.PLAYER_HUD_IDLE_MS, 3000);
  assert.equal(dp.PLAYER_PROGRESS_SAVED_NOTICE, 'Đã lưu tiến độ xem');

  // Review Focus #2: sanitizeMatchReason strips synthetic TMDB #id fallback
  assert.equal(dp.sanitizeMatchReason('TMDB #157336'), '');
  assert.equal(dp.sanitizeMatchReason('  tmdb #42  '), '');
  assert.equal(
    dp.sanitizeMatchReason('  Vì bạn đánh giá cao Interstellar (Sci-Fi)  '),
    'Vì bạn đánh giá cao Interstellar (Sci-Fi)'
  );
  assert.equal(dp.sanitizeMatchReason(null), '');

  // Review Focus #2: mergeDetailMovie preserves personalized state from cachedFromFeed
  const merged = dp.mergeDetailMovie(
    {
      id: 7,
      title: 'Interstellar',
      backdropUrl: 'https://cdn.test/cached.jpg',
      matchReason: 'Vì bạn đánh giá cao Arrival',
      inMyList: true,
      userRating: 5,
      progressPercent: 42,
      lastSeason: 1,
      lastEpisode: 1,
      sessionId: 'sess-1',
      impressionId: 99,
      communityRating: 4.8,
      ratingCount: 320,
      episodes: [],
    },
    {
      id: 7,
      title: 'Interstellar',
      backdropUrl: '/backdrops/interstellar.jpg',
      matchReason: 'TMDB #157336',
      inMyList: false,
      userRating: undefined,
      communityRating: 4.5,
      ratingCount: 0,
      synopsis: 'Full synopsis from DB',
      episodes: [{ season: 1, episode: 1, title: 'Pilot', runtimeMinutes: 50, synopsis: '', backdropUrl: '' }],
    },
    false
  );
  assert.ok(merged);
  assert.equal(merged.inMyList, true);
  assert.equal(merged.userRating, 5);
  assert.equal(merged.progressPercent, 42);
  assert.equal(merged.matchReason, 'Vì bạn đánh giá cao Arrival');
  assert.equal(merged.sessionId, 'sess-1');
  assert.equal(merged.impressionId, 99);
  assert.equal(merged.backdropUrl, 'https://cdn.test/cached.jpg');
  assert.equal(merged.communityRating, 4.8);
  assert.equal(merged.ratingCount, 320);
  assert.equal(merged.synopsis, 'Full synopsis from DB');
  assert.equal(dp.mergeDetailMovie(undefined, undefined), null);

  // formatDetailMetaParts
  assert.deepEqual(
    dp.formatDetailMetaParts({
      year: 2024,
      runtimeMinutes: 166,
      ageRating: '13+',
      resolution: '8K',
      communityRating: 4.74,
      ratingCount: 250,
      mediaType: 'movie',
    }),
    ['2024', '166 phút', '13+', '8K', '★ 4.7']
  );
  assert.deepEqual(
    dp.formatDetailMetaParts({
      year: 2022,
      runtimeMinutes: 55,
      ageRating: '16+',
      resolution: '4K',
      communityRating: 0,
      ratingCount: 0,
      mediaType: 'tv',
      seasonsCount: 2,
    }),
    ['2022', '2 mùa', '55 phút/tập', '16+', '4K']
  );

  // Review Focus #3: season clamping & resume episode selection
  const eps = [
    { season: 1, episode: 1, title: 'E1', runtimeMinutes: 48, synopsis: '', backdropUrl: '' },
    { season: 1, episode: 2, title: 'E2', runtimeMinutes: 52, synopsis: '', backdropUrl: '' },
    { season: 2, episode: 1, title: 'S2E1', runtimeMinutes: 55, synopsis: '', backdropUrl: '' },
    { season: 2, episode: 3, title: 'S2E3', runtimeMinutes: 60, synopsis: '', backdropUrl: '' },
  ];
  assert.equal(dp.resolveActiveSeason(99, 2, eps), 2);
  assert.equal(dp.resolveActiveSeason(0, 2, eps), 1);
  assert.equal(dp.resolveActiveSeason(Number.NaN, 3, []), 1);
  assert.equal(dp.resolveInitialSeriesEpisode(eps, 2, 2, 3)?.title, 'S2E3');
  assert.equal(dp.resolveInitialSeriesEpisode(eps, 1, 2, 3)?.title, 'E1');
  assert.equal(dp.resolveInitialSeriesEpisode([], 1, 1, 1), null);

  // VidLink Obsidian Cinema params & Trailer URL
  assert.equal(
    dp.buildVidLinkEmbedUrl({ mediaType: 'movie', tmdbId: 157336 }),
    'https://vidlink.pro/movie/157336?primaryColor=F4F1EA&secondaryColor=070709&iconColor=F4F1EA&autoplay=true'
  );
  assert.equal(
    dp.buildVidLinkEmbedUrl({ mediaType: 'tv', tmdbId: 1396 }, 2, 4),
    'https://vidlink.pro/tv/1396/2/4?primaryColor=F4F1EA&secondaryColor=070709&iconColor=F4F1EA&autoplay=true'
  );
  assert.equal(
    dp.buildTrailerEmbedUrl({ mediaType: 'movie', tmdbId: 157336, trailerYoutubeId: 'zSWdZVtXT7E' }),
    'https://www.youtube.com/embed/zSWdZVtXT7E?autoplay=1&rel=0'
  );
  assert.equal(
    dp.buildTrailerEmbedUrl({ mediaType: 'movie', tmdbId: 157336, trailerYoutubeId: '  ' }),
    'https://vidlink.pro/movie/157336?primaryColor=F4F1EA&secondaryColor=070709&iconColor=F4F1EA&autoplay=true'
  );

  // Review Focus #1: strict origin check & safe payload validation
  assert.equal(
    dp.parseVidLinkProgressMessage(
      'https://evil.example',
      { type: 'MEDIA_DATA', data: { progress: { watched: 120, duration: 3600 } } },
      3600,
      1,
      1
    ),
    null
  );
  assert.equal(
    dp.parseVidLinkProgressMessage(
      'https://vidlink.pro',
      { type: 'OTHER_EVENT', data: { progress: { watched: 120, duration: 3600 } } },
      3600,
      1,
      1
    ),
    null
  );
  assert.equal(
    dp.parseVidLinkProgressMessage(
      'https://vidlink.pro',
      { type: 'MEDIA_DATA', data: { progress: { watched: -5, duration: 0 } } },
      0,
      1,
      1
    ),
    null
  );
  assert.deepEqual(
    dp.parseVidLinkProgressMessage(
      'https://vidlink.pro',
      {
        type: 'MEDIA_DATA',
        data: {
          progress: { watched: 900, duration: 3600 },
          last_season_watched: 2,
          last_episode_watched: 5,
        },
      },
      3000,
      1,
      1
    ),
    { watchedSeconds: 900, durationSeconds: 3600, season: 2, episode: 5 }
  );

  assert.deepEqual(dp.computeSimulatedProgress(15, 100), {
    nextPercent: 40,
    watchedSeconds: 2400,
    durationSeconds: 6000,
  });
  assert.deepEqual(dp.computeSimulatedProgress(85, 10), {
    nextPercent: 95,
    watchedSeconds: 1140,
    durationSeconds: 1200,
  });
});


test('Stage 3 (Task 5.2): MovieDetailPage uses 62vh backdrop, 2:3 poster anchor, 65/35 synopsis & 1-5 star rating card, Phim tương tự row, and zero telemetry jargon', () => {
  const movieDetailSrc = fs.readFileSync(path.join(CLIENT_SRC, 'pages/MovieDetailPage.tsx'), 'utf-8');

  const forbidden =
    /#0F1429|#101831|#131A35|#0B1023|#060911|#373B47|#87899D|#F0EA75|transition-all|ProviderLogo|TITLE TELEMETRY|MISSION BRIEFING|SIMILAR TITLES — HYBRID AI|TMDB ID|TITLE NOT FOUND|movie telemetry|\bpl-20\b|\bpl-24\b/i;

  assert.doesNotMatch(movieDetailSrc, forbidden, 'Legacy token, transition-all, or banned label leaked in MovieDetailPage.tsx');

  assert.match(movieDetailSrc, /min-h-\[62vh\]/);
  assert.match(movieDetailSrc, /aspect-\[2\/3\]/);
  assert.match(movieDetailSrc, /object-\[50%_20%\]/);
  assert.match(movieDetailSrc, /resolveCinemaImage/);
  assert.match(movieDetailSrc, /applyImageFallbackOnce/);
  assert.match(movieDetailSrc, /mergeDetailMovie/);
  assert.match(movieDetailSrc, /formatDetailMetaParts/);
  assert.match(movieDetailSrc, /DEVICE_SHORT_LABELS/);
  assert.match(movieDetailSrc, /MOOD_VI_LABELS/);
  assert.match(movieDetailSrc, /lg:grid-cols-\[1\.85fr_1fr\]/);
  assert.match(movieDetailSrc, /Nội dung phim/);
  assert.match(movieDetailSrc, /Đánh giá của bạn/);
  assert.match(movieDetailSrc, /#E5C158/);
  assert.match(movieDetailSrc, /Phim tương tự/);
  assert.match(movieDetailSrc, /cardVariant="poster"/);
  assert.match(movieDetailSrc, /hover_focus/);
  assert.match(movieDetailSrc, /eventType:\s*'click'/);
  assert.match(movieDetailSrc, /Không tìm thấy bộ phim này/);
  assert.doesNotMatch(movieDetailSrc, /HeroPreview/);
});


test('Stage 3 (Task 5.3): SeriesDetailPage and SeriesEpisodesPanel render 62vh header, resume CTA Phát Mùa X · Tập Y, pill Mùa tabs, 16:9 episode cards with progress, and Not Found state', () => {
  const seriesDetailSrc = fs.readFileSync(path.join(CLIENT_SRC, 'pages/SeriesDetailPage.tsx'), 'utf-8');
  const episodesSrc = fs.readFileSync(path.join(CLIENT_SRC, 'components/SeriesEpisodesPanel.tsx'), 'utf-8');

  const forbidden =
    /#0F1429|#101831|#131A35|#0B1023|#060911|#373B47|#87899D|#F0EA75|transition-all|spacex-card-focused|BACK TO ROWS|SEASON\s*\{s\}|\bpl-20\b|\bpl-24\b/i;

  assert.doesNotMatch(seriesDetailSrc, forbidden, 'Legacy token, transition-all, or banned label leaked in SeriesDetailPage.tsx');
  assert.doesNotMatch(episodesSrc, forbidden, 'Legacy token, transition-all, or banned label leaked in SeriesEpisodesPanel.tsx');

  // SeriesDetailPage: consistent 62vh + 2:3 header, resume CTA, Not Found & Similar telemetry
  assert.match(seriesDetailSrc, /min-h-\[62vh\]/);
  assert.match(seriesDetailSrc, /aspect-\[2\/3\]/);
  assert.match(seriesDetailSrc, /mergeDetailMovie/);
  assert.match(seriesDetailSrc, /resolveActiveSeason/);
  assert.match(seriesDetailSrc, /resolveInitialSeriesEpisode/);
  assert.match(seriesDetailSrc, /Phát Mùa/);
  assert.match(seriesDetailSrc, /Không tìm thấy phim bộ này/);
  assert.match(seriesDetailSrc, /Phim tương tự/);
  assert.match(seriesDetailSrc, /hover_focus/);
  assert.doesNotMatch(seriesDetailSrc, /HeroPreview/);

  // SeriesEpisodesPanel: pill Mùa tabs, horizontal 16:9 episode cards, fallback & progress bar
  assert.match(episodesSrc, /Mùa\s*\{s\}|Mùa /);
  assert.match(episodesSrc, /aspect-video/);
  assert.match(episodesSrc, /resolveCinemaImage/);
  assert.match(episodesSrc, /applyImageFallbackOnce/);
  assert.match(episodesSrc, /clampWatchProgress/);
  assert.match(episodesSrc, /h-\[3px\]/);
  assert.match(episodesSrc, /tabular-nums/);
  assert.match(episodesSrc, /#E5C158/);
  assert.match(episodesSrc, /Phát Mùa/);
});


test('Stage 3 (Task 5.4): VidLinkPlayerModal enforces blackout #000000 theater, 3000ms auto-hide HUD with hover/focus pause & wake strip, Obsidian VidLink params, and zero telemetry jargon', () => {
  const playerSrc = fs.readFileSync(path.join(CLIENT_SRC, 'components/VidLinkPlayerModal.tsx'), 'utf-8');

  const forbidden =
    /#0F1429|#101831|#131A35|#0B1023|#060911|#373B47|#87899D|#F0EA75|transition-all|TELEMETRY SYNCED TO RECOMMENDATION ENGINE|IMPLICIT FEEDBACK LISTENER|HYBRID AI PREFERENCES|STREAM ENDPOINT|TMDB ID|SYNC \+25% PROGRESS|CLOSE \(ESC\)/i;

  assert.doesNotMatch(playerSrc, forbidden, 'Legacy token, transition-all, or banned telemetry copy leaked in VidLinkPlayerModal.tsx');

  // Blackout theater + Obsidian VidLink helpers
  assert.match(playerSrc, /bg-black/);
  assert.match(playerSrc, /buildVidLinkEmbedUrl/);
  assert.match(playerSrc, /buildTrailerEmbedUrl/);
  assert.match(playerSrc, /parseVidLinkProgressMessage/);
  assert.match(playerSrc, /computeSimulatedProgress/);
  assert.match(playerSrc, /PLAYER_HUD_IDLE_MS/);
  assert.match(playerSrc, /PLAYER_PROGRESS_SAVED_NOTICE/);
  assert.match(playerSrc, /DEVICE_SHORT_LABELS/);

  // Review Focus #1 & #4: HUD auto-hide, hover/focus pause, top wake zone, mobile-accessible sync & play_start telemetry
  assert.match(playerSrc, /Quay lại/);
  assert.match(playerSrc, /Đồng bộ \+25%/);
  assert.doesNotMatch(playerSrc, /hidden sm:inline-flex[\s\S]{0,200}Đồng bộ \+25%/);
  assert.match(playerSrc, /onMouseEnter/);
  assert.match(playerSrc, /onMouseLeave/);
  assert.match(playerSrc, /onFocusCapture/);
  assert.match(playerSrc, /onBlurCapture/);
  assert.match(playerSrc, /play_start/);
  assert.match(playerSrc, /sessionId:\s*movie\.sessionId/);
  assert.match(playerSrc, /impressionId:\s*movie\.impressionId/);
});


test('Stage 3 (Final Fix Pass): sanitizeMatchReason strips TMDB LIVE leaks, seriesRoute keeps omitted season undefined, and parseVidLinkProgressMessage rejects invalid watched values', async () => {
  const modUrl = pathToFileURL(path.join(CLIENT_SRC, 'lib/detailPlayerFormat.ts')).href;
  const dp = (await import(modUrl)) as {
    sanitizeMatchReason: (reason?: string | null) => string;
    parseVidLinkProgressMessage: (
      origin: string,
      data: unknown,
      fallbackDurationSec: number,
      fallbackSeason: number,
      fallbackEpisode: number
    ) => { watchedSeconds: number; durationSeconds: number; season: number; episode: number } | null;
  };

  // Important #1: TMDB LIVE • #<id> and variants from CatalogService / ensureMovieInDb
  assert.equal(dp.sanitizeMatchReason('TMDB LIVE • #157336'), '');
  assert.equal(dp.sanitizeMatchReason('TMDB - #42'), '');
  assert.equal(
    dp.sanitizeMatchReason('Phù hợp với gu Sci-Fi bạn đã chọn'),
    'Phù hợp với gu Sci-Fi bạn đã chọn'
  );

  // Important #2: seriesRoute.validateSearch must preserve omitted season as undefined so SeriesDetailPage resumes lastSeason
  const routerSrc = fs.readFileSync(path.join(CLIENT_SRC, 'router.tsx'), 'utf-8');
  const seriesRouteBlockMatch = routerSrc.match(/const seriesRoute = createRoute\(\{[\s\S]*?\}\);/);
  assert.ok(seriesRouteBlockMatch, 'Could not locate seriesRoute in client/src/router.tsx');
  assert.match(
    seriesRouteBlockMatch[0],
    /validateSearch:\s*\(search:\s*Record<string,\s*unknown>\):\s*\{\s*season\?:\s*number\s*\}/
  );
  assert.doesNotMatch(
    seriesRouteBlockMatch[0],
    /:\s*1\s*,?\s*\}/,
    'seriesRoute.validateSearch must not coerce omitted ?season= to 1'
  );

  // Important #3: reject missing/NaN/boolean/empty/negative progress.watched while keeping valid watched: 0
  for (const badWatched of [undefined, null, Number.NaN, '', '   ', false, true, -5]) {
    assert.equal(
      dp.parseVidLinkProgressMessage(
        'https://vidlink.pro',
        { type: 'MEDIA_DATA', data: { progress: { watched: badWatched, duration: 3600 } } },
        3600,
        1,
        1
      ),
      null,
      `Expected null for invalid watched=${String(badWatched)}`
    );
  }

  assert.deepEqual(
    dp.parseVidLinkProgressMessage(
      'https://vidlink.pro',
      { type: 'MEDIA_DATA', data: { progress: { watched: 0, duration: 3600 } } },
      3600,
      1,
      1
    ),
    { watchedSeconds: 0, durationSeconds: 3600, season: 1, episode: 1 }
  );
});


test('Stage 4 (Task 6.1): secondaryPagesHelpers handles Search sync/ensure, Guest profile isolation, safe date formatting, and 3-step Onboarding rules', async () => {
  const typesSrc = fs.readFileSync(path.join(CLIENT_SRC, 'types.ts'), 'utf-8');
  assert.match(typesSrc, /preferredGenres\?:\s*string\[\]/);
  assert.match(typesSrc, /preferredMoods\?:\s*MoodTag\[\]/);
  assert.match(typesSrc, /onboardingCompleted\?:\s*boolean/);

  const modUrl = pathToFileURL(path.join(CLIENT_SRC, 'lib/secondaryPagesHelpers.ts')).href;
  const h = (await import(modUrl)) as {
    SEARCH_MEDIA_TYPE_OPTIONS: Array<{ value: string; label: string }>;
    SEARCH_GENRE_OPTIONS: Array<{ value: string; label: string }>;
    normalizeSearchFilters: (raw: {
      q?: string;
      genre?: string;
      mediaType?: string;
    }) => { q: string; genre: string; mediaType: 'all' | 'movie' | 'tv' };
    shouldSyncExternalSearchQuery: (
      incomingUrlQuery: string,
      lastCommittedQuery: string
    ) => boolean;
    needsDbEnsure: (movie: { id: number }) => boolean;
    SETTINGS_DEVICE_OPTIONS: Array<{
      value: string;
      title: string;
      description: string;
    }>;
    resolveProfileDisplay: (
      isAuthenticated: boolean,
      profile?: {
        name?: string | null;
        email?: string | null;
        avatarUrl?: string | null;
        preferredGenres?: string[];
        preferredMoods?: string[];
      },
      authUser?: {
        name?: string | null;
        email?: string | null;
        avatarUrl?: string | null;
        preferredGenres?: string[];
        preferredMoods?: string[];
      } | null
    ) => {
      displayName: string;
      subtitle: string;
      avatarUrl: string | null;
      preferredGenres: string[];
      preferredMoods: string[];
    };
    formatRatedDateVi: (isoDate?: string | null) => string;
    ONBOARDING_MIN_GENRES: number;
    ONBOARDING_STEPS: Array<{ step: number; label: string; title: string; description: string }>;
    canAdvanceOnboardingStep: (step: 1 | 2 | 3, selectedGenresCount: number) => boolean;
    canCompleteOnboarding: (selectedGenresCount: number, isSubmitting: boolean) => boolean;
    canSkipOnboarding: (isSubmitting: boolean) => boolean;
    buildOnboardingSubmitPayload: (input: {
      skipped: boolean;
      selectedGenres: string[];
      selectedMood: string | null;
      ratingsByMovie: Record<number, number>;
    }) => {
      skipped: boolean;
      preferredGenres: string[];
      preferredMoods: string[];
      ratings: Array<{ movieId: number; rating: number }>;
    };
  };

  // Search filters & Review Focus #1 (debounce echo guard + TMDB id <= 0 ensure)
  assert.deepEqual(
    h.SEARCH_MEDIA_TYPE_OPTIONS.map((o) => o.label),
    ['Tất cả', 'Phim lẻ', 'Phim bộ']
  );
  assert.equal(h.SEARCH_GENRE_OPTIONS[0].value, 'ALL');
  assert.equal(h.SEARCH_GENRE_OPTIONS[0].label, 'Tất cả');
  assert.deepEqual(h.normalizeSearchFilters({}), {
    q: '',
    genre: 'ALL',
    mediaType: 'all',
  });
  assert.deepEqual(
    h.normalizeSearchFilters({ q: 'Dune', genre: 'SCI-FI', mediaType: 'invalid' }),
    { q: 'Dune', genre: 'SCI-FI', mediaType: 'all' }
  );
  assert.equal(h.shouldSyncExternalSearchQuery('inter', 'inter'), false);
  assert.equal(h.shouldSyncExternalSearchQuery('matrix', 'inter'), true);
  assert.equal(h.needsDbEnsure({ id: -42 }), true);
  assert.equal(h.needsDbEnsure({ id: 0 }), true);
  assert.equal(h.needsDbEnsure({ id: 15 }), false);

  // Settings devices & Review Focus #2 (strict guest isolation)
  assert.deepEqual(
    h.SETTINGS_DEVICE_OPTIONS.map((d) => d.value),
    ['CABIN DISPLAY 8K', 'CREW TABLET', 'SPACE-X VR HEADSET']
  );
  assert.deepEqual(
    h.resolveProfileDisplay(
      false,
      {
        name: 'Claude Patterson',
        email: 'claude@spacex.vod',
        avatarUrl: '/backdrops/claude-patterson.jpg',
        preferredGenres: ['Sci-Fi'],
        preferredMoods: ['epic'],
      },
      {
        name: 'Claude Patterson',
        email: 'claude@spacex.vod',
        avatarUrl: '/backdrops/claude-patterson.jpg',
      }
    ),
    {
      displayName: 'Khách',
      subtitle: 'Đăng nhập để đồng bộ lịch sử xem và danh sách phim',
      avatarUrl: null,
      preferredGenres: [],
      preferredMoods: [],
    }
  );
  assert.deepEqual(
    h.resolveProfileDisplay(
      true,
      {
        name: 'Elena Vance',
        email: 'elena@spacex.vod',
        avatarUrl: '  ',
        preferredGenres: ['Sci-Fi', 'Drama'],
        preferredMoods: ['all', 'mind-bending'],
      },
      null
    ),
    {
      displayName: 'Elena Vance',
      subtitle: 'elena@spacex.vod',
      avatarUrl: null,
      preferredGenres: ['Sci-Fi', 'Drama'],
      preferredMoods: ['mind-bending'],
    }
  );

  // Review Focus #4 (safe date formatting)
  assert.equal(h.formatRatedDateVi(null), '');
  assert.equal(h.formatRatedDateVi('not-a-date'), '');
  assert.match(h.formatRatedDateVi('2026-12-07T10:00:00.000Z'), /\d{2}\/\d{2}\/2026/);

  // Review Focus #3 (3-step Onboarding validation & skip boundary)
  assert.equal(h.ONBOARDING_MIN_GENRES, 2);
  assert.equal(h.ONBOARDING_STEPS.length, 3);
  assert.equal(h.canAdvanceOnboardingStep(1, 0), false);
  assert.equal(h.canAdvanceOnboardingStep(1, 1), false);
  assert.equal(h.canAdvanceOnboardingStep(1, 2), true);
  assert.equal(h.canAdvanceOnboardingStep(2, 0), true);
  assert.equal(h.canAdvanceOnboardingStep(3, 2), false);
  assert.equal(h.canCompleteOnboarding(1, false), false);
  assert.equal(h.canCompleteOnboarding(2, true), false);
  assert.equal(h.canCompleteOnboarding(2, false), true);
  assert.equal(h.canSkipOnboarding(false), true);
  assert.equal(h.canSkipOnboarding(true), false);

  assert.deepEqual(
    h.buildOnboardingSubmitPayload({
      skipped: true,
      selectedGenres: ['Sci-Fi', 'Drama'],
      selectedMood: 'epic',
      ratingsByMovie: { 10: 5 },
    }),
    {
      skipped: true,
      preferredGenres: [],
      preferredMoods: [],
      ratings: [],
    }
  );
  assert.deepEqual(
    h.buildOnboardingSubmitPayload({
      skipped: false,
      selectedGenres: ['Sci-Fi', 'Drama'],
      selectedMood: 'mind-bending',
      ratingsByMovie: { 10: 5, 22: 4 },
    }),
    {
      skipped: false,
      preferredGenres: ['Sci-Fi', 'Drama'],
      preferredMoods: ['mind-bending'],
      ratings: [
        { movieId: 10, rating: 5 },
        { movieId: 22, rating: 4 },
      ],
    }
  );
});


test('Stage 4 (Task 6.2): SearchPage absorbs Spotlight Search (2:3 + TMDB ensure) and MyListPage enforces Guest Guard without legacy tokens', () => {
  const searchSrc = fs.readFileSync(path.join(CLIENT_SRC, 'pages/SearchPage.tsx'), 'utf-8');
  const myListSrc = fs.readFileSync(path.join(CLIENT_SRC, 'pages/MyListPage.tsx'), 'utf-8');

  const forbidden =
    /#0F1429|#101831|#131A35|#0B1023|#060914|#373B47|#87899D|#F0EA75|ProviderLogo|transition-all|\bpl-20\b|\bpl-24\b|PGSQL|TMDB LIVE|FULL API CATALOG|TMDB_API_KEY|server\/\.env|MY WATCHLIST & PROGRESS/i;

  assert.doesNotMatch(searchSrc, forbidden, 'Legacy token, transition-all, or jargon leaked in SearchPage.tsx');
  assert.doesNotMatch(myListSrc, forbidden, 'Legacy token, transition-all, or jargon leaked in MyListPage.tsx');

  // SearchPage absorbed SearchOverlay cleanly
  assert.doesNotMatch(searchSrc, /SearchOverlay/);
  assert.match(searchSrc, /useSearchCatalogInfiniteQuery/);
  assert.match(searchSrc, /CinemaMovieCard/);
  assert.match(searchSrc, /ensureMovieInDb/);
  assert.match(searchSrc, /needsDbEnsure/);
  assert.match(searchSrc, /shouldSyncExternalSearchQuery/);
  assert.match(searchSrc, /max-w-2xl/);
  assert.match(searchSrc, /autoFocus/);
  assert.match(searchSrc, /aria-label="Xóa từ khóa"/);
  assert.match(searchSrc, /aspect-\[2\/3\]/);
  assert.match(searchSrc, /grid-cols-2/);

  // MyListPage guards guest mode and uses 2:3 + 16:9 CinemaMovieCard
  assert.match(myListSrc, /useAuth/);
  assert.match(myListSrc, /isAuthenticated/);
  assert.match(myListSrc, /Đăng nhập để đồng bộ danh sách/);
  assert.match(myListSrc, /CinemaMovieCard/);
  assert.match(myListSrc, /onRemove=\{\(m\) => handleToggleMyList\(m\.id\)\}/);
  assert.match(myListSrc, /variant="backdrop"/);
  assert.match(myListSrc, /showProgress/);
  assert.match(myListSrc, /to="\/discover"/);
});


test('Stage 4 (Task 6.3): SettingsPanel & SettingsPage render 3 pure VOD blocks, keep auth guard, and remove DB/AI weight panels', () => {
  const settingsPageSrc = fs.readFileSync(path.join(CLIENT_SRC, 'pages/SettingsPage.tsx'), 'utf-8');
  const settingsSrc = fs.readFileSync(path.join(CLIENT_SRC, 'components/SettingsPanel.tsx'), 'utf-8');

  const forbidden =
    /#0F1429|#101831|#131A35|#0B1023|#373B47|#87899D|#F0EA75|transition-all|\bpl-20\b|\bpl-24\b|HYBRID AI WEIGHTS|POSTGRESQL & MOVIELENS|CABIN SYSTEM|TMDB_API_KEY|USED FOR REAL-TIME RE-RANKING|GUEST PASSENGER|CLAUDE PATTERSON|claude-patterson\.jpg/i;

  assert.doesNotMatch(settingsPageSrc, forbidden, 'Legacy token or padding leaked in SettingsPage.tsx');
  assert.doesNotMatch(settingsSrc, forbidden, 'Legacy token, jargon, or guest leak in SettingsPanel.tsx');

  assert.match(settingsPageSrc, /selectedDevice/);
  assert.match(settingsPageSrc, /setSelectedDevice/);

  assert.match(settingsSrc, /useUserProfileQuery\(activeUserId,\s*isAuthenticated\)/);
  assert.match(settingsSrc, /const\s+profileData\s*=\s*isAuthenticated\s*\?\s*rawProfileData\s*:\s*undefined/);
  assert.match(settingsSrc, /SETTINGS_DEVICE_OPTIONS/);
  assert.match(settingsSrc, /resolveProfileDisplay/);
  assert.match(settingsSrc, /formatRatedDateVi/);
  assert.match(settingsSrc, /MOOD_VI_LABELS/);
  assert.match(settingsSrc, /Thiết bị phát mặc định/);
  assert.match(settingsSrc, /Hồ sơ người xem/);
  assert.match(settingsSrc, /Lịch sử đánh giá cá nhân/);
  assert.match(settingsSrc, /to="\/movie\/\$movieId"/);
  assert.match(settingsSrc, /#E5C158/);
  assert.doesNotMatch(
    settingsSrc,
    /feed\.engineStats\.userRatingsCount|feed\.myList\.length|feed\.continueWatching\.length/,
    'SettingsPanel must not leak user #1 feed counters into guest mode'
  );
});


test('Stage 4 (Task 6.4): LoginPage, RegisterPage, authSchemas, and NotFoundPage adopt Obsidian Cinema dark theater layout', () => {
  const loginSrc = fs.readFileSync(path.join(CLIENT_SRC, 'pages/LoginPage.tsx'), 'utf-8');
  const registerSrc = fs.readFileSync(path.join(CLIENT_SRC, 'pages/RegisterPage.tsx'), 'utf-8');
  const notFoundSrc = fs.readFileSync(path.join(CLIENT_SRC, 'pages/NotFoundPage.tsx'), 'utf-8');
  const schemaSrc = fs.readFileSync(path.join(CLIENT_SRC, 'schemas/authSchemas.ts'), 'utf-8');

  const forbidden =
    /#0F1429|#101831|#131A35|#0B1023|#373B47|#87899D|#F0EA75|transition-all|\bpl-20\b|\bpl-24\b|CREW AUTHENTICATION|DRAGON LINK|NEW PASSENGER ENROLLMENT|CABIN PROFILE|Hybrid AI|AI recommendations|CLAUDE PATTERSON|TELEMETRY SIGNAL LOST|SECTOR NOT FOUND|HOME DECK|orbital catalog/i;

  for (const [name, src] of [
    ['LoginPage.tsx', loginSrc],
    ['RegisterPage.tsx', registerSrc],
    ['NotFoundPage.tsx', notFoundSrc],
  ] as const) {
    assert.doesNotMatch(src, forbidden, `Legacy token or jargon leaked in ${name}`);
  }

  assert.match(loginSrc, /max-w-\[420px\]/);
  assert.match(loginSrc, /SpaceXWordmark/);
  assert.match(loginSrc, /blur-2xl/);
  assert.match(loginSrc, /opacity-25/);
  assert.match(loginSrc, /#0D0E12/);
  assert.match(loginSrc, /#E5484D/);
  assert.match(loginSrc, /fillDemo/);
  assert.match(loginSrc, /Dùng tài khoản demo/);
  assert.match(loginSrc, /navigate\(\{\s*to:\s*'\/'\s*\}\)/);

  assert.match(registerSrc, /max-w-\[420px\]/);
  assert.match(registerSrc, /SpaceXWordmark/);
  assert.match(registerSrc, /blur-2xl/);
  assert.match(registerSrc, /opacity-25/);
  assert.match(registerSrc, /#0D0E12/);
  assert.match(registerSrc, /#E5484D/);
  assert.match(registerSrc, /navigate\(\{\s*to:\s*'\/'\s*\}\)/);

  assert.match(notFoundSrc, /404 — Không tìm thấy nội dung/);
  assert.match(notFoundSrc, /Về trang chủ/);

  assert.match(schemaSrc, /Email không hợp lệ|Vui lòng nhập email/);
});


test('Stage 4 (Task 6.5): OnboardingModal implements 3-step wizard with 2:3 posters, skip guard, and Obsidian Cinema tokens', () => {
  const onboardingSrc = fs.readFileSync(path.join(CLIENT_SRC, 'components/OnboardingModal.tsx'), 'utf-8');

  const forbidden =
    /#0F1429|#101831|#131A35|#0B1023|#060914|#04060D|#373B47|#87899D|#F0EA75|transition-all|aspect-video|TÀU SPACE-X|CHÀO MỪNG LÊN TÀU/i;

  assert.doesNotMatch(onboardingSrc, forbidden, 'Legacy token, 16:9 card, transition-all, or cabin copy leaked in OnboardingModal.tsx');

  assert.match(onboardingSrc, /ONBOARDING_STEPS/);
  assert.match(onboardingSrc, /canAdvanceOnboardingStep/);
  assert.match(onboardingSrc, /canCompleteOnboarding/);
  assert.match(onboardingSrc, /canSkipOnboarding/);
  assert.match(onboardingSrc, /buildOnboardingSubmitPayload/);
  assert.match(onboardingSrc, /MOOD_VI_LABELS/);
  assert.match(onboardingSrc, /resolveCinemaImage/);
  assert.match(onboardingSrc, /applyImageFallbackOnce/);
  assert.match(onboardingSrc, /max-w-3xl/);
  assert.match(onboardingSrc, /bg-\[#0D0E12\]/);
  assert.match(onboardingSrc, /aspect-\[2\/3\]/);
  assert.match(onboardingSrc, /object-\[50%_20%\]/);
  assert.match(onboardingSrc, /Bỏ qua lúc này/);
  assert.match(onboardingSrc, /Hoàn tất & Bắt đầu xem/);
  assert.match(onboardingSrc, /#E5C158/);
  assert.match(onboardingSrc, /setStep\(1\)/);
  assert.match(onboardingSrc, /if\s*\(\s*!isOpen\s*&&\s*canSkipOnboarding\(completeMutation\.isPending\)\s*\)/);
});


test('Stage 4 (Final Fix Pass): MyListPage auth/feed loading & error guards, OnboardingModal userProfileRoot invalidation + field merge, SearchPage isError/loading subtitle & debounce clear-race protection', async () => {
  // Fix #1: MyListPage guards isAuthLoading, feed loading skeleton, and feed error retry
  const myListSrc = fs.readFileSync(path.join(CLIENT_SRC, 'pages/MyListPage.tsx'), 'utf-8');
  assert.match(myListSrc, /isAuthLoading/);
  assert.match(myListSrc, /\bloading\b/);
  assert.match(myListSrc, /\berror\b/);
  assert.match(myListSrc, /Skeleton/);
  assert.match(myListSrc, /if\s*\(\s*isAuthLoading\s*\|\|\s*\(isAuthenticated\s*&&\s*loading\s*&&\s*!feed\)\s*\)/);
  assert.match(myListSrc, /if\s*\(\s*isAuthenticated\s*&&\s*error\s*&&\s*!feed\s*\)/);

  // Fix #2: OnboardingModal invalidates userProfileRoot and resolveProfileDisplay merges per-field preferences from authUser
  const onboardingSrc = fs.readFileSync(path.join(CLIENT_SRC, 'components/OnboardingModal.tsx'), 'utf-8');
  assert.match(onboardingSrc, /vodQueryKeys\.userProfileRoot\(\)/);

  const modUrl = pathToFileURL(path.join(CLIENT_SRC, 'lib/secondaryPagesHelpers.ts')).href;
  const h = (await import(modUrl)) as {
    resolveProfileDisplay: (
      isAuthenticated: boolean,
      profile?: {
        name?: string | null;
        email?: string | null;
        avatarUrl?: string | null;
        preferredGenres?: string[];
        preferredMoods?: string[];
      },
      authUser?: {
        name?: string | null;
        email?: string | null;
        avatarUrl?: string | null;
        preferredGenres?: string[];
        preferredMoods?: string[];
      } | null
    ) => {
      displayName: string;
      subtitle: string;
      avatarUrl: string | null;
      preferredGenres: string[];
      preferredMoods: string[];
    };
    shouldSyncExternalSearchQuery: (
      incomingUrlQuery: string,
      lastCommittedQuery: string,
      isClearPending?: boolean
    ) => boolean;
  };

  assert.deepEqual(
    h.resolveProfileDisplay(
      true,
      {
        name: 'Elena Vance',
        email: 'elena@spacex.vod',
        avatarUrl: '',
      },
      {
        name: 'Elena Vance',
        email: 'elena@spacex.vod',
        preferredGenres: ['Sci-Fi', 'Drama'],
        preferredMoods: ['mind-bending'],
      }
    ),
    {
      displayName: 'Elena Vance',
      subtitle: 'elena@spacex.vod',
      avatarUrl: null,
      preferredGenres: ['Sci-Fi', 'Drama'],
      preferredMoods: ['mind-bending'],
    }
  );

  // Fix #3: SearchPage handles isError with refetch and avoids 0-results flash while isPending
  const searchSrc = fs.readFileSync(path.join(CLIENT_SRC, 'pages/SearchPage.tsx'), 'utf-8');
  assert.match(searchSrc, /\bisError\b/);
  assert.match(searchSrc, /\brefetch\b/);
  assert.match(searchSrc, /Đang tìm kiếm\.\.\./);
  assert.match(searchSrc, /Thử lại/);

  // Fix #4: SearchPage removes incomingFilters from debounce deps and blocks stale clear-race echo
  assert.equal(h.shouldSyncExternalSearchQuery('dune', '', true), false);
  assert.equal(h.shouldSyncExternalSearchQuery('', '', true), false);
  assert.equal(h.shouldSyncExternalSearchQuery('matrix', 'inter', false), true);
  assert.match(searchSrc, /debounceTimerRef/);
  assert.match(searchSrc, /pendingClearRef/);
  assert.doesNotMatch(
    searchSrc,
    /\},\s*\[query,\s*genre,\s*mediaType,\s*incomingFilters,\s*navigate\]\)/,
    'Debounce effect must not depend on incomingFilters'
  );
});

function walkClientSourceFiles(dir: string, extensions = /\.(ts|tsx|css)$/): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkClientSourceFiles(full, extensions));
    } else if (extensions.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

test('Stage 5 (Task 7.1): orphan legacy components and dead sidebarExpanded/onExpandSidebar wiring are completely removed', () => {
  for (const orphan of [
    'components/LeftSidebar.tsx',
    'components/TelemetryHeader.tsx',
    'components/SearchOverlay.tsx',
    'components/ProviderLogo.tsx',
  ]) {
    assert.equal(
      fs.existsSync(path.join(CLIENT_SRC, orphan)),
      false,
      `Orphan legacy file still exists: ${orphan}`
    );
  }

  const forbiddenDeadSymbols =
    /\b(LeftSidebar|TelemetryHeader|SearchOverlay|ProviderLogo|sidebarExpanded|setSidebarExpanded|onExpandSidebar)\b/;

  for (const file of walkClientSourceFiles(CLIENT_SRC, /\.(ts|tsx)$/)) {
    const rel = path.relative(CLIENT_SRC, file).replace(/\\/g, '/');
    const src = fs.readFileSync(file, 'utf-8');
    assert.doesNotMatch(
      src,
      forbiddenDeadSymbols,
      `Dead legacy component or sidebar state symbol found in ${rel}`
    );
  }

  // Verify surviving store/context/D-pad contracts stay intact
  const storeSrc = fs.readFileSync(path.join(CLIENT_SRC, 'store/zustand/useCabinUiStore.ts'), 'utf-8');
  assert.match(storeSrc, /\bfocusedMovie\b/);
  assert.match(storeSrc, /\bactionsVisible\b/);
  assert.match(storeSrc, /\bplayerState\b/);
  assert.match(storeSrc, /\bshowToast\b/);

  const dpadSrc = fs.readFileSync(path.join(CLIENT_SRC, 'hooks/useDpadNavigation.ts'), 'utf-8');
  assert.match(dpadSrc, /computeNextDpadFocusIndex/);
  assert.match(dpadSrc, /shouldIgnoreDpadKeyEvent/);
});

test('Stage 5 (Task 7.2a): Hallmark floor & accessibility fixes enforce overflow-x: clip, reduced-motion, zero transition-all, static episode images, meta description, and auth focus-visible rings', () => {
  const html = fs.readFileSync(path.join(CLIENT_ROOT, 'index.html'), 'utf-8');
  const css = fs.readFileSync(path.join(CLIENT_SRC, 'index.css'), 'utf-8');
  const buttonSrc = fs.readFileSync(path.join(CLIENT_SRC, 'components/ui/button.tsx'), 'utf-8');
  const heroSrc = fs.readFileSync(path.join(CLIENT_SRC, 'components/HeroPreview.tsx'), 'utf-8');
  const cardSrc = fs.readFileSync(path.join(CLIENT_SRC, 'components/CinemaMovieCard.tsx'), 'utf-8');
  const episodesSrc = fs.readFileSync(path.join(CLIENT_SRC, 'components/SeriesEpisodesPanel.tsx'), 'utf-8');
  const topNavSrc = fs.readFileSync(path.join(CLIENT_SRC, 'components/CinemaTopNav.tsx'), 'utf-8');
  const gridSrc = fs.readFileSync(path.join(CLIENT_SRC, 'components/FullCatalogGrid.tsx'), 'utf-8');
  const loginSrc = fs.readFileSync(path.join(CLIENT_SRC, 'pages/LoginPage.tsx'), 'utf-8');
  const registerSrc = fs.readFileSync(path.join(CLIENT_SRC, 'pages/RegisterPage.tsx'), 'utf-8');

  // F23: meta description
  assert.match(html, /<meta\s+name="description"\s+content="[^"]+"\s*\/>/);

  // Gate 34, F16, Gate 27 in index.css
  assert.match(css, /overflow-x:\s*clip/);
  assert.doesNotMatch(css, /overflow-x:\s*hidden/);
  assert.match(css, /::selection\s*\{/);
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);

  // Gate 10a & 27: button, HeroPreview, CinemaMovieCard
  assert.doesNotMatch(buttonSrc, /\btransition-all\b/);
  assert.match(buttonSrc, /motion-reduce:transition-none/);
  assert.match(heroSrc, /motion-reduce:transition-none/);
  assert.match(cardSrc, /motion-reduce:transition-none/);

  // WARN 11: episode thumbnail <img> sits still (no hover scale on <img>)
  assert.doesNotMatch(episodesSrc, /<img[\s\S]*?group-hover:scale/);

  // WARN F2: true ellipsis character
  assert.match(topNavSrc, /Tìm phim…/);
  assert.match(gridSrc, /Đang chuyển về trang cuối…/);

  // Floor #6 & WARN 49: keyboard focus-visible rings on LoginPage & RegisterPage controls
  const loginFocusRings = loginSrc.match(/focus-visible:ring-2\s+focus-visible:ring-\[#F4F1EA\]/g);
  assert.ok((loginFocusRings?.length ?? 0) >= 3, 'LoginPage eye toggle, demo button, and register link must have focus-visible ring');
  assert.match(loginSrc, /whitespace-nowrap[\s\S]{0,120}Dùng tài khoản demo/);

  const registerFocusRings = registerSrc.match(/focus-visible:ring-2\s+focus-visible:ring-\[#F4F1EA\]/g);
  assert.ok((registerFocusRings?.length ?? 0) >= 2, 'RegisterPage eye toggle and login link must have focus-visible ring');
});

test('Stage 5 (Task 7.2b): whole-codebase audit enforces zero legacy Navy/D-DIN/Backlit/Cabin/RecSys leaks, zero transition-all, zero Guest identity leaks, and preserved core contracts', () => {
  const forbiddenUiPatterns =
    /#0F1429|#101831|#131A35|#0B1023|#060914|#060911|#04060D|#373B47|#87899D|#F0EA75|spacex-backlit-btn|spacex-card-focused|mobile-tab-glow|D-DIN|\btransition-all\b|\bpl-20\b|\bpl-24\b|MOOD AI|ACTIVE PHASE|ARRIVAL TIME|DB:\s*POSTGRES|PGSQL MOVIELENS|FULL API CATALOG|HYBRID AI WEIGHTS|POSTGRESQL & MOVIELENS|TELEMETRY SYNCED TO RECOMMENDATION ENGINE|IMPLICIT FEEDBACK LISTENER|CREW AUTHENTICATION|DRAGON LINK|NEW PASSENGER ENROLLMENT|TÀU SPACE-X|CHÀO MỪNG LÊN TÀU|TELEMETRY SIGNAL LOST|SECTOR NOT FOUND|HOME DECK|TITLE TELEMETRY|MISSION BRIEFING|% MATCH|CLAUDE PATTERSON|claude-patterson\.jpg/i;

  const html = fs.readFileSync(path.join(CLIENT_ROOT, 'index.html'), 'utf-8');
  assert.doesNotMatch(html, forbiddenUiPatterns, 'Legacy token or jargon leaked in client/index.html');

  const allFiles = walkClientSourceFiles(CLIENT_SRC);
  assert.ok(allFiles.length >= 40, 'Expected full client/src tree to be audited');

  for (const file of allFiles) {
    const rel = path.relative(CLIENT_SRC, file).replace(/\\/g, '/');
    const content = fs.readFileSync(file, 'utf-8');
    assert.doesNotMatch(content, forbiddenUiPatterns, `Legacy token, transition-all, or jargon leaked in ${rel}`);
  }

  // Verify root reduced-motion, 2 modals, and silent telemetry remain wired
  const routerSrc = fs.readFileSync(path.join(CLIENT_SRC, 'router.tsx'), 'utf-8');
  assert.match(routerSrc, /<MotionConfig\s+reducedMotion="user">/);
  assert.match(routerSrc, /<OnboardingModal\b/);
  assert.match(routerSrc, /<VidLinkPlayerModal\b/);
});

test('Stage 5 (Task 7.3 smoke fix): D-pad navigation resolves active row from DOM and syncs DOM focus/scroll onto CinemaMovieCard', () => {
  const cardSrc = fs.readFileSync(path.join(CLIENT_SRC, 'components/CinemaMovieCard.tsx'), 'utf-8');
  const rowSrc = fs.readFileSync(path.join(CLIENT_SRC, 'components/ContentRow.tsx'), 'utf-8');
  const homeSrc = fs.readFileSync(path.join(CLIENT_SRC, 'pages/HomePage.tsx'), 'utf-8');
  const dpadSrc = fs.readFileSync(path.join(CLIENT_SRC, 'hooks/useDpadNavigation.ts'), 'utf-8');

  assert.match(cardSrc, /data-movie-card-id=\{movie\.id\}/);
  assert.match(cardSrc, /scroll-mt-20/);
  assert.match(rowSrc, /data-row-key=\{rowKey\}/);
  assert.match(homeSrc, /rowKey=\{row\.key\}/);
  assert.match(dpadSrc, /closest\('\[data-row-key\]'\)/);
  assert.match(dpadSrc, /hasHomeGrid/);
  assert.match(dpadSrc, /\[data-row-key="\$\{targetRow\.key\}"\] \[data-movie-card-id="\$\{targetMovie\.id\}"\]/);
  assert.doesNotMatch(dpadSrc, /\?\?\s*document\.querySelector<HTMLElement>\(\s*`\[data-movie-card-id=/);
  assert.match(dpadSrc, /\.focus\(\{\s*preventScroll:\s*true\s*\}\)/);
  assert.match(dpadSrc, /\.scrollIntoView\(\{\s*block:\s*'nearest',\s*inline:\s*'nearest'\s*\}\)/);
});

test('Final review fix: shouldIgnoreDpadKeyEvent ignores arrow keys outside Home grid while preserving Escape', async () => {
  const modUrl = pathToFileURL(path.join(CLIENT_SRC, 'lib/keyboardShortcuts.ts')).href;
  const ks = (await import(modUrl)) as {
    shouldIgnoreDpadKeyEvent: (ev: {
      key: string;
      target: unknown;
      hasHomeGrid?: boolean;
    }) => boolean;
  };

  assert.equal(ks.shouldIgnoreDpadKeyEvent({ key: 'ArrowDown', target: null, hasHomeGrid: false }), true);
  assert.equal(ks.shouldIgnoreDpadKeyEvent({ key: 'ArrowRight', target: null, hasHomeGrid: false }), true);
  assert.equal(ks.shouldIgnoreDpadKeyEvent({ key: 'ArrowDown', target: null, hasHomeGrid: true }), false);
  assert.equal(ks.shouldIgnoreDpadKeyEvent({ key: 'Escape', target: null, hasHomeGrid: false }), false);
});
