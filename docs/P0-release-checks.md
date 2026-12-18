# Production UI and release checks

## Reproduce the browser gate

Use the Node version in `.nvmrc`. Run `npm ci`, `npm run build`, `npx --no-install playwright install chromium --only-shell` and `npm run test:browser`. On machines with Chrome installed, `PW_CHANNEL=chrome npm run test:browser` skips the browser download. Linux runners may need `--with-deps` during browser installation.

The smoke test forks the built server on an ephemeral loopback port with an empty temporary working directory. It creates a disposable admin, signs out and in, opens the empty queue and reloads a nested URL. It rejects uncaught page errors and the React boundary's crash message. It does not use a developer's data, tokens, Git provider or model. The same test on the unmodified v0.8.4 web build failed with React #525. Vite now resolves React and React DOM from the web app, including for hoisted icon components.

CI also builds an unpacked desktop app. Run `npx --no-install electron-builder --dir --publish never` and `node scripts/check-desktop.mjs` to repeat the package check in a clean checkout. Each installer build must match the browser-tested web assets and server byte for byte inside app.asar. The archive check rejects listed build-only dependencies. This verifies packaged content, not OS installation, signing, auto-update or native window startup.

## Dependency decisions, 2026-12-18

Baseline [Dependabot alerts](https://github.com/whossein/ai-platform-review/security/dependabot) at 31dc2d0, all from package-lock.json and classified as development dependencies. The release maintainer owns all rows. Recheck by **2026-12-25** or before the next installer distribution, whichever comes first. Do not dismiss alerts solely because their scope is development.

| Alerts | Path and decision | Follow-up |
|---|---|---|
| High tar #183, #184, #185, #187, #188, #189, #190, #191, #195, #196, #197, #198, #199, #200, #201, #202, #209, #210 and moderate #192 | The desktop builder extracts tooling via app-builder-lib, and @electron/rebuild uses node-gyp. Scoped overrides select tar 8.1.9 for both. The separate npm 11.21.3 bundled under semantic-release still contains tar 7.5.22. The configured plugins in release.config.js exclude @semantic-release/npm and this project does not publish to npm. Keep the residual alerts open. | Recheck the bundled npm version upstream. Avoid editing bundled files or forcing a different CLI major. Review again before enabling npm publishing or changing plugins. Remove overrides once upstream resolves to a patched version. |
| Moderate glob #182, #205 and minimatch #53, #193 | Legacy builder paths include @electron/asar, @electron/universal and electron-winstaller. The npm bundle also carries old versions. Leave incompatible parent APIs intact. The direct archive checker uses @electron/asar 4 with glob 14.0.9 and minimatch 11.0.18. | Upgrade compatible parents as released. Keep installer jobs read-only and gate artifact uploads on package inspection. |

Run `npm ls tar glob minimatch --all`, `npm audit` and `npm audit --omit=dev` on a clean install. At review time the production audit reported zero advisories. The full audit counted two high package entries (npm and its bundled tar) and 30 moderate entries including dependent packages. These counts use a different unit from individual GitHub advisories. The npm CLI installed by the runner is managed separately. Reassess the build environment if any build step starts handling untrusted archives. Stop distribution if the package check fails or an affected runtime path is found.
