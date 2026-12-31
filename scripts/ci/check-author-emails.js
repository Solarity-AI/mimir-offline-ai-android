#!/usr/bin/env node
// Refuses a commit whose author or committer email is not a noreply address,
// because this repository is public and an address in a commit stays public.
//
// Usage: node scripts/ci/check-author-emails.js --next
//   --next  check the commit being made; .husky/commit-msg runs this
//
// scripts/ci/fix-proof.js runs the same check on the commits of a pull request.
// Messages name the commit and never the address: CI logs are public too.

const {spawnSync} = require('child_process');

const HELP =
  'Use the noreply address from https://github.com/settings/emails: git config user.email "<id>+<login>@users.noreply.github.com"';

// GitHub's private address of a user or a bot, or a mailbox named noreply.
function isNoreply(email) {
  return /^(?:[^\s@]+@users\.noreply\.github\.com|no-?reply@[^\s@]+)$/i.test(
    email,
  );
}

function git(args, cwd) {
  const r = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.status !== 0) {
    // Not git's own text: for a missing identity it can hold the address.
    throw new Error(`git ${args[0]} failed`);
  }
  return r.stdout;
}

// Which of the 2 roles have another address: [], ['author'], ...
function badRoles(author, committer) {
  return Object.entries({author, committer})
    .filter(([, email]) => !isNoreply(email))
    .map(([role]) => role);
}

// The refused commits of base..head: [{ sha, roles }].
function badCommits(base, head, cwd) {
  return git(['log', '--format=%H%x09%ae%x09%ce', `${base}..${head}`], cwd)
    .split('\n')
    .filter(Boolean)
    .map(line => {
      const [sha, author, committer] = line.split('\t');
      return {sha, roles: badRoles(author, committer)};
    })
    .filter(c => c.roles.length);
}

// The refused roles of the commit being made. Git gives a hook the author of
// that commit, so --author and --amend are covered.
function badNextCommit(cwd) {
  const email = name => /<([^>]*)>/.exec(git(['var', name], cwd))?.[1] ?? '';
  return badRoles(email('GIT_AUTHOR_IDENT'), email('GIT_COMMITTER_IDENT'));
}

function main(argv, {root = process.cwd(), log = console.error} = {}) {
  if (argv.length !== 1 || argv[0] !== '--next') {
    log('check-author-emails: use --next');
    return 2;
  }
  let roles;
  try {
    roles = badNextCommit(root);
  } catch (e) {
    log(`check-author-emails: ${e.message}`);
    return 2;
  }
  if (roles.length) {
    log(
      `Commit refused: the ${roles.join(' and ')} email is not a noreply address, and this repository is public. ${HELP}`,
    );
    return 1;
  }
  return 0;
}

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2));
}

module.exports = {HELP, badCommits, isNoreply, main};
