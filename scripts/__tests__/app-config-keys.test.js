const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf-8');

const bundledSources = () => {
  const files = ['index.js', 'App.tsx'];
  const walk = dir => {
    for (const entry of fs.readdirSync(path.join(ROOT, dir), {
      withFileTypes: true,
    })) {
      const rel = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== '__tests__') {
          walk(rel);
        }
      } else if (
        /\.[jt]sx?$/.test(entry.name) &&
        !/\.test\./.test(entry.name)
      ) {
        files.push(rel);
      }
    }
  };
  walk('src');
  return files;
};

// The app compiles in no build-time config: no .env module, no native config
// package. Anything compiled in would ship inside the APK.
describe('app config', () => {
  it('depends on no build-time config package', () => {
    const pkg = JSON.parse(read('package.json'));
    for (const name of ['react-native-config', 'react-native-dotenv']) {
      expect(pkg.dependencies).not.toHaveProperty(name);
      expect(pkg.devDependencies).not.toHaveProperty(name);
    }
  });

  it('imports no @env module in app source', () => {
    const imports = bundledSources().filter(file =>
      /from ['"]@env['"]|require\(['"]@env['"]\)/.test(read(file)),
    );
    expect(imports).toEqual([]);
  });

  it('reads no build-time env in app source other than NODE_ENV', () => {
    const reads = bundledSources().flatMap(file =>
      [...read(file).matchAll(/process\.env(?!\.NODE_ENV\b)\S{0,40}/g)].map(
        m => `${file}: ${m[0]}`,
      ),
    );
    expect(reads).toEqual([]);
  });
});
