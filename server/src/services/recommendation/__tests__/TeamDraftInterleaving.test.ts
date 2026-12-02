import test from 'node:test';
import assert from 'node:assert/strict';
import { TeamDraftInterleavingService } from '../TeamDraftInterleavingService';

test('TeamDraftInterleavingService interleaves without duplicates and balances team credits', () => {
  const svc = new TeamDraftInterleavingService();
  const listA = [1, 2, 3, 4, 5, 6, 7, 8].map((id) => ({ id }));
  const listB = [8, 7, 6, 5, 9, 10, 11, 12].map((id) => ({ id }));
  const draft = svc.interleave(listA, listB, 'switching_hybrid_mmr', 'funk_svd', 8, () => 0.25);
  assert.equal(draft.length, 8);
  assert.equal(new Set(draft.map((d) => d.item.id)).size, 8);
  const countA = draft.filter((d) => d.assignedTeam === 'A').length;
  const countB = draft.filter((d) => d.assignedTeam === 'B').length;
  assert.equal(countA, 4);
  assert.equal(countB, 4);
  assert.deepEqual(
    draft.map((d) => d.position),
    [0, 1, 2, 3, 4, 5, 6, 7]
  );
  assert.equal(draft[0].sourceAlgorithm, 'switching_hybrid_mmr');
  assert.equal(draft[1].sourceAlgorithm, 'funk_svd');
});

test('TeamDraftInterleavingService handles identical, duplicated, asymmetric, and empty lists cleanly', () => {
  const svc = new TeamDraftInterleavingService();

  // Identical lists with internal duplicates -> zero duplicates, 4/4 credit split
  const dupList = [1, 1, 2, 3, 4, 5, 6, 7, 8].map((id) => ({ id }));
  const identicalRes = svc.draft(dupList, dupList, 'algo_a', 'algo_b', 8, () => 0.75);
  assert.equal(identicalRes.firstTurn, 'B');
  assert.equal(identicalRes.config.method, 'team_draft');
  assert.equal(identicalRes.config.listSize, 8);
  assert.equal(new Set(identicalRes.items.map((e) => e.item.id)).size, 8);
  assert.equal(identicalRes.items.filter((e) => e.assignedTeam === 'A').length, 4);
  assert.equal(identicalRes.items.filter((e) => e.assignedTeam === 'B').length, 4);

  // Asymmetric short listA (2 items) + listB (5 items) -> drains B cleanly without infinite loop
  const shortA = [10, 20].map((id) => ({ id }));
  const longerB = [20, 30, 40, 50, 60].map((id) => ({ id }));
  const asymRes = svc.draft(shortA, longerB, 'algo_a', 'algo_b', 8, () => 0.1);
  assert.equal(asymRes.items.length, 6);
  assert.equal(new Set(asymRes.items.map((e) => e.item.id)).size, 6);
  assert.equal(asymRes.config.listSize, 6);

  // Both empty -> empty result, no throw
  const emptyRes = svc.draft([], [], 'algo_a', 'algo_b', 8, () => 0.1);
  assert.equal(emptyRes.items.length, 0);
  assert.equal(emptyRes.config.listSize, 0);
});

test('TeamDraftInterleavingService coin flip alternates firstTurn fairly across trials', () => {
  const svc = new TeamDraftInterleavingService();
  const listA = [1, 2, 3, 4, 5, 6, 7, 8].map((id) => ({ id }));
  const listB = [11, 12, 13, 14, 15, 16, 17, 18].map((id) => ({ id }));
  let state = 12345;
  const seededRng = () => {
    state = (1103515245 * state + 12345) & 0x7fffffff;
    return state / 0x80000000;
  };
  let firstA = 0;
  let firstB = 0;
  for (let i = 0; i < 200; i++) {
    const res = svc.draft(listA, listB, 'a', 'b', 8, seededRng);
    if (res.firstTurn === 'A') firstA += 1;
    else firstB += 1;
  }
  assert.ok(firstA >= 70 && firstB >= 70, `Expected balanced coin flips, got A=${firstA}, B=${firstB}`);
});
