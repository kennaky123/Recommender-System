// server/src/validation/__tests__/ObsidianCinemaUiAudit.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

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
