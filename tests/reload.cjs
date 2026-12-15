const assert = require("node:assert/strict");
const {test} = require("node:test");
const {DatabaseSync} = require("node:sqlite");
const {mkdtempSync, rmSync} = require("node:fs");
const {tmpdir} = require("node:os");
const {join} = require("node:path");
const {checkIdle, reloadTargets} = require("../scripts/reload.cjs");

test("auto reload reaches the repository even with an installed Connector", t => {
  const {mkdirSync, writeFileSync} = require("node:fs");
  const root = mkdtempSync(join(tmpdir(), "applyst-auto-"));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  assert.deepEqual(reloadTargets("auto",root), ["extension"]);
  const connector = join(root, "Applyst-extension");
  mkdirSync(connector);
  assert.deepEqual(reloadTargets("auto",root), ["extension"]);
  writeFileSync(join(connector, "manifest.json"), "{}");
  assert.deepEqual(reloadTargets("auto",root), ["extension",connector]);
  assert.deepEqual(reloadTargets("extension",root), ["extension"]);
  assert.deepEqual(reloadTargets("connector",root), [connector]);
});

function fixture(t, file) {
  const root = mkdtempSync(join(tmpdir(), "applyst-reload-"));
  const db = new DatabaseSync(join(root, file));
  t.after(() => {
    db.close();
    rmSync(root, {recursive:true, force:true});
  });
  return {db, check: () => checkIdle(root)};
}

test("only paused batch authorizations allow reload", t => {
  const {db, check} = fixture(t, "applyst.db");
  db.exec(`CREATE TABLE delivery_queue(id INTEGER PRIMARY KEY,state TEXT,authorized_until INTEGER);
    INSERT INTO delivery_queue VALUES(1,'review',0),(2,'cancelled',0),(3,'queued',unixepoch()+600);`);
  assert.throws(check, /授权/);
  db.exec(`CREATE TABLE batch_tasks(task INTEGER PRIMARY KEY,day TEXT);
    CREATE TABLE delivery_days(day TEXT PRIMARY KEY,paused INTEGER);
    INSERT INTO delivery_days VALUES('today',1),('other',0);
    INSERT INTO batch_tasks VALUES(3,'today');`);
  check();
  db.exec("UPDATE delivery_days SET paused=0 WHERE day='today'");
  assert.throws(check, /未暂停/);
  db.exec("UPDATE delivery_days SET paused=1 WHERE day='today'");
  db.exec("INSERT INTO delivery_queue VALUES(4,'queued',unixepoch()+600)");
  assert.throws(check, /授权/);
  db.exec("INSERT INTO batch_tasks VALUES(4,'other')");
  assert.throws(check, /授权/);
  db.exec("UPDATE delivery_queue SET authorized_until=0 WHERE id=4");
  check();
  db.exec("UPDATE delivery_queue SET state='sending',authorized_until=0 WHERE id=3");
  assert.throws(check, /正在执行/);
});

test("legacy dispatch keeps blocking authorized and sending tasks", t => {
  const {db, check} = fixture(t, "data.db");
  db.exec(`CREATE TABLE deliveries(id INTEGER PRIMARY KEY,state TEXT);
    CREATE TABLE dispatch(task INTEGER,authorized_until INTEGER);
    INSERT INTO deliveries VALUES(1,'queued');
    INSERT INTO dispatch VALUES(1,unixepoch()+600);`);
  assert.throws(check, /授权/);
  db.exec("DELETE FROM dispatch");
  check();
  db.exec("UPDATE deliveries SET state='sending'");
  assert.throws(check, /正在执行/);
});
