import { createEmptyArtifactSnapshot } from '../../repositories/ModelArtifactRepository';
import {
  IModelArtifactRepository,
  ModelArtifactSnapshot,
} from '../../repositories/interfaces/RepositoryInterfaces';

const EMPTY_ARTIFACTS_WARNING =
  '[RecSys] No active precomputed artifacts; using runtime TF-IDF + Popularity fallback';

export interface IModelArtifactStore {
  getSnapshot(): Promise<ModelArtifactSnapshot>;
  reload(): Promise<Record<string, string>>;
  invalidate(): void;
}

export interface ModelArtifactStoreOptions {
  ttlMs?: number;
  now?: () => number;
  logger?: Pick<Console, 'warn'>;
}

/**
 * In-memory TTL cache for precomputed Domain B ModelArtifactSnapshot with
 * concurrent load deduplication, generation-guarded atomic swap, and safe fallback.
 */
export class ModelArtifactStore implements IModelArtifactStore {
  public static readonly DEFAULT_TTL_MS = 5 * 60 * 1000;

  private readonly repo: IModelArtifactRepository;
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly logger: Pick<Console, 'warn'>;

  private snapshot: ModelArtifactSnapshot | null = null;
  private snapshotCachedAt = 0;
  private inFlightLoad: Promise<ModelArtifactSnapshot> | null = null;
  private inFlightToken: symbol | null = null;
  private generation = 0;
  private hasLoggedEmptyWarning = false;

  public constructor(
    repo: IModelArtifactRepository,
    options: ModelArtifactStoreOptions = {}
  ) {
    this.repo = repo;
    this.ttlMs = options.ttlMs ?? ModelArtifactStore.DEFAULT_TTL_MS;
    this.now = options.now ?? (() => Date.now());
    this.logger = options.logger ?? console;
  }

  private isFresh(currentTime: number): boolean {
    return (
      this.snapshot !== null &&
      currentTime - this.snapshotCachedAt < this.ttlMs
    );
  }

  private normalizeLoadedSnapshot(
    loaded: ModelArtifactSnapshot | null
  ): ModelArtifactSnapshot {
    if (loaded === null || !loaded.isReady) {
      if (!this.hasLoggedEmptyWarning) {
        this.logger.warn(EMPTY_ARTIFACTS_WARNING);
        this.hasLoggedEmptyWarning = true;
      }
      return loaded ?? createEmptyArtifactSnapshot(this.now());
    }
    this.hasLoggedEmptyWarning = false;
    return loaded;
  }

  private commitIfGenerationMatches(
    next: ModelArtifactSnapshot,
    expectedGen: number
  ): void {
    if (expectedGen === this.generation) {
      this.snapshot = next;
      this.snapshotCachedAt = this.now();
    }
  }

  public invalidate(): void {
    this.generation += 1;
    this.snapshot = null;
    this.snapshotCachedAt = 0;
    this.inFlightLoad = null;
    this.inFlightToken = null;
  }

  public async getSnapshot(): Promise<ModelArtifactSnapshot> {
    if (this.isFresh(this.now())) {
      return this.snapshot!;
    }
    if (this.inFlightLoad !== null) {
      return this.inFlightLoad;
    }

    const loadGen = this.generation;
    const loadToken = Symbol('inFlightLoad');
    this.inFlightToken = loadToken;

    const loadPromise = (async (): Promise<ModelArtifactSnapshot> => {
      try {
        const loaded = await this.repo.loadActiveSnapshot();
        const next = this.normalizeLoadedSnapshot(loaded);
        this.commitIfGenerationMatches(next, loadGen);
        return this.snapshot ?? next;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.logger.warn(
          `[RecSys] Failed to load precomputed artifacts (${message}); preserving fallback/live snapshot`
        );
        if (this.snapshot !== null && this.snapshot.isReady) {
          return this.snapshot;
        }
        const fallback = createEmptyArtifactSnapshot(this.now());
        this.commitIfGenerationMatches(fallback, loadGen);
        return this.snapshot ?? fallback;
      } finally {
        if (this.inFlightToken === loadToken) {
          this.inFlightLoad = null;
          this.inFlightToken = null;
        }
      }
    })();

    this.inFlightLoad = loadPromise;
    return loadPromise;
  }

  public async reload(): Promise<Record<string, string>> {
    const reloadGen = ++this.generation;
    this.inFlightLoad = null;
    this.inFlightToken = null;

    const loaded = await this.repo.loadActiveSnapshot();
    const next = this.normalizeLoadedSnapshot(loaded);
    this.commitIfGenerationMatches(next, reloadGen);

    const activeVersions: Record<string, string> = {};
    for (const [modelType, versionTag] of Object.entries(next.activeVersions)) {
      if (typeof versionTag === 'string') {
        activeVersions[modelType] = versionTag;
      }
    }
    return activeVersions;
  }
}
