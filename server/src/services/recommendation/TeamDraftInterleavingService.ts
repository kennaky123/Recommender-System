import { InterleavingConfig } from '../../db/drizzleSchema';

export type InterleavingTeam = 'A' | 'B';

export interface TeamDraftEntry<T> {
  item: T;
  assignedTeam: InterleavingTeam;
  sourceAlgorithm: string;
  position: number;
}

export interface TeamDraftResult<T> {
  items: Array<TeamDraftEntry<T>>;
  firstTurn: InterleavingTeam;
  config: InterleavingConfig;
}

/**
 * Pure Team-Draft Interleaving service (Chapelle et al. / TDD §4.3).
 * Fairly alternates team drafting via per-pair coin flips without duplicate items.
 */
export class TeamDraftInterleavingService {
  private dedupeById<T extends { id: number }>(list: readonly T[]): T[] {
    const seen = new Set<number>();
    const deduped: T[] = [];
    for (const item of list) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      deduped.push(item);
    }
    return deduped;
  }

  public draft<T extends { id: number }>(
    listA: readonly T[],
    listB: readonly T[],
    algoA: string,
    algoB: string,
    limit = 8,
    rng: () => number = Math.random
  ): TeamDraftResult<T> {
    const maxItems = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 0;
    const cleanA = this.dedupeById(listA);
    const cleanB = this.dedupeById(listB);

    if (maxItems === 0 || (cleanA.length === 0 && cleanB.length === 0)) {
      const firstTurn: InterleavingTeam = rng() < 0.5 ? 'A' : 'B';
      return {
        items: [],
        firstTurn,
        config: {
          method: 'team_draft',
          algoA,
          algoB,
          firstTurn,
          listSize: 0,
        },
      };
    }

    const teams: Record<
      InterleavingTeam,
      { list: readonly T[]; idx: number; algo: string }
    > = {
      A: { list: cleanA, idx: 0, algo: algoA },
      B: { list: cleanB, idx: 0, algo: algoB },
    };
    const pickedIds = new Set<number>();
    const items: Array<TeamDraftEntry<T>> = [];
    let firstTurn: InterleavingTeam | null = null;

    while (items.length < maxItems) {
      const roundFirst: InterleavingTeam = rng() < 0.5 ? 'A' : 'B';
      if (firstTurn === null) {
        firstTurn = roundFirst;
      }

      const turnOrder: readonly InterleavingTeam[] =
        roundFirst === 'A' ? ['A', 'B'] : ['B', 'A'];
      let pickedInRound = false;

      for (const team of turnOrder) {
        if (items.length >= maxItems) break;
        const cursor = teams[team];
        while (
          cursor.idx < cursor.list.length &&
          pickedIds.has(cursor.list[cursor.idx].id)
        ) {
          cursor.idx += 1;
        }
        if (cursor.idx < cursor.list.length) {
          const item = cursor.list[cursor.idx++];
          pickedIds.add(item.id);
          items.push({
            item,
            assignedTeam: team,
            sourceAlgorithm: cursor.algo,
            position: items.length,
          });
          pickedInRound = true;
        }
      }

      if (!pickedInRound) {
        break;
      }
    }

    const resolvedFirstTurn: InterleavingTeam = firstTurn ?? 'A';
    return {
      items,
      firstTurn: resolvedFirstTurn,
      config: {
        method: 'team_draft',
        algoA,
        algoB,
        firstTurn: resolvedFirstTurn,
        listSize: items.length,
      },
    };
  }

  public interleave<T extends { id: number }>(
    listA: readonly T[],
    listB: readonly T[],
    algoA: string,
    algoB: string,
    limit = 8,
    rng: () => number = Math.random
  ): Array<TeamDraftEntry<T>> {
    return this.draft(listA, listB, algoA, algoB, limit, rng).items;
  }
}
