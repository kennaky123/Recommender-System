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
