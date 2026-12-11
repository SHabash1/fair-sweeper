// Copies engine.js into the placeholder inside page.html and writes index.html,
// a single file you can open or host. Edit the sources, never index.html.
const fs = require('fs');
const page = fs.readFileSync('page.html', 'utf8').replace('/*ENGINE*/', () => fs.readFileSync('engine.js', 'utf8'));
fs.writeFileSync('index.html', page);
