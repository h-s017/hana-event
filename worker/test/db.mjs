import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';

export function migrate(db,name) {
  db.sqlite.exec(readFileSync(new URL('../migrations/'+name,import.meta.url),'utf8'));
}

export function database({diagnostics=true}={}) {
  const sqlite = new DatabaseSync(':memory:');
  const db = {sqlite,prepare(text) {
    let args = [];
    const statement = () => sqlite.prepare(text);
    return {
      bind(...values) {args=values;return this;},
      async first() {return statement().get(...args)||null;},
      async all() {return {results:statement().all(...args)};},
      async run() {return this.execute();},
      execute() {
        if (/^\s*SELECT/i.test(text)) return {results:statement().all(...args)};
        return {meta:{changes:Number(statement().run(...args).changes)}};
      }
    };
  },async batch(statements) {
    sqlite.exec('BEGIN IMMEDIATE');
    try {
      const result = statements.map(statement=>statement.execute());
      sqlite.exec('COMMIT');
      return result;
    } catch (error) {
      sqlite.exec('ROLLBACK');
      throw error;
    }
  }};
  migrate(db,'0013_hana_event.sql');
  if (diagnostics) {
    migrate(db,'0014_event_live_payment.sql');
    migrate(db,'0015_payment_failure_diagnostics.sql');
    migrate(db,'0016_six_person_capacity.sql');
  }
  return db;
}
