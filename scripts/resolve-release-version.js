#!/usr/bin/env node

import { execFileSync } from 'child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'fs';
import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));

const SEMVER_REGEX = /^(\d+)\.(\d+)\.(\d+)$/;
const DOC_ONLY_PATTERNS = [
  /^docs\//,
  /^README\.md$/i,
  /^QUICKSTART\.md$/i,
  /^\.gitignore$/,
];

export function parseSemver(version) {
  const match = SEMVER_REGEX.exec(String(version || '').trim());
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  };
}

export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return String(a).localeCompare(String(b));
  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  return pa.patch - pb.patch;
}

export function bumpSemver(version, bumpType) {
  const parsed = parseSemver(version);
  if (!parsed) {
    throw new Error(`无效的 SemVer 版本号: ${version}`);
  }
  if (bumpType === 'major') return `${parsed.major + 1}.0.0`;
  if (bumpType === 'minor') return `${parsed.major}.${parsed.minor + 1}.0`;
  return `${parsed.major}.${parsed.minor}.${parsed.patch + 1}`;
}

export function detectBumpType(commitMessages) {
  const text = Array.isArray(commitMessages) ? commitMessages.join('\n') : String(commitMessages || '');
  if (/(?:^|\n)BREAKING CHANGE[:\s]/i.test(text) || /^[a-z]+(?:\([^)]+\))?!:/m.test(text)) {
    return 'major';
  }
  if (/^feat(?:\([^)]+\))?:/m.test(text)) {
    return 'minor';
  }
  return 'patch';
}

export function isDocsOnlyChange(changedFiles) {
  if (!Array.isArray(changedFiles) || changedFiles.length === 0) return false;
  return changedFiles.every(file => DOC_ONLY_PATTERNS.some(pattern => pattern.test(file)));
}

export function resolveReleasePlan({
  event,
  refName = '',
  inputVersion = '',
  packageVersion,
  existingTags = [],
  headTags = [],
  headCommitMessage = '',
  commitMessagesSinceTag = [],
  changedFiles = [],
}) {
  const semverTags = existingTags.filter(tag => SEMVER_REGEX.test(tag)).sort(compareSemver);
  const latestTag = semverTags.length > 0 ? semverTags[semverTags.length - 1] : '';
  const tagSet = new Set(semverTags);

  if (event === 'push-tag') {
    return {
      shouldRelease: true,
      version: refName,
      autoBumped: false,
      previousTag: semverTags.filter(t => t !== refName).slice(-1)[0] || '',
      reason: 'tag-push',
    };
  }

  if (event === 'workflow_dispatch') {
    return {
      shouldRelease: true,
      version: inputVersion?.trim() || packageVersion,
      autoBumped: false,
      previousTag: latestTag,
      reason: 'manual-dispatch',
    };
  }

  // push-main mode
  if (/^chore\(release\):/i.test(headCommitMessage.trim()) || /\[skip ci\]/i.test(headCommitMessage)) {
    return {
      shouldRelease: false,
      version: packageVersion,
      autoBumped: false,
      previousTag: latestTag,
      reason: 'release-commit-skip',
    };
  }

  if (headTags.some(tag => SEMVER_REGEX.test(tag))) {
    return {
      shouldRelease: false,
      version: packageVersion,
      autoBumped: false,
      previousTag: latestTag,
      reason: 'head-already-tagged',
    };
  }

  if (isDocsOnlyChange(changedFiles)) {
    return {
      shouldRelease: false,
      version: packageVersion,
      autoBumped: false,
      previousTag: latestTag,
      reason: 'docs-only-change',
    };
  }

  if (!parseSemver(packageVersion)) {
    throw new Error(`package.json 版本号不是有效的 X.Y.Z 格式: ${packageVersion}`);
  }

  // Manual bump in PR: package.json already holds an untagged version
  if (!tagSet.has(packageVersion)) {
    return {
      shouldRelease: true,
      version: packageVersion,
      autoBumped: false,
      previousTag: latestTag,
      reason: 'manual-version-bump',
    };
  }

  // Auto-bump based on commit messages since the latest SemVer tag
  const baseVersion =
    latestTag && compareSemver(latestTag, packageVersion) > 0 ? latestTag : packageVersion;
  const bumpType = detectBumpType(commitMessagesSinceTag);
  let nextVersion = bumpSemver(baseVersion, bumpType);
  while (tagSet.has(nextVersion)) {
    nextVersion = bumpSemver(nextVersion, 'patch');
  }

  return {
    shouldRelease: true,
    version: nextVersion,
    autoBumped: true,
    bumpType,
    previousTag: latestTag,
    reason: `auto-${bumpType}-bump`,
  };
}

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

function updateJsonVersion(filePath, version) {
  const content = JSON.parse(readFileSync(filePath, 'utf8'));
  content.version = version;
  writeFileSync(filePath, `${JSON.stringify(content, null, 2)}\n`);
}

function runCli() {
  const root = resolve(SCRIPT_DIR, '..');
  const args = process.argv.slice(2);
  const getArg = (prefix, fallback = '') => {
    const found = args.find(arg => arg.startsWith(prefix));
    return found ? found.slice(prefix.length) : fallback;
  };

  const event = getArg('--event=', 'push-main');
  const refName = getArg('--ref-name=', '');
  const inputVersion = getArg('--input-version=', '');
  const beforeSha = getArg('--before-sha=', '');
  const apply = args.includes('--apply');
  const githubOutputPath = getArg('--github-output=', process.env.GITHUB_OUTPUT || '');

  const packagePath = resolve(root, 'package.json');
  const manifestPath = resolve(root, 'manifest.json');
  const packageVersion = JSON.parse(readFileSync(packagePath, 'utf8')).version;

  const existingTags = git(['tag', '-l'], root)
    .split('\n')
    .map(t => t.trim())
    .filter(Boolean);
  const headTags = git(['tag', '--points-at', 'HEAD'], root)
    .split('\n')
    .map(t => t.trim())
    .filter(Boolean);
  const headCommitMessage = git(['log', '-1', '--pretty=%B'], root);

  const semverTags = existingTags.filter(tag => SEMVER_REGEX.test(tag)).sort(compareSemver);
  const latestTag = semverTags.length > 0 ? semverTags[semverTags.length - 1] : '';

  let commitMessagesSinceTag = [];
  if (latestTag) {
    try {
      const logOutput = git(['log', `${latestTag}..HEAD`, '--pretty=%B%n---COMMIT---'], root);
      commitMessagesSinceTag = logOutput
        .split('---COMMIT---')
        .map(s => s.trim())
        .filter(Boolean);
    } catch {
      commitMessagesSinceTag = [headCommitMessage];
    }
  } else {
    commitMessagesSinceTag = [headCommitMessage];
  }

  let changedFiles = [];
  if (event === 'push-main') {
    try {
      const diffRange =
        beforeSha && !/^0+$/.test(beforeSha) ? `${beforeSha}..HEAD` : 'HEAD~1..HEAD';
      changedFiles = git(['diff', '--name-only', diffRange], root)
        .split('\n')
        .map(s => s.trim())
        .filter(Boolean);
    } catch {
      changedFiles = [];
    }
  }

  const plan = resolveReleasePlan({
    event,
    refName,
    inputVersion,
    packageVersion,
    existingTags,
    headTags,
    headCommitMessage,
    commitMessagesSinceTag,
    changedFiles,
  });

  if (apply && plan.shouldRelease && plan.autoBumped) {
    updateJsonVersion(packagePath, plan.version);
    updateJsonVersion(manifestPath, plan.version);
  }

  if (githubOutputPath) {
    const lines = [
      `should_release=${plan.shouldRelease}`,
      `version=${plan.version}`,
      `auto_bumped=${plan.autoBumped}`,
      `previous_tag=${plan.previousTag || ''}`,
      `reason=${plan.reason}`,
    ];
    appendFileSync(githubOutputPath, `${lines.join('\n')}\n`);
  }

  console.log(JSON.stringify(plan, null, 2));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli();
}
