const { app } = require('electron');
const Database = require('better-sqlite3');

app.whenReady().then(() => {
  const database = new Database(':memory:');
  const statement = database.prepare('select 1 as ok');
  const result = statement.get();

  console.log(
    JSON.stringify({
      electron: process.versions.electron,
      node: process.versions.node,
      modules: process.versions.modules,
      userData: app.getPath('userData'),
      betterSqlite3: typeof database.prepare,
      query: result,
    }),
  );

  database.close();
  app.exit(0);
}).catch((error) => {
  console.error(error && error.stack ? error.stack : error);
  app.exit(1);
});
