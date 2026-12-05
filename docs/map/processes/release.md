---
type: process
status: verified
verified: 2026-12-05, main at db89d33
description: changesets on main become a version, two branches and tags on GitHub
consumes: []
produces: []
---

# A release

Changes that users notice carry a changeset; merging the version pull request publishes both packages to branches of this repository.

## Input → Movement → Output

Input: changeset files on `main`. Movement: the release workflow opens or updates the "Version Packages" pull request; merging it runs `scripts/release-github.ts`. Output: a commit on the `server` and `client` branches each, tagged with the version.

## Why this shape

Nothing goes to a package registry, so no registry token exists to leak; applications install from the branch or tag. Both packages share one version, so one changeset bumps both.

## Steps

1. A commit with a user-visible change adds a file in `.changeset/` (rule in `docs/rules.md`).
2. On `main`, `.github/workflows/release.yml` runs the changesets action, which opens the version pull request or, when none is pending, runs `npm run release`. `.github/workflows/release.yml:34`
3. `scripts/release-github.ts` builds each package's tree, commits it on top of its branch and pushes branch and tag atomically. `scripts/release-github.ts:63`, `scripts/release-github.ts:111`

## If you change this

- **Hits:** applications that install `github:k18k/katrix#server` or `#client`.
- **Does not hit:** the apps in `apps/`, which are private and not versioned.

## Surfaces

| Surface | Role |
|---|---|
| maintainers | merge the version pull request |
| applications | install the tag |

## See

- Objects: none in this map; see `docs/rules.md` for when a changeset is needed
- Source: `scripts/release-github.ts`
