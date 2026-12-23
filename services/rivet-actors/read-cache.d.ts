export declare const READ_CACHE_MAX_VALUE_LENGTH: number;
export declare const READ_CACHE_MAX_ENTRIES: number;
export declare const readCacheActions: Record<string, (...args: any[]) => Promise<any>>;
export declare function migrateReadCacheDb(database: { execute(sql: string, ...params: unknown[]): Promise<unknown> }): Promise<void>;
export declare const readCache: unknown;
