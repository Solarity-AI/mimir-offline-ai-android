// Guards the product, design and security principles (issue #434): agents find
// them from AGENTS.md, every file they name exists, and the colors are the
// colors of the app.
const {execFileSync} = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf-8');
const tracked = execFileSync('git', ['ls-files'], {
  cwd: ROOT,
  encoding: 'utf-8',
  maxBuffer: 16 * 1024 * 1024,
}).split('\n');

const DOCS = ['docs/PRODUCT.md', 'DESIGN.md', 'docs/SECURITY.md'];

const localLinks = (file, text) =>
  [...text.matchAll(/\]\(([^)#\s]+)[^)]*\)/g)]
    .map(match => match[1])
    .filter(link => !/^[a-z]+:/.test(link))
    .map(link => path.posix.join(path.posix.dirname(file), link));

// A file or a folder in code marks, such as `src/services/asr/` or `Engine.kt`.
const namedFiles = text =>
  [...text.matchAll(/`([\w./-]+)`/g)]
    .map(match => match[1])
    .filter(
      name =>
        /^(\.github|android|docs|patches|scripts|src)\//.test(name) ||
        /\.(kt|tsx?|js|json|md|xml)$/.test(name),
    );

const isInRepository = name =>
  tracked.some(
    file =>
      file === name ||
      file.startsWith(name.replace(/\/?$/, '/')) ||
      (!name.includes('/') && path.posix.basename(file) === name),
  );

describe('principles documents', () => {
  it('are linked from AGENTS.md', () => {
    expect(localLinks('AGENTS.md', read('AGENTS.md'))).toEqual(
      expect.arrayContaining(DOCS),
    );
  });

  it.each(DOCS)('%s names only files that exist', file => {
    const text = read(file);
    const names = [...localLinks(file, text), ...namedFiles(text)];
    expect(names.length).toBeGreaterThan(0);
    expect(names.filter(name => !isInRepository(name))).toEqual([]);
  });

  it('DESIGN.md lists the colors of the app', () => {
    const theme = read('src/screens/Simple/theme.ts');
    const colorsOf = name =>
      theme
        .match(new RegExp(`const ${name}\\b[^{]*\\{([^}]+)\\}`))[1]
        .match(/#[0-9A-F]{6}/gi);
    const rows = [
      ...read('DESIGN.md').matchAll(/^\| .+ \| (#\w{6}) \| (#\w{6}) \|$/gm),
    ];
    expect(rows.map(row => row[1])).toEqual(colorsOf('dark'));
    expect(rows.map(row => row[2])).toEqual(colorsOf('light'));
  });
});
