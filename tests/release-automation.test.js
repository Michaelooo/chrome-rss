import { describe, expect, it } from 'vitest';
import {
  bumpSemver,
  compareSemver,
  detectBumpType,
  isDocsOnlyChange,
  resolveReleasePlan,
} from '../scripts/resolve-release-version.js';

describe('release version resolution', () => {
  it('compares SemVer numerically (1.10.0 > 1.2.0)', () => {
    expect(compareSemver('1.10.0', '1.2.0')).toBeGreaterThan(0);
    expect(compareSemver('2.0.0', '1.9.9')).toBeGreaterThan(0);
    expect(bumpSemver('1.2.0', 'patch')).toBe('1.2.1');
    expect(bumpSemver('1.2.5', 'minor')).toBe('1.3.0');
    expect(bumpSemver('1.2.5', 'major')).toBe('2.0.0');
  });

  it('detects major, minor, and patch bump types from commit messages', () => {
    expect(detectBumpType(['fix: handle timeout'])).toBe('patch');
    expect(detectBumpType(['Merge pull request #11', 'feat: add sepia theme'])).toBe('minor');
    expect(detectBumpType(['feat(ui)!: drop legacy layout'])).toBe('major');
    expect(detectBumpType(['chore: cleanup\n\nBREAKING CHANGE: schema updated'])).toBe('major');
  });

  it('auto-bumps minor on main when package.json version is already tagged and commits contain feat', () => {
    const plan = resolveReleasePlan({
      event: 'push-main',
      packageVersion: '1.2.0',
      existingTags: ['1.0.1', '1.2.0'],
      headTags: [],
      headCommitMessage: 'Merge pull request #12',
      commitMessagesSinceTag: ['feat: overhaul performance engine'],
      changedFiles: ['.github/workflows/release.yml', 'CHANGELOG.md'],
    });

    expect(plan).toMatchObject({
      shouldRelease: true,
      version: '1.3.0',
      autoBumped: true,
      previousTag: '1.2.0',
    });
  });

  it('respects manual version bump in PR without double-bumping', () => {
    const plan = resolveReleasePlan({
      event: 'push-main',
      packageVersion: '2.0.0',
      existingTags: ['1.0.1', '1.2.0'],
      headTags: [],
      headCommitMessage: 'feat: prepare 2.0.0',
      commitMessagesSinceTag: ['feat: big release'],
      changedFiles: ['package.json', 'manifest.json', 'src/index.css'],
    });

    expect(plan).toMatchObject({
      shouldRelease: true,
      version: '2.0.0',
      autoBumped: false,
      previousTag: '1.2.0',
    });
  });

  it('skips release commits, already-tagged HEADs, and docs-only changes', () => {
    expect(
      resolveReleasePlan({
        event: 'push-main',
        packageVersion: '1.3.0',
        existingTags: ['1.2.0'],
        headCommitMessage: 'chore(release): 1.3.0 [skip ci]',
        changedFiles: ['package.json', 'manifest.json'],
      }).shouldRelease
    ).toBe(false);

    expect(
      resolveReleasePlan({
        event: 'push-main',
        packageVersion: '1.3.0',
        existingTags: ['1.3.0'],
        headTags: ['1.3.0'],
        headCommitMessage: 'feat: already tagged',
        changedFiles: ['src/index.css'],
      }).shouldRelease
    ).toBe(false);

    expect(isDocsOnlyChange(['docs/index.html', 'README.md'])).toBe(true);
    expect(isDocsOnlyChange(['docs/index.html', 'src/index.css'])).toBe(false);

    expect(
      resolveReleasePlan({
        event: 'push-main',
        packageVersion: '1.2.0',
        existingTags: ['1.2.0'],
        headCommitMessage: 'docs: tweak README',
        changedFiles: ['README.md', 'docs/styles.css'],
      }).shouldRelease
    ).toBe(false);
  });
});
