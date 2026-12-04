// server/src/validation/__tests__/ClientVodAudit.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const CLIENT_SRC = path.resolve(__dirname, '../../../../client/src');
const FORBIDDEN_RECSYS_JARGON = /\b(Funk\s*SVD|Pearson|Slope\s*One|Item-kNN|User-kNN|TF-IDF|Borda|Bayesian|assigned_team|assignedTeam)\b/i;

function walkSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkSourceFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

test('client/src contains zero algorithm jargon or assigned_team leaks', () => {
  const files = walkSourceFiles(CLIENT_SRC);
  assert.ok(files.length > 10);
  for (const file of files) {
    const content = fs.readFileSync(file, 'utf-8');
    assert.doesNotMatch(
      content,
      FORBIDDEN_RECSYS_JARGON,
      `Forbidden RecSys jargon found in ${path.relative(CLIENT_SRC, file)}`
    );
  }
});

test('client integrates OnboardingModal (auth-only on /), CritiqueBar, Hidden Gems row, and silent telemetry', () => {
  const requiredFiles = [
    'lib/telemetry.ts',
    'components/OnboardingModal.tsx',
    'components/CritiqueBar.tsx',
  ];
  for (const rel of requiredFiles) {
    assert.equal(fs.existsSync(path.join(CLIENT_SRC, rel)), true, `Missing client/src/${rel}`);
  }

  const routerText = fs.readFileSync(path.join(CLIENT_SRC, 'router.tsx'), 'utf-8');
  assert.match(routerText, /OnboardingModal/);
  assert.match(routerText, /isAuthenticated/);

  const useVodFeedText = fs.readFileSync(path.join(CLIENT_SRC, 'hooks/useVodFeed.ts'), 'utf-8');
  const homeFeedRowsText = fs.readFileSync(path.join(CLIENT_SRC, 'lib/homeFeedRows.ts'), 'utf-8');
  assert.match(useVodFeedText, /hiddenGems/);
  assert.match(homeFeedRowsText, /hiddenGems/);
  assert.match(homeFeedRowsText, /Khám phá mới/);

  const discoverText = fs.readFileSync(path.join(CLIENT_SRC, 'pages/DiscoverPage.tsx'), 'utf-8');
  assert.match(discoverText, /CritiqueBar/);

  const playerText = fs.readFileSync(path.join(CLIENT_SRC, 'components/VidLinkPlayerModal.tsx'), 'utf-8');
  assert.match(playerText, /play_start/);
});

test('formatRelaxedMessage renders server Vietnamese sentences directly without double-wrapping', async () => {
  const modUrl = pathToFileURL(path.join(CLIENT_SRC, 'lib/critiqueCopy.ts')).href;
  const { formatRelaxedMessage } = (await import(modUrl)) as {
    formatRelaxedMessage: (constraints: string[]) => string;
  };
  const serverSentence = 'Đã mở rộng thời lượng lên <= 120 phút để có thêm lựa chọn phù hợp';
  const rendered = formatRelaxedMessage([serverSentence]);
  assert.equal(rendered, serverSentence);
  assert.doesNotMatch(rendered, /Đã nới lỏng nhẹ Đã/);
});
