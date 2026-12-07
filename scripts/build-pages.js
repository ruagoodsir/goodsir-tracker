const fs = require('node:fs');
const path = require('node:path');

const rootDir = path.join(__dirname, '..');
const srcDir = path.join(rootDir, 'public');
const docsDir = path.join(rootDir, 'docs');

function copyDirRecursive(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

if (fs.existsSync(docsDir)) {
  fs.rmSync(docsDir, { recursive: true, force: true });
}

copyDirRecursive(srcDir, docsDir);
// Prevent GitHub Pages Jekyll from ignoring files
fs.writeFileSync(path.join(docsDir, '.nojekyll'), '', 'utf8');

console.log('✓ Built GitHub Pages static PWA bundle into docs/');
