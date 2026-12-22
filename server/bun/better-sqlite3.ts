import { Database as BunDatabase, type SQLQueryBindings } from 'bun:sqlite';

export default class Database {
  private database: BunDatabase;

  constructor(path: string, options: { fileMustExist?: boolean } = {}) {
    this.database = new BunDatabase(path, { readwrite: true, create: !options.fileMustExist });
  }

  prepare(query: string) {
    const statement = this.database.prepare(query);
    return {
      reader: statement.columnNames.length > 0,
      all: (parameters: SQLQueryBindings[]) => statement.all(...parameters),
      run: (parameters: SQLQueryBindings[]) => statement.run(...parameters),
      iterate: (parameters: SQLQueryBindings[]) => statement.iterate(...parameters),
    };
  }

  close() {
    this.database.close();
  }
}
