/**
 * In-memory LRU of asset bodies bounded by total bytes. Asset content is immutable (rows are
 * deduplicated by sha256 and never rewritten), so entries never need invalidation; they only
 * leave when the budget is exceeded.
 */

export type CachedAsset = { body: Buffer };

export type CacheStats = {
  hits: number;
  misses: number;
  entries: number;
  bytes: number;
  maxBytes: number;
};

export class AssetCache {
  private readonly entries = new Map<string, CachedAsset>();
  private bytes = 0;
  private hits = 0;
  private misses = 0;

  /**
   * @param maxBytes total budget; 0 disables caching.
   * @param maxEntryBytes larger bodies are not cached (they would evict everything else).
   */
  constructor(
    readonly maxBytes: number,
    readonly maxEntryBytes: number = maxBytes,
  ) {}

  /** Whether a body of this size would be stored by `set`. */
  accepts(size: number): boolean {
    return size <= this.maxEntryBytes && size <= this.maxBytes && this.maxBytes > 0;
  }

  get(key: string): CachedAsset | undefined {
    const entry = this.entries.get(key);
    if (!entry) {
      this.misses++;
      return undefined;
    }
    this.hits++;
    // Re-insert to mark as most recently used (Map keeps insertion order).
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry;
  }

  set(key: string, entry: CachedAsset): void {
    if (!this.accepts(entry.body.length)) return;
    const existing = this.entries.get(key);
    if (existing) {
      this.entries.delete(key);
      this.bytes -= existing.body.length;
    }
    this.entries.set(key, entry);
    this.bytes += entry.body.length;
    for (const [oldest, value] of this.entries) {
      if (this.bytes <= this.maxBytes) break;
      this.entries.delete(oldest);
      this.bytes -= value.body.length;
    }
  }

  stats(): CacheStats {
    return {
      hits: this.hits,
      misses: this.misses,
      entries: this.entries.size,
      bytes: this.bytes,
      maxBytes: this.maxBytes,
    };
  }
}
