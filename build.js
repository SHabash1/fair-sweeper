const fs = require('fs');
const page = fs.readFileSync('page.html', 'utf8').replace('/*ENGINE*/', () => fs.readFileSync('engine.js', 'utf8'));
fs.writeFileSync('index.html', page);
