#!/usr/bin/env node
// Leaves out the tests that reach a changed file only through a module that
// the setup of Jest replaces with a mock. pick-tests.js runs this after
// jest --findRelatedTests, which follows imports and does not know the mocks.
//
// It walks the imports from each test, with Jest's own resolver. At a replaced
// module it goes on with what the setup loads for the mocks, and not with the
// real module. The real module counts for a test when the test, or a file it
// reaches, asks for it (jest.unmock, jest.requireActual, ...).
//
// Run in the root of the repository. Input, as JSON on stdin: {tests, files},
// paths from the root. Output, as JSON: the tests that still reach 1 of the
// files, all of them when the setup replaces no app module.

const fs = require('fs');
const {createRequire} = require('module');
const path = require('path');

// The calls of Jest that load the real module instead of its mock.
const ASKS_FOR_REAL =
  /\b(?:requireActual|unmock|dontMock|deepUnmock|unstable_unmockModule|createMockFromModule|genMockFromModule)\b/g;
// What follows such a name when the module is written out: ('../store'), also
// after a type, as in <typeof import('../store')>('../store').
const WRITTEN_OUT = /^\s*(?:<[^;]*?>\s*)?\(\s*(['"])([^'"\n]+)\1\s*,?\s*\)/;
// A mock with a factory, at the start of a line. Jest builds a mock without a
// factory from the real module, so that one replaces nothing here.
const REPLACES = /^jest\s*\.\s*mock\(\s*(['"])(\.[^'"\n]+)\1\s*,\s*[^\s)]/gm;

// The modules a text asks for by name: {names, unclear}. `unclear` is true when
// it uses 1 of the calls in another way, so it can mean any module.
function realModules(text) {
  const names = [];
  let unclear = false;
  for (const m of text.matchAll(ASKS_FOR_REAL)) {
    const call = WRITTEN_OUT.exec(text.slice(m.index + m[0].length));
    if (call) {
      names.push(call[2]);
    } else {
      unclear = true;
    }
  }
  return {names, unclear};
}

// The app modules a setup file replaces, as it names them.
function replacedModules(text) {
  const code = text.replace(/\/\*[\s\S]*?\*\//g, '');
  return [...code.matchAll(REPLACES)].map(m => m[2]);
}

// The files a test reaches, itself among them.
//   replaced  the modules to stop at
//   setup     the files that load the mocks
//   importsOf the files a file imports
//   asksOf    the modules a file asks for: {files, unclear}
function reachedFrom(test, {replaced, setup, importsOf, asksOf}) {
  const real = new Set();
  const seen = new Set();
  const queue = [test];
  while (queue.length) {
    const file = queue.pop();
    if (replaced.has(file) && !real.has(file)) {
      queue.push(...setup.filter(f => !seen.has(f)));
      continue;
    }
    if (seen.has(file)) {
      continue;
    }
    seen.add(file);
    const {files, unclear} = asksOf(file);
    for (const asked of unclear ? replaced : files) {
      if (replaced.has(asked) && !real.has(asked)) {
        real.add(asked);
        queue.push(asked);
      }
    }
    queue.push(...importsOf(file));
  }
  return seen;
}

// What reachedFrom needs to know about the repository.
async function readGraph(root) {
  // The parts of the installed Jest. Only `jest` itself is in package.json.
  const jest = createRequire(path.join(root, 'package.json')).resolve('jest');
  const cli = createRequire(jest).resolve('jest-cli');
  const load = createRequire(cli);
  const {readConfig} = load('jest-config');
  const runtime = load('jest-runtime');
  const {DependencyResolver} = createRequire(load.resolve('@jest/core'))(
    'jest-resolve-dependencies',
  );

  const {projectConfig} = await readConfig({_: [], $0: ''}, root);
  const {hasteFS, resolver} = await (runtime.default || runtime).createContext(
    projectConfig,
    {console, maxWorkers: 1, watchman: false},
  );
  const dependencies = new DependencyResolver(resolver, hasteFS, {});

  const cached = get => {
    const known = new Map();
    return file => {
      if (!known.has(file)) {
        known.set(file, get(file));
      }
      return known.get(file);
    };
  };
  const resolve = (from, names) =>
    names.flatMap(name => {
      try {
        return [resolver.resolveModule(from, name)];
      } catch {
        return []; // no such file, so no test loads it
      }
    });
  // Packages are not in hasteFS, and Jest does not follow them either.
  const importsOf = cached(file => dependencies.resolve(file));
  const asksOf = cached(file => {
    if (!hasteFS.exists(file) || !/\.[cm]?[jt]sx?$/.test(file)) {
      return {files: [], unclear: false};
    }
    const {names, unclear} = realModules(fs.readFileSync(file, 'utf8'));
    return {files: resolve(file, names), unclear};
  });

  const setup = [
    ...projectConfig.setupFiles,
    ...projectConfig.setupFilesAfterEnv,
  ].filter(file => hasteFS.exists(file));
  const replaced = new Set(
    setup.flatMap(file =>
      resolve(file, replacedModules(fs.readFileSync(file, 'utf8'))),
    ),
  );
  return {replaced, setup, importsOf, asksOf};
}

async function keepReached(root, {tests, files}) {
  const graph = await readGraph(root);
  if (graph.replaced.size === 0) {
    return tests;
  }
  // A changed snapshot counts as a change of its test.
  const targets = files.map(file =>
    path.resolve(root, file.replace(/__snapshots__\/([^/]+)\.snap$/, '$1')),
  );
  return tests.filter(test => {
    const reached = reachedFrom(path.resolve(root, test), graph);
    return targets.some(file => reached.has(file));
  });
}

if (require.main === module) {
  // Jest's own messages go to stderr, so that stdout holds only the list.
  console.log = console.error;
  keepReached(process.cwd(), JSON.parse(fs.readFileSync(0, 'utf8'))).then(
    kept => process.stdout.write(JSON.stringify(kept)),
    e => {
      console.error(e.stack || e);
      process.exitCode = 1;
    },
  );
}

module.exports = {reachedFrom, readGraph, realModules, replacedModules};
