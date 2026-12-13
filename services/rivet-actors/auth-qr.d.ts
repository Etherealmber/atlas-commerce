export declare const authQrActions: Record<string, (...args: any[]) => Promise<any>>;
export declare function migrateAuthQrDb(database: { execute(sql: string, ...params: unknown[]): Promise<unknown> }): Promise<void>;
export declare const authQr: unknown;
