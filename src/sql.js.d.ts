declare module 'sql.js' {
  export interface SqlJsConfig {
    locateFile?: (file: string) => string;
  }
  export interface QueryExecResult {
    columns: string[];
    values: (string | number | null)[][];
  }
  export interface Database {
    run(sql: string, params?: unknown[] | Record<string, unknown>): Database;
    exec(sql: string, params?: unknown[] | Record<string, unknown>): QueryExecResult[];
    prepare(sql: string, params?: unknown[] | Record<string, unknown>): Statement;
    export(): Uint8Array;
    close(): void;
  }
  export interface Statement {
    bind(values: unknown[] | Record<string, unknown>): void;
    step(): boolean;
    getAsObject(): Record<string, unknown>;
    get(): (string | number | null)[];
    free(): void;
  }
  export default function initSqlJs(config?: SqlJsConfig): Promise<{
    Database: new (data?: BufferSource) => Database;
    Statement: new () => Statement;
  }>;
}
