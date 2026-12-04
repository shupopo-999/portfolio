const path = require('node:path');

const projectDir = path.resolve(__dirname, '..');
const databasePath = process.env.PORTFOLIO_DB_PATH
  ? path.resolve(process.env.PORTFOLIO_DB_PATH)
  : path.join(projectDir, '.portfolio-data', 'accounts.sqlite');

module.exports = { projectDir, databasePath };
